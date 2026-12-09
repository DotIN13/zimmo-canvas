//! A place said as a number: the canvas's history names where an item goes by its index among its
//! parent's children, and this document keeps each place as a fractional key. `place_key` turns the
//! first into the second, against the document as it stands, so a list of edits by index becomes a
//! list of [`Change`]s one at a time (`apply_each`).

use crate::{Applied, Change, DocError, Document, frac};

impl Document {
	/// The key that puts an item at `index` among `parent`'s children (`None`: the top level).
	/// `moving` is the item being placed when it is already in the document: it is left out of the
	/// children it is placed among, as a move takes it out before it puts it back. An index past the
	/// end is the end.
	pub fn place_key(&self, parent: Option<&str>, index: usize, moving: Option<&str>) -> Result<String, DocError> {
		let parent = match parent {
			None => None,
			Some(id) => Some(self.handle(id).ok_or_else(|| DocError(format!("no item \"{id}\"")))?),
		};
		let keys: Vec<&str> = self
			.child_list(parent)
			.iter()
			.filter_map(|&handle| self.node(handle))
			.filter(|node| Some(node.id.as_str()) != moving)
			.map(|node| node.pos.as_str())
			.collect();
		let index = index.min(keys.len());
		let before = if index > 0 { Some(keys[index - 1]) } else { None };
		Ok(frac::between(before, keys.get(index).copied()))
	}

	/// Applies `count` changes, each made by `make` from the document as the ones before it left it
	/// (a place key depends on what is already there): all of them, or none.
	pub fn apply_made(&mut self, count: usize, make: impl FnMut(&Document, usize) -> Result<Change, DocError>) -> Result<Applied, DocError> {
		self.apply_each(count, make)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	fn document() -> Document {
		Document::from_json(json!({"children":[
			{"type":"frame","id":"f","children":[{"type":"text","id":"a"},{"type":"text","id":"b"},{"type":"text","id":"c"}]},
			{"type":"ellipse","id":"e"}
		]}))
		.unwrap()
	}

	fn order(document: &Document, parent: Option<&str>) -> Vec<String> {
		let parent = parent.map(|id| document.handle(id).unwrap());
		document.child_list(parent).iter().map(|&handle| document.node(handle).unwrap().id.clone()).collect()
	}

	#[test]
	fn an_index_is_a_key_between_its_neighbours() {
		let mut d = document();
		let key = d.place_key(Some("f"), 1, None).unwrap();
		d.apply(&[Change::Insert {
			id: "n".into(),
			parent: Some("f".into()),
			pos: key,
			props: json!({"type":"text"}).as_object().unwrap().clone(),
			list: false,
		}])
		.unwrap();
		assert_eq!(order(&d, Some("f")), ["a", "n", "b", "c"]);
		// past the end is the end, and the top level is a parent like any other
		let key = d.place_key(None, 99, None).unwrap();
		d.apply(&[Change::Place { id: "n".into(), parent: None, pos: key }]).unwrap();
		assert_eq!(order(&d, None), ["f", "e", "n"]);
	}

	#[test]
	fn a_move_among_the_same_children_counts_without_the_item_moved() {
		let mut d = document();
		// "a" to index 2 of [a, b, c]: taken out first, it lands after c
		let key = d.place_key(Some("f"), 2, Some("a")).unwrap();
		d.apply(&[Change::Place { id: "a".into(), parent: Some("f".into()), pos: key }]).unwrap();
		assert_eq!(order(&d, Some("f")), ["b", "c", "a"]);
		let key = d.place_key(Some("f"), 0, Some("a")).unwrap();
		d.apply(&[Change::Place { id: "a".into(), parent: Some("f".into()), pos: key }]).unwrap();
		assert_eq!(order(&d, Some("f")), ["a", "b", "c"]);
	}

	#[test]
	fn changes_made_one_after_another_see_the_ones_before() {
		let mut d = document();
		let ids = ["x", "y"];
		d.apply_made(2, |doc, i| {
			Ok(Change::Insert {
				id: ids[i].into(),
				parent: None,
				pos: doc.place_key(None, 0, None)?,
				props: json!({"type":"text"}).as_object().unwrap().clone(),
				list: false,
			})
		})
		.unwrap();
		assert_eq!(order(&d, None), ["y", "x", "f", "e"]);
		assert!(d.place_key(Some("nobody"), 0, None).is_err());
	}
}
