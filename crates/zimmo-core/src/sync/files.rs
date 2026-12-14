//! Files by fingerprint, the machine's side (spec B.7): what is under `assets/<project>/` is not
//! a history, so it syncs as a manifest (path to fingerprint, a small history that goes down the
//! line like any other) and bytes that are sent to and fetched from the cloud by fingerprint.
//!
//! ```text
//! .zc/sync/files/<project>.loro    the project's manifest (zimmo-history's ManifestHistory)
//! .zc/sync/files/<project>.json    what this machine saw: for each path the file as it was last
//!                                  read (fingerprint, size, time) and the fingerprint it and the
//!                                  manifest last agreed on; and the fingerprints the cloud has
//! ```
//!
//! For each path there are three things: the file here, what the manifest says, and what the two
//! last agreed on. Where only the file moved on, the manifest is told; where only the manifest
//! moved on, the file follows (fetched, or put in the trash); where both did, both are kept, this
//! machine's under a name that says so. Nothing is ever written over that was not agreed on.
//!
//! A file over the size the person sets is entered in the manifest but its bytes stay here until
//! another machine asks; and one that large entered elsewhere is not fetched until the person asks.

use super::Sync;
use crate::api::{ApiError, ApiResult};
use crate::{Core, deck, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use zimmo_history::manifest::Entry;
use zimmo_history::{ManifestHistory, Meta, Synced};
use zimmo_sync::rules;

/// A file as it was last read here.
#[derive(Clone, Debug, PartialEq)]
pub struct OnDisk {
	pub fingerprint: String,
	pub size: u64,
	/// When it was last written, epoch milliseconds.
	pub time: u64,
}

/// What this machine remembers of one path.
#[derive(Clone, Debug, Default, PartialEq)]
struct Seen {
	/// The file as last read; None when there was none.
	file: Option<OnDisk>,
	/// The fingerprint the file and the manifest last agreed on; None when they agreed on no file.
	base: Option<String>,
}

/// One project's files in memory.
struct Project {
	manifest: ManifestHistory,
	seen: BTreeMap<String, Seen>,
	/// Fingerprints the cloud is known to hold whole.
	sent: HashSet<String>,
}

/// What to do about one path.
#[derive(Clone, Debug, PartialEq)]
pub enum Act {
	/// The file here is new or changed: the manifest is told.
	Enter(String, OnDisk),
	/// The file here is gone: the manifest is told.
	Leave(String),
	/// The manifest names other bytes: the file follows.
	Fetch(String, Entry),
	/// The manifest dropped it: the file here goes to the trash.
	Trash(String),
	/// Both changed: this machine's file is kept under another name, and the manifest's fetched.
	Both(String, Entry),
	/// Nothing to do but note that the two agree.
	Agree(String, Option<String>),
}

/// What to do about every path of a project: the files here, what the manifest says, and what
/// the two last agreed on.
pub fn plan(here: &BTreeMap<String, OnDisk>, manifest: &BTreeMap<String, Entry>, base: &BTreeMap<String, Option<String>>) -> Vec<Act> {
	let mut paths: Vec<&String> = here.keys().chain(manifest.keys()).chain(base.keys()).collect();
	paths.sort();
	paths.dedup();
	let mut acts = vec![];
	for path in paths {
		let local = here.get(path);
		let theirs = manifest.get(path);
		let (l, m) = (local.map(|file| file.fingerprint.as_str()), theirs.map(|entry| entry.fingerprint.as_str()));
		// a path never agreed on counts as agreed absent
		let b = base.get(path).and_then(|b| b.as_deref());
		if l == m {
			if b != l || !base.contains_key(path) {
				acts.push(Act::Agree(path.clone(), l.map(str::to_string)));
			}
			continue;
		}
		match (local, theirs) {
			// only the file here moved on
			(Some(file), _) if b == m => acts.push(Act::Enter(path.clone(), file.clone())),
			(None, _) if b == m => acts.push(Act::Leave(path.clone())),
			// only the manifest moved on
			(_, Some(entry)) if b == l => acts.push(Act::Fetch(path.clone(), entry.clone())),
			(_, None) if b == l => acts.push(Act::Trash(path.clone())),
			// both moved on
			(Some(_), Some(entry)) => acts.push(Act::Both(path.clone(), entry.clone())),
			// gone here, changed there: theirs is taken
			(None, Some(entry)) => acts.push(Act::Fetch(path.clone(), entry.clone())),
			// changed here, gone there: this machine's stays, and is entered again
			(Some(file), None) => acts.push(Act::Enter(path.clone(), file.clone())),
			(None, None) => {}
		}
	}
	acts
}

#[derive(Default)]
pub struct Files {
	open: Mutex<HashMap<String, Project>>,
	/// Projects to look at again, and when each was last touched.
	touched: Mutex<HashMap<String, u64>>,
	/// Fingerprints the person asked to bring here, whatever their size.
	asked: Mutex<HashSet<String>>,
	/// Files entered elsewhere that wait to be asked for: project/path to size.
	waiting: Mutex<BTreeMap<String, u64>>,
}

fn folder(sync: &Sync) -> PathBuf {
	sync.folder.join("files")
}

/// True for a name a project's folder may have, or the name an app's data goes by: `app.<name>`.
/// A project's own name has no dot in it, so the two never meet.
fn is_project(name: &str) -> bool {
	deck::is_name(name) || app_of(name).is_some()
}

/// The app whose data a name stands for.
fn app_of(project: &str) -> Option<&str> {
	project.strip_prefix("app.").filter(|app| deck::is_name(app))
}

/// The name an app's data goes by among the projects (D.15): the paths its app.json names as
/// data are kept out of its repository and synced as files, like a project's.
pub fn app_data(app: &str) -> String {
	format!("app.{app}")
}

/// Where a project's files are, and which of them are synced: all of a project's, and of an
/// app only what is under the paths its app.json names as data. None while the app itself is
/// not on this machine: its data waits for it.
fn place(core: &Core, project: &str) -> Option<(PathBuf, Option<Vec<String>>)> {
	match app_of(project) {
		None => Some((core.deck.assets().join(project), None)),
		Some(app) => {
			let folder = core.deck.apps().join(app);
			let data = crate::apps_git::data_paths(&crate::apps::manifest(core, app).filter(|_| folder.is_dir())?);
			Some((folder, Some(data)))
		}
	}
}

/// The projects there are: the folders of `assets/`, and those a manifest is kept for.
pub fn projects(core: &Core) -> Vec<String> {
	let mut names: Vec<String> = fs::read_dir(core.deck.assets())
		.into_iter()
		.flatten()
		.flatten()
		.filter(|e| e.path().is_dir())
		.filter_map(|e| e.file_name().to_str().map(str::to_string))
		.collect();
	// an app that names data has it synced like a project
	for entry in fs::read_dir(core.deck.apps()).into_iter().flatten().flatten().filter(|e| e.path().is_dir()) {
		let Some(app) = entry.file_name().to_str().filter(|app| deck::is_name(app)).map(str::to_string) else { continue };
		if crate::apps::manifest(core, &app).is_some_and(|manifest| !crate::apps_git::data_paths(&manifest).is_empty()) {
			names.push(app_data(&app));
		}
	}
	let kept = fs::read_dir(folder(&core.sync)).into_iter().flatten().flatten();
	names.extend(kept.filter_map(|e| e.file_name().to_str()?.strip_suffix(".loro").map(str::to_string)));
	names.retain(|name| is_project(name));
	names.sort();
	names.dedup();
	names
}

/// The name a project's manifest goes by on the line.
pub fn history(project: &str) -> String {
	format!("files/{project}")
}

impl Files {
	/// Something under a project changed, or its manifest did: it is looked at again.
	pub fn touched(&self, project: &str) {
		if is_project(project) {
			self.touched.lock().insert(project.to_string(), now());
		}
	}

	/// The files that wait to be asked for, as the status lists them.
	pub fn waiting(&self) -> Value {
		Value::Array(self.waiting.lock().iter().map(|(path, size)| json!({ "url": format!("#asset/{path}"), "size": size })).collect())
	}

	fn with<T>(&self, core: &Core, project: &str, run: impl FnOnce(&mut Project) -> ApiResult<T>) -> ApiResult<T> {
		if !is_project(project) {
			return Err(ApiError::bad_args(format!("{project} is not a project's name")));
		}
		let mut open = self.open.lock();
		if !open.contains_key(project) {
			let folder = folder(&core.sync);
			let manifest = match fs::read(folder.join(format!("{project}.loro"))) {
				Ok(bytes) => ManifestHistory::load(&bytes).map_err(|e| ApiError::failed(e.to_string()))?,
				Err(_) => ManifestHistory::new(),
			};
			let kept: Value =
				fs::read(folder.join(format!("{project}.json"))).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null);
			let seen = kept.get("seen").and_then(Value::as_object).into_iter().flatten().map(|(path, seen)| (path.clone(), seen_of(seen))).collect();
			let sent = kept.get("sent").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
			open.insert(project.to_string(), Project { manifest, seen, sent });
		}
		run(open.get_mut(project).ok_or_else(|| ApiError::failed("the project went away"))?)
	}

	/// Shows a project's manifest to the line.
	pub(crate) fn on_line<T>(&self, core: &Core, project: &str, run: impl FnOnce(&dyn Synced) -> T) -> ApiResult<T> {
		self.with(core, project, |open| Ok(run(&open.manifest)))
	}

	/// True when a manifest is kept for a project.
	pub(crate) fn exists(&self, core: &Core, project: &str) -> bool {
		is_project(project) && (self.open.lock().contains_key(project) || folder(&core.sync).join(format!("{project}.loro")).exists())
	}

	/// Takes another machine's changes to a project's manifest; its files follow when next looked at.
	pub(crate) fn take_from_line(&self, core: &Core, project: &str, update: &[u8], arrives: bool) -> ApiResult<()> {
		if arrives {
			self.open.lock().remove(project);
			let _ = fs::remove_file(folder(&core.sync).join(format!("{project}.loro")));
		}
		self.with(core, project, |open| {
			open.manifest.import(update).map_err(|e| ApiError::failed(e.to_string()))?;
			persist(core, project, open)
		})?;
		self.touched.lock().insert(project.to_string(), 0);
		Ok(())
	}

	/// Forgets a project's manifest: the cloud's, made apart, takes its place. The files stay,
	/// and are entered into the new one.
	pub(crate) fn set_aside(&self, core: &Core, project: &str) -> ApiResult<()> {
		self.open.lock().remove(project);
		for kind in ["loro", "json"] {
			let _ = fs::remove_file(folder(&core.sync).join(format!("{project}.{kind}")));
		}
		Ok(())
	}

	/// The person asks for a file that waited: its bytes are asked of the machine that has them.
	pub(crate) fn ask(&self, core: &Core, project: &str, path: &str) -> ApiResult<u64> {
		let machine = core.sync.machine_id().unwrap_or_default();
		let size = self.with(core, project, |open| {
			let entry = open.manifest.entries().get(path).cloned().ok_or_else(|| ApiError::not_found(format!("#asset/{project}/{path}")))?;
			self.asked.lock().insert(entry.fingerprint.clone());
			let ask = BTreeMap::from([(entry.fingerprint.clone(), Some(machine))]);
			open.manifest.change(&BTreeMap::new(), &ask, &meta("Asked for a file")).map_err(|e| ApiError::failed(e.to_string()))?;
			persist(core, project, open)?;
			Ok(entry.size)
		})?;
		core.sync.touched(&history(project));
		self.touched.lock().insert(project.to_string(), 0);
		Ok(size)
	}
}

fn meta(summary: &str) -> Meta {
	Meta { caller: crate::api::Caller::core().to_json(), turn: None, time: now(), kind: "files".into(), summary: summary.to_string(), details: None }
}

fn seen_of(kept: &Value) -> Seen {
	let file = kept.get("f").and_then(Value::as_str).map(|fingerprint| OnDisk {
		fingerprint: fingerprint.to_string(),
		size: kept.get("s").and_then(Value::as_u64).unwrap_or(0),
		time: kept.get("t").and_then(Value::as_u64).unwrap_or(0),
	});
	Seen { file, base: kept.get("b").and_then(Value::as_str).map(str::to_string) }
}

/// Writes what is new of a project's manifest, and what this machine saw.
fn persist(core: &Core, project: &str, open: &mut Project) -> ApiResult<()> {
	let folder = folder(&core.sync);
	fs::create_dir_all(&folder)?;
	let file = folder.join(format!("{project}.loro"));
	if !file.exists() {
		fs::write(&file, open.manifest.snapshot())?;
	} else if let Some(more) = open.manifest.save() {
		use std::io::Write;
		fs::OpenOptions::new().append(true).open(&file)?.write_all(&more)?;
	}
	let seen: Map<String, Value> = open
		.seen
		.iter()
		.map(|(path, seen)| {
			let mut kept = Map::new();
			if let Some(file) = &seen.file {
				kept.insert("f".into(), json!(file.fingerprint));
				kept.insert("s".into(), json!(file.size));
				kept.insert("t".into(), json!(file.time));
			}
			if let Some(base) = &seen.base {
				kept.insert("b".into(), json!(base));
			}
			(path.clone(), Value::Object(kept))
		})
		.collect();
	let mut sent: Vec<&String> = open.sent.iter().collect();
	sent.sort();
	let beside = folder.join(format!("{project}.json.next"));
	fs::write(&beside, json!({ "seen": seen, "sent": sent }).to_string())?;
	fs::rename(beside, folder.join(format!("{project}.json")))?;
	Ok(())
}

/// The fingerprint of a file's bytes, read a megabyte at a time.
pub fn fingerprint(path: &Path) -> std::io::Result<String> {
	let mut file = fs::File::open(path)?;
	let mut sum = Sha256::new();
	let mut buffer = vec![0u8; 1 << 20];
	loop {
		let read = file.read(&mut buffer)?;
		if read == 0 {
			break;
		}
		sum.update(&buffer[..read]);
	}
	Ok(sum.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Every file under a project's folder, as it is now. A file whose size and time are what they
/// were when last read is not read again.
fn read_folder(root: &Path, seen: &BTreeMap<String, Seen>) -> BTreeMap<String, OnDisk> {
	let mut found = BTreeMap::new();
	let mut folders = vec![root.to_path_buf()];
	while let Some(folder) = folders.pop() {
		for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
			let name = entry.file_name();
			let Some(name) = name.to_str() else { continue };
			// hidden files are the system's or a program's own; a file still being fetched is not one yet
			if name.starts_with('.') {
				continue;
			}
			let Ok(kind) = entry.file_type() else { continue };
			let path = entry.path();
			if kind.is_dir() {
				folders.push(path);
				continue;
			}
			if !kind.is_file() {
				continue;
			}
			let (Ok(meta), Some(relative)) =
				(entry.metadata(), path.strip_prefix(root).ok().map(|p| p.components().filter_map(|c| c.as_os_str().to_str()).collect::<Vec<_>>().join("/")))
			else {
				continue;
			};
			let time = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
			let known = seen.get(&relative).and_then(|seen| seen.file.as_ref()).filter(|file| file.size == meta.len() && file.time == time);
			let fingerprint = match known {
				Some(file) => file.fingerprint.clone(),
				None => match fingerprint(&path) {
					Ok(fingerprint) => fingerprint,
					Err(_) => continue,
				},
			};
			found.insert(relative, OnDisk { fingerprint, size: meta.len(), time });
		}
	}
	found
}

/// A name for this machine's file when another machine changed the same path: the same name
/// with whose it is, before the ending.
fn kept_name(path: &str, machine: &str) -> String {
	let (folder, name) = path.rsplit_once('/').map(|(folder, name)| (format!("{folder}/"), name)).unwrap_or((String::new(), path));
	match name.rsplit_once('.') {
		Some((stem, ending)) if !stem.is_empty() => format!("{folder}{stem} (from {machine}).{ending}"),
		_ => format!("{folder}{name} (from {machine})"),
	}
}

/// The task that keeps files in step: each project touched is looked at once it has rested, and
/// every project once a minute, for as long as sync is on and signed in.
pub fn start(core: Arc<Core>) {
	tokio::spawn(async move {
		let mut tick = tokio::time::interval(Duration::from_millis(250));
		let mut ticks: u64 = 0;
		loop {
			tick.tick().await;
			ticks += 1;
			let Some((cloud, key, _)) = core.sync.ready(&core) else { continue };
			if !core.sync.is_live() {
				continue;
			}
			if ticks % 240 == 1 {
				for project in projects(&core) {
					core.sync.files.touched.lock().entry(project).or_insert(0);
				}
			}
			let rested: Vec<String> = {
				let mut touched = core.sync.files.touched.lock();
				let rested: Vec<String> = touched.iter().filter(|(_, when)| now().saturating_sub(**when) >= 500).map(|(project, _)| project.clone()).collect();
				for project in &rested {
					touched.remove(project);
				}
				rested
			};
			for project in rested {
				if let Err(e) = look_at(&core, &cloud, &key, &project).await {
					core.sync.problem(&core, format!("The files of {project} could not be synced: {e}"));
				}
			}
		}
	});
}

/// Where one file of a project is on this machine.
fn inside(core: &Core, project: &str, path: &str) -> ApiResult<PathBuf> {
	match app_of(project) {
		None => core.deck.within(&format!("assets/{project}/{path}")),
		Some(app) => core.deck.within(&format!("apps/{app}/{path}")),
	}
}

/// Looks at one project: reads its folder, does what `plan` says, sends the bytes the cloud
/// lacks, and tells the line when the manifest changed.
async fn look_at(core: &Arc<Core>, cloud: &str, key: &str, project: &str) -> ApiResult<()> {
	let Some((root, only)) = place(core, project) else { return Ok(()) };
	let machine = core.sync.machine_id().unwrap_or_default();
	let machine_name = core.sync.machine_name().unwrap_or_else(|| "this machine".into());
	let large = core.sync.large();
	let files = &core.sync.files;

	// reading the folder may read whole files: away from the threads that serve sockets
	let seen_before = files.with(core, project, |open| Ok(open.seen.clone()))?;
	let reading = {
		let root = root.clone();
		tokio::task::spawn_blocking(move || {
			let mut found = read_folder(&root, &seen_before);
			if let Some(only) = only {
				found.retain(|path, _| only.iter().any(|data| path == data || path.strip_prefix(data.as_str()).is_some_and(|rest| rest.starts_with('/'))));
			}
			found
		})
	};
	let here = reading.await.map_err(|_| ApiError::failed("reading the folder stopped half way"))?;
	let (entries, base, wanted) = files.with(core, project, |open| {
		for (path, file) in &here {
			open.seen.entry(path.clone()).or_default().file = Some(file.clone());
		}
		for (path, seen) in open.seen.iter_mut() {
			if !here.contains_key(path) {
				seen.file = None;
			}
		}
		let base = open.seen.iter().map(|(path, seen)| (path.clone(), seen.base.clone())).collect::<BTreeMap<_, _>>();
		Ok((open.manifest.entries(), base, open.manifest.wanted()))
	})?;

	let mut enter: BTreeMap<String, Option<Entry>> = BTreeMap::new();
	let mut agreed: Vec<(String, Option<String>)> = vec![];
	let mut again = false;
	for act in plan(&here, &entries, &base) {
		match act {
			Act::Enter(path, file) => {
				agreed.push((path.clone(), Some(file.fingerprint.clone())));
				enter.insert(path, Some(Entry { fingerprint: file.fingerprint, size: file.size, time: file.time, machine: machine.clone() }));
			}
			Act::Leave(path) => {
				agreed.push((path.clone(), None));
				enter.insert(path, None);
			}
			Act::Agree(path, fingerprint) => agreed.push((path, fingerprint)),
			Act::Trash(path) => {
				let file = inside(core, project, &path)?;
				if file.exists() {
					core.deck.trash(&file)?;
				}
				agreed.push((path, None));
			}
			act @ (Act::Fetch(..) | Act::Both(..)) => {
				let both = matches!(act, Act::Both(..));
				let (Act::Fetch(path, entry) | Act::Both(path, entry)) = act else { continue };
				let label = format!("{project}/{path}");
				// too large to fetch unasked: it waits, named in the status, until the person asks
				if entry.size > large && !files.asked.lock().contains(&entry.fingerprint) {
					files.waiting.lock().insert(label, entry.size);
					continue;
				}
				let file = inside(core, project, &path)?;
				match fetch(core, cloud, key, &entry, &file, both.then(|| kept_name(&path, &machine_name)).as_deref()).await {
					Ok(true) => {
						files.waiting.lock().remove(&label);
						let took_ask = files.asked.lock().remove(&entry.fingerprint);
						if took_ask || wanted.get(&entry.fingerprint) == Some(&machine) {
							// it is here now: nobody need send it any more
							files.with(core, project, |open| {
								open.manifest
									.change(&BTreeMap::new(), &BTreeMap::from([(entry.fingerprint.clone(), None)]), &meta("A file arrived"))
									.map_err(|e| ApiError::failed(e.to_string()))?;
								Ok(())
							})?;
						}
						agreed.push((path, Some(entry.fingerprint.clone())));
						// a file kept under another name is new here: entered when next looked at
						again = again || both;
					}
					// the machine that has it has not sent its bytes yet: looked at again in a while
					Ok(false) => again = true,
					Err(e) => {
						core.sync.problem(core, format!("{label} could not be fetched: {e}"));
						again = true;
					}
				}
			}
		}
	}

	let changed = files.with(core, project, |open| {
		let changed = open.manifest.change(&enter, &BTreeMap::new(), &meta("Files changed")).map_err(|e| ApiError::failed(e.to_string()))?;
		for (path, fingerprint) in &agreed {
			let seen = open.seen.entry(path.clone()).or_default();
			seen.base = fingerprint.clone();
		}
		open.seen.retain(|_, seen| seen.file.is_some() || seen.base.is_some());
		persist(core, project, open)?;
		Ok(changed)
	})?;

	// the bytes the cloud lacks: every file here that the manifest names, unless it is large and
	// nobody has asked for it
	let (entries, wanted, sent) = files.with(core, project, |open| Ok((open.manifest.entries(), open.manifest.wanted(), open.sent.clone())))?;
	let mut to_send: Vec<(PathBuf, Entry)> = vec![];
	for (path, entry) in &entries {
		let mine = here.get(path).is_some_and(|file| file.fingerprint == entry.fingerprint);
		if mine
			&& !sent.contains(&entry.fingerprint)
			&& (entry.size <= large || wanted.contains_key(&entry.fingerprint))
			&& !to_send.iter().any(|(_, other)| other.fingerprint == entry.fingerprint)
		{
			to_send.push((root.join(path), entry.clone()));
		}
	}
	if !to_send.is_empty() {
		let done = send(core, cloud, key, &to_send).await?;
		files.with(core, project, |open| {
			open.sent.extend(done);
			persist(core, project, open)
		})?;
	}
	if changed || files.with(core, project, |open| Ok(core.sync.ledger.lock().ahead(&history(project), &open.manifest)))? {
		core.sync.touched(&history(project));
	}
	if again {
		// not at once: the other machine needs a moment to send
		let core = core.clone();
		let project = project.to_string();
		tokio::spawn(async move {
			tokio::time::sleep(Duration::from_secs(2)).await;
			core.sync.files.touched(&project);
		});
	}
	core.sync.tell(core);
	Ok(())
}

pub(crate) async fn bytes_to(core: &Core, method: reqwest::Method, address: &str, key: &str, body: Vec<u8>) -> ApiResult<(u16, Vec<u8>)> {
	let request = core.http.request(method, address).timeout(Duration::from_secs(300)).header("authorization", format!("Bearer {key}")).body(body);
	let answer = request.send().await.map_err(|e| ApiError::failed(format!("The cloud could not be reached: {e}")))?;
	let status = answer.status().as_u16();
	let bytes = answer.bytes().await.map_err(|e| ApiError::failed(format!("The cloud's answer broke off: {e}")))?;
	Ok((status, bytes.to_vec()))
}

/// Sends the files the cloud lacks, a part at a time. A part the cloud already has is not sent
/// again. Gives the fingerprints the cloud now holds whole.
async fn send(core: &Arc<Core>, cloud: &str, key: &str, files: &[(PathBuf, Entry)]) -> ApiResult<Vec<String>> {
	let names: Vec<&str> = files.iter().map(|(_, entry)| entry.fingerprint.as_str()).collect();
	let (status, asked) =
		super::ask(core, reqwest::Method::POST, &format!("{cloud}/api/blobs/have"), Some(key), Some(json!({ "fingerprints": names }))).await?;
	if status != 200 {
		return Err(super::said(status, &asked));
	}
	let part = rules().files.part;
	let mut done = vec![];
	for (path, entry) in files {
		// a file of no bytes has none to send: its fingerprint says all there is
		if entry.size == 0 || asked["have"].get(&entry.fingerprint).is_some() {
			done.push(entry.fingerprint.clone());
			continue;
		}
		let there: Vec<u64> = asked["parts"][&entry.fingerprint].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
		let count = entry.size.div_ceil(part).max(1);
		let mut broke = false;
		for index in (0..count).filter(|index| !there.contains(index)) {
			let reading = {
				let path = path.clone();
				tokio::task::spawn_blocking(move || read_part(&path, index * part, part))
			};
			let Ok(Ok(bytes)) = reading.await else {
				broke = true;
				break;
			};
			let (status, _) = bytes_to(core, reqwest::Method::PUT, &format!("{cloud}/api/blobs/{}/{index}", entry.fingerprint), key, bytes).await?;
			if status != 200 {
				broke = true;
				break;
			}
		}
		if broke {
			continue;
		}
		let (status, _) =
			super::ask(core, reqwest::Method::POST, &format!("{cloud}/api/blobs/{}", entry.fingerprint), Some(key), Some(json!({ "size": entry.size })))
				.await?;
		// refused when the file changed while it was being sent: it is entered and sent again when next looked at
		if status == 200 {
			done.push(entry.fingerprint.clone());
		}
	}
	Ok(done)
}

fn read_part(path: &Path, start: u64, most: u64) -> std::io::Result<Vec<u8>> {
	use std::io::{Seek, SeekFrom};
	let mut file = fs::File::open(path)?;
	file.seek(SeekFrom::Start(start))?;
	let mut bytes = Vec::new();
	file.take(most).read_to_end(&mut bytes)?;
	Ok(bytes)
}

/// Fetches a file's bytes into place: beside it first, checked against the fingerprint, then put
/// where it belongs. This machine's file is moved to `keep_as` first when both had changed.
/// False when the cloud does not hold the bytes yet.
async fn fetch(core: &Arc<Core>, cloud: &str, key: &str, entry: &Entry, into: &Path, keep_as: Option<&str>) -> ApiResult<bool> {
	let folder = into.parent().ok_or_else(|| ApiError::failed("a file has a folder"))?;
	fs::create_dir_all(folder)?;
	let name = into.file_name().and_then(|n| n.to_str()).unwrap_or("file");
	// hidden while it arrives, so it is not taken for a file of the project half way
	let beside = folder.join(format!(".{name}.arriving"));
	let part = rules().files.part;
	let mut out = fs::File::create(&beside)?;
	let mut sum = Sha256::new();
	let mut written = 0u64;
	// a file of no bytes is made here: there is nothing to fetch
	for index in 0..entry.size.div_ceil(part) {
		let (status, bytes) = bytes_to(core, reqwest::Method::GET, &format!("{cloud}/api/blobs/{}?part={index}", entry.fingerprint), key, vec![]).await?;
		if status != 200 {
			let _ = fs::remove_file(&beside);
			return if status == 404 { Ok(false) } else { Err(ApiError::failed(format!("the cloud answered {status}"))) };
		}
		use std::io::Write;
		sum.update(&bytes);
		out.write_all(&bytes)?;
		written += bytes.len() as u64;
	}
	let came_to: String = sum.finalize().iter().map(|b| format!("{b:02x}")).collect();
	if written != entry.size || came_to != entry.fingerprint {
		let _ = fs::remove_file(&beside);
		return Err(ApiError::failed("the bytes that came are not the file's"));
	}
	out.sync_data()?;
	if let (Some(keep_as), true) = (keep_as, into.exists()) {
		let kept = folder.join(Path::new(keep_as).file_name().unwrap_or_default());
		fs::rename(into, kept)?;
	}
	fs::rename(&beside, into)?;
	Ok(true)
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
