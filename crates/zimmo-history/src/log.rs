//! What every history shares: who made each change, the list of revisions, versions to read back
//! at, names for versions, and how a history sits in its file.
//!
//! Who made a change is kept in Loro's own commit message, as the spec's B.4 says:
//! `{ "caller": …, "turn": "u9", "time": 1765150300000 }`, with the kind of change and a few words
//! on what it did. So the answer to "who changed what" travels wherever the history does, and two
//! machines that sync agree on it.

use loro::{ChangeMeta, ExportMode, Frontiers, ID, LoroDoc, VersionVector};
use serde_json::{Map, Value, json};
use std::ops::ControlFlow;

/// Why a history could not do what was asked.
#[derive(Clone, Debug, PartialEq)]
pub struct HistoryError(pub String);

impl std::fmt::Display for HistoryError {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		f.write_str(&self.0)
	}
}

impl std::error::Error for HistoryError {}

pub(crate) fn broken(e: impl std::fmt::Display) -> HistoryError {
	HistoryError(format!("The history could not be read or changed: {e}"))
}

/// Who made a change and what it was.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Meta {
	/// The caller, as the API writes one: `{ kind, id, … }`.
	pub caller: Value,
	/// The agent's turn, when an agent made it.
	pub turn: Option<String>,
	/// Epoch milliseconds.
	pub time: u64,
	/// "canvas", "code" or "state"; "created" for the first change.
	pub kind: String,
	/// What changed, in words.
	pub summary: String,
	/// Anything else worth keeping with the change: the files and their lines, the keys.
	pub details: Option<Value>,
}

impl Meta {
	fn message(&self) -> String {
		let mut out = Map::new();
		out.insert("caller".into(), self.caller.clone());
		if let Some(turn) = &self.turn {
			out.insert("turn".into(), json!(turn));
		}
		out.insert("time".into(), json!(self.time));
		out.insert("kind".into(), json!(self.kind));
		out.insert("summary".into(), json!(self.summary));
		if let Some(details) = &self.details {
			out.insert("details".into(), details.clone());
		}
		Value::Object(out).to_string()
	}
}

/// One change, as the API answers it.
#[derive(Clone, Debug, PartialEq)]
pub struct Revision {
	/// Counted from 1, oldest first.
	pub rev: u64,
	/// Names the state after this change.
	pub version: String,
	pub time: u64,
	pub caller: Value,
	pub turn: Option<String>,
	pub kind: String,
	pub summary: String,
	pub label: Option<String>,
	pub details: Option<Value>,
}

impl Revision {
	/// True when this agent made the change in this turn.
	pub fn is_turn(&self, agent: &str, turn: &str) -> bool {
		self.turn.as_deref() == Some(turn) && self.caller.get("id").and_then(Value::as_str) == Some(agent)
	}
}

/// The kind a commit carries when it only keeps the history's own books (a name for a version).
const BOOKKEEPING: &str = "mark";
const LABELS: &str = "labels";
const NOTES: &str = "notes";

/// Sets a history up to keep each commit as its own change, with its time.
pub(crate) fn prepare(doc: &LoroDoc) {
	doc.set_record_timestamp(true);
	// each commit is one change with one message: never folded into the one before
	doc.set_change_merge_interval(-1);
}

/// Commits what is pending as one change made by `meta`.
pub(crate) fn commit(doc: &LoroDoc, meta: &Meta) {
	doc.set_next_commit_message(&meta.message());
	doc.set_next_commit_timestamp((meta.time / 1000) as i64);
	doc.commit();
}

/// Says who makes the next commit, for a change something else commits (the undo manager).
pub(crate) fn stamp(doc: &LoroDoc, meta: &Meta) {
	doc.set_next_commit_message(&meta.message());
	doc.set_next_commit_timestamp((meta.time / 1000) as i64);
}

/// The version a change leaves: the id of its last operation.
fn version_of(change: &ChangeMeta) -> String {
	format!("{}@{}", change.id.counter + change.len as i32 - 1, change.id.peer)
}

/// The place in the history a version names.
pub(crate) fn frontiers_of(version: &str) -> Result<Frontiers, HistoryError> {
	let parsed = version.split_once('@').and_then(|(counter, peer)| Some(ID::new(peer.parse().ok()?, counter.parse().ok()?)));
	parsed.map(Frontiers::from_id).ok_or_else(|| HistoryError(format!("{version} is not a version")))
}

/// Every change, oldest first.
pub(crate) fn revisions(doc: &LoroDoc) -> Vec<Revision> {
	let heads: Vec<ID> = doc.oplog_frontiers().iter().collect();
	let mut found: Vec<(u32, Revision)> = vec![];
	let _ = doc.travel_change_ancestors(&heads, &mut |change: ChangeMeta| {
		let message: Value = change.message.as_deref().and_then(|m| serde_json::from_str(m).ok()).unwrap_or(Value::Null);
		let kind = message.get("kind").and_then(Value::as_str).unwrap_or("canvas");
		if kind != BOOKKEEPING {
			found.push((
				change.lamport,
				Revision {
					rev: 0,
					version: version_of(&change),
					time: message.get("time").and_then(Value::as_u64).unwrap_or(change.timestamp.max(0) as u64 * 1000),
					caller: message.get("caller").cloned().unwrap_or(Value::Null),
					turn: message.get("turn").and_then(Value::as_str).map(str::to_string),
					kind: kind.to_string(),
					summary: message.get("summary").and_then(Value::as_str).unwrap_or_default().to_string(),
					label: None,
					details: message.get("details").cloned(),
				},
			));
		}
		ControlFlow::Continue(())
	});
	// oldest first; changes made side by side on two machines fall in by time
	found.sort_by(|a, b| (a.0, a.1.time, &a.1.version).cmp(&(b.0, b.1.time, &b.1.version)));
	let labels = doc.get_map(LABELS).get_deep_value();
	let notes = doc.get_map(NOTES).get_deep_value();
	let field = |map: &loro::LoroValue, version: &str| -> Option<String> {
		match map {
			loro::LoroValue::Map(fields) => match fields.get(version) {
				Some(loro::LoroValue::String(s)) => Some(s.to_string()),
				_ => None,
			},
			_ => None,
		}
	};
	found
		.into_iter()
		.enumerate()
		.map(|(i, (_, mut revision))| {
			revision.rev = i as u64 + 1;
			revision.label = field(&labels, &revision.version);
			if let Some(noted) = field(&notes, &revision.version).and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
				let mut details = revision.details.take().and_then(|d| d.as_object().cloned()).unwrap_or_default();
				details.extend(noted.as_object().cloned().unwrap_or_default());
				revision.details = Some(Value::Object(details));
			}
			revision
		})
		.collect()
}

/// How long a person's changes of one kind count as one revision.
const ONE_SITTING: u64 = 60_000;

/// Folds changes into revisions as a card counts them (spec D.8): what one agent changed in one
/// turn, or what a person changed within 60 seconds, is one revision, named by its newest version.
/// A version the person named stays a revision of its own. Oldest first, in and out.
pub(crate) fn folded(all: Vec<Revision>) -> Vec<Revision> {
	let mut out: Vec<Revision> = vec![];
	let mut started = 0;
	for revision in all {
		let joins = out.last().is_some_and(|last| {
			let same_hand = last.kind == revision.kind && last.caller == revision.caller && last.label.is_none() && last.kind != "created";
			same_hand
				&& match (&last.turn, &revision.turn) {
					(Some(a), Some(b)) => a == b,
					(None, None) => revision.time.saturating_sub(started) <= ONE_SITTING,
					_ => false,
				}
		});
		if !joins {
			started = revision.time;
			out.push(revision);
			continue;
		}
		let Some(last) = out.last_mut() else { continue };
		let mut details = last.details.take().and_then(|d| d.as_object().cloned()).unwrap_or_default();
		for (key, value) in revision.details.as_ref().and_then(Value::as_object).cloned().unwrap_or_default() {
			match (key.as_str(), details.get_mut(&key)) {
				// a file changed twice is listed once, its lines summed
				("files", Some(Value::Array(files))) => {
					for file in value.as_array().cloned().unwrap_or_default() {
						match files.iter_mut().find(|f| f.get("path") == file.get("path")) {
							Some(known) => {
								for count in ["added", "removed"] {
									known[count] = json!(known[count].as_u64().unwrap_or(0) + file[count].as_u64().unwrap_or(0));
								}
							}
							None => files.push(file),
						}
					}
				}
				("keys", Some(Value::Array(keys))) => {
					for one in value.as_array().cloned().unwrap_or_default() {
						if !keys.contains(&one) {
							keys.push(one);
						}
					}
				}
				_ => {
					details.insert(key, value);
				}
			}
		}
		let rev = last.rev;
		*last = Revision { rev, details: Some(Value::Object(details)), ..revision };
	}
	for (i, revision) in out.iter_mut().enumerate() {
		revision.rev = i as u64 + 1;
	}
	out
}

/// A copy of the history as it stood at a version, to read.
pub(crate) fn at(doc: &LoroDoc, version: &str) -> Result<LoroDoc, HistoryError> {
	doc.fork_at(&frontiers_of(version)?).map_err(broken)
}

/// Names a version.
pub(crate) fn label(doc: &LoroDoc, version: &str, label: &str, time: u64) -> Result<(), HistoryError> {
	frontiers_of(version)?;
	doc.get_map(LABELS).insert(version, label).map_err(broken)?;
	commit(doc, &Meta { kind: BOOKKEEPING.into(), time, ..Meta::default() });
	Ok(())
}

/// Writes one more detail beside a version (whether a card started with that code, say).
pub(crate) fn note(doc: &LoroDoc, version: &str, key: &str, value: Value, time: u64) -> Result<(), HistoryError> {
	frontiers_of(version)?;
	let notes = doc.get_map(NOTES);
	let mut noted: Map<String, Value> = match notes.get(version).and_then(|v| v.into_value().ok()) {
		Some(loro::LoroValue::String(s)) => serde_json::from_str(&s).unwrap_or_default(),
		_ => Map::new(),
	};
	noted.insert(key.to_string(), value);
	notes.insert(version, Value::Object(noted).to_string()).map_err(broken)?;
	commit(doc, &Meta { kind: BOOKKEEPING.into(), time, ..Meta::default() });
	Ok(())
}

// ---- a history in its file, and what a replica is missing

/// Remembers what has been written out, so saving a change is an append.
#[derive(Default)]
pub(crate) struct Saved(VersionVector);

impl Saved {
	pub fn all_of(doc: &LoroDoc) -> Self {
		Saved(doc.oplog_vv())
	}

	/// What was added since the last call, framed to append to the file; None when nothing was.
	pub fn take(&mut self, doc: &LoroDoc) -> Option<Vec<u8>> {
		let now = doc.oplog_vv();
		if now == self.0 {
			return None;
		}
		let bytes = doc.export(ExportMode::updates(&self.0)).ok()?;
		self.0 = now;
		Some(frame(&bytes))
	}

	/// The whole history as one framed piece, to rewrite the file.
	pub fn whole(&mut self, doc: &LoroDoc) -> Vec<u8> {
		self.0 = doc.oplog_vv();
		frame(&doc.export(ExportMode::snapshot()).unwrap_or_default())
	}
}

/// Everything a replica that has `have` (its version vector, encoded) is missing; everything when
/// it has nothing.
pub(crate) fn updates_since(doc: &LoroDoc, have: Option<&[u8]>) -> Result<Vec<u8>, HistoryError> {
	let from = match have {
		Some(bytes) if !bytes.is_empty() => VersionVector::decode(bytes).map_err(broken)?,
		_ => VersionVector::default(),
	};
	doc.export(ExportMode::updates(&from)).map_err(broken)
}

/// One piece of a history's file: its length, then its bytes. A file is pieces one after another.
fn frame(bytes: &[u8]) -> Vec<u8> {
	let mut out = Vec::with_capacity(bytes.len() + 4);
	out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
	out.extend_from_slice(bytes);
	out
}

/// The pieces of a history's file. A torn last write is dropped: what came before it is whole.
pub(crate) fn unframe(mut bytes: &[u8]) -> Result<Vec<Vec<u8>>, HistoryError> {
	let mut chunks = vec![];
	while let Some((head, rest)) = bytes.split_at_checked(4) {
		let length = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
		let Some((chunk, rest)) = rest.split_at_checked(length) else { break };
		chunks.push(chunk.to_vec());
		bytes = rest;
	}
	if chunks.is_empty() {
		return Err(HistoryError("The history's file is empty".into()));
	}
	Ok(chunks)
}

/// A history read from its file's pieces.
pub(crate) fn load(bytes: &[u8]) -> Result<LoroDoc, HistoryError> {
	let doc = LoroDoc::new();
	prepare(&doc);
	doc.import_batch(&unframe(bytes)?).map_err(broken)?;
	Ok(doc)
}
