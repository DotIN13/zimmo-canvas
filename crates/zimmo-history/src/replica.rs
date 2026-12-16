//! A history as the line between machines sees it (spec B.7): any history's Loro document, with
//! no knowledge of what it holds. The cloud keeps one of these for every history of a deck and
//! merges what machines send into it; the same few questions (what do you have, what am I missing,
//! take this) are asked of a canvas's or a card's history through `Synced`.
//!
//! A version here is a version vector, encoded: for each machine that ever changed the history,
//! how far its changes are held. It says what a holder has, and two of them say what one lacks.

use crate::log::{self, HistoryError, Saved, broken};
use loro::{ExportMode, LoroDoc, ToJson, VersionVector};
use serde_json::Value;

/// What the line asks of any history.
pub trait Synced {
	/// What this holder has.
	fn have(&self) -> Vec<u8>;
	/// Everything a holder that has `have` is missing; everything when it has nothing.
	fn updates_since(&self, have: Option<&[u8]>) -> Result<Vec<u8>, HistoryError>;
	/// All the history holds now, as JSON: two holders that have the same hold the same, and
	/// this is what is compared to see that they do.
	fn state(&self) -> Value;
}

/// What the line asks, answered by the Loro document a history keeps as `doc`.
macro_rules! synced {
	($history:ty) => {
		impl $crate::Synced for $history {
			fn have(&self) -> Vec<u8> {
				self.doc.oplog_vv().encode()
			}

			fn state(&self) -> serde_json::Value {
				loro::ToJson::to_json_value(&self.doc.get_deep_value())
			}

			fn updates_since(&self, have: Option<&[u8]>) -> Result<Vec<u8>, $crate::HistoryError> {
				$crate::log::updates_since(&self.doc, have)
			}
		}
	};
}
pub(crate) use synced;

pub struct Replica {
	doc: LoroDoc,
	saved: Saved,
}

impl Default for Replica {
	fn default() -> Self {
		Replica::new()
	}
}

impl Replica {
	/// A history that holds nothing yet.
	pub fn new() -> Replica {
		let doc = LoroDoc::new();
		log::prepare(&doc);
		Replica { doc, saved: Saved::default() }
	}

	/// A history read back from its file's pieces.
	pub fn load(bytes: &[u8]) -> Result<Replica, HistoryError> {
		let doc = log::load(bytes)?;
		let saved = Saved::all_of(&doc);
		Ok(Replica { doc, saved })
	}

	pub fn is_empty(&self) -> bool {
		self.doc.oplog_vv().is_empty()
	}

	/// Merges an update. True when it brought anything this history did not hold. An update that
	/// stands on changes not held yet brings nothing until they come: its sender is answered what
	/// is held and sends from there.
	pub fn take(&mut self, update: &[u8]) -> Result<bool, HistoryError> {
		let before = self.doc.oplog_vv();
		self.doc.import(update).map_err(|e| HistoryError(format!("That update could not be read: {e}")))?;
		Ok(self.doc.oplog_vv() != before)
	}

	/// The whole history as one update, for a holder that has none of it.
	pub fn whole(&self) -> Vec<u8> {
		self.doc.export(ExportMode::snapshot()).unwrap_or_default()
	}

	/// What the history holds now, as JSON: to compare two holders, never to change one.
	pub fn value(&self) -> Value {
		self.doc.get_deep_value().to_json_value()
	}

	/// What to append to the history's file since the last call; None when nothing is new.
	pub fn save(&mut self) -> Option<Vec<u8>> {
		self.saved.take(&self.doc)
	}

	/// The whole history as one piece, to rewrite its file.
	pub fn snapshot(&mut self) -> Vec<u8> {
		self.saved.whole(&self.doc)
	}
}

synced!(Replica);

fn vector(have: &[u8]) -> Result<VersionVector, HistoryError> {
	if have.is_empty() {
		return Ok(VersionVector::default());
	}
	VersionVector::decode(have).map_err(broken)
}

/// True when a holder that has `have` holds everything `other` does.
pub fn includes(have: &[u8], other: &[u8]) -> Result<bool, HistoryError> {
	Ok(vector(have)?.includes_vv(&vector(other)?))
}

/// True when two holders hold one history: some machine's changes are in both. Two histories made
/// apart under one name share none, and must not be merged into one.
pub fn related(have: &[u8], other: &[u8]) -> Result<bool, HistoryError> {
	let (have, other) = (vector(have)?, vector(other)?);
	Ok(have.iter().any(|(peer, _)| other.get(peer).is_some()))
}

/// What two holders hold between them: for each machine, the further of the two.
pub fn joined(have: &[u8], other: &[u8]) -> Result<Vec<u8>, HistoryError> {
	let mut both = vector(have)?;
	both.merge(&vector(other)?);
	Ok(both.encode())
}

/// How far an update reaches, as a version: to ask whether it belongs to a history before taking it.
pub fn reach_of(update: &[u8]) -> Result<Vec<u8>, HistoryError> {
	let meta = LoroDoc::decode_import_blob_meta(update, false).map_err(|e| HistoryError(format!("That update could not be read: {e}")))?;
	Ok(meta.partial_end_vv.encode())
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::{CanvasHistory, Edit, Meta};
	use serde_json::json;

	fn canvas() -> CanvasHistory {
		let pen = json!({ "version": "2.26", "children": [{ "type": "text", "id": "title", "content": "Plan", "x": 0, "y": 0 }] });
		CanvasHistory::create(&pen, &Meta { time: 1_000, kind: "canvas".into(), ..Meta::default() }).unwrap()
	}

	fn moved(history: &mut CanvasHistory, x: i64) {
		let edit = Edit::Set { id: "title".into(), key: "x".into(), value: Some(json!(x)) };
		history.edit(&[edit], &Meta { time: 2_000, kind: "canvas".into(), ..Meta::default() }).unwrap();
	}

	#[test]
	fn it_merges_what_it_is_sent_and_says_whether_anything_was_new() {
		let mut canvas = canvas();
		let mut held = Replica::new();
		assert!(held.is_empty());
		assert!(held.take(&canvas.export_all()).unwrap());
		assert!(!held.take(&canvas.export_all()).unwrap(), "the same update again brings nothing");
		let before = held.have();
		moved(&mut canvas, 40);
		assert!(held.take(&canvas.updates_since(Some(&before)).unwrap()).unwrap());
		assert_eq!(held.have(), canvas.have());
		assert!(includes(&held.have(), &before).unwrap() && !includes(&before, &held.have()).unwrap());
		assert_eq!(joined(&before, &held.have()).unwrap(), held.have());
	}

	#[test]
	fn an_update_that_stands_on_changes_not_held_brings_nothing_yet() {
		let mut canvas = canvas();
		let start = canvas.have();
		moved(&mut canvas, 40);
		let mut held = Replica::new();
		let later = canvas.updates_since(Some(&start)).unwrap();
		assert!(!held.take(&later).unwrap());
		assert!(held.is_empty());
		assert!(held.take(&canvas.updates_since(Some(&held.have())).unwrap()).unwrap());
		assert_eq!(held.have(), canvas.have());
	}

	#[test]
	fn it_comes_back_from_its_file() {
		let mut canvas = canvas();
		let mut held = Replica::new();
		held.take(&canvas.export_all()).unwrap();
		let mut file = held.snapshot();
		moved(&mut canvas, 40);
		held.take(&canvas.updates_since(Some(&held.have())).unwrap()).unwrap();
		file.extend(held.save().unwrap());
		assert!(held.save().is_none());
		let again = Replica::load(&file).unwrap();
		assert_eq!(again.have(), held.have());
		assert_eq!(again.value(), held.value());
	}

	#[test]
	fn two_histories_made_apart_are_not_one() {
		let (one, other) = (canvas(), canvas());
		assert!(!related(&one.have(), &other.have()).unwrap());
		let copy = CanvasHistory::replica(&one.export_all()).unwrap();
		assert!(related(&one.have(), &copy.have()).unwrap());
		assert!(related(&one.have(), &reach_of(&one.export_all()).unwrap()).unwrap());
		assert!(!related(&other.have(), &reach_of(&one.export_all()).unwrap()).unwrap());
	}
}
