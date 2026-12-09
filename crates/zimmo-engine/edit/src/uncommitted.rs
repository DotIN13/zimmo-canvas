//! What a gesture has changed so far and not yet closed as one change, and how to take it back.
//!
//! A drag streams its edits so the canvas shows it as it goes. Escape, a cancelled pointer or a
//! second finger must leave the canvas as the drag found it, and the history owns undo, not the
//! editor: so the editor remembers, for every field it has touched since the last commit, the
//! value it had, and for every item it has made, that it made it. Taking the drag back is those
//! edits, newest first.

use crate::Edit;
use crate::items::{index_of, parent_id};
use engine_doc::Document;
use std::collections::HashSet;

#[derive(Default)]
pub(crate) struct Uncommitted {
	/// What puts each thing back, in the order the things were first changed.
	restore: Vec<Edit>,
	/// The fields already remembered, by item id and key.
	fields: HashSet<(String, String)>,
	/// The items already remembered as moved among their siblings.
	placed: HashSet<String>,
	/// The items made since the last commit: nothing of theirs needs remembering.
	made: HashSet<String>,
	/// Whether anything at all went out since the last commit.
	any: bool,
}

impl Uncommitted {
	/// Remembers what `edits` are about to change. `document` is the canvas before them.
	pub fn note(&mut self, document: &Document, edits: &[Edit]) {
		for edit in edits {
			self.any = true;
			match edit {
				Edit::Insert { id, parent, .. } => {
					// an item made inside an item made here goes when that one does
					if !parent.as_ref().is_some_and(|parent| self.made.contains(parent)) {
						self.restore.push(Edit::Remove { id: id.clone() });
					}
					self.made.insert(id.clone());
				}
				Edit::Set { id, key, .. } => {
					if self.made.contains(id) || !self.fields.insert((id.clone(), key.clone())) {
						continue;
					}
					if let Some(node) = document.get(id) {
						self.restore.push(Edit::Set { id: id.clone(), key: key.clone(), value: node.get(key).cloned() });
					}
				}
				Edit::Place { id, .. } => {
					if self.made.contains(id) || !self.placed.insert(id.clone()) {
						continue;
					}
					if let Some(index) = index_of(document, id) {
						self.restore.push(Edit::Place { id: id.clone(), parent: parent_id(document, id), index });
					}
				}
				// A removal and a change to the document's own fields always go out committed.
				Edit::Remove { .. } | Edit::SetMeta { .. } => {}
			}
		}
	}

	pub fn is_empty(&self) -> bool {
		!self.any
	}

	/// Everything was closed as a change: there is nothing left to take back.
	pub fn clear(&mut self) {
		*self = Uncommitted::default();
	}

	/// The edits that put the canvas back as it was at the last commit.
	pub fn take_back(&mut self) -> Vec<Edit> {
		let mut edits = std::mem::take(&mut self.restore);
		edits.reverse();
		self.clear();
		edits
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	#[test]
	fn a_field_is_put_back_to_what_it_was_before_the_first_change() {
		let document = Document::from_json(json!({"children":[{"type":"rectangle","id":"a","x":5}]})).unwrap();
		let mut uncommitted = Uncommitted::default();
		assert!(uncommitted.is_empty());
		let set = |value: i64, key: &str| Edit::Set { id: "a".into(), key: key.into(), value: Some(json!(value)) };
		uncommitted.note(&document, &[set(10, "x"), set(3, "y")]);
		// the document has moved on by the second note, but the first value is the one kept
		uncommitted.note(&document, &[set(20, "x")]);
		assert!(!uncommitted.is_empty());
		let back = uncommitted.take_back();
		assert_eq!(
			back,
			vec![Edit::Set { id: "a".into(), key: "y".into(), value: None }, Edit::Set { id: "a".into(), key: "x".into(), value: Some(json!(5)) }]
		);
		assert!(uncommitted.is_empty());
	}

	#[test]
	fn an_item_made_is_removed_and_nothing_else_of_it_is_remembered() {
		let document = Document::from_json(json!({"children":[{"type":"frame","id":"f","children":[]}]})).unwrap();
		let mut uncommitted = Uncommitted::default();
		let fields = json!({"type":"frame"}).as_object().cloned().unwrap();
		uncommitted.note(
			&document,
			&[
				Edit::Insert { id: "copy".into(), parent: None, index: 1, fields: fields.clone() },
				Edit::Insert { id: "inner".into(), parent: Some("copy".into()), index: 0, fields },
				Edit::Set { id: "copy".into(), key: "x".into(), value: Some(json!(40)) },
			],
		);
		assert_eq!(uncommitted.take_back(), vec![Edit::Remove { id: "copy".into() }]);
	}

	#[test]
	fn a_moved_item_goes_back_to_its_place() {
		let document =
			Document::from_json(json!({"children":[{"type":"frame","id":"f","children":[{"type":"text","id":"t"}]},{"type":"text","id":"u"}]})).unwrap();
		let mut uncommitted = Uncommitted::default();
		uncommitted.note(&document, &[Edit::Place { id: "t".into(), parent: None, index: 2 }]);
		assert_eq!(uncommitted.take_back(), vec![Edit::Place { id: "t".into(), parent: Some("f".into()), index: 0 }]);
	}
}
