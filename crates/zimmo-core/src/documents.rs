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
//! write. Only PDFs are written from here so far; a document's text joins the same history later.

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
			let written = fs::read(dir.join("doc.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["written"].as_str().map(str::to_string));
			open.insert(id.clone(), OpenFile { id: id.clone(), url: url.clone(), path, history, generation: 0, written, seen: None });
		}
		let file = open.get_mut(&id).ok_or_else(|| ApiError::failed("the file went away"))?;
		run(file)
	}

	/// Changes a file's history as one change by `caller`, saves it, and answers the version and
	/// the state after. Nothing is written when nothing changed.
	pub fn change(&self, core: &Core, written: &str, caller: &Caller, summary: &str, kind: &str, run: impl FnOnce(&mut FileHistory, &Meta) -> ApiResult<bool>) -> ApiResult<(bool, String, Map<String, Value>)> {
		self.with(core, written, |file| {
			let meta = Meta { caller: caller.to_json(), turn: caller.turn.clone(), time: now(), kind: kind.to_string(), summary: summary.to_string(), details: None };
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
				if let Ok(event) = event {
					if matches!(event.kind, notify::EventKind::Create(_) | notify::EventKind::Modify(_)) {
						for path in event.paths {
							let _ = sender.send(path);
						}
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
		if let Some(w) = watcher.as_mut() {
			if !self.watched.lock().keys().any(|p| p.parent() == Some(folder)) {
				let _ = w.watch(folder, notify::RecursiveMode::NonRecursive);
			}
		}
		let path = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
		self.watched.lock().insert(path, url.to_string());
	}

	/// The password that opened a locked PDF, when the person gave it here.
	pub fn key(&self, core: &Core, id: &str) -> Option<String> {
		let mut keys = self.keys.lock();
		if keys.is_none() {
			*keys = Some(fs::read(core.deck.own().join("pdfkeys.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default());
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
		if core.documents.generation(&id) == Some(generation) {
			if let Err(e) = write(&core, &url) {
				eprintln!("[core] {url} could not be written: {e}");
			}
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
	let said: Map<String, Value> = fs::read(dir.join("versions.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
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
	let mut said: Map<String, Value> = fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
	said.insert(number.to_string(), json!({ "time": now(), "caller": caller.to_json() }));
	fs::write(&file, deck::pretty(&Value::Object(said)))?;
	Ok(number)
}
