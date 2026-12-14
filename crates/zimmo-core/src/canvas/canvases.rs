//! Canvases: each one's history (spec B.4), its `canvas.pen` written out from it, the calls that
//! read and change it, and the pages that follow it by Loro updates (A.4).
//!
//! A canvas lives in `canvases/<name>/`: `canvas.loro` is the history and the truth, `canvas.pen`
//! is written out from it a second after changes settle. Everything that changes a canvas ends in
//! one place, `Canvases::change`: an API call from an agent, an update from a page's engine, a file
//! edited by hand (B.5). From there the pages watching are sent what they are missing, the link
//! index and the outline are told, and the event goes out.
//!
//! Home is a canvas too (B.3), named "home": its pen document is `home.pen` at the deck's root.
//!
//! One owner (principle 9): every step that reads or writes a canvas or its file runs whole while
//! holding `open`, so a page's edit, a file changed on disk and a save are handled one at a time and
//! nothing lands between reading a file and acting on it. A file changed outside is merged from the
//! base, the version the core last wrote or took in, so what changed since stays; and a save takes a
//! changed file in before it writes, so an outside edit is never written over (B.5).

use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, count, maybe, text};
use crate::deck::{self, pretty};
use crate::sockets::{Outgoing, UPDATE, frame};
use crate::{Core, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use zimmo_history::{CanvasHistory, Edit, Meta, pen};

/// The canvas that is Home.
pub const HOME: &str = "home";

/// Home's first layout (B.3 gives the shape and no sizes): a tile, the space between tiles, how
/// many stand in a row, the room round them in their group, and the space between groups.
const TILE: (f64, f64) = (300.0, 190.0);
const TILE_GAP: f64 = 40.0;
const TILES_ACROSS: usize = 4;
const TILE_PAD: f64 = 40.0;
const TILE_TOP: f64 = 60.0;
const GROUP_GAP: f64 = 80.0;

/// The size of a group that holds a number of tiles, with room for one more: the place a new
/// canvas is made from, and empty space to press.
fn group_size(tiles: usize) -> (f64, f64) {
	let places = tiles + 1;
	let across = places.min(TILES_ACROSS) as f64;
	let down = places.div_ceil(TILES_ACROSS) as f64;
	(TILE_PAD * 2.0 + across * TILE.0 + (across - 1.0) * TILE_GAP, TILE_TOP + down * TILE.1 + (down - 1.0) * TILE_GAP + TILE_PAD)
}

/// How long after its last change a canvas's file is written out.
const SETTLE: u64 = 1000;

/// A canvas the core has in memory.
struct Open {
	history: CanvasHistory,
	/// When it last changed, if its files are behind; None when they are current.
	unwritten: Option<u64>,
	/// The base (B.5): the hash of `canvas.pen` as the core last wrote or took it in, to tell an
	/// outside edit from its own write, and the canvas that file holds, which an outside edit's own
	/// edits are worked out from.
	on_disk: String,
	base: Value,
	/// The pages following it.
	watchers: HashSet<u64>,
}

#[derive(Default)]
pub struct Canvases {
	open: Mutex<HashMap<String, Open>>,
}

/// Where a canvas's two files are.
fn files(core: &Core, name: &str) -> (PathBuf, PathBuf) {
	if name == HOME {
		return (core.deck.root.join("home.pen"), core.deck.own().join("home.loro"));
	}
	let folder = core.deck.canvases().join(name);
	(folder.join("canvas.pen"), folder.join("canvas.loro"))
}

fn meta(caller: &Caller, summary: &str) -> Meta {
	Meta { caller: caller.to_json(), turn: caller.turn.clone(), time: now(), kind: "canvas".into(), summary: summary.to_string(), details: None }
}

fn refused(e: zimmo_history::HistoryError) -> ApiError {
	ApiError::failed(e.to_string())
}

impl Canvases {
	// ---- the canvases there are

	pub fn exists(&self, core: &Core, name: &str) -> bool {
		name == HOME || (deck::is_name(name) && core.deck.canvases().join(name).is_dir())
	}

	/// The names of every canvas, by their folders.
	pub fn names(&self, core: &Core) -> Vec<String> {
		let mut names: Vec<String> = fs::read_dir(core.deck.canvases())
			.into_iter()
			.flatten()
			.flatten()
			.filter(|e| e.path().is_dir())
			.filter_map(|e| e.file_name().to_str().map(str::to_string))
			.filter(|n| deck::is_name(n))
			.collect();
		names.sort();
		names
	}

	/// Reads a canvas into memory: from its history, or from its pen file when it has none yet (a
	/// canvas made by hand, or brought from elsewhere). A pen file that changed while the core was
	/// not running is taken in (B.5).
	fn load(core: &Core, name: &str) -> ApiResult<Open> {
		let (pen_file, history_file) = files(core, name);
		let found = fs::read(&pen_file).ok();
		let found_pen: Option<Value> = found.as_ref().and_then(|bytes| serde_json::from_slice(bytes).ok());
		// a file that cannot be read as a canvas is no base: it is left alone until it can (B.5)
		let on_disk = found.as_deref().filter(|_| found_pen.is_some()).map(deck::hash).unwrap_or_default();
		let by_file = Caller::file(core.deck.relative(&pen_file).unwrap_or_default());
		if let Ok(bytes) = fs::read(&history_file) {
			let mut history = CanvasHistory::load(&bytes).map_err(refused)?;
			let mut unwritten = None;
			// the history and the file are written together, so the history as it stands is the
			// version the file was made from: a file that differs was changed while the core was away
			if let Some(found) = &found_pen
				&& !history.take_in(found, &meta(&by_file, "")).map_err(refused)?.is_empty()
			{
				unwritten = Some(now());
			}
			let base = history.pen().clone();
			let mut open = Open { history, unwritten, on_disk, base, watchers: HashSet::new() };
			arrows_in(&mut open, name)?;
			return Ok(open);
		}
		let first = match (found_pen, name) {
			(Some(document), _) => document,
			(None, HOME) => json!({ "version": "2.26", "name": "Home", "children": [
				{ "type": "frame", "id": "new", "name": "New", "layout": "none", "x": 0, "y": 0, "width": 380, "height": 290, "children": [] },
				{ "type": "frame", "id": "shelf", "name": "Shelf", "layout": "none", "x": 460, "y": 0, "width": 380, "height": 290, "children": [] }
			] }),
			(None, _) => return Err(ApiError::not_found(format!("the canvas {name}"))),
		};
		let history = CanvasHistory::create(&first, &meta(&by_file, "")).map_err(refused)?;
		let base = history.pen().clone();
		let mut open = Open { history, unwritten: Some(0), on_disk, base, watchers: HashSet::new() };
		arrows_in(&mut open, name)?;
		Ok(open)
	}

	/// Runs something on a canvas, reading it into memory first when it is not there.
	fn with<T>(&self, core: &Core, name: &str, run: impl FnOnce(&mut Open) -> ApiResult<T>) -> ApiResult<T> {
		if !self.exists(core, name) {
			return Err(ApiError::not_found(format!("the canvas {name}")));
		}
		let mut open = self.open.lock();
		if !open.contains_key(name) {
			open.insert(name.to_string(), Self::load(core, name)?);
		}
		run(open.get_mut(name).ok_or_else(|| ApiError::failed("the canvas went away"))?)
	}

	/// A canvas as pen JSON.
	pub fn pen(&self, core: &Core, name: &str) -> ApiResult<Value> {
		self.with(core, name, |open| Ok(open.history.pen().clone()))
	}

	// ---- changing one

	/// Changes a canvas: `make` is shown the canvas and answers the edits, which become one change by
	/// `caller`. The pages watching are sent it, and the rest of the core is told.
	pub fn change(&self, core: &Core, name: &str, caller: &Caller, summary: &str, make: impl FnOnce(&Value) -> ApiResult<Vec<Edit>>) -> ApiResult<Vec<Edit>> {
		let (edits, version, summary, pen) = self.with(core, name, |open| {
			// an arrow moved by the change, or written with its ends alone, is baked with it (B.8)
			let edits = super::arrows::with_baked(open.history.pen(), make(open.history.pen())?);
			if edits.is_empty() {
				return Ok((edits, String::new(), String::new(), Value::Null));
			}
			let had = open.history.have();
			open.history.edit(&edits, &meta(caller, summary)).map_err(|e| ApiError::bad_args(e.to_string()))?;
			let update = open.history.updates_since(Some(&had)).map_err(refused)?;
			for page in &open.watchers {
				core.sockets.send(*page, Outgoing::Binary(frame(UPDATE, name, &update)));
			}
			open.unwritten = Some(now());
			let newest = open.history.revisions(1).pop();
			Ok((
				edits,
				newest.as_ref().map(|r| r.version.clone()).unwrap_or_default(),
				newest.map(|r| r.summary).unwrap_or_default(),
				open.history.pen().clone(),
			))
		})?;
		if !edits.is_empty() {
			changed(core, name, caller, &version, &summary, &edits, &pen);
		}
		Ok(edits)
	}

	/// Takes a page's update (its engine's own changes, A.4), passes it on to the other pages
	/// watching, and tells the rest of the core. With no page it is another machine's, from the
	/// line (B.7), and every page watching is sent it.
	pub fn import(&self, core: &Core, name: &str, update: &[u8], page: Option<u64>) -> ApiResult<()> {
		let (edits, version, summary, by, pen) = self.with(core, name, |open| {
			let edits = open.history.import(update).map_err(|e| ApiError::bad_args(e.to_string()))?;
			for other in open.watchers.iter().filter(|w| Some(**w) != page) {
				core.sockets.send(*other, Outgoing::Binary(frame(UPDATE, name, update)));
			}
			if !edits.is_empty() {
				open.unwritten = Some(now());
			}
			let newest = open.history.revisions(1).pop();
			let (version, summary, by) = newest.map(|r| (r.version, r.summary, r.caller)).unwrap_or_default();
			Ok((edits, version, summary, by, open.history.pen().clone()))
		})?;
		if !edits.is_empty() {
			// who made it travels in the change itself (B.4): the page said so when it committed
			let mut caller: Caller = serde_json::from_value(by).unwrap_or_else(|_| core.person());
			caller.page = page;
			changed(core, name, &caller, &version, &summary, &edits, &pen);
		}
		Ok(())
	}

	/// A page starts following a canvas. `has` is what the page holds already (its version vector,
	/// empty for nothing); the answer is everything it is missing, as one update.
	pub fn watch(&self, core: &Core, name: &str, page: u64, has: Option<&[u8]>) -> ApiResult<Vec<u8>> {
		self.with(core, name, |open| {
			open.watchers.insert(page);
			open.history.updates_since(has).map_err(refused)
		})
	}

	/// A page stops following one canvas, or (None) every canvas: it went away.
	pub fn unwatch(&self, page: u64, name: Option<&str>) {
		let mut open = self.open.lock();
		for (canvas, state) in open.iter_mut() {
			if name.is_none_or(|n| n == canvas) {
				state.watchers.remove(&page);
			}
		}
	}

	// ---- its files

	/// Writes out every canvas whose changes have settled: `canvas.pen` whole, and what is new of
	/// its history. Called a few times a second; `all` writes even what has not settled, on the way out.
	pub fn write_out(&self, core: &Core, all: bool) {
		let mut told = vec![];
		{
			let mut open = self.open.lock();
			for (name, state) in open.iter_mut() {
				let Some(since) = state.unwritten else { continue };
				if !all && now().saturating_sub(since) < SETTLE {
					continue;
				}
				let (pen_file, history_file) = files(core, name);
				if let Some(folder) = pen_file.parent() {
					let _ = fs::create_dir_all(folder);
				}
				// never over a file the core has not read: one changed outside is taken in first, and one
				// that is not a canvas yet is left as it is, with only the history written (B.5)
				let mut pen_too = true;
				if let Ok(bytes) = fs::read(&pen_file)
					&& deck::hash(&bytes) != state.on_disk
				{
					let by = crate::watch::who(core, &core.deck.relative(&pen_file).unwrap_or_default());
					match take_in_file(core, name, state, &bytes, &by) {
						Ok(step) => told.extend(step.map(|step| (name.clone(), step))),
						Err(_) => pen_too = false,
					}
				}
				let text = pretty(&state.history.file());
				let whole = !history_file.exists();
				let wrote = if pen_too { fs::write(&pen_file, &text) } else { Ok(()) }.and_then(|_| {
					if whole {
						fs::write(&history_file, state.history.snapshot())
					} else {
						match state.history.save() {
							Some(more) => append(&history_file, &more),
							None => Ok(()),
						}
					}
				});
				match wrote {
					Ok(()) if pen_too => {
						state.on_disk = deck::hash(text.as_bytes());
						state.base = state.history.pen().clone();
						state.unwritten = None;
					}
					// the file is tried again at the next save, until it reads as a canvas
					Ok(()) => {}
					Err(e) => eprintln!("zimmod: {name} could not be written: {e}"),
				}
			}
		}
		for (name, step) in told {
			step.tell(core, &name);
		}
	}

	/// A canvas's pen file changed on disk. When the core did not write it, it was edited by hand or
	/// by an agent's own tools: its edits since the base are taken in, on top of what changed since
	/// (B.5). Read and taken in as one step, so no save lands in between.
	pub fn file_changed(&self, core: &Core, name: &str, by: &Caller) -> ApiResult<()> {
		let (pen_file, _) = files(core, name);
		let step = self.with(core, name, |open| {
			let Ok(bytes) = fs::read(&pen_file) else { return Ok(None) };
			take_in_file(core, name, open, &bytes, by)
		})?;
		if let Some(step) = step {
			step.tell(core, name);
		}
		Ok(())
	}

	/// A call writes a canvas's pen file for `by` (file.write): written and taken in as one step,
	/// so the change is theirs and no save can write over it first.
	pub fn write_file(&self, core: &Core, name: &str, content: &str, by: &Caller) -> ApiResult<()> {
		let (pen_file, _) = files(core, name);
		if !pen_file.exists() {
			// a canvas that has no file yet is made from it
			fs::write(&pen_file, content)?;
			return self.file_changed(core, name, by);
		}
		let step = self.with(core, name, |open| {
			fs::write(&pen_file, content)?;
			take_in_file(core, name, open, content.as_bytes(), by)
		})?;
		if let Some(step) = step {
			step.tell(core, name);
		}
		Ok(())
	}

	// ---- its history

	pub fn revisions(&self, core: &Core, name: &str, limit: usize) -> ApiResult<Vec<zimmo_history::Revision>> {
		self.with(core, name, |open| Ok(open.history.revisions(limit)))
	}

	pub fn state_at(&self, core: &Core, name: &str, version: &str) -> ApiResult<Value> {
		self.with(core, name, |open| open.history.state_at(version).map_err(|e| ApiError::bad_args(e.to_string())))
	}

	/// Takes back what one agent did to a canvas in one turn. Answers what it kept instead.
	pub fn undo_turn(&self, core: &Core, name: &str, agent: &str, turn: &str, caller: &Caller) -> ApiResult<(bool, Vec<String>)> {
		let mut clashes = vec![];
		let (edits, version, summary, pen) = self.with(core, name, |open| {
			let had = open.history.have();
			let (edits, kept) = open.history.undo_turn(agent, turn, &meta(caller, "Turn undone")).map_err(refused)?;
			clashes = kept;
			if edits.is_empty() {
				return Ok((edits, String::new(), String::new(), Value::Null));
			}
			let update = open.history.updates_since(Some(&had)).map_err(refused)?;
			for page in &open.watchers {
				core.sockets.send(*page, Outgoing::Binary(frame(UPDATE, name, &update)));
			}
			open.unwritten = Some(now());
			Ok((edits, open.history.version(), "Turn undone".to_string(), open.history.pen().clone()))
		})?;
		if !edits.is_empty() {
			changed(core, name, caller, &version, &summary, &edits, &pen);
		}
		Ok((!edits.is_empty(), clashes))
	}

	/// The canvases a turn of an agent changed.
	pub fn touched_by(&self, core: &Core, agent: &str, turn: &str) -> Vec<String> {
		let mut names = self.names(core);
		names.push(HOME.to_string());
		names.into_iter().filter(|name| self.revisions(core, name, usize::MAX).is_ok_and(|all| all.iter().any(|r| r.is_turn(agent, turn)))).collect()
	}
}

fn append(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
	use std::io::Write;
	fs::OpenOptions::new().append(true).open(path)?.write_all(bytes)
}

/// What the rest of the core is told after a canvas changed.
fn changed(core: &Core, name: &str, caller: &Caller, version: &str, summary: &str, edits: &[Edit], pen: &Value) {
	core.sync.touched(&crate::sync::histories::canvas(name));
	crate::canvas::links::reindex_newest(core, name, pen);
	crate::canvas::outlines::canvas_changed(core, name);
	core.emit(
		"canvas.changed",
		// the page a change came from goes along, so that page can tell its own changes from another screen's
		json!({ "canvas": name, "version": version, "caller": caller.to_json(), "summary": summary, "page": caller.page }),
		Some(&format!("#canvas/{name}")),
	);
	// links to an item that is gone now draw as broken
	for edit in edits {
		if let Edit::Remove { id } = edit {
			crate::canvas::links::target_gone(core, &format!("#item/{name}/{id}"), id);
		}
	}
	// an agent at work on a canvas shows where (E.5)
	if let (Who::Agent, Some(agent)) = (caller.kind, &caller.id) {
		let mut items: Vec<&str> = edits
			.iter()
			.filter_map(|edit| match edit {
				Edit::Insert { id, .. } | Edit::Set { id, .. } | Edit::Place { id, .. } => Some(id.as_str()),
				_ => None,
			})
			.collect();
		items.dedup();
		crate::agents::presence::touched(core, agent, name, &items, pen);
	}
}

/// A file taken in, for the rest of the core to be told once the canvas is let go.
struct TakenIn {
	caller: Caller,
	version: String,
	summary: String,
	edits: Vec<Edit>,
	pen: Value,
}

impl TakenIn {
	fn tell(self, core: &Core, name: &str) {
		changed(core, name, &self.caller, &self.version, &self.summary, &self.edits, &self.pen);
	}
}

/// Takes in the bytes of a canvas's pen file, inside a step that holds the canvas (B.5): nothing
/// when they are the base, else their edits from the base made on top of everything since, the
/// pages watching sent the change, and the file the new base. An invalid file is refused and
/// stays no base, so no save writes over it.
fn take_in_file(core: &Core, name: &str, open: &mut Open, bytes: &[u8], by: &Caller) -> ApiResult<Option<TakenIn>> {
	let hash = deck::hash(bytes);
	if hash == open.on_disk {
		return Ok(None);
	}
	let found: Value =
		serde_json::from_slice(bytes).map_err(|e| ApiError::bad_args(format!("{name}'s canvas.pen is not valid JSON, so it was not taken in: {e}")))?;
	check_document(&found)?;
	let had = open.history.have();
	let mut edits = open.history.take_in_from(&open.base, &found, &meta(by, "")).map_err(refused)?;
	let mut base = found;
	pen::ensure_ids(&mut base);
	pen::normalize(&mut base);
	open.on_disk = hash;
	open.base = base;
	// written out again: the canvas holds what changed since the base too, and ids the file may lack
	open.unwritten = Some(now());
	if edits.is_empty() {
		return Ok(None);
	}
	// an arrow the file moved an end of is baked again, as a change made by the core
	let baked = super::arrows::bake(open.history.pen());
	if !baked.is_empty() {
		open.history.edit(&baked, &meta(&Caller::core(), "")).map_err(refused)?;
		edits.extend(baked);
	}
	let update = open.history.updates_since(Some(&had)).map_err(refused)?;
	for page in &open.watchers {
		core.sockets.send(*page, Outgoing::Binary(frame(UPDATE, name, &update)));
	}
	let newest = open.history.revisions(1).pop();
	Ok(Some(TakenIn {
		caller: by.clone(),
		version: newest.as_ref().map(|r| r.version.clone()).unwrap_or_default(),
		summary: newest.map(|r| r.summary).unwrap_or_default(),
		edits,
		pen: open.history.pen().clone(),
	}))
}

// ---- checking what goes in (B.1)

const PEN_TYPES: &[&str] = &[
	"frame",
	"group",
	"rectangle",
	"ellipse",
	"polygon",
	"path",
	"line",
	"text",
	"note",
	"prompt",
	"context",
	"icon",
	"icon_font",
	"script",
	"browser",
	"ref",
	"card",
	"link",
	"connection",
	"image",
];

/// A canvas read into memory: the links an old file drew as arrows become arrow items, in one
/// change named "arrows become items", and every arrow says the line it is drawn with (B.8).
fn arrows_in(open: &mut Open, name: &str) -> ApiResult<()> {
	let pen = open.history.pen().clone();
	let upgrade = super::arrows::upgrade(&pen, name);
	let summary = if upgrade.is_empty() { "" } else { super::arrows::UPGRADE };
	let edits = if upgrade.is_empty() { super::arrows::bake(&pen) } else { super::arrows::with_baked(&pen, upgrade) };
	if edits.is_empty() {
		return Ok(());
	}
	open.history.edit(&edits, &meta(&Caller::core(), summary)).map_err(refused)?;
	open.unwritten = Some(now());
	Ok(())
}

/// An item must say what it is, in pen's own words or one of the two additions; its place and size
/// are numbers; a card says which card and a link says where.
fn check_item(item: &Value) -> ApiResult<()> {
	let fields = item.as_object().ok_or_else(|| ApiError::bad_args("an item is an object"))?;
	let kind = fields.get("type").and_then(Value::as_str).ok_or_else(|| ApiError::bad_args("an item needs a type"))?;
	if !PEN_TYPES.contains(&kind) {
		return Err(ApiError::bad_args(format!("{kind} is not a type of item: use one of {}", PEN_TYPES.join(", "))));
	}
	for key in ["x", "y", "rotation", "opacity"] {
		if fields.get(key).is_some_and(|v| !v.is_number() && !v.as_str().is_some_and(|s| s.starts_with('$'))) {
			return Err(ApiError::bad_args(format!("{key} is a number")));
		}
	}
	if fields.get("id").is_some_and(|id| id.as_str().is_none_or(|s| s.is_empty() || s.contains('/'))) {
		return Err(ApiError::bad_args("an id is words without a slash"));
	}
	if kind == "card" && fields.get("url").and_then(Value::as_str).is_none() {
		return Err(ApiError::bad_args("a card item needs a url: \"#card/<name>\""));
	}
	if let Some(links) = fields.get("links") {
		if links.as_array().is_some_and(|list| list.iter().any(|l| l.get("show").and_then(Value::as_str) == Some("arrow"))) {
			return Err(ApiError::bad_args(super::arrows::ARROW_IS_AN_ITEM));
		}
		let fine = links.as_array().is_some_and(|list| {
			list.iter().all(|l| l.get("href").and_then(Value::as_str).is_some() && l.get("show").is_none_or(|s| matches!(s.as_str(), Some("chip" | "none"))))
		});
		if !fine {
			return Err(ApiError::bad_args("links is a list of { href, label?, show?: \"chip\" | \"none\" }"));
		}
	}
	for child in fields.get("children").and_then(Value::as_array).into_iter().flatten() {
		check_item(child)?;
	}
	Ok(())
}

/// The fields an item is easily given under another name, refused with the name pen reads. pen
/// draws what it knows and passes over the rest, so a label written as `text` would be an empty
/// box nobody is told about. Only for what a call puts in: a file edited by hand is taken as it is.
fn check_names(item: &Value) -> ApiResult<()> {
	let Some(fields) = item.as_object() else { return Ok(()) };
	let kind = fields.get("type").and_then(Value::as_str).unwrap_or_default();
	let worded = matches!(kind, "text" | "note" | "prompt" | "context");
	// a link item's words are its label, and a card or an app shows its own page: only words and shapes are checked
	let shape = matches!(kind, "rectangle" | "ellipse" | "polygon" | "path" | "line" | "frame" | "group");
	for wrong in ["text", "label", "title", "value"] {
		if !(worded || shape) || !fields.contains_key(wrong) {
			continue;
		}
		return Err(ApiError::bad_args(if worded {
			format!("a {kind}'s words are its content, not {wrong}: {{ \"type\": \"{kind}\", \"content\": \"…\" }}")
		} else {
			format!(
				"a {kind} draws no words, so {wrong} would show nothing: make it a frame (layout \"vertical\", padding, fill) with a text inside, {{ \"type\": \"text\", \"content\": \"…\" }}"
			)
		}));
	}
	if fields.contains_key("radius") {
		return Err(ApiError::bad_args("rounded corners are cornerRadius, not radius"));
	}
	for child in fields.get("children").and_then(Value::as_array).into_iter().flatten() {
		check_names(child)?;
	}
	Ok(())
}

fn check_document(document: &Value) -> ApiResult<()> {
	let children =
		document.get("children").and_then(Value::as_array).ok_or_else(|| ApiError::bad_args("a canvas is an object with its items under children"))?;
	children.iter().try_for_each(check_item)
}

// ---- items in and out, for the calls

/// Every id a document uses.
fn ids_in(document: &Value, into: &mut HashSet<String>) {
	for child in document.get("children").and_then(Value::as_array).into_iter().flatten() {
		if let Some(id) = child.get("id").and_then(Value::as_str) {
			into.insert(id.to_string());
		}
		ids_in(child, into);
	}
}

/// Gives an item and everything in it ids no item of the canvas has: its own when free, else one
/// made from its name or its type.
fn fresh_ids(item: &mut Value, taken: &mut HashSet<String>) {
	let Some(fields) = item.as_object_mut() else { return };
	let own = fields.get("id").and_then(Value::as_str).map(str::to_string).filter(|id| !taken.contains(id));
	let id = own.unwrap_or_else(|| {
		let named = fields.get("name").and_then(Value::as_str).map(deck::slug).filter(|s| !s.is_empty());
		let base = named.unwrap_or_else(|| fields.get("type").and_then(Value::as_str).unwrap_or("item").to_string());
		let mut id = base.clone();
		let mut n = 2;
		while taken.contains(&id) {
			id = format!("{base}-{n}");
			n += 1;
		}
		id
	});
	taken.insert(id.clone());
	fields.insert("id".to_string(), Value::String(id));
	for child in fields.get_mut("children").and_then(Value::as_array_mut).into_iter().flatten() {
		fresh_ids(child, taken);
	}
}

/// A frame that says nothing of its layout lays its children out in a row (pen's rule), and their
/// x and y count for nothing. One inserted with children that do say where they go means them to
/// stay there, as an agent drawing a diagram does: it is given `layout: "none"`. A frame that names
/// its layout keeps it.
fn keep_places(item: &mut Value) {
	let Some(fields) = item.as_object_mut() else { return };
	let placed = fields
		.get("children")
		.and_then(Value::as_array)
		.is_some_and(|children| children.iter().any(|child| child.get("x").is_some() || child.get("y").is_some()));
	if fields.get("type").and_then(Value::as_str) == Some("frame") && !fields.contains_key("layout") && placed {
		fields.insert("layout".to_string(), Value::String("none".to_string()));
	}
	for child in fields.get_mut("children").and_then(Value::as_array_mut).into_iter().flatten() {
		keep_places(child);
	}
}

/// An item with everything in it, as the edits that put it on a canvas: itself first, then its children.
fn inserts(item: &Value, parent: Option<&str>, index: usize, into: &mut Vec<Edit>) {
	let Some(fields) = item.as_object() else { return };
	let id = fields.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
	let mut own: Map<String, Value> = fields.clone();
	own.shift_remove("children");
	own.shift_remove("id");
	into.push(Edit::Insert { id: id.clone(), parent: parent.map(str::to_string), index, fields: own });
	for (at, child) in fields.get("children").and_then(Value::as_array).into_iter().flatten().enumerate() {
		inserts(child, Some(&id), at, into);
	}
}

/// An item cut off below a number of levels of children.
fn to_depth(item: &Value, depth: usize) -> Value {
	let Some(fields) = item.as_object() else { return item.clone() };
	let mut out = fields.clone();
	if let Some(children) = fields.get("children").and_then(Value::as_array) {
		if depth == 0 {
			out.shift_remove("children");
			out.insert("childCount".to_string(), json!(children.len()));
		} else {
			out.insert("children".to_string(), Value::Array(children.iter().map(|c| to_depth(c, depth - 1)).collect()));
		}
	}
	Value::Object(out)
}

fn count_items(document: &Value) -> usize {
	document.get("children").and_then(Value::as_array).map(|list| list.len() + list.iter().map(count_items).sum::<usize>()).unwrap_or(0)
}

// ---- the calls

pub fn bind(table: &mut Table) {
	table.now("deck.read", |core, _, _| {
		Ok(json!({ "id": core.deck.id, "name": core.deck.name, "folder": core.deck.root.display().to_string(), "version": deck::VERSION }))
	});
	table.now("canvas.list", list);
	table.now("canvas.create", create);
	table.now("canvas.rename", rename);
	table.now("canvas.remove", remove);
	table.now("canvas.untrash", untrash);
	table.now("canvas.read", read);
	table.now("canvas.insert", insert);
	table.now("canvas.update", update);
	table.now("canvas.delete", delete);
	table.now("canvas.move", place);
	table.now("canvas.history", history);
	table.now("canvas.restore", restore);
	table.now("home.read", |core, _, _| core.canvases.pen(core, HOME));
	table.now("home.update", |core, args, caller| {
		let args = json!({ "canvas": HOME, "item": args["item"], "set": args["set"] });
		update(core, &args, caller)?;
		core.emit("deck.changed", json!({ "what": "home" }), None);
		Ok(Value::Null)
	});
}

/// One canvas as `canvas.list` answers it.
fn listed(core: &Arc<Core>, name: &str, home: &Value) -> Value {
	let pen = core.canvases.pen(core, name).unwrap_or(Value::Null);
	let newest = core.canvases.revisions(core, name, 1).ok().and_then(|mut all| all.pop());
	let portal = format!("#canvas/{name}");
	let group = home
		.get("children")
		.and_then(Value::as_array)
		.into_iter()
		.flatten()
		.find(|frame| {
			frame
				.get("children")
				.and_then(Value::as_array)
				.is_some_and(|tiles| tiles.iter().any(|t| t.get("url").and_then(Value::as_str) == Some(portal.as_str())))
		})
		.and_then(|frame| frame.get("name").and_then(Value::as_str))
		.unwrap_or("New");
	json!({
		"name": name,
		"title": pen.get("name").and_then(Value::as_str).unwrap_or(name),
		"group": group,
		"changed": newest.as_ref().map(|r| r.time).unwrap_or(0),
		"changedBy": newest.map(|r| r.caller).unwrap_or(Value::Null),
		"items": count_items(&pen),
	})
}

fn list(core: &Arc<Core>, _: &Value, _: &Caller) -> Answer {
	let home = core.canvases.pen(core, HOME)?;
	Ok(Value::Array(core.canvases.names(core).iter().map(|name| listed(core, name, &home)).collect()))
}

fn create(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let title = text(args, "title").trim();
	if title.is_empty() {
		return Err(ApiError::bad_args("a canvas needs a title"));
	}
	let name = deck::free_name(&core.deck.canvases(), title, "canvas");
	if name == HOME {
		return Err(ApiError::taken("a canvas called home"));
	}
	let folder = core.deck.canvases().join(&name);
	fs::create_dir_all(&folder)?;
	fs::write(folder.join("canvas.pen"), pretty(&json!({ "version": "2.26", "name": title, "children": [] })))?;
	// reading it in makes its history, by whoever made it
	core.canvases.with(core, &name, |open| {
		open.history = CanvasHistory::create(&json!({ "version": "2.26", "name": title, "children": [] }), &meta(caller, "")).map_err(refused)?;
		// the file just written is what this history holds: its base (B.5)
		open.base = open.history.pen().clone();
		open.unwritten = Some(0);
		Ok(())
	})?;
	// its tile is drawn from its outline (C.7), an empty window to start with
	crate::canvas::outlines::canvas_changed(core, &name);
	// its tile on Home (B.3): in the group asked for, else in New, after the tiles already there
	place_tile(core, caller, &name, maybe(args, "group").unwrap_or("New"))?;
	core.emit("deck.changed", json!({ "what": "canvases" }), None);
	Ok(listed(core, &name, &core.canvases.pen(core, HOME)?))
}

/// Puts a canvas's tile on Home (B.3): in the group named, made when there is none, after the
/// tiles already there; the group grows to hold it and the groups to its right make room.
/// The file in a trashed canvas's folder that says where its tile stood on Home.
const TILE_KEPT: &str = "home-tile.json";

/// Brings the canvas trashed last under a name back out of the trash, with its history, and its
/// tile back where it stood on Home (or in New when its group is gone).
fn untrash(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let name = text(args, "canvas");
	if name.is_empty() || name == HOME {
		return Err(ApiError::bad_args("name the canvas to bring back"));
	}
	if core.canvases.exists(core, name) {
		return Err(ApiError::taken(format!("a canvas called {name}: rename or trash it first")));
	}
	let trash = core.deck.own().join("trash");
	let newest = fs::read_dir(&trash)
		.ok()
		.into_iter()
		.flatten()
		.flatten()
		.filter_map(|entry| {
			let file = entry.file_name().to_str()?.to_string();
			let (time, rest) = file.split_once('-')?;
			(rest == name && entry.path().join("canvas.pen").is_file()).then(|| (time.parse::<u64>().unwrap_or(0), entry.path()))
		})
		.max_by_key(|(time, _)| *time)
		.map(|(_, path)| path)
		.ok_or_else(|| ApiError::not_found(format!("the canvas {name} in the trash")))?;
	let folder = core.deck.canvases().join(name);
	fs::rename(&newest, &folder)?;
	let stood: Option<Value> = fs::read(folder.join(TILE_KEPT)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
	let _ = fs::remove_file(folder.join(TILE_KEPT));
	crate::canvas::outlines::canvas_changed(core, name);
	let group_id = stood.as_ref().and_then(|s| s.get("group")).and_then(Value::as_str).map(str::to_string);
	let home = core.canvases.pen(core, HOME)?;
	let group_there = group_id.as_deref().is_some_and(|id| pen::find(&home, id).is_some());
	match (stood, group_there) {
		(Some(stood), true) => {
			let group = group_id.unwrap_or_default();
			core.canvases.change(core, HOME, caller, "", |home| {
				let mut tile = stood["tile"].clone();
				let mut taken = HashSet::new();
				ids_in(home, &mut taken);
				if tile.get("id").and_then(Value::as_str).is_none_or(|id| taken.contains(id)) {
					tile["id"] = json!(format!("p-{name}"));
				}
				let at = pen::find(home, &group).and_then(|g| g.get("children")).and_then(Value::as_array).map(Vec::len).unwrap_or(0);
				let mut edits = vec![];
				inserts(&tile, Some(&group), at, &mut edits);
				Ok(edits)
			})?;
		}
		(stood, _) => place_tile(core, caller, name, stood.as_ref().and_then(|s| s.get("groupName")).and_then(Value::as_str).unwrap_or("New"))?,
	}
	core.emit("deck.changed", json!({ "what": "canvases" }), None);
	Ok(listed(core, name, &core.canvases.pen(core, HOME)?))
}

fn place_tile(core: &Arc<Core>, caller: &Caller, name: &str, group_name: &str) -> ApiResult<()> {
	core.canvases.change(core, HOME, caller, "", |home| {
		let groups = home.get("children").and_then(Value::as_array).cloned().unwrap_or_default();
		let found = groups.iter().find(|g| g.get("name").and_then(Value::as_str) == Some(group_name)).and_then(|g| g.get("id").and_then(Value::as_str)).map(str::to_string);
		let mut edits = vec![];
		let number = |item: &Value, key: &str| item.get(key).and_then(Value::as_f64).unwrap_or(0.0);
		let group = match found {
			Some(id) => id,
			None => {
				// a new group stands after the last one in its row, and starts a new row past 2,600 across
				let mut taken = HashSet::new();
				ids_in(home, &mut taken);
				let lowest = groups.iter().map(|g| number(g, "y")).fold(0.0, f64::max);
				let row_end = groups.iter().filter(|g| number(g, "y") == lowest).map(|g| number(g, "x") + number(g, "width")).fold(0.0, f64::max);
				let row_foot = groups.iter().map(|g| number(g, "y") + number(g, "height")).fold(0.0, f64::max);
				let (x, y) = if groups.is_empty() { (0.0, 0.0) } else if row_end + GROUP_GAP + group_size(0).0 > 2600.0 { (0.0, row_foot + GROUP_GAP) } else { (row_end + GROUP_GAP, lowest) };
				let mut frame = json!({ "type": "frame", "name": group_name, "layout": "none", "x": x, "y": y, "width": group_size(0).0, "height": group_size(0).1, "children": [] });
				fresh_ids(&mut frame, &mut taken);
				inserts(&frame, None, groups.len(), &mut edits);
				frame["id"].as_str().unwrap_or_default().to_string()
			}
		};
		let tiles = pen::find(home, &group).and_then(|g| g.get("children")).and_then(Value::as_array).map(Vec::len).unwrap_or(0);
		let tile = json!({ "type": "card", "id": format!("p-{name}"), "url": format!("#canvas/{name}"), "x": TILE_PAD + (tiles % TILES_ACROSS) as f64 * (TILE.0 + TILE_GAP), "y": TILE_TOP + (tiles / TILES_ACROSS) as f64 * (TILE.1 + TILE_GAP), "width": TILE.0, "height": TILE.1 });
		// the group grows to hold its tiles, and the groups to its right in the same row make room
		if let Some(now) = pen::find(home, &group) {
			let (width, height) = group_size(tiles + 1);
			let grows = (width - number(now, "width")).max(0.0);
			if grows > 0.0 {
				edits.push(Edit::Set { id: group.clone(), key: "width".into(), value: Some(json!(width)) });
				for other in groups.iter().filter(|g| number(g, "y") == number(now, "y") && number(g, "x") > number(now, "x")) {
					edits.push(Edit::Set { id: other["id"].as_str().unwrap_or_default().to_string(), key: "x".into(), value: Some(json!(number(other, "x") + grows)) });
				}
			}
			if height > number(now, "height") {
				edits.push(Edit::Set { id: group.clone(), key: "height".into(), value: Some(json!(height)) });
			}
		}
		inserts(&tile, Some(&group), tiles, &mut edits);
		Ok(edits)
	})?;
	Ok(())
}

fn rename(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let (name, title) = (text(args, "canvas"), text(args, "title").trim());
	if title.is_empty() {
		return Err(ApiError::bad_args("a canvas needs a title"));
	}
	core.canvases.change(core, name, caller, "Renamed", |_| Ok(vec![Edit::SetMeta { key: "name".into(), value: Some(json!(title)) }]))?;
	core.emit("deck.changed", json!({ "what": "canvases" }), None);
	Ok(listed(core, name, &core.canvases.pen(core, HOME)?))
}

fn remove(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let name = text(args, "canvas");
	// canvas.delete takes an item off a canvas; this trashes the whole canvas, so a call naming an item is a slip
	if let Some(item) = maybe(args, "item") {
		return Err(ApiError::bad_args(format!("canvas.remove trashes the whole canvas {name}; to take the item {item} off it, use canvas.delete")));
	}
	if name == HOME || !core.canvases.exists(core, name) {
		return Err(ApiError::not_found(format!("the canvas {name}")));
	}
	core.canvases.write_out(core, true);
	core.canvases.open.lock().remove(name);
	// where its tile stood goes into the trash with it, so canvas.untrash puts it back there
	let portal = format!("#canvas/{name}");
	let home = core.canvases.pen(core, HOME)?;
	let stood = home.get("children").and_then(Value::as_array).into_iter().flatten().find_map(|group| {
		let tile = group.get("children").and_then(Value::as_array)?.iter().find(|tile| tile.get("url").and_then(Value::as_str) == Some(portal.as_str()))?;
		Some(json!({ "group": group.get("id"), "groupName": group.get("name"), "tile": tile }))
	});
	if let Some(stood) = stood {
		fs::write(core.deck.canvases().join(name).join(TILE_KEPT), pretty(&stood))?;
	}
	core.deck.trash(&core.deck.canvases().join(name))?;
	core.sync.gone(&crate::sync::histories::canvas(name));
	// its tile on Home goes with it
	core.canvases.change(core, HOME, caller, "", |home| {
		let mut edits = vec![];
		for group in home.get("children").and_then(Value::as_array).into_iter().flatten() {
			for tile in group.get("children").and_then(Value::as_array).into_iter().flatten() {
				if tile.get("url").and_then(Value::as_str) == Some(portal.as_str()) {
					edits.push(Edit::Remove { id: tile["id"].as_str().unwrap_or_default().to_string() });
				}
			}
		}
		Ok(edits)
	})?;
	let _ = core.db.set_links(name, &[]);
	core.db.forget_outlines(Some(name));
	core.emit("deck.changed", json!({ "what": "canvases" }), None);
	Ok(Value::Null)
}

fn read(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let pen = core.canvases.pen(core, text(args, "canvas"))?;
	let depth = count(args, "depth").unwrap_or(usize::MAX);
	match maybe(args, "item") {
		None => Ok(to_depth(&pen, depth)),
		Some(id) => pen::find(&pen, id).map(|item| to_depth(item, depth)).ok_or_else(|| ApiError::not_found(format!("the item {id}"))),
	}
}

fn insert(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let name = text(args, "canvas");
	let mut item = args["item"].clone();
	check_item(&item)?;
	check_names(&item)?;
	pen::normalize(&mut item);
	keep_places(&mut item);
	let parent = maybe(args, "parent");
	core.canvases.change(core, name, caller, "", |pen| {
		if let Some(parent) = parent {
			pen::find(pen, parent).ok_or_else(|| ApiError::not_found(format!("the item {parent} to put it in")))?;
		}
		let mut taken = HashSet::new();
		ids_in(pen, &mut taken);
		fresh_ids(&mut item, &mut taken);
		let siblings = match parent {
			None => pen.get("children"),
			Some(parent) => pen::find(pen, parent).and_then(|p| p.get("children")),
		}
		.and_then(Value::as_array)
		.map(Vec::len)
		.unwrap_or(0);
		let mut edits = vec![];
		inserts(&item, parent, count(args, "index").unwrap_or(siblings).min(siblings), &mut edits);
		Ok(edits)
	})?;
	let id = item["id"].as_str().unwrap_or_default();
	core.canvases.pen(core, name).map(|pen| pen::find(&pen, id).cloned().unwrap_or(Value::Null))
}

fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let (name, id) = (text(args, "canvas"), text(args, "item"));
	let set = args["set"].as_object().cloned().unwrap_or_default();
	if set.contains_key("id") || set.contains_key("children") {
		return Err(ApiError::bad_args("id and children are not fields that can be set: use canvas.insert, canvas.move and canvas.delete"));
	}
	core.canvases.change(core, name, caller, "", |pen| {
		let now = pen::find(pen, id).ok_or_else(|| ApiError::not_found(format!("the item {id}")))?;
		let mut after = now.clone();
		for (key, value) in &set {
			match value {
				Value::Null => after.as_object_mut().map(|f| f.shift_remove(key)),
				value => after.as_object_mut().map(|f| f.insert(key.clone(), value.clone())),
			};
		}
		check_item(&after)?;
		check_names(&Value::Object(set.clone().into_iter().chain([("type".to_string(), now["type"].clone())]).collect()))?;
		Ok(set
			.iter()
			.filter(|(key, value)| now.get(key.as_str()).unwrap_or(&Value::Null) != *value)
			.map(|(key, value)| Edit::Set { id: id.to_string(), key: key.clone(), value: if value.is_null() { None } else { Some(value.clone()) } })
			.collect())
	})?;
	core.canvases.pen(core, name).map(|pen| pen::find(&pen, id).cloned().unwrap_or(Value::Null))
}

fn delete(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let id = text(args, "item").to_string();
	core.canvases.change(core, text(args, "canvas"), caller, "", |pen| {
		pen::find(pen, &id).ok_or_else(|| ApiError::not_found(format!("the item {id}")))?;
		Ok(vec![Edit::Remove { id: id.clone() }])
	})?;
	Ok(Value::Null)
}

fn place(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let id = text(args, "item").to_string();
	let parent = maybe(args, "parent").map(str::to_string);
	core.canvases.change(core, text(args, "canvas"), caller, "", |pen| {
		pen::find(pen, &id).ok_or_else(|| ApiError::not_found(format!("the item {id}")))?;
		let siblings = match &parent {
			None => pen.get("children"),
			Some(parent) => pen::find(pen, parent).ok_or_else(|| ApiError::not_found(format!("the item {parent} to move it into")))?.get("children"),
		}
		.and_then(Value::as_array)
		.map(Vec::len)
		.unwrap_or(0);
		Ok(vec![Edit::Place { id: id.clone(), parent: parent.clone(), index: count(args, "index").unwrap_or(siblings) }])
	})?;
	Ok(Value::Null)
}

/// One revision as the API answers it.
pub fn revision_json(revision: &zimmo_history::Revision) -> Value {
	let mut out = json!({ "version": revision.version, "kind": revision.kind, "caller": revision.caller, "time": revision.time, "summary": revision.summary });
	if let Some(turn) = &revision.turn {
		out["turn"] = json!(turn);
	}
	if let Some(label) = &revision.label {
		out["label"] = json!(label);
	}
	for key in ["files", "keys", "started"] {
		if let Some(value) = revision.details.as_ref().and_then(|d| d.get(key)) {
			out[key] = value.clone();
		}
	}
	out
}

fn history(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let revisions = core.canvases.revisions(core, text(args, "canvas"), count(args, "limit").unwrap_or(50))?;
	Ok(Value::Array(revisions.iter().map(revision_json).collect()))
}

fn restore(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let name = text(args, "canvas");
	let then = core.canvases.state_at(core, name, text(args, "version"))?;
	core.canvases.change(core, name, caller, "Restored", |now| Ok(pen::diff(now, &then)))?;
	Ok(Value::Null)
}

#[path = "canvases_sync.rs"]
mod on_line;

#[cfg(test)]
#[path = "canvases_tests.rs"]
mod tests;
