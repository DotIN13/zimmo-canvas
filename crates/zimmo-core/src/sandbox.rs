//! The agents' sandbox (spec 3.23): with Settings > Agents > Sandbox on, an agent works in the
//! deck, the system's temporary folders and the folders the person listed (read only, or read and
//! write), and never in a path the person blocked. Off by default, when anything on the server is
//! open to agents (principle 2).
//!
//! The rules are enforced in layers: the core refuses an agent's call that names a `file:///` path
//! outside them (here, before any call runs); each runtime is started with them (runtimes.rs), and
//! the Claude adapter hands them to Claude Code's file tools and to the system's sandbox for shell
//! commands (sidecar/claude/sandbox.ts); the agent is told them and asked to stay inside. The person's own
//! MCP servers do not run for a sandboxed agent, and an app's start command runs only once the
//! person allowed it (apps.rs). The list is the person's alone: agents cannot change it.

use crate::api::{ApiError, ApiResult, Caller, Changes, Who};
use crate::{Core, files, settings};
use serde_json::{Value, json};
use std::path::{Component, Path, PathBuf};

/// What the core keeps in `.zc/`, blocked for a sandboxed agent even before it exists.
const CORE_FILES: &[&str] = &[
	"accounts.json", "apps", "asked", "browser", "core.sqlite", "documents", "home.loro", "keys", "logs", "moves.json", "pdfkeys.json", "people", "pictures", "tasks", "trash",
];

/// What in `.zc/` a sandboxed agent may still use: the skills and references it reads, and the
/// sign-in folders, of which only its own account's is left open.
const OPEN_IN_ZC: &[&str] = &["skills", "reference", "logins"];

/// What an agent may do in a listed folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
	Read,
	Write,
	Block,
}

impl Access {
	fn of(word: &str) -> Option<Access> {
		match word {
			"read" => Some(Access::Read),
			"write" => Some(Access::Write),
			"block" => Some(Access::Block),
			_ => None,
		}
	}
	fn word(self) -> &'static str {
		match self {
			Access::Read => "read",
			Access::Write => "write",
			Access::Block => "block",
		}
	}
}

/// The rules in force while the sandbox is on.
#[derive(Clone, Debug, PartialEq)]
pub struct Rules {
	/// The deck: always read and write.
	pub deck: PathBuf,
	/// The system's temporary folders: always read and write.
	pub temp: Vec<PathBuf>,
	/// The person's home folder, which is closed to commands but for what is listed.
	pub home: Option<PathBuf>,
	/// The folders the person listed, and the paths they blocked.
	pub folders: Vec<(PathBuf, Access)>,
}

/// The system's temporary folders, each spelling a path may arrive by.
pub fn temp_folders() -> Vec<PathBuf> {
	let mut found = vec![std::env::temp_dir()];
	if cfg!(unix) {
		found.push(PathBuf::from("/tmp"));
	}
	if cfg!(target_os = "macos") {
		found.push(PathBuf::from("/private/tmp"));
	}
	let mut out: Vec<PathBuf> = vec![];
	for path in found {
		let path = clean(&path);
		for spelling in [path.clone(), std::fs::canonicalize(&path).map(|real| clean(&real)).unwrap_or(path)] {
			if !out.contains(&spelling) {
				out.push(spelling);
			}
		}
	}
	out
}

/// The person's home folder on this server: HOME, or USERPROFILE on Windows.
pub fn home() -> Option<PathBuf> {
	std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).filter(|home| home.is_absolute()).map(|home| clean(&home))
}

/// A path written as the server writes it, with no `.` parts and no separator at its end.
pub fn clean(path: &Path) -> PathBuf {
	let mut out = PathBuf::new();
	for part in path.components() {
		match part {
			Component::CurDir => {}
			Component::ParentDir => {
				out.pop();
			}
			other => out.push(other.as_os_str()),
		}
	}
	out
}

/// Whether `path` is `folder` or lies inside it; letter case is ignored on Windows and macOS,
/// whose disks ignore it by default.
pub fn inside(path: &Path, folder: &Path) -> bool {
	if cfg!(any(windows, target_os = "macos")) {
		let lower = |p: &Path| PathBuf::from(p.to_string_lossy().to_lowercase());
		lower(path).starts_with(lower(folder))
	} else {
		path.starts_with(folder)
	}
}

/// The rules, when the sandbox is on.
pub fn rules(core: &Core) -> Option<Rules> {
	let settings = settings::read(core);
	if settings["agents"]["sandbox"]["on"] != true {
		return None;
	}
	let folders = settings["agents"]["sandbox"]["folders"]
		.as_array()
		.into_iter()
		.flatten()
		.filter_map(|one| Some((clean(Path::new(one["path"].as_str()?)), Access::of(one["access"].as_str()?)?)))
		.collect();
	Some(Rules { deck: clean(&core.deck.root), temp: temp_folders(), home: home(), folders })
}

/// The rules for one agent: its own settings can narrow the folder list (`folders`, a list of the
/// listed folders it may use; null for all of them), never widen it. Blocked paths stay blocked.
/// The deck's sign-ins are blocked as well, though the deck is open: the API keys (`.zc/keys`) and
/// every account's sign-in folder (`.zc/logins/<id>`) but the one paying for this agent, which its
/// runtime reads its own credentials from.
pub fn rules_for(core: &Core, agent: &str) -> Option<Rules> {
	let mut rules = rules(core)?;
	let record = crate::agents::record(core, agent);
	if let Some(kept) = record.as_ref().and_then(|record| record["folders"].as_array().cloned()) {
		let kept: Vec<PathBuf> = kept.iter().filter_map(Value::as_str).map(|path| clean(Path::new(path))).collect();
		rules.folders.retain(|(path, access)| *access == Access::Block || kept.contains(path));
	}
	let own = record
		.as_ref()
		.and_then(|record| record["account"].as_str().and_then(|id| crate::agents::accounts::find(core, id)))
		.and_then(|account| account["folder"].as_str().map(|folder| clean(Path::new(folder))));
	// the core's own files are blocked too, or an agent could write its way out of the sandbox
	// (its settings, the apps allowed to run, the accounts): everything in .zc but the skills and
	// references agents read, and the sign-in folders, judged one by one below
	let zc = core.deck.own();
	let mut kept: Vec<PathBuf> = std::fs::read_dir(&zc).into_iter().flatten().flatten().map(|entry| clean(&entry.path())).collect();
	kept.extend(CORE_FILES.iter().map(|name| clean(&zc.join(name))));
	kept.sort();
	kept.dedup();
	for path in kept {
		if !path.file_name().and_then(|name| name.to_str()).is_some_and(|name| OPEN_IN_ZC.contains(&name)) {
			rules.folders.push((path, Access::Block));
		}
	}
	for entry in std::fs::read_dir(zc.join("logins")).into_iter().flatten().flatten() {
		let folder = clean(&entry.path());
		if own.as_ref() != Some(&folder) {
			rules.folders.push((folder, Access::Block));
		}
	}
	Some(rules)
}

/// Where a path really leads: its nearest folder that exists, links followed, with the rest of the
/// path after it, so a file not made yet is judged where it would land.
fn real_path(path: &Path) -> Option<PathBuf> {
	let mut rest = Vec::new();
	let mut at = path;
	loop {
		if let Ok(real) = std::fs::canonicalize(at) {
			return Some(clean(&rest.iter().rev().fold(real, |path: PathBuf, part| path.join(part))));
		}
		rest.push(at.file_name()?.to_owned());
		at = at.parent()?;
	}
}

/// What an agent may set as its own folders: null, or paths, each written whole.
pub fn check_agent_folders(value: &Value) -> ApiResult<()> {
	if value.is_null() {
		return Ok(());
	}
	let paths = value.as_array().ok_or_else(|| ApiError::bad_args("folders is a list of the listed folders the agent may use, or null for all of them"))?;
	if let Some(bad) = paths.iter().find(|path| !path.as_str().is_some_and(|path| Path::new(path).is_absolute())) {
		return Err(ApiError::bad_args(format!("{bad} is not a whole path on the server")));
	}
	Ok(())
}

impl Rules {
	/// Whether an agent may read (or, with `write`, write) a path, or why not.
	pub fn allows(&self, path: &Path, write: bool) -> Result<(), String> {
		let path = clean(path);
		// what is spelled through a link is judged where it really leads, too
		let real = real_path(&path);
		let spellings: Vec<&Path> = std::iter::once(path.as_path()).chain(real.as_deref()).collect();
		if let Some((blocked, _)) = self.folders.iter().find(|(folder, access)| *access == Access::Block && spellings.iter().any(|one| inside(one, folder))) {
			return Err(format!("{} is blocked for agents in Settings, under Agents", blocked.display()));
		}
		let writable =
			std::iter::once(&self.deck).chain(&self.temp).chain(self.folders.iter().filter(|(_, access)| *access == Access::Write).map(|(folder, _)| folder));
		if spellings.iter().all(|one| writable.clone().any(|folder| inside(one, folder))) {
			return Ok(());
		}
		let readable = self.folders.iter().any(|(folder, access)| *access == Access::Read && spellings.iter().all(|one| inside(one, folder)));
		match (readable, write) {
			(true, false) => Ok(()),
			(true, true) => Err(format!("{} is read only for agents in Settings, under Agents", path.display())),
			_ => Err(format!("{} is outside the folders agents may use: the person adds folders in Settings, under Agents", path.display())),
		}
	}

	/// The rules as a runtime is started with them.
	pub fn to_json(&self) -> Value {
		let text = |path: &PathBuf| json!(path.display().to_string());
		json!({
			"deck": text(&self.deck),
			"temp": self.temp.iter().map(text).collect::<Vec<_>>(),
			"home": self.home.as_ref().map(text),
			"folders": self.folders.iter().map(|(path, access)| json!({ "path": path.display().to_string(), "access": access.word() })).collect::<Vec<_>>(),
		})
	}
}

/// Checks the folder list as Settings is changed: absolute paths, a folder for read or write that
/// exists, no root of a disk, the deck not listed (it is always open), and each path once.
pub fn check_folders(folders: &Value) -> ApiResult<()> {
	if folders.is_null() {
		return Ok(());
	}
	let list = folders.as_array().ok_or_else(|| ApiError::bad_args("agents.sandbox.folders is a list of { path, access }"))?;
	let mut seen: Vec<PathBuf> = vec![];
	for one in list {
		let path = one["path"].as_str().map(str::trim).filter(|path| !path.is_empty()).ok_or_else(|| ApiError::bad_args("each folder has a path"))?;
		let access =
			one["access"].as_str().and_then(Access::of).ok_or_else(|| ApiError::bad_args("each folder's access is \"read\", \"write\" or \"block\""))?;
		let path = Path::new(path);
		if !path.is_absolute() {
			return Err(ApiError::bad_args(format!("{} is not a whole path on the server", path.display())));
		}
		let path = clean(path);
		if path.parent().is_none() {
			return Err(ApiError::bad_args(format!("{} is the root of a disk: list a folder inside it", path.display())));
		}
		if access != Access::Block && !path.is_dir() {
			return Err(ApiError::not_found(format!("the folder {}", path.display())));
		}
		if seen.contains(&path) {
			return Err(ApiError::bad_args(format!("{} is listed twice", path.display())));
		}
		seen.push(path);
	}
	Ok(())
}

/// The `file:///` URLs a call's arguments name, at any depth.
fn file_urls(args: &Value, out: &mut Vec<String>) {
	match args {
		Value::String(text) if text.starts_with("file://") => out.push(text.clone()),
		Value::Array(items) => items.iter().for_each(|item| file_urls(item, out)),
		Value::Object(fields) => fields.values().for_each(|value| file_urls(value, out)),
		_ => {}
	}
}

/// Refuses an agent's call that names a file outside its folders, before the call runs. A call
/// that changes the deck needs each file it names to be writable; any other, readable.
pub fn check_call(core: &Core, name: &str, args: &Value, caller: &Caller, changes: Changes) -> ApiResult<()> {
	if caller.kind != Who::Agent {
		return Ok(());
	}
	let mut urls = vec![];
	file_urls(args, &mut urls);
	if urls.is_empty() {
		return Ok(());
	}
	let Some(rules) = caller.id.as_deref().and_then(|agent| rules_for(core, agent)) else { return Ok(()) };
	let write = changes != Changes::None;
	for url in urls {
		let path = files::outside_path(&url).ok_or_else(|| ApiError::bad_args(format!("{url} is not a file:/// URL of the server")))?;
		rules.allows(&path, write).map_err(|why| ApiError::refused(format!("{name}: {why}")))?;
	}
	Ok(())
}

#[cfg(test)]
#[path = "sandbox_tests.rs"]
mod tests;
