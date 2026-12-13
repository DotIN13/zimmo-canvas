//! A document's text in a history the core and its pages share (spec D.11): one LoroText, "text".
//! Each page holds a replica; what a page types arrives as a Loro update and is merged here, and the
//! file is written from the merged text. A write to the file that no page made is taken in as one
//! change, the smallest one that turns the text into the file's, marked with who made it.
//!
//! What a page is missing is answered as pieces, in the order they happened: a page's own typing
//! with no writer, a write from outside with its writer, so the page shows each outside change as
//! edits to review while the rest merges quietly. A write from outside keeps its writer for pages
//! that were open when it came, and for the first page to get it when none was (a change made while
//! the document was closed); a page opened later gets it as part of the text, already reviewed. The pieces are kept in memory; one that comes
//! first stands for everything before it (the history as it was read in), so a page that has
//! nothing gets the text whole, then whatever came after.
//!
//! ```text
//! LoroDoc per document
//!   "text" : LoroText      the file's own characters
//! commit message: { "caller", "turn", "time", "kind": "typed" | "outside" | "restore", "summary" }
//! ```

use crate::log::{self, HistoryError, Meta, Saved, broken};
use loro::{ExportMode, LoroDoc, VersionVector};
use serde_json::Value;

/// How many pieces are kept before the oldest are folded into one.
const MOST_PIECES: usize = 600;

/// What a page is missing, one change at a time: the update, and who made it when it was a write
/// the pages did not make.
#[derive(Clone, Debug)]
pub struct TextPiece {
	pub update: Vec<u8>,
	pub by: Option<Value>,
}

struct Piece {
	update: Vec<u8>,
	/// The history's version once this piece was in.
	after: VersionVector,
	by: Option<Value>,
	/// Some page has had it.
	delivered: bool,
}

pub struct TextHistory {
	doc: LoroDoc,
	saved: Saved,
	pieces: Vec<Piece>,
}

impl TextHistory {
	/// A new history holding a text, as one change by `meta`'s caller.
	pub fn create(text: &str, meta: &Meta) -> TextHistory {
		let doc = LoroDoc::new();
		log::prepare(&doc);
		if !text.is_empty() {
			let _ = doc.get_text("text").insert(0, text);
		}
		log::commit(&doc, meta);
		let mut history = TextHistory { doc, saved: Saved::default(), pieces: vec![] };
		history.fold();
		history
	}

	pub fn load(bytes: &[u8]) -> Result<TextHistory, HistoryError> {
		let doc = log::load(bytes)?;
		let saved = Saved::all_of(&doc);
		let mut history = TextHistory { doc, saved, pieces: vec![] };
		history.fold();
		Ok(history)
	}

	/// The first piece stands for everything so far: the whole history.
	fn fold(&mut self) {
		let update = self.doc.export(ExportMode::snapshot()).unwrap_or_default();
		self.pieces = vec![Piece { update, after: self.doc.oplog_vv(), by: None, delivered: true }];
	}

	fn record(&mut self, before: &VersionVector, by: Option<Value>) {
		let after = self.doc.oplog_vv();
		if &after == before {
			return;
		}
		let update = self.doc.export(ExportMode::updates(before)).unwrap_or_default();
		self.pieces.push(Piece { update, after, by, delivered: false });
		if self.pieces.len() > MOST_PIECES {
			self.fold();
		}
	}

	pub fn text(&self) -> String {
		self.doc.get_text("text").to_string()
	}

	/// The history's version vector, encoded, as a page says what it has.
	pub fn version(&self) -> Vec<u8> {
		self.doc.oplog_vv().encode()
	}

	/// A page's update merged in. Answers whether the text changed.
	pub fn import(&mut self, update: &[u8]) -> Result<bool, HistoryError> {
		let (before, was) = (self.doc.oplog_vv(), self.text());
		self.doc.import(update).map_err(broken)?;
		self.record(&before, None);
		Ok(self.text() != was)
	}

	/// The text made `next` by the smallest change, as one change by `meta`'s caller; `by` is who
	/// made it when the pages did not (a write from outside), so the pages show it to review.
	/// Answers whether anything changed.
	pub fn set_text(&mut self, next: &str, meta: &Meta, by: Option<Value>) -> Result<bool, HistoryError> {
		let now = self.text();
		if now == next {
			return Ok(false);
		}
		let (a, b): (Vec<char>, Vec<char>) = (now.chars().collect(), next.chars().collect());
		let mut head = 0;
		while head < a.len() && head < b.len() && a[head] == b[head] {
			head += 1;
		}
		let mut tail = 0;
		while tail < a.len() - head && tail < b.len() - head && a[a.len() - 1 - tail] == b[b.len() - 1 - tail] {
			tail += 1;
		}
		let before = self.doc.oplog_vv();
		let text = self.doc.get_text("text");
		let insert: String = b[head..b.len() - tail].iter().collect();
		text.splice(head, a.len() - tail - head, &insert).map_err(broken)?;
		log::commit(&self.doc, meta);
		self.record(&before, by);
		Ok(true)
	}

	/// What a page that has `have` (its version vector, encoded; empty for nothing) is missing, in
	/// the order it happened. `joined` is the history's version when the page first came (None when
	/// this is its first time): a write from outside keeps its writer when it came after that, or when
	/// no page has had it yet. Every piece answered counts as had.
	pub fn pieces_for(&mut self, have: &[u8], joined: Option<&[u8]>) -> Result<Vec<TextPiece>, HistoryError> {
		let decode = |bytes: &[u8]| if bytes.is_empty() { Ok(VersionVector::default()) } else { VersionVector::decode(bytes).map_err(broken) };
		let has = decode(have)?;
		let joined = joined.map(decode).transpose()?;
		let mut out = vec![];
		for piece in self.pieces.iter_mut().filter(|piece| !has.includes_vv(&piece.after)) {
			let fresh = !piece.delivered || joined.as_ref().is_some_and(|joined| !joined.includes_vv(&piece.after));
			out.push(TextPiece { update: piece.update.clone(), by: piece.by.clone().filter(|_| fresh) });
			piece.delivered = true;
		}
		Ok(out)
	}

	/// What was added since the last save, framed to append to the history's file.
	pub fn save(&mut self) -> Option<Vec<u8>> {
		self.saved.take(&self.doc)
	}

	/// The whole history, to write its file afresh.
	pub fn snapshot(&mut self) -> Vec<u8> {
		self.saved.whole(&self.doc)
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn meta(kind: &str) -> Meta {
		Meta { kind: kind.into(), ..Meta::default() }
	}

	#[test]
	fn two_replicas_typing_at_once_merge_and_a_write_from_outside_comes_as_its_own_piece() {
		let mut core = TextHistory::create("We ship in May.\n", &meta("opened"));
		// two pages start from what the core has
		let (one, two) = (LoroDoc::new(), LoroDoc::new());
		for page in [&one, &two] {
			for piece in core.pieces_for(&[], None).unwrap() {
				page.import(&piece.update).unwrap();
			}
			assert_eq!(page.get_text("text").to_string(), "We ship in May.\n");
		}
		// the version when they came
		let joined = core.version();
		// each types at once, at different places
		let (v1, v2) = (one.oplog_vv(), two.oplog_vv());
		one.get_text("text").insert(0, "Plan: ").unwrap();
		one.commit();
		two.get_text("text").insert(14, " for sure").unwrap();
		two.commit();
		core.import(&one.export(ExportMode::updates(&v1)).unwrap()).unwrap();
		core.import(&two.export(ExportMode::updates(&v2)).unwrap()).unwrap();
		assert_eq!(core.text(), "Plan: We ship in May for sure.\n");
		// another program writes the file: one piece, marked with who
		let by = serde_json::json!({ "kind": "agent", "id": "ada" });
		assert!(core.set_text("Plan: We ship in June for sure.\n", &meta("outside"), Some(by.clone())).unwrap());
		// the first page gets the second's typing quietly, then the outside write marked
		let missing = core.pieces_for(&one.oplog_vv().encode(), Some(&joined)).unwrap();
		assert_eq!(missing.iter().map(|p| p.by.clone()).collect::<Vec<_>>(), vec![None, Some(by)]);
		for piece in missing {
			one.import(&piece.update).unwrap();
		}
		assert_eq!(one.get_text("text").to_string(), core.text());
		// a page that has everything is missing nothing
		let version = core.version();
		assert!(core.pieces_for(&version, Some(&version)).unwrap().is_empty());
	}

	#[test]
	fn a_history_saved_and_read_again_keeps_its_text() {
		let mut core = TextHistory::create("one\n", &meta("opened"));
		core.set_text("one\ntwo\n", &meta("typed"), None).unwrap();
		let mut file = core.snapshot();
		core.set_text("one\ntwo\nthree\n", &meta("typed"), None).unwrap();
		file.extend(core.save().unwrap());
		let again = TextHistory::load(&file).unwrap();
		assert_eq!(again.text(), "one\ntwo\nthree\n");
		let mut again = again;
		assert_eq!(again.pieces_for(&[], None).unwrap().len(), 1, "read in, it is one piece");
	}
}
