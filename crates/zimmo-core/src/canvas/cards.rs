//! Cards: each one's folder (spec D.3), its manifest, and the one history of its code and its state
//! (D.8), with the calls that list, read, compare and restore them.
//!
//! A card is `cards/<name>/` at the deck's root, shared by every canvas that places it. Its files
//! are the truth for its code: an agent writes a part with its own tools, the watcher tells
//! `Cards::files_changed`, and the lines that differ go into `card.loro` under whoever wrote them.
//! Its state lives in the history first and is written out to `state.json` to read.
//!
//! An app keeps state the same way (D.4), so an app has a history too, holding only state, in
//! `.zc/apps/<name>.loro`. Both are reached by URL through `Cards::with`.

use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, count, maybe, text};
use crate::canvas::canvases::revision_json;
use crate::deck::{self, pretty};
use crate::urls::Url;
use crate::{Core, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use zimmo_history::{CardHistory, FileChange, Include, Meta};

/// The kinds of file a card's folder holds and its history keeps: its code.
pub const CODE: &[&str] = &["html", "css", "js", "jsx", "ts", "tsx", "mts", "json"];

/// A part larger than this is not kept in the history.
const LARGEST_PART: u64 = 1_000_000;

/// A card or an app in memory.
pub struct Open {
	pub history: CardHistory,
	/// The hash of each part as the core last read or wrote it, to tell a hand edit from an echo.
	on_disk: HashMap<String, String>,
}

#[derive(Default)]
pub struct Cards {
	open: Mutex<HashMap<String, Open>>,
}

/// What changed in a card after something was done to it.
#[derive(Default)]
pub struct Changed {
	pub files: Vec<FileChange>,
	pub keys: Vec<String>,
}

// ---- where a card is

/// A card's or an app's own URL from any URL under it: "#card/pricing/state/seats" is "#card/pricing".
pub fn holder(url: &str) -> ApiResult<Url> {
	match Url::parse(url).whole() {
		whole @ (Url::Card { .. } | Url::App { .. }) => Ok(whole),
		_ => Err(ApiError::bad_args(format!("{url} is not a card or an app"))),
	}
}

pub fn card_url(name: &str) -> String {
	Url::Card { name: name.to_string(), part: None }.to_string()
}

fn card_name(url: &str) -> ApiResult<String> {
	match Url::parse(url).whole() {
		Url::Card { name, .. } if deck::is_name(&name) => Ok(name),
		_ => Err(ApiError::bad_args(format!("{url} is not a card: a card's URL is #card/<name>"))),
	}
}

pub fn folder(core: &Core, name: &str) -> PathBuf {
	core.deck.cards().join(name)
}

fn history_file(core: &Core, holder: &Url) -> PathBuf {
	match holder {
		Url::App { name, .. } => core.deck.own().join("apps").join(format!("{name}.loro")),
		Url::Card { name, .. } => folder(core, name).join("card.loro"),
		_ => PathBuf::new(),
	}
}

fn meta(caller: &Caller, summary: &str) -> Meta {
	Meta { caller: caller.to_json(), turn: caller.turn.clone(), time: now(), kind: String::new(), summary: summary.to_string(), details: None }
}

fn failed(e: zimmo_history::HistoryError) -> ApiError {
	ApiError::failed(e.to_string())
}

// ---- the manifest (D.3)

/// A card's manifest. One an agent just wrote a card without is made with the defaults.
pub fn manifest(core: &Core, name: &str) -> Value {
	let file = folder(core, name).join("card.json");
	if let Some(found) = fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object) {
		return found;
	}
	let html = fs::read_to_string(folder(core, name).join("index.html")).unwrap_or_default();
	let made = json!({
		"version": 1,
		"title": title_in(&html).unwrap_or_else(|| name.replace('-', " ")),
		"size": { "width": 1000, "height": 625 },
		"grow": true,
		"files": ["index.html"],
	});
	let _ = fs::write(&file, pretty(&made));
	made
}

/// The colour a card's manifest names for its box on Home's tiles (C.7): its "color", else its "accent" when that is a colour of its own (3.13).
pub fn color(core: &Core, name: &str) -> Option<String> {
	let found = manifest(core, name);
	found
		.get("color")
		.and_then(Value::as_str)
		.or_else(|| found.get("accent").and_then(Value::as_str).filter(|accent| accent.starts_with('#')))
		.map(str::to_string)
}

/// The words in an HTML piece's `<title>`.
fn title_in(html: &str) -> Option<String> {
	let lower = html.to_lowercase();
	let from = lower.find("<title>")? + "<title>".len();
	let to = lower[from..].find("</title>")? + from;
	Some(html[from..to].trim().to_string()).filter(|t| !t.is_empty())
}

/// True for a path the history keeps: one of the card's own code parts.
fn is_code(path: &str) -> bool {
	let own = !path.starts_with('#') && !path.contains("://") && !path.starts_with('/') && !path.split('/').any(|s| s == "..");
	own && Path::new(path).extension().and_then(|e| e.to_str()).is_some_and(|e| CODE.contains(&e.to_lowercase().as_str()))
}

/// The parts of a card its history keeps: the manifest, index.html and each code part the manifest
/// lists in the card's own folder.
pub fn parts(manifest: &Value) -> Vec<String> {
	let mut parts = vec!["card.json".to_string(), "index.html".to_string()];
	for listed in manifest.get("files").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
		let path = listed.trim_start_matches("./");
		if is_code(path) && path != "state.json" && !parts.iter().any(|p| p == path) {
			parts.push(path.to_string());
		}
	}
	parts
}

/// Everything a card's manifest lists, as it wrote it: its parts, its assets, its outside files.
pub fn listed(manifest: &Value) -> Vec<String> {
	let mut all = vec!["index.html".to_string()];
	all.extend(manifest.get("files").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(|f| f.trim_start_matches("./").to_string()));
	all.dedup();
	all
}

/// The card's parts as they are on disk now.
fn parts_on_disk(core: &Core, name: &str) -> BTreeMap<String, String> {
	let folder = folder(core, name);
	let mut found = BTreeMap::new();
	for part in parts(&manifest(core, name)) {
		let file = folder.join(&part);
		if fs::metadata(&file).is_ok_and(|m| m.is_file() && m.len() <= LARGEST_PART)
			&& let Ok(text) = fs::read_to_string(&file)
		{
			found.insert(part, text);
		}
	}
	found
}

impl Cards {
	pub fn exists(&self, core: &Core, name: &str) -> bool {
		deck::is_name(name) && folder(core, name).join("index.html").is_file()
	}

	pub fn names(&self, core: &Core) -> Vec<String> {
		deck::folders_in(&core.deck.cards()).into_iter().filter(|name| self.exists(core, name)).collect()
	}

	fn load(core: &Core, holder: &Url) -> ApiResult<Open> {
		let file = history_file(core, holder);
		let (on_disk, state) = match holder {
			Url::Card { name, .. } => {
				let state = fs::read(folder(core, name).join("state.json"))
					.ok()
					.and_then(|b| serde_json::from_slice::<Value>(&b).ok())
					.and_then(|v| v.as_object().cloned())
					.unwrap_or_default();
				(parts_on_disk(core, name), state)
			}
			_ => (BTreeMap::new(), Map::new()),
		};
		let hashes = on_disk.iter().map(|(path, text)| (path.clone(), deck::hash(text.as_bytes()))).collect();
		if let Ok(bytes) = fs::read(&file) {
			let mut history = CardHistory::load(&bytes).map_err(failed)?;
			// what changed on disk while the core was not running is taken in (B.5)
			let differs = differing(&history.files(), &on_disk);
			if !differs.is_empty() {
				let by = Caller::file(core.deck.relative(&file.with_file_name("index.html")).unwrap_or_default());
				history.set_files(&differs, &meta(&by, "")).map_err(failed)?;
			}
			let mut open = Open { history, on_disk: hashes };
			persist(core, holder, &mut open)?;
			return Ok(open);
		}
		let history = CardHistory::create(&on_disk, &state, &meta(&Caller::core(), "")).map_err(failed)?;
		let mut open = Open { history, on_disk: hashes };
		persist(core, holder, &mut open)?;
		Ok(open)
	}

	/// Runs something on a card's or an app's history, reading it into memory first.
	pub fn with<T>(&self, core: &Core, holder: &Url, run: impl FnOnce(&mut Open) -> ApiResult<T>) -> ApiResult<T> {
		let present = match holder {
			Url::Card { name, .. } => self.exists(core, name),
			Url::App { name, .. } => crate::apps::exists(core, name),
			_ => false,
		};
		if !present {
			return Err(ApiError::not_found(holder));
		}
		let key = holder.to_string();
		let mut open = self.open.lock();
		if !open.contains_key(&key) {
			open.insert(key.clone(), Self::load(core, holder)?);
		}
		run(open.get_mut(&key).ok_or_else(|| ApiError::failed("the card went away"))?)
	}

	/// Parts of a card changed on disk, or may have: those whose text differs from the history's go
	/// into it as one change by `caller` (B.5), and every placement is told (D.9).
	pub fn files_changed(&self, core: &Core, name: &str, caller: &Caller) -> ApiResult<Vec<FileChange>> {
		let holder = Url::Card { name: name.to_string(), part: None };
		let on_disk = parts_on_disk(core, name);
		let (changes, version) = self.with(core, &holder, |open| {
			let echo = on_disk.len() == open.on_disk.len()
				&& on_disk.iter().all(|(path, text)| open.on_disk.get(path).is_some_and(|hash| *hash == deck::hash(text.as_bytes())));
			if echo {
				return Ok((vec![], String::new()));
			}
			let changes = open.history.set_files(&differing(&open.history.files(), &on_disk), &meta(caller, "")).map_err(failed)?;
			open.on_disk = on_disk.iter().map(|(path, text)| (path.clone(), deck::hash(text.as_bytes()))).collect();
			persist(core, &holder, open)?;
			Ok((changes, open.history.code_version()))
		})?;
		if !changes.is_empty() {
			code_changed(core, &holder, &changes, &version, caller);
		}
		Ok(changes)
	}

	/// A file a card lists but does not keep changed (a picture, a font): the card refreshes (D.9).
	pub fn asset_changed(&self, core: &Core, name: &str, path: &str) {
		let holder = Url::Card { name: name.to_string(), part: None };
		let version = self.with(core, &holder, |open| Ok(open.history.code_version())).unwrap_or_default();
		core.emit(
			"card.changed",
			json!({ "url": holder.to_string(), "files": [path], "version": version, "caller": Caller::core().to_json() }),
			Some(&holder.to_string()),
		);
	}

	/// Changes a card through its history, then writes to disk what the change did: the parts that
	/// changed, the state, the history itself. Everyone is told.
	pub fn change(
		&self,
		core: &Core,
		holder: &Url,
		caller: &Caller,
		make: impl FnOnce(&mut CardHistory) -> ApiResult<Changed>,
	) -> ApiResult<(Changed, String)> {
		let (changed, version, state) = self.with(core, holder, |open| {
			let changed = make(&mut open.history)?;
			if let Url::Card { name, .. } = holder {
				let now = open.history.files();
				for change in &changed.files {
					let file = folder(core, name).join(&change.path);
					match now.get(&change.path) {
						Some(text) => {
							if let Some(parent) = file.parent() {
								fs::create_dir_all(parent)?;
							}
							fs::write(&file, text)?;
							open.on_disk.insert(change.path.clone(), deck::hash(text.as_bytes()));
						}
						None => {
							let _ = fs::remove_file(&file);
							open.on_disk.remove(&change.path);
						}
					}
				}
			}
			persist(core, holder, open)?;
			Ok((changed, open.history.version(), open.history.state()))
		})?;
		if !changed.files.is_empty() {
			let code = self.with(core, holder, |open| Ok(open.history.code_version()))?;
			code_changed(core, holder, &changed.files, &code, caller);
		}
		if !changed.keys.is_empty() {
			core.emit(
				"state.changed",
				json!({ "url": holder.to_string(), "keys": changed.keys, "version": version, "caller": caller.to_json(), "state": state }),
				Some(&holder.to_string()),
			);
		}
		Ok((changed, version))
	}

	/// Forgets a card that is gone from disk.
	pub fn forget(&self, holder: &Url) {
		self.open.lock().remove(&holder.to_string());
	}

	/// The cards a turn of an agent changed.
	pub fn touched_by(&self, core: &Core, agent: &str, turn: &str) -> Vec<String> {
		self.names(core)
			.into_iter()
			.filter(|name| {
				self.with(core, &Url::Card { name: name.clone(), part: None }, |open| {
					Ok(open.history.revisions(usize::MAX, None).iter().any(|r| r.is_turn(agent, turn)))
				})
				.unwrap_or(false)
			})
			.collect()
	}
}

/// The parts whose text on disk is not the history's: their new text, or None for one that is gone.
fn differing(kept: &BTreeMap<String, String>, on_disk: &BTreeMap<String, String>) -> BTreeMap<String, Option<String>> {
	let mut differs: BTreeMap<String, Option<String>> =
		on_disk.iter().filter(|(path, text)| kept.get(*path) != Some(text)).map(|(path, text)| (path.clone(), Some(text.clone()))).collect();
	differs.extend(kept.keys().filter(|path| !on_disk.contains_key(*path)).map(|path| (path.clone(), None)));
	differs
}

/// Writes a history's new changes to its file, and a card's state out to `state.json`.
fn persist(core: &Core, holder: &Url, open: &mut Open) -> ApiResult<()> {
	match holder {
		Url::Card { name, .. } => core.sync.touched(&crate::sync::histories::card(name)),
		Url::App { name, .. } => core.sync.touched(&crate::sync::histories::state(name)),
		_ => {}
	}
	let file = history_file(core, holder);
	if let Some(parent) = file.parent() {
		fs::create_dir_all(parent)?;
	}
	if !file.exists() {
		fs::write(&file, open.history.snapshot())?;
	} else if let Some(more) = open.history.save() {
		use std::io::Write;
		fs::OpenOptions::new().append(true).open(&file)?.write_all(&more)?;
	}
	if let Url::Card { name, .. } = holder {
		let state = open.history.state();
		let out = folder(core, name).join("state.json");
		let text = pretty(&Value::Object(state.clone()));
		if (!state.is_empty() || out.exists()) && fs::read_to_string(&out).ok().as_deref() != Some(text.as_str()) {
			fs::write(&out, text)?;
		}
	}
	Ok(())
}

/// What everyone is told after a card's code changed, and what the core remembers of it.
fn code_changed(core: &Core, holder: &Url, changes: &[FileChange], version: &str, caller: &Caller) {
	let url = holder.to_string();
	// the last agent that wrote any of its files is who hears about its state (D.4)
	if let (Who::Agent, Some(agent)) = (caller.kind, &caller.id) {
		core.db.keep(&format!("editor:{url}"), agent);
	}
	let files: Vec<&str> = changes.iter().map(|c| c.path.as_str()).collect();
	// its manifest may name another colour now: the canvases that place it draw its box again (C.7)
	if let (Url::Card { name, .. }, true) = (holder, files.contains(&"card.json")) {
		crate::canvas::outlines::card_changed(core, name);
	}
	if let Url::Card { name, .. } = holder {
		crate::canvas::fit::measure_soon(core, name);
	}
	core.emit("card.changed", json!({ "url": url, "files": files, "version": version, "caller": caller.to_json() }), Some(&url));
}

// ---- the calls

pub fn bind(table: &mut Table) {
	table.now("card.list", |core, _, _| Ok(Value::Array(core.cards.names(core).iter().map(|name| card_json(core, name)).collect())));
	table.now("card.create", create);
	table.now("card.read", read);
	table.now("card.history", history);
	table.now("card.diff", diff);
	table.now("card.restore", restore);
	table.now("card.label", label);
	table.now("card.duplicate", duplicate);
	table.now("card.remove", remove);
	table.now("card.started", started);
}

/// One card as `card.list` answers it.
pub fn card_json(core: &Core, name: &str) -> Value {
	let manifest = manifest(core, name);
	let url = card_url(name);
	let placements = core.db.links_to(&url).iter().filter(|row| row.show == "placed").count();
	let (width, height) = crate::canvas::fit::own_size(core, name);
	json!({ "url": url, "name": name, "title": manifest.get("title").and_then(Value::as_str).unwrap_or(name), "size": { "width": width, "height": height }, "placements": placements })
}

/// The first index.html of a card made without one.
fn first_html(title: &str, name: &str) -> String {
	let title = title.replace('&', "&amp;").replace('<', "&lt;");
	format!(
		"<title>{title}</title>\n<style>\n\t.doc {{ padding: 28px 32px; }}\n\th1 {{ margin: 0 0 12px; font-size: 28px; line-height: 1.2; }}\n\tp {{ margin: 0; font-size: 17px; line-height: 1.5; color: var(--z-muted); }}\n</style>\n<div class=\"doc\">\n\t<h1>{title}</h1>\n\t<p>This card is cards/{name}/index.html. Change that file and the card refreshes.</p>\n</div>\n<script type=\"module\">\n\texport default function (zimmo) {{}}\n</script>\n"
	)
}

fn create(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let title = text(args, "title").trim();
	if title.is_empty() {
		return Err(ApiError::bad_args("a card needs a title"));
	}
	let name = match maybe(args, "name") {
		Some(name) if !deck::is_name(name) => return Err(ApiError::bad_args("a card's name is lower case letters, digits and dashes")),
		Some(name) if folder(core, name).exists() => return Err(ApiError::taken(format!("a card called {name}"))),
		Some(name) => name.to_string(),
		None => deck::free_name(&core.deck.cards(), title, "card"),
	};
	let folder = folder(core, &name);
	fs::create_dir_all(&folder)?;
	let size = json!({ "width": args["size"]["width"].as_f64().unwrap_or(1000.0), "height": args["size"]["height"].as_f64().unwrap_or(625.0) });
	fs::write(
		folder.join("card.json"),
		pretty(&json!({ "version": 1, "title": title, "size": size, "grow": args["grow"].as_bool().unwrap_or(true), "files": ["index.html"] })),
	)?;
	fs::write(folder.join("index.html"), maybe(args, "html").map(str::to_string).unwrap_or_else(|| first_html(title, &name)))?;
	// its history starts here, by whoever made it
	let holder = Url::Card { name: name.clone(), part: None };
	let files = parts_on_disk(core, &name);
	let mut open = Open {
		history: CardHistory::create(&files, &Map::new(), &meta(caller, "")).map_err(failed)?,
		on_disk: files.iter().map(|(path, text)| (path.clone(), deck::hash(text.as_bytes()))).collect(),
	};
	persist(core, &holder, &mut open)?;
	core.cards.open.lock().insert(holder.to_string(), open);
	if let (Who::Agent, Some(agent)) = (caller.kind, &caller.id) {
		core.db.keep(&format!("editor:{holder}"), agent);
	}
	core.emit("deck.changed", json!({ "what": "cards" }), None);
	crate::canvas::fit::measure_soon(core, &name);
	Ok(card_json(core, &name))
}

fn read(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let name = card_name(text(args, "url"))?;
	let holder = Url::Card { name: name.clone(), part: None };
	core.cards.with(core, &holder, |open| {
		let (files, state, version) = match maybe(args, "version") {
			Some(version) => {
				let (files, state) = open.history.state_at(version).map_err(|e| ApiError::bad_args(e.to_string()))?;
				(files, state, version.to_string())
			}
			None => (open.history.files(), open.history.state(), open.history.version()),
		};
		let manifest = files.get("card.json").and_then(|text| serde_json::from_str::<Value>(text).ok()).unwrap_or_else(|| manifest(core, &name));
		Ok(json!({ "manifest": manifest, "files": files, "state": state, "version": version, "codeVersion": open.history.code_version() }))
	})
}

fn history(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let holder = holder(text(args, "url"))?;
	core.cards.with(core, &holder, |open| {
		Ok(Value::Array(open.history.revisions(count(args, "limit").unwrap_or(50), maybe(args, "kind")).iter().map(revision_json).collect()))
	})
}

fn diff(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let holder = holder(text(args, "url"))?;
	let version = text(args, "version");
	core.cards.with(core, &holder, |open| {
		let bad = |e: zimmo_history::HistoryError| ApiError::bad_args(e.to_string());
		let (files, state) = open.history.state_at(version).map_err(bad)?;
		let (base_files, base_state) = match maybe(args, "base").map(str::to_string).or_else(|| open.history.version_before(version)) {
			Some(base) => open.history.state_at(&base).map_err(bad)?,
			None => (BTreeMap::new(), Map::new()),
		};
		let mut paths: Vec<&String> = files.keys().chain(base_files.keys()).collect();
		paths.sort();
		paths.dedup();
		let mut out_files = vec![];
		for path in paths {
			let (before, after) = (base_files.get(path).map(String::as_str).unwrap_or(""), files.get(path).map(String::as_str).unwrap_or(""));
			if before == after {
				continue;
			}
			let lines = similar::TextDiff::from_lines(before, after);
			let (mut added, mut removed) = (0, 0);
			for change in lines.iter_all_changes() {
				match change.tag() {
					similar::ChangeTag::Insert => added += 1,
					similar::ChangeTag::Delete => removed += 1,
					similar::ChangeTag::Equal => {}
				}
			}
			out_files.push(json!({ "path": path, "added": added, "removed": removed, "lines": lines.unified_diff().context_radius(3).to_string() }));
		}
		let mut keys: Vec<&String> = state.keys().chain(base_state.keys()).collect();
		keys.sort();
		keys.dedup();
		let out_state: Vec<Value> = keys
			.into_iter()
			.filter(|key| state.get(*key) != base_state.get(*key))
			.map(|key| json!({ "key": key, "before": base_state.get(key), "after": state.get(key) }))
			.collect();
		Ok(json!({ "files": out_files, "state": out_state }))
	})
}

fn restore(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let holder = holder(text(args, "url"))?;
	let wanted: Vec<&str> = args["include"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
	let include = match (wanted.contains(&"code"), wanted.contains(&"state")) {
		(true, true) => Include::Both,
		(true, false) => Include::Code,
		(false, true) => Include::State,
		(false, false) => return Err(ApiError::bad_args("include says what to bring back: \"code\", \"state\" or both")),
	};
	let (_, version) = core.cards.change(core, &holder, caller, |history| {
		let (files, keys) = history.restore(text(args, "version"), include, &meta(caller, "")).map_err(|e| ApiError::bad_args(e.to_string()))?;
		Ok(Changed { files, keys })
	})?;
	Ok(json!({ "version": version }))
}

fn label(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let holder = holder(text(args, "url"))?;
	core.cards.with(core, &holder, |open| {
		open.history.label(text(args, "version"), text(args, "label"), now()).map_err(|e| ApiError::bad_args(e.to_string()))?;
		persist(core, &holder, open)
	})?;
	Ok(Value::Null)
}

fn duplicate(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let name = card_name(text(args, "url"))?;
	if !core.cards.exists(core, &name) {
		return Err(ApiError::not_found(card_url(&name)));
	}
	let mut manifest = manifest(core, &name);
	let title = maybe(args, "title").map(str::to_string).unwrap_or_else(|| format!("{} copy", manifest.get("title").and_then(Value::as_str).unwrap_or(&name)));
	let copy = deck::free_name(&core.deck.cards(), &title, "card");
	let (from, into) = (folder(core, &name), folder(core, &copy));
	fs::create_dir_all(&into)?;
	// what the manifest lists in the card's own folder is what is copied (D.3); its state comes too
	for part in listed(&manifest).iter().filter(|p| !p.starts_with('#') && !p.contains("://")).map(String::as_str).chain(["state.json"]) {
		let source = core.deck.within(&format!("cards/{name}/{part}")).unwrap_or_else(|_| from.join("index.html"));
		if source.is_file() {
			let target = into.join(part);
			if let Some(parent) = target.parent() {
				fs::create_dir_all(parent)?;
			}
			fs::copy(&source, &target)?;
		}
	}
	manifest["title"] = json!(title);
	fs::write(into.join("card.json"), pretty(&manifest))?;
	// a history of its own, noting where it came from
	let holder = Url::Card { name: copy.clone(), part: None };
	let files = parts_on_disk(core, &copy);
	let state =
		fs::read(into.join("state.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
	let first = Meta { details: Some(json!({ "from": card_url(&name) })), ..meta(caller, &format!("Copied from {name}")) };
	let mut open = Open {
		history: CardHistory::create(&files, &state, &first).map_err(failed)?,
		on_disk: files.iter().map(|(path, text)| (path.clone(), deck::hash(text.as_bytes()))).collect(),
	};
	persist(core, &holder, &mut open)?;
	core.cards.open.lock().insert(holder.to_string(), open);
	core.emit("deck.changed", json!({ "what": "cards" }), None);
	Ok(card_json(core, &copy))
}

fn remove(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let name = card_name(text(args, "url"))?;
	if !core.cards.exists(core, &name) {
		return Err(ApiError::not_found(card_url(&name)));
	}
	let title = manifest(core, &name).get("title").and_then(Value::as_str).unwrap_or(&name).to_string();
	core.cards.forget(&Url::Card { name: name.clone(), part: None });
	core.deck.trash(&folder(core, &name))?;
	core.sync.gone(&crate::sync::histories::card(&name));
	core.emit("deck.changed", json!({ "what": "cards" }), None);
	crate::canvas::links::target_gone(core, &card_url(&name), &title);
	Ok(Value::Null)
}

/// The page says whether a card started with its newest code (D.9): kept beside that version, so
/// the history can mark a revision failed.
fn started(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let holder = holder(text(args, "url"))?;
	let ok = args["ok"].as_bool().unwrap_or(true);
	core.cards.with(core, &holder, |open| {
		let version = maybe(args, "version").map(str::to_string).unwrap_or_else(|| open.history.code_version());
		let already = open
			.history
			.revisions(usize::MAX, None)
			.iter()
			.find(|r| r.version == version)
			.and_then(|r| r.details.as_ref()?.get("started")?.as_str().map(str::to_string));
		let now_says = if ok { "ok" } else { "failed" };
		if already.as_deref() != Some(now_says) {
			open.history.note(&version, "started", json!(now_says), now()).map_err(|e| ApiError::bad_args(e.to_string()))?;
			if let Some(error) = maybe(args, "error") {
				open.history.note(&version, "error", json!(error), now()).map_err(failed)?;
			}
			persist(core, &holder, open)?;
		}
		Ok(Value::Null)
	})
}

#[path = "cards_sync.rs"]
mod on_line;

#[cfg(test)]
#[path = "cards_tests.rs"]
mod tests;
