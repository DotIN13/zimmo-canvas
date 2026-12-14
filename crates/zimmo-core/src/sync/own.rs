//! The person's settings and workspace, and the deck's pins of its apps (D.15), on the line
//! (spec B.7).
//!
//! A machine keeps each as one JSON file, and goes on doing so: the file is what the core reads.
//! Beside each the line keeps a history (zimmo_history::TreeHistory, `.zc/sync/own/<what>.loro`)
//! of the part that is the person's on every machine, leaf by leaf. Whenever the line asks to see
//! the history it is first brought level with the file, so a change made by any call, or by hand,
//! is in it; what comes from another machine is merged into the history and the file is then
//! written from it. Two machines that changed different things apart keep both.
//!
//! What says how one machine is set up never goes: its folders, its sandbox, whether it syncs
//! (`settings::shared` and `workspace::shared` say which part does).

use crate::api::{ApiError, ApiResult};
use crate::{Core, now, settings, workspace};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use zimmo_history::{Meta, Replica, Synced, TreeHistory};

/// The names the person's own histories go by on the line. One account is one person, so the
/// name does not say who: each machine keeps them under whatever it calls its person.
pub const SETTINGS: &str = "person/settings";
pub const WORKSPACE: &str = "person/workspace";
pub const NOTIFICATIONS: &str = "person/notifications";

/// Which of the files.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum What {
	Settings,
	Workspace,
	/// apps.json: which commit of each app to run.
	Apps,
}

impl What {
	fn word(self) -> &'static str {
		match self {
			What::Settings => "settings",
			What::Workspace => "workspace",
			What::Apps => "apps",
		}
	}

	/// The part of the file the line carries, as it is now.
	fn shared(self, core: &Core) -> Value {
		match self {
			What::Settings => settings::shared(core),
			What::Workspace => workspace::shared(core),
			What::Apps => crate::apps_git::shared(core),
		}
	}

	/// Writes that part into the file, and tells the pages.
	fn take(self, core: &Arc<Core>, shared: &Value) -> ApiResult<()> {
		match self {
			What::Settings => settings::take_shared(core, shared),
			What::Workspace => workspace::take_shared(core, shared),
			What::Apps => crate::apps_git::take_shared(core, shared),
		}
	}
}

#[derive(Default)]
pub struct Own {
	/// Held from reading the file to writing it, so the file and its history move together.
	held: Mutex<HashMap<What, TreeHistory>>,
}

fn failed(e: zimmo_history::HistoryError) -> ApiError {
	ApiError::failed(e.to_string())
}

fn meta(summary: &str) -> Meta {
	Meta { caller: json!({ "kind": "core" }), time: now(), summary: summary.to_string(), ..Meta::default() }
}

impl Own {
	fn file(core: &Core, what: What) -> PathBuf {
		core.sync.folder.join("own").join(format!("{}.loro", what.word()))
	}

	/// The history of one of them, read from its file the first time.
	fn history<'a>(held: &'a mut HashMap<What, TreeHistory>, core: &Core, what: What) -> &'a mut TreeHistory {
		held.entry(what).or_insert_with(|| fs::read(Self::file(core, what)).ok().and_then(|bytes| TreeHistory::load(&bytes).ok()).unwrap_or_default())
	}

	/// Appends what a history gained to its file; `whole` writes the file afresh.
	fn write(core: &Core, what: What, history: &mut TreeHistory, whole: bool) -> ApiResult<()> {
		let file = Self::file(core, what);
		if let Some(folder) = file.parent() {
			fs::create_dir_all(folder)?;
		}
		if whole || !file.is_file() {
			fs::write(&file, history.snapshot())?;
		} else if let Some(more) = history.save() {
			fs::OpenOptions::new().append(true).open(&file)?.write_all(&more)?;
		}
		Ok(())
	}

	/// Shows one of them to the line, level with its file.
	pub(crate) fn on_line<T>(&self, core: &Core, what: What, run: impl FnOnce(&dyn Synced) -> T) -> ApiResult<T> {
		let mut held = self.held.lock();
		let shared = what.shared(core);
		let history = Self::history(&mut held, core, what);
		if history.set(&shared, &meta("changed on this machine")).map_err(failed)? {
			Self::write(core, what, history, false)?;
		}
		Ok(run(history))
	}

	/// Takes another machine's changes: merged with what this machine changed since, and the
	/// file written from the result. One that arrives takes the place of whatever was here.
	pub(crate) fn take_from_line(&self, core: &Arc<Core>, what: What, update: &[u8], arrives: bool) -> ApiResult<()> {
		let mut held = self.held.lock();
		if arrives {
			let mut replica = Replica::new();
			if !replica.take(update).map_err(failed)? {
				return Err(ApiError::new("behind", format!("the changes to the {} stand on others this machine does not hold", what.word())));
			}
			let mut fresh = TreeHistory::load(&replica.snapshot()).map_err(failed)?;
			Self::write(core, what, &mut fresh, true)?;
			held.insert(what, fresh);
		} else {
			let shared = what.shared(core);
			let history = Self::history(&mut held, core, what);
			history.set(&shared, &meta("changed on this machine")).map_err(failed)?;
			history.import(update).map_err(failed)?;
			Self::write(core, what, history, false)?;
		}
		let value = Self::history(&mut held, core, what).value();
		what.take(core, &value)
	}

	/// Drops the history kept beside the file, so the cloud's can take its place. The file stays
	/// until the one that arrives is written over its shared part.
	pub(crate) fn set_aside(&self, core: &Core, what: What) -> ApiResult<()> {
		let mut held = self.held.lock();
		held.remove(&what);
		let file = Self::file(core, what);
		if file.is_file() {
			fs::remove_file(file)?;
		}
		Ok(())
	}
}

#[cfg(test)]
#[path = "own_tests.rs"]
mod tests;
