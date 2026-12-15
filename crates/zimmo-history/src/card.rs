//! A card in its history, as the spec's D.8 lays it out:
//!
//! ```text
//! LoroDoc per card
//!   "files" : LoroMap  path → LoroText      each part the manifest lists, as merging text
//!   "state" : LoroMap  key → JSON value
//! commit message: { "caller": Caller, "turn": "u9", "time": 1765150300000, "kind": "code" | "state" }
//! ```
//!
//! The files on disk stay the truth for a card's code: this history follows them, so a part can be
//! read back at any version, compared, and restored. The state lives here first and is written out
//! to `state.json` to read.

use crate::json::{from_loro, to_loro};
use crate::log::{self, HistoryError, Meta, Revision, Saved, broken};
use crate::unapply;
use loro::{Container, ExportMode, LoroDoc, LoroMap, LoroText, UpdateOptions, ValueOrContainer};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

#[path = "instances.rs"]
mod instances;
pub use instances::Opened;

const FILES: &str = "files";
const STATE: &str = "state";

/// What a change did to one file.
#[derive(Clone, Debug, PartialEq)]
pub struct FileChange {
	pub path: String,
	/// Lines added.
	pub added: usize,
	/// Lines removed.
	pub removed: usize,
}

/// What of a card to bring back.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Include {
	Code,
	State,
	Both,
}

pub struct CardHistory {
	doc: LoroDoc,
	saved: Saved,
}

impl CardHistory {
	/// A new history holding a card's parts and state.
	pub fn create(files: &BTreeMap<String, String>, state: &Map<String, Value>, meta: &Meta) -> Result<CardHistory, HistoryError> {
		let doc = LoroDoc::new();
		log::prepare(&doc);
		let history = CardHistory { doc, saved: Saved::default() };
		for (path, text) in files {
			history.write_file(path, Some(text))?;
		}
		for (key, value) in state {
			history.doc.get_map(STATE).insert(key, to_loro(value)).map_err(broken)?;
		}
		log::commit(&history.doc, &Meta { kind: "created".into(), summary: "Made".into(), ..meta.clone() });
		Ok(history)
	}

	/// A history read back from its file.
	pub fn load(bytes: &[u8]) -> Result<CardHistory, HistoryError> {
		let doc = log::load(bytes)?;
		let saved = Saved::all_of(&doc);
		Ok(CardHistory { doc, saved })
	}

	/// A replica made from what another holder of the same card exported (`export_all`).
	pub fn replica(update: &[u8]) -> Result<CardHistory, HistoryError> {
		let doc = LoroDoc::new();
		log::prepare(&doc);
		doc.import(update).map_err(broken)?;
		let saved = Saved::all_of(&doc);
		Ok(CardHistory { doc, saved })
	}

	// ---- reading

	/// Every part's text, by path.
	pub fn files(&self) -> BTreeMap<String, String> {
		files_of(&self.doc)
	}

	pub fn state(&self) -> Map<String, Value> {
		state_of(&self.doc)
	}

	/// The newest change's version.
	pub fn version(&self) -> String {
		log::revisions(&self.doc).last().map(|r| r.version.clone()).unwrap_or_default()
	}

	/// The newest change to the code: what a page asks for when it loads the card's parts.
	pub fn code_version(&self) -> String {
		log::revisions(&self.doc).iter().rev().find(|r| r.kind != "state").map(|r| r.version.clone()).unwrap_or_default()
	}

	/// The revisions, newest first; only code or only state when asked. One revision is what one
	/// agent changed in one turn, or what a person changed within a minute.
	pub fn revisions(&self, limit: usize, kind: Option<&str>) -> Vec<Revision> {
		let mut all = log::folded(log::revisions(&self.doc));
		all.reverse();
		all.retain(|r| match kind {
			Some("state") => r.kind == "state",
			Some("code") => r.kind != "state",
			_ => true,
		});
		all.truncate(limit);
		all
	}

	/// The version before a version; None for the first.
	pub fn version_before(&self, version: &str) -> Option<String> {
		let all = log::revisions(&self.doc);
		let folded = log::folded(all.clone());
		// a revision of several changes is compared with what stood before the first of them
		if let Some(at) = folded.iter().position(|r| r.version == version) {
			return at.checked_sub(1).map(|i| folded[i].version.clone());
		}
		let at = all.iter().position(|r| r.version == version)?;
		at.checked_sub(1).map(|i| all[i].version.clone())
	}

	/// The version that stood at a time (milliseconds): the newest change made then or before; None
	/// when the card had no change yet.
	pub fn version_at(&self, time: u64) -> Option<String> {
		log::revisions(&self.doc).into_iter().rfind(|r| r.time <= time).map(|r| r.version)
	}

	/// When a version was made, in milliseconds; None for a version not in this card's history.
	pub fn time_of(&self, version: &str) -> Option<u64> {
		log::revisions(&self.doc).into_iter().find(|r| r.version == version).map(|r| r.time)
	}

	/// The changes to the state made after `after` and up to `until` (milliseconds, both optional),
	/// oldest first, as deltas: each changed key with what it was before and after, the version made,
	/// when, and by whom. A key taken out is after: null.
	pub fn state_deltas(&self, after: Option<u64>, until: Option<u64>) -> Result<Vec<Value>, HistoryError> {
		let all = log::revisions(&self.doc);
		let mut deltas = vec![];
		let mut before: Option<Map<String, Value>> = None;
		for (at, revision) in all.iter().enumerate() {
			let inside = after.is_none_or(|after| revision.time > after) && until.is_none_or(|until| revision.time <= until);
			if revision.kind != "state" || !inside {
				before = None;
				continue;
			}
			let was = match before.take() {
				Some(was) => was,
				None => match at.checked_sub(1) {
					Some(previous) => state_of(&log::at(&self.doc, &all[previous].version)?),
					None => Map::new(),
				},
			};
			let now = state_of(&log::at(&self.doc, &revision.version)?);
			let mut keys: Vec<&String> = was.keys().chain(now.keys()).collect();
			keys.sort();
			keys.dedup();
			for key in keys {
				if was.get(key) != now.get(key) {
					deltas.push(json!({
						"version": revision.version, "time": revision.time, "by": revision.caller, "key": key,
						"before": was.get(key).cloned().unwrap_or(Value::Null), "after": now.get(key).cloned().unwrap_or(Value::Null),
					}));
				}
			}
			before = Some(now);
		}
		Ok(deltas)
	}

	/// The card's parts and state as they were at a version.
	pub fn state_at(&self, version: &str) -> Result<(BTreeMap<String, String>, Map<String, Value>), HistoryError> {
		let then = log::at(&self.doc, version)?;
		Ok((files_of(&then), state_of(&then)))
	}

	// ---- changing

	/// Sets parts to new texts (None removes one) as one change to the code. Parts that do not
	/// differ are left alone; nothing is committed when none does. Answers what changed.
	pub fn set_files(&mut self, files: &BTreeMap<String, Option<String>>, meta: &Meta) -> Result<Vec<FileChange>, HistoryError> {
		let now = self.files();
		let mut changes = vec![];
		for (path, text) in files {
			let before = now.get(path);
			if before == text.as_ref() {
				continue;
			}
			let (added, removed) = lines_changed(before.map(String::as_str).unwrap_or(""), text.as_deref().unwrap_or(""));
			self.write_file(path, text.as_deref())?;
			changes.push(FileChange { path: path.clone(), added, removed });
		}
		if changes.is_empty() {
			return Ok(changes);
		}
		let summary = if meta.summary.is_empty() { summarize_files(&changes) } else { meta.summary.clone() };
		let details = json!({ "files": changes.iter().map(|c| json!({ "path": c.path, "added": c.added, "removed": c.removed })).collect::<Vec<_>>() });
		log::commit(&self.doc, &Meta { kind: "code".into(), summary, details: Some(details), ..meta.clone() });
		Ok(changes)
	}

	/// Sets keys of the state (None removes one) as one change. Answers the keys that changed.
	pub fn set_state(&mut self, keys: &Map<String, Value>, removed: &[String], meta: &Meta) -> Result<Vec<String>, HistoryError> {
		let now = self.state();
		let state = self.doc.get_map(STATE);
		let mut changed = vec![];
		for (key, value) in keys {
			let mut value = value.clone();
			crate::pen::normalize(&mut value);
			if now.get(key) != Some(&value) {
				state.insert(key, to_loro(&value)).map_err(broken)?;
				changed.push(key.clone());
			}
		}
		for key in removed.iter().filter(|k| now.contains_key(*k)) {
			state.delete(key).map_err(broken)?;
			changed.push(key.clone());
		}
		if changed.is_empty() {
			return Ok(changed);
		}
		let summary = if meta.summary.is_empty() { format!("{} set", changed.join(", ")) } else { meta.summary.clone() };
		log::commit(&self.doc, &Meta { kind: "state".into(), summary, details: Some(json!({ "keys": changed })), ..meta.clone() });
		Ok(changed)
	}

	/// Brings the code, the state or both back to a version, as new changes on top. Answers the
	/// files and the keys that changed.
	pub fn restore(&mut self, version: &str, include: Include, meta: &Meta) -> Result<(Vec<FileChange>, Vec<String>), HistoryError> {
		let (then_files, then_state) = self.state_at(version)?;
		let (mut files, mut keys) = (vec![], vec![]);
		if include != Include::State {
			files = self.set_files(&to_set(&self.files(), &then_files), &Meta { summary: "Code restored".into(), ..meta.clone() })?;
		}
		if include != Include::Code {
			let now = self.state();
			let gone: Vec<String> = now.keys().filter(|k| !then_state.contains_key(*k)).cloned().collect();
			keys = self.set_state(&then_state, &gone, &Meta { summary: "State restored".into(), ..meta.clone() })?;
		}
		Ok((files, keys))
	}

	/// Takes back what one agent did to this card in one turn, where it still stands. What changed
	/// since is kept and named in the clashes.
	pub fn undo_turn(&mut self, agent: &str, turn: &str, meta: &Meta) -> Result<(Vec<FileChange>, Vec<String>, Vec<String>), HistoryError> {
		let all = log::revisions(&self.doc);
		let whole = |files: &BTreeMap<String, String>, state: &Map<String, Value>| json!({ "files": files, "state": state });
		let mut now = whole(&self.files(), &self.state());
		let mut clashes = vec![];
		for at in (0..all.len()).rev().filter(|i| all[*i].is_turn(agent, turn)) {
			let (files, state) = self.state_at(&all[at].version)?;
			let after = whole(&files, &state);
			let before = if at == 0 {
				json!({ "files": {}, "state": {} })
			} else {
				let (files, state) = self.state_at(&all[at - 1].version)?;
				whole(&files, &state)
			};
			now = unapply::from_card(&before, &after, now, &mut clashes);
		}
		let wanted_files: BTreeMap<String, String> =
			now["files"].as_object().map(|m| m.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect()).unwrap_or_default();
		let wanted_state = now["state"].as_object().cloned().unwrap_or_default();
		let files = self.set_files(&to_set(&self.files(), &wanted_files), &Meta { summary: "Turn undone".into(), ..meta.clone() })?;
		let gone: Vec<String> = self.state().keys().filter(|k| !wanted_state.contains_key(*k)).cloned().collect();
		let keys = self.set_state(&wanted_state, &gone, &Meta { summary: "Turn undone".into(), ..meta.clone() })?;
		Ok((files, keys, clashes))
	}

	/// Names a version, so it is kept when old history is folded away.
	pub fn label(&mut self, version: &str, label: &str, time: u64) -> Result<(), HistoryError> {
		log::label(&self.doc, version, label, time)
	}

	/// Writes one more detail beside a version: whether the card started with that code.
	pub fn note(&mut self, version: &str, key: &str, value: Value, time: u64) -> Result<(), HistoryError> {
		log::note(&self.doc, version, key, value, time)
	}

	// ---- the file, and other machines

	pub fn save(&mut self) -> Option<Vec<u8>> {
		self.saved.take(&self.doc)
	}

	pub fn snapshot(&mut self) -> Vec<u8> {
		self.saved.whole(&self.doc)
	}

	pub fn updates_since(&self, have: Option<&[u8]>) -> Result<Vec<u8>, HistoryError> {
		log::updates_since(&self.doc, have)
	}

	pub fn have(&self) -> Vec<u8> {
		self.doc.oplog_vv().encode()
	}

	/// Takes another machine's update: texts merge line by line, state key by key.
	pub fn import(&mut self, update: &[u8]) -> Result<(), HistoryError> {
		self.doc.import(update).map(|_| ()).map_err(|e| HistoryError(format!("That update is not for this card: {e}")))
	}

	/// The whole history, for another machine to start from.
	pub fn export_all(&self) -> Vec<u8> {
		self.doc.export(ExportMode::all_updates()).unwrap_or_default()
	}

	// ---- inside

	/// One part's text, on the document: changed where it differs, made when new, taken away on None.
	fn write_file(&self, path: &str, text: Option<&str>) -> Result<(), HistoryError> {
		let files = self.doc.get_map(FILES);
		match text {
			None => files.delete(path).map_err(broken),
			Some(text) => {
				let held = match files.get(path) {
					Some(ValueOrContainer::Container(Container::Text(held))) => held,
					_ => files.insert_container(path, LoroText::new()).map_err(broken)?,
				};
				held.update_by_line(text, UpdateOptions::default()).map_err(|e| HistoryError(format!("{path} could not be taken into the history: {e:?}")))
			}
		}
	}
}

fn files_of(doc: &LoroDoc) -> BTreeMap<String, String> {
	let files: LoroMap = doc.get_map(FILES);
	let mut out = BTreeMap::new();
	files.for_each(|path, held| {
		if let ValueOrContainer::Container(Container::Text(text)) = held {
			out.insert(path.to_string(), text.to_string());
		}
	});
	out
}

fn state_of(doc: &LoroDoc) -> Map<String, Value> {
	match from_loro(&doc.get_map(STATE).get_deep_value()) {
		Value::Object(fields) => fields,
		_ => Map::new(),
	}
}

/// What to hand `set_files` so the parts become `wanted`: each wanted text, and None for a part that goes.
fn to_set(now: &BTreeMap<String, String>, wanted: &BTreeMap<String, String>) -> BTreeMap<String, Option<String>> {
	let mut out: BTreeMap<String, Option<String>> = wanted.iter().map(|(k, v)| (k.clone(), Some(v.clone()))).collect();
	for path in now.keys().filter(|p| !wanted.contains_key(*p)) {
		out.insert(path.clone(), None);
	}
	out
}

fn summarize_files(changes: &[FileChange]) -> String {
	let names: Vec<&str> = changes.iter().take(3).map(|c| c.path.as_str()).collect();
	let more = if changes.len() > 3 { format!(" and {} more", changes.len() - 3) } else { String::new() };
	format!("Changed {}{more}", names.join(", "))
}

/// How many lines a change added and removed. The lines both texts share at their start and end
/// are set aside; what is left is matched line by line when it is small enough, and counted whole
/// when it is not.
fn lines_changed(before: &str, after: &str) -> (usize, usize) {
	let (old, new): (Vec<&str>, Vec<&str>) = (before.lines().collect(), after.lines().collect());
	let mut head = 0;
	while head < old.len() && head < new.len() && old[head] == new[head] {
		head += 1;
	}
	let mut tail = 0;
	while tail < old.len() - head && tail < new.len() - head && old[old.len() - 1 - tail] == new[new.len() - 1 - tail] {
		tail += 1;
	}
	let (old, new) = (&old[head..old.len() - tail], &new[head..new.len() - tail]);
	if old.len() * new.len() > 4_000_000 {
		return (new.len(), old.len());
	}
	// the longest run of lines the two share, in order
	let mut row = vec![0usize; new.len() + 1];
	for a in old {
		let mut diagonal = 0;
		for (j, b) in new.iter().enumerate() {
			let above = row[j + 1];
			row[j + 1] = if a == b { diagonal + 1 } else { above.max(row[j]) };
			diagonal = above;
		}
	}
	let shared = row[new.len()];
	(new.len() - shared, old.len() - shared)
}

impl crate::Synced for CardHistory {
	fn have(&self) -> Vec<u8> {
		CardHistory::have(self)
	}

	fn state(&self) -> Value {
		loro::ToJson::to_json_value(&self.doc.get_deep_value())
	}

	fn updates_since(&self, have: Option<&[u8]>) -> Result<Vec<u8>, HistoryError> {
		CardHistory::updates_since(self, have)
	}
}

#[cfg(test)]
#[path = "card_tests.rs"]
mod tests;
