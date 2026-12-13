//! A history for each file opened in an app (spec D.11, D.13), wherever the file is: in the deck's
//! assets or anywhere on this device. The file stays the truth; what an app puts on it lives here,
//! beside it, under the caller, and the file is written from it.
//!
//! ```text
//! .zc/documents/<id>/doc.json        { url, path, opened, hash, written }   id: a hash of the path
//! .zc/documents/<id>/doc.loro        the file's history (zimmo_history::FileHistory)
//! .zc/documents/<id>/base.pdf        the PDF as it came, kept once
//! .zc/documents/<id>/versions/<n>.pdf  the file as it was before its pages were rewritten
//! .zc/pdfkeys.json                   { <id>: password } for a locked PDF opened here
//! ```
//!
//! A change is written to the file within 300 ms (`write_soon`): many changes in a row are one
//! write.
//!
//! A markdown document (D.11, the end of this file) has its text in a Loro history the core and its
//! pages share (`text.loro`, zimmo_history::TextHistory): each page sends what it types as Loro
//! updates with document.sync and gets back what it is missing, so two windows typing at once
//! merge, and the core writes the file from the merged text. A write the core did not make is
//! noticed by the watcher, said to be the agent's whose runtime wrote it (B.5) or else from outside,
//! and taken into the history as one change marked with its writer, which the pages show as edits
//! to review. The versions are kept beside the PDFs' in the same folder, as text:
//! `versions/<n>.md` with `versions/texts.json` saying when, by whom and why.

use crate::api::{ApiError, ApiResult, Caller};
use crate::{Core, deck, files, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use zimmo_history::{FileHistory, Meta};

/// How soon after a change the file is written.
const WRITE_AFTER: Duration = Duration::from_millis(300);

/// One file's history in memory, and where its file is.
pub struct OpenFile {
	pub id: String,
	/// The URL it was opened by: "#asset/launch/contract.pdf" or "file:///Users/me/a.pdf".
	pub url: String,
	pub path: PathBuf,
	pub history: FileHistory,
	/// Bumped by every change; a write waits for the newest.
	pub generation: u64,
	/// The hash of the bytes last written here, so the next open knows the file is ours.
	pub written: Option<String>,
	/// The file's size and time when it was last taken in, so an unchanged file is not read again.
	pub seen: Option<(u64, Option<std::time::SystemTime>)>,
}

#[derive(Default)]
pub struct Documents {
	open: Mutex<HashMap<String, OpenFile>>,
	keys: Mutex<Option<Map<String, Value>>>,
	/// The files being watched for writes from other programs, by path, with the URL each was opened by.
	watched: Mutex<HashMap<PathBuf, String>>,
	watcher: Mutex<Option<notify::RecommendedWatcher>>,
	/// What pdf.open says of each file's PDF as it came (its pages, whether locked or signed), by id,
	/// with the size and time of base.pdf it was worked out from: a large PDF is taken apart once.
	pub facts: Mutex<HashMap<String, ((u64, Option<std::time::SystemTime>), Value)>>,
	/// Each markdown document's text as the core knows it, by id (D.11).
	texts: Mutex<HashMap<String, Text>>,
	/// Edits settled in each document, by agent, not yet told: (url, agent) → (accepted, rejected, generation).
	settled: Mutex<HashMap<(String, String), (u32, u32, u64)>>,
}

/// A markdown document as the core knows it.
#[derive(Default)]
struct Text {
	/// Its text in the history the pages share, read in at its first use (D.11).
	history: Option<zimmo_history::TextHistory>,
	/// The hash of what this core last wrote to the file, so the watcher knows its own write.
	written: Option<String>,
	/// Who made the file as it now is: its hash, and the caller.
	by: Option<(String, Value)>,
	/// Bumped by every write; a version is kept when it has stood still for a second.
	generation: u64,
	/// The history's version when each page first synced, by its connection: a write from outside
	/// that came after keeps its writer for that page.
	joined: HashMap<u64, Vec<u8>>,
}

/// How long after another program's last write a file is read again.
const SETTLES_IN: Duration = Duration::from_millis(150);

/// A file's id: a hash of where it is.
pub fn id_of(path: &std::path::Path) -> String {
	deck::hash(path.to_string_lossy().as_bytes()).chars().take(16).collect()
}

pub fn folder(core: &Core, id: &str) -> PathBuf {
	core.deck.own().join("documents").join(id)
}

/// A file's URL as it is kept: a deck path in assets/ is said as its #asset/ URL.
pub fn canonical(written: &str) -> String {
	if written.starts_with("file://") || written.starts_with('#') {
		return written.to_string();
	}
	match written.strip_prefix("assets/") {
		Some(inside) => format!("#asset/{inside}"),
		None => written.to_string(),
	}
}

impl Documents {
	/// Runs something on a file's history, reading it in first (or making it, for a file never opened).
	pub fn with<T>(&self, core: &Core, written: &str, run: impl FnOnce(&mut OpenFile) -> ApiResult<T>) -> ApiResult<T> {
		let url = canonical(written);
		let (path, _) = files::located(core, &url)?;
		let id = id_of(&path);
		let mut open = self.open.lock();
		if !open.contains_key(&id) {
			let dir = folder(core, &id);
			let history = match fs::read(dir.join("doc.loro")) {
				Ok(bytes) => FileHistory::load(&bytes).map_err(|e| ApiError::failed(e.0))?,
				Err(_) => FileHistory::create(),
			};
			let written = fs::read(dir.join("doc.json"))
				.ok()
				.and_then(|b| serde_json::from_slice::<Value>(&b).ok())
				.and_then(|v| v["written"].as_str().map(str::to_string));
			open.insert(id.clone(), OpenFile { id: id.clone(), url: url.clone(), path, history, generation: 0, written, seen: None });
		}
		let file = open.get_mut(&id).ok_or_else(|| ApiError::failed("the file went away"))?;
		run(file)
	}

	/// Changes a file's history as one change by `caller`, saves it, and answers the version and
	/// the state after. Nothing is written when nothing changed.
	pub fn change(
		&self,
		core: &Core,
		written: &str,
		caller: &Caller,
		summary: &str,
		kind: &str,
		run: impl FnOnce(&mut FileHistory, &Meta) -> ApiResult<bool>,
	) -> ApiResult<(bool, String, Map<String, Value>)> {
		self.with(core, written, |file| {
			let meta =
				Meta { caller: caller.to_json(), turn: caller.turn.clone(), time: now(), kind: kind.to_string(), summary: summary.to_string(), details: None };
			let changed = run(&mut file.history, &meta)?;
			if changed {
				file.generation += 1;
				save(core, file)?;
			}
			Ok((changed, file.history.version(), file.history.state()))
		})
	}

	/// Watches a file that is open for writes from other programs (D.10): `noticed` is told its URL
	/// once the writing has settled. A file is watched from its first open until the core stops.
	pub fn watch(&self, core: &Arc<Core>, url: &str, path: &std::path::Path, noticed: fn(&Arc<Core>, &str)) {
		use notify::Watcher;
		if self.watched.lock().contains_key(path) || tokio::runtime::Handle::try_current().is_err() {
			return;
		}
		let mut watcher = self.watcher.lock();
		if watcher.is_none() {
			let (sender, mut writes) = tokio::sync::mpsc::unbounded_channel::<PathBuf>();
			let made = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
				if let Ok(event) = event
					&& matches!(event.kind, notify::EventKind::Create(_) | notify::EventKind::Modify(_))
				{
					for path in event.paths {
						let _ = sender.send(path);
					}
				}
			});
			let Ok(made) = made else { return };
			*watcher = Some(made);
			let core = core.clone();
			tokio::spawn(async move {
				let mut waiting: HashMap<PathBuf, tokio::time::Instant> = HashMap::new();
				loop {
					let next = waiting.values().min().copied();
					tokio::select! {
						Some(path) = writes.recv() => { waiting.insert(path, tokio::time::Instant::now() + SETTLES_IN); }
						_ = async { match next { Some(at) => tokio::time::sleep_until(at).await, None => std::future::pending().await } } => {
							let now = tokio::time::Instant::now();
							let due: Vec<PathBuf> = waiting.iter().filter(|(_, at)| **at <= now).map(|(p, _)| p.clone()).collect();
							for path in due {
								waiting.remove(&path);
								let url = core.documents.watched.lock().get(&path).cloned();
								if let Some(url) = url {
									noticed(&core, &url);
								}
							}
						}
					}
				}
			});
		}
		// a file's folder is watched, so a file replaced whole (written aside and renamed) is seen too
		let folder = path.parent().unwrap_or(path);
		if let Some(w) = watcher.as_mut()
			&& !self.watched.lock().keys().any(|p| p.parent() == Some(folder))
		{
			let _ = w.watch(folder, notify::RecursiveMode::NonRecursive);
		}
		let path = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
		self.watched.lock().insert(path, url.to_string());
	}

	/// The password that opened a locked PDF, when the person gave it here.
	pub fn key(&self, core: &Core, id: &str) -> Option<String> {
		let mut keys = self.keys.lock();
		if keys.is_none() {
			*keys = Some(
				fs::read(core.deck.own().join("pdfkeys.json"))
					.ok()
					.and_then(|b| serde_json::from_slice::<Value>(&b).ok())
					.and_then(|v| v.as_object().cloned())
					.unwrap_or_default(),
			);
		}
		keys.as_ref()?.get(id).and_then(Value::as_str).map(str::to_string)
	}

	/// Keeps the password of a locked PDF in .zc/, never in the file, its state or its history.
	pub fn keep_key(&self, core: &Core, id: &str, password: &str) -> ApiResult<()> {
		let _ = self.key(core, id);
		let mut keys = self.keys.lock();
		let map = keys.get_or_insert_with(Map::new);
		map.insert(id.to_string(), json!(password));
		fs::write(core.deck.own().join("pdfkeys.json"), deck::pretty(&Value::Object(map.clone())))?;
		Ok(())
	}

	/// Notes the hash of what was just written to the file.
	pub fn wrote(&self, core: &Core, id: &str, hash: &str) {
		let mut open = self.open.lock();
		if let Some(file) = open.get_mut(id) {
			file.written = Some(hash.to_string());
			file.seen = fs::metadata(&file.path).ok().map(|m| (m.len(), m.modified().ok()));
			let _ = save(core, file);
		}
	}

	/// The newest change's number for a file, to know whether a waiting write is still the newest.
	pub fn generation(&self, id: &str) -> Option<u64> {
		self.open.lock().get(id).map(|f| f.generation)
	}
}

/// Writes a file's history and its doc.json.
fn save(core: &Core, file: &mut OpenFile) -> ApiResult<()> {
	let dir = folder(core, &file.id);
	fs::create_dir_all(&dir)?;
	let loro = dir.join("doc.loro");
	if !loro.exists() {
		fs::write(&loro, file.history.snapshot())?;
	} else if let Some(more) = file.history.save() {
		use std::io::Write;
		fs::OpenOptions::new().append(true).open(&loro)?.write_all(&more)?;
	}
	let info = json!({ "url": file.url, "path": file.path.display().to_string(), "opened": now(), "written": file.written });
	fs::write(dir.join("doc.json"), deck::pretty(&info))?;
	Ok(())
}

/// Writes the file 300 ms from now, unless another change comes first: then that one writes.
pub fn write_soon(core: &Arc<Core>, url: &str, write: fn(&Arc<Core>, &str) -> ApiResult<()>) {
	let Ok(id) = core.documents.with(core, url, |f| Ok(f.id.clone())) else { return };
	let Some(generation) = core.documents.generation(&id) else { return };
	let core = core.clone();
	let url = url.to_string();
	tokio::spawn(async move {
		tokio::time::sleep(WRITE_AFTER).await;
		if core.documents.generation(&id) == Some(generation)
			&& let Err(e) = write(&core, &url)
		{
			eprintln!("[core] {url} could not be written: {e}");
		}
	});
}

/// Whether the file can be written.
pub fn writable(path: &std::path::Path) -> bool {
	fs::metadata(path).is_ok_and(|m| !m.permissions().readonly()) && fs::OpenOptions::new().append(true).open(path).is_ok()
}

/// The versions kept of a file, newest first: (number, when, size, who).
pub fn versions(core: &Core, id: &str) -> Vec<Value> {
	let dir = folder(core, id).join("versions");
	let said: Map<String, Value> = fs::read(dir.join("versions.json"))
		.ok()
		.and_then(|b| serde_json::from_slice::<Value>(&b).ok())
		.and_then(|v| v.as_object().cloned())
		.unwrap_or_default();
	let mut out: Vec<Value> = fs::read_dir(&dir)
		.into_iter()
		.flatten()
		.flatten()
		.filter_map(|e| {
			let name = e.file_name().to_str()?.to_string();
			let number: u64 = name.strip_suffix(".pdf")?.parse().ok()?;
			let size = e.metadata().ok()?.len();
			let about = said.get(&number.to_string()).cloned().unwrap_or_else(|| json!({}));
			Some(json!({ "number": number, "bytes": size, "time": about["time"], "caller": about["caller"] }))
		})
		.collect();
	out.sort_by_key(|v| std::cmp::Reverse(v["number"].as_u64().unwrap_or(0)));
	out
}

/// Keeps bytes as the next version of a file. Answers its number.
pub fn keep_version(core: &Core, id: &str, bytes: &[u8], caller: &Caller) -> ApiResult<u64> {
	let dir = folder(core, id).join("versions");
	fs::create_dir_all(&dir)?;
	let number = versions(core, id).first().and_then(|v| v["number"].as_u64()).unwrap_or(0) + 1;
	fs::write(dir.join(format!("{number}.pdf")), bytes)?;
	let file = dir.join("versions.json");
	let mut said: Map<String, Value> =
		fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
	said.insert(number.to_string(), json!({ "time": now(), "caller": caller.to_json() }));
	fs::write(&file, deck::pretty(&Value::Object(said)))?;
	Ok(number)
}

// ---- markdown documents (D.11)

/// The largest file opened as a document.
const LARGEST_DOCUMENT: u64 = 8 * 1024 * 1024;
/// How long typing must pause before a version is kept.
const PAUSE: Duration = Duration::from_millis(1000);
/// How long after the last settled edit the agent is told.
const TELL_AFTER: Duration = Duration::from_millis(3000);
/// How long after a write is noticed its writer is looked for: an agent's runtime says what it wrote just after.
const WRITER_SAYS_IN: Duration = Duration::from_millis(700);

pub fn bind(table: &mut crate::calls::Table) {
	table.now("document.open", open_text);
	table.now("document.sync", sync_text);
	table.now("document.write", write_text);
	table.now("document.read", read_text);
	table.now("document.history", history_text);
	table.now("document.restore", restore_text);
	table.now("document.settle", settle_text);
}

/// The text of a file that may be opened as a document: refused when too large or not text.
fn text_of(path: &std::path::Path, said: &str) -> ApiResult<String> {
	let size = fs::metadata(path).map_err(|_| ApiError::not_found(format!("{said} is gone")))?.len();
	if size > LARGEST_DOCUMENT {
		return Err(ApiError::refused(format!("{said} is {} MB: a document opens up to 8 MB", size / 1024 / 1024)));
	}
	let bytes = fs::read(path)?;
	let text = String::from_utf8(bytes).map_err(|_| ApiError::refused(format!("{said} is not a text file")))?;
	if text.contains('\0') {
		return Err(ApiError::refused(format!("{said} is not a text file")));
	}
	Ok(text)
}

/// Where a document's text versions are, and what is said of each.
fn text_versions(core: &Core, id: &str) -> (PathBuf, Map<String, Value>) {
	let dir = folder(core, id).join("versions");
	let said =
		fs::read(dir.join("texts.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
	(dir, said)
}

/// The newest text version's number and words, if any.
fn newest_text(core: &Core, id: &str) -> Option<(u64, String)> {
	let (dir, said) = text_versions(core, id);
	let number = said.keys().filter_map(|k| k.parse::<u64>().ok()).max()?;
	Some((number, fs::read_to_string(dir.join(format!("{number}.md"))).ok()?))
}

/// Keeps a text as the document's next version, unless it is the newest already. Answers its number.
fn keep_text(core: &Core, id: &str, text: &str, caller: &Value, why: &str) -> ApiResult<u64> {
	if let Some((number, newest)) = newest_text(core, id)
		&& newest == text
	{
		return Ok(number);
	}
	let (dir, mut said) = text_versions(core, id);
	fs::create_dir_all(&dir)?;
	let number = said.keys().filter_map(|k| k.parse::<u64>().ok()).max().unwrap_or(0) + 1;
	fs::write(dir.join(format!("{number}.md")), text)?;
	said.insert(number.to_string(), json!({ "time": now(), "caller": caller, "why": why }));
	fs::write(dir.join("texts.json"), deck::pretty(&Value::Object(said)))?;
	Ok(number)
}

/// Who wrote a file that the core did not: the agent whose runtime said it wrote it (B.5), else outside.
fn writer_of(core: &Core, path: &std::path::Path) -> Value {
	let said = core.deck.relative(path).unwrap_or_else(|| path.display().to_string());
	crate::agents::turns::wrote_lately(core, &said)
		.or_else(|| crate::agents::turns::wrote_lately(core, &path.display().to_string()))
		.map(|caller| caller.to_json())
		.unwrap_or_else(|| json!({ "kind": "file", "path": said }))
}

fn meta_of(caller: &Value, kind: &str, summary: &str) -> Meta {
	Meta { caller: caller.clone(), turn: caller["turn"].as_str().map(str::to_string), time: now(), kind: kind.into(), summary: summary.into(), details: None }
}

/// Runs something on a document's shared history, reading it in first. Read in for the first time,
/// a file that differs from the history (changed while the core was not looking) is taken in as a
/// change by whoever wrote it, which the pages show as edits to review.
fn with_text<T>(core: &Core, id: &str, path: &std::path::Path, said: &str, run: impl FnOnce(&mut Text) -> ApiResult<T>) -> ApiResult<T> {
	let mut texts = core.documents.texts.lock();
	let known = texts.entry(id.to_string()).or_default();
	if known.history.is_none() {
		let file = text_of(path, said).ok();
		let kept = folder(core, id).join("text.loro");
		let mut history = match fs::read(&kept).ok().and_then(|bytes| zimmo_history::TextHistory::load(&bytes).ok()) {
			Some(history) => history,
			None => {
				let mut made = zimmo_history::TextHistory::create(
					file.as_deref().unwrap_or(""),
					&meta_of(&json!({ "kind": "file", "path": said }), "opened", "As it was when first opened"),
				);
				fs::create_dir_all(folder(core, id))?;
				fs::write(&kept, made.snapshot())?;
				made
			}
		};
		if let Some(file) = file.filter(|file| *file != history.text()) {
			let by = writer_of(core, path);
			history.set_text(&file, &meta_of(&by, "outside", "Changed while it was closed"), Some(by.clone())).map_err(|e| ApiError::failed(e.0))?;
			keep_text(core, id, &file, &by, "changed while it was closed")?;
		}
		known.history = Some(history);
	}
	run(known)
}

/// Appends what the history gained to its file.
fn save_text(core: &Core, id: &str, known: &mut Text) -> ApiResult<()> {
	let Some(history) = known.history.as_mut() else { return Ok(()) };
	if let Some(more) = history.save() {
		use std::io::Write;
		let kept = folder(core, id).join("text.loro");
		fs::create_dir_all(folder(core, id))?;
		fs::OpenOptions::new().create(true).append(true).open(kept)?.write_all(&more)?;
	}
	Ok(())
}

/// Writes the history's text to the file, when it differs, as the caller; a version is kept once
/// writing has paused for a second. `make` writes even a file that is gone.
fn write_out(core: &Arc<Core>, id: &str, path: &std::path::Path, said: &str, url: &str, known: &mut Text, caller: &Caller, make: bool) -> ApiResult<String> {
	let text = known.history.as_ref().map(|h| h.text()).unwrap_or_default();
	let hash = deck::hash(text.as_bytes());
	if !make && !path.exists() {
		return Ok(hash);
	}
	if fs::read_to_string(path).ok().as_deref() != Some(text.as_str()) {
		if let Some(parent) = path.parent() {
			fs::create_dir_all(parent)?;
		}
		known.written = Some(hash.clone());
		known.by = Some((hash.clone(), caller.to_json()));
		fs::write(path, &text).map_err(|e| ApiError::refused(format!("{said} could not be written: {e}")))?;
		if files::outside_path(url).is_none() {
			files::took_in(core, said, caller)?;
		}
	}
	known.generation += 1;
	let (generation, core2, id2, caller_json) = (known.generation, core.clone(), id.to_string(), caller.to_json());
	if tokio::runtime::Handle::try_current().is_ok() {
		tokio::spawn(async move {
			tokio::time::sleep(PAUSE).await;
			let now = {
				let texts = core2.documents.texts.lock();
				texts.get(&id2).filter(|t| t.generation == generation).and_then(|t| t.history.as_ref().map(|h| h.text()))
			};
			if let Some(text) = now {
				let _ = keep_text(&core2, &id2, &text, &caller_json, "typing paused");
			}
		});
	}
	Ok(hash)
}

/// A document's file was written by another program: once its writer has had time to say so, the
/// change is taken into the shared history marked with its writer, and kept as a version.
fn text_noticed(core: &Arc<Core>, url: &str) {
	let (core, url) = (core.clone(), url.to_string());
	tokio::spawn(async move {
		tokio::time::sleep(WRITER_SAYS_IN).await;
		let Ok((path, said)) = files::located(&core, &url) else { return };
		let Ok(file) = text_of(&path, &said) else { return };
		let id = id_of(&path);
		let hash = deck::hash(file.as_bytes());
		if core.documents.texts.lock().get(&id).and_then(|t| t.written.as_deref()) == Some(hash.as_str()) {
			return;
		}
		let by = writer_of(&core, &path);
		let _ = with_text(&core, &id, &path, &said, |known| {
			let changed = known
				.history
				.as_mut()
				.map(|h| h.set_text(&file, &meta_of(&by, "outside", "A write from outside"), Some(by.clone())))
				.transpose()
				.map_err(|e| ApiError::failed(e.0))?;
			if changed == Some(true) {
				known.by = Some((hash.clone(), by.clone()));
				save_text(&core, &id, known)?;
				keep_text(&core, &id, &file, &by, "a write from outside")?;
			}
			Ok(())
		});
	});
}

/// document.open: a file as a document, with where it stands. Its words come with document.sync.
fn open_text(core: &Arc<Core>, args: &Value, _: &Caller) -> crate::calls::Answer {
	let url = canonical(crate::calls::text(args, "url"));
	let (path, said) = files::located(core, &url)?;
	let file = text_of(&path, &said)?;
	let id = id_of(&path);
	if newest_text(core, &id).is_none() {
		keep_text(core, &id, &file, &json!({ "kind": "file", "path": said }), "as opened")?;
	}
	let content = with_text(core, &id, &path, &said, |known| Ok(known.history.as_ref().map(|h| h.text()).unwrap_or_default()))?;
	core.documents.watch(core, &url, &path, text_noticed);
	Ok(json!({
		"url": url, "path": path.display().to_string(),
		"title": path.file_name().and_then(|n| n.to_str()).unwrap_or(&said),
		"readOnly": !writable(&path), "content": content, "hash": deck::hash(content.as_bytes()),
	}))
}

/// document.sync: a page's typing merged into the shared history (a Loro update, base64), the file
/// written from it, and what the page is missing answered as pieces, a write from outside marked
/// with its writer.
fn sync_text(core: &Arc<Core>, args: &Value, caller: &Caller) -> crate::calls::Answer {
	use base64::Engine;
	let b64 = base64::engine::general_purpose::STANDARD;
	let url = canonical(crate::calls::text(args, "url"));
	let (path, said) = files::located(core, &url)?;
	let id = id_of(&path);
	let update = args
		.get("update")
		.and_then(Value::as_str)
		.filter(|u| !u.is_empty())
		.map(|u| b64.decode(u))
		.transpose()
		.map_err(|_| ApiError::bad_args("update is the base64 of a Loro update"))?;
	let have = args
		.get("version")
		.and_then(Value::as_str)
		.filter(|v| !v.is_empty())
		.map(|v| b64.decode(v))
		.transpose()
		.map_err(|_| ApiError::bad_args("version is the base64 of the page's version vector"))?
		.unwrap_or_default();
	let gone = !path.exists();
	let read_only = !gone && !writable(&path);
	with_text(core, &id, &path, &said, |known| {
		let mut hash = None;
		if let Some(update) = update {
			let changed = known
				.history
				.as_mut()
				.map(|h| h.import(&update))
				.transpose()
				.map_err(|e| ApiError::refused(format!("that update could not be merged: {}", e.0)))?;
			save_text(core, &id, known)?;
			if changed == Some(true) && !read_only {
				hash = Some(write_out(core, &id, &path, &said, &url, known, caller, false)?);
			}
		}
		let page = caller.page.unwrap_or(0);
		let joined = known.joined.get(&page).cloned();
		let history = known.history.as_mut().ok_or_else(|| ApiError::failed("the history went away"))?;
		let pieces = history.pieces_for(&have, joined.as_deref()).map_err(|e| ApiError::bad_args(e.0))?;
		if joined.is_none() {
			let version = history.version();
			known.joined.insert(page, version);
		}
		let history = known.history.as_ref().ok_or_else(|| ApiError::failed("the history went away"))?;
		let text = history.text();
		Ok(json!({
			"pieces": pieces.into_iter().map(|p| json!({ "update": b64.encode(&p.update), "by": p.by })).collect::<Vec<_>>(),
			"version": b64.encode(history.version()),
			"hash": hash.unwrap_or_else(|| deck::hash(text.as_bytes())),
			"readOnly": read_only, "gone": gone,
		}))
	})
}

/// document.write: the document's words, whole, put into the shared history by the caller and
/// written to the file (made again when it was gone). An agent's write is marked with its name, so
/// the pages show it as edits to review.
fn write_text(core: &Arc<Core>, args: &Value, caller: &Caller) -> crate::calls::Answer {
	let url = canonical(crate::calls::text(args, "url"));
	let (path, said) = files::located(core, &url)?;
	let content = crate::calls::text(args, "content");
	if content.len() as u64 > LARGEST_DOCUMENT {
		return Err(ApiError::refused("a document holds up to 8 MB"));
	}
	let id = id_of(&path);
	let by = (caller.kind == crate::api::Who::Agent).then(|| caller.to_json());
	with_text(core, &id, &path, &said, |known| {
		known
			.history
			.as_mut()
			.map(|h| h.set_text(content, &meta_of(&caller.to_json(), "typed", "Written whole"), by.clone()))
			.transpose()
			.map_err(|e| ApiError::failed(e.0))?;
		save_text(core, &id, known)?;
		let hash = write_out(core, &id, &path, &said, &url, known, caller, true)?;
		Ok(json!({ "hash": hash }))
	})
}

/// document.read: a version's words, or the document as it is now with who made it so; given the
/// hash the page has, an unchanged document answers only that it is the same.
fn read_text(core: &Arc<Core>, args: &Value, _: &Caller) -> crate::calls::Answer {
	let url = canonical(crate::calls::text(args, "url"));
	let (path, said) = files::located(core, &url)?;
	let id = id_of(&path);
	if let Some(version) = args.get("version").and_then(Value::as_u64) {
		let (dir, _) = text_versions(core, &id);
		let content = fs::read_to_string(dir.join(format!("{version}.md"))).map_err(|_| ApiError::not_found(format!("version {version} of {said}")))?;
		return Ok(json!({ "content": content }));
	}
	let file = text_of(&path, &said)?;
	let hash = deck::hash(file.as_bytes());
	if args.get("hash").and_then(Value::as_str) == Some(hash.as_str()) {
		return Ok(json!({ "same": true, "hash": hash, "readOnly": !writable(&path) }));
	}
	let by =
		core.documents.texts.lock().get(&id).and_then(|t| t.by.clone()).filter(|(h, _)| *h == hash).map(|(_, by)| by).unwrap_or_else(|| writer_of(core, &path));
	Ok(json!({ "content": file, "hash": hash, "by": by, "readOnly": !writable(&path) }))
}

/// How many words came and went between two texts, for a version's line.
fn words_changed(before: &str, after: &str) -> (usize, usize) {
	let (x, y): (Vec<&str>, Vec<&str>) = (before.split_whitespace().collect(), after.split_whitespace().collect());
	let mut head = 0;
	while head < x.len() && head < y.len() && x[head] == y[head] {
		head += 1;
	}
	let mut tail = 0;
	while tail < x.len() - head && tail < y.len() - head && x[x.len() - 1 - tail] == y[y.len() - 1 - tail] {
		tail += 1;
	}
	(y.len() - head - tail, x.len() - head - tail)
}

/// document.history: the versions kept of a document, newest first.
fn history_text(core: &Arc<Core>, args: &Value, _: &Caller) -> crate::calls::Answer {
	let url = canonical(crate::calls::text(args, "url"));
	let (path, _) = files::located(core, &url)?;
	let id = id_of(&path);
	let (dir, said) = text_versions(core, &id);
	let mut numbers: Vec<u64> = said.keys().filter_map(|k| k.parse().ok()).collect();
	numbers.sort_unstable();
	let mut out = Vec::new();
	let mut before = String::new();
	for number in numbers {
		let text = fs::read_to_string(dir.join(format!("{number}.md"))).unwrap_or_default();
		let about = &said[&number.to_string()];
		let (added, removed) = words_changed(&before, &text);
		out.push(json!({ "version": number, "time": about["time"], "caller": about["caller"], "why": about["why"], "added": added, "removed": removed }));
		before = text;
	}
	out.reverse();
	Ok(Value::Array(out))
}

/// document.restore: puts a version back as one change by the caller, kept as versions on both sides.
fn restore_text(core: &Arc<Core>, args: &Value, caller: &Caller) -> crate::calls::Answer {
	let url = canonical(crate::calls::text(args, "url"));
	let version = args.get("version").and_then(Value::as_u64).ok_or_else(|| ApiError::bad_args("document.restore needs the version"))?;
	let (path, said) = files::located(core, &url)?;
	let id = id_of(&path);
	let (dir, _) = text_versions(core, &id);
	let content = fs::read_to_string(dir.join(format!("{version}.md"))).map_err(|_| ApiError::not_found(format!("version {version} of {said}")))?;
	with_text(core, &id, &path, &said, |known| {
		if let Some(now_text) = known.history.as_ref().map(|h| h.text()) {
			keep_text(core, &id, &now_text, &caller.to_json(), "before a version was put back")?;
		}
		known
			.history
			.as_mut()
			.map(|h| h.set_text(&content, &meta_of(&caller.to_json(), "restore", &format!("Version {version} put back")), None))
			.transpose()
			.map_err(|e| ApiError::failed(e.0))?;
		save_text(core, &id, known)?;
		write_out(core, &id, &path, &said, &url, known, caller, true)?;
		let number = keep_text(core, &id, &content, &caller.to_json(), &format!("version {version} put back"))?;
		Ok(json!({ "version": number }))
	})
}

/// document.settle: the person accepted or rejected an agent's edit. The agent is told once its
/// edits in that document have stood settled for three seconds: "accepted 2, rejected 1".
fn settle_text(core: &Arc<Core>, args: &Value, _: &Caller) -> crate::calls::Answer {
	let url = canonical(crate::calls::text(args, "url"));
	let agent = crate::calls::text(args, "agent").to_string();
	let accept = args.get("accept").and_then(Value::as_bool).unwrap_or(true);
	if agent.is_empty() || crate::agents::record(core, &agent).is_none() {
		return Ok(json!({ "told": false }));
	}
	let key = (url.clone(), agent.clone());
	let generation = {
		let mut settled = core.documents.settled.lock();
		let entry = settled.entry(key.clone()).or_insert((0, 0, 0));
		if accept {
			entry.0 += 1;
		} else {
			entry.1 += 1;
		}
		entry.2 += 1;
		entry.2
	};
	let core = core.clone();
	if tokio::runtime::Handle::try_current().is_ok() {
		tokio::spawn(async move {
			tokio::time::sleep(TELL_AFTER).await;
			let told = {
				let mut settled = core.documents.settled.lock();
				match settled.get(&key) {
					Some(&(accepted, rejected, latest)) if latest == generation => {
						settled.remove(&key);
						Some((accepted, rejected))
					}
					_ => None,
				}
			};
			if let Some((accepted, rejected)) = told {
				let name = files::located(&core, &key.0)
					.ok()
					.and_then(|(p, _)| p.file_name().and_then(|n| n.to_str()).map(str::to_string))
					.unwrap_or_else(|| key.0.clone());
				let message = format!("The person went through your edits to {name}: accepted {accepted}, rejected {rejected}.");
				crate::agents::send(&core, &key.1, &message, Some(&key.0), &Caller::core());
			}
		});
	}
	Ok(json!({ "told": true }))
}

#[cfg(test)]
#[path = "documents_tests.rs"]
mod text_tests;
