//! A JSON value kept leaf by leaf (spec B.7): what the line carries of the things a machine keeps
//! as one JSON file, the person's settings and workspace. Two machines that changed different
//! leaves apart both keep their change; the same leaf changed on both ends as one of the two.
//!
//! ```text
//! LoroDoc per value
//!   "leaves" : LoroMap  <path> → JSON      a path is the keys down to a leaf, joined by "/"
//! commit message: { "caller", "time", "kind": "tree", "summary" }
//! ```
//!
//! A leaf is anything that is not an object with keys: a number, a string, a list, an empty
//! object. Objects are not kept as maps inside maps, because two machines that each made the same
//! inner map apart would end with one machine's map and none of what the other put in it. One
//! flat map of paths has no such case. A key's own "/" is written "~1" and its "~" as "~0".
//!
//! Should a leaf and a path under it both stand after a merge (one machine wrote `a`, another
//! `a/b`), the paths under it are what is read.

use crate::json::{from_loro, to_loro};
use crate::log::{self, HistoryError, Meta, Saved, broken};
use crate::replica::Synced;
use loro::{LoroDoc, LoroValue};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

const LEAVES: &str = "leaves";

pub struct TreeHistory {
	doc: LoroDoc,
	saved: Saved,
}

impl Default for TreeHistory {
	fn default() -> Self {
		TreeHistory::new()
	}
}

fn escaped(key: &str) -> String {
	key.replace('~', "~0").replace('/', "~1")
}

fn unescaped(part: &str) -> String {
	part.replace("~1", "/").replace("~0", "~")
}

/// Every leaf of a value by its path.
fn leaves_of(value: &Value, path: &str, out: &mut BTreeMap<String, Value>) {
	match value {
		Value::Object(fields) if !fields.is_empty() => {
			for (key, inner) in fields {
				let below = if path.is_empty() { escaped(key) } else { format!("{path}/{}", escaped(key)) };
				leaves_of(inner, &below, out);
			}
		}
		// the whole value is one leaf only when it is not an object: kept under the empty path
		// as it will read back, so 120.0 put in and 120 read out are not taken for a change
		leaf => {
			out.insert(path.to_string(), from_loro(&to_loro(leaf)));
		}
	}
}

/// The value its leaves make.
fn grown(leaves: &BTreeMap<String, Value>) -> Value {
	if let (1, Some(only)) = (leaves.len(), leaves.get("")) {
		return only.clone();
	}
	let mut root = Map::new();
	// a path sorts before every path under it, so what is under a leaf is laid over it
	for (path, leaf) in leaves.iter().filter(|(path, _)| !path.is_empty()) {
		let parts: Vec<String> = path.split('/').map(unescaped).collect();
		let mut at = &mut root;
		for part in &parts[..parts.len() - 1] {
			let inner = at.entry(part.clone()).or_insert_with(|| Value::Object(Map::new()));
			if !inner.is_object() {
				*inner = Value::Object(Map::new());
			}
			let Value::Object(fields) = inner else { unreachable!("made an object just above") };
			at = fields;
		}
		if let Some(last) = parts.last() {
			at.insert(last.clone(), leaf.clone());
		}
	}
	Value::Object(root)
}

impl TreeHistory {
	/// A history of an empty object.
	pub fn new() -> TreeHistory {
		let doc = LoroDoc::new();
		log::prepare(&doc);
		TreeHistory { doc, saved: Saved::default() }
	}

	/// The history in its file: framed pieces, as `save` and `snapshot` write them.
	pub fn load(bytes: &[u8]) -> Result<TreeHistory, HistoryError> {
		let doc = log::load(bytes)?;
		let saved = Saved::all_of(&doc);
		Ok(TreeHistory { doc, saved })
	}

	fn leaves(&self) -> BTreeMap<String, Value> {
		match self.doc.get_map(LEAVES).get_deep_value() {
			LoroValue::Map(fields) => fields.iter().map(|(path, leaf)| (path.to_string(), from_loro(leaf))).collect(),
			_ => BTreeMap::new(),
		}
	}

	/// True when nothing was ever put in it.
	pub fn is_empty(&self) -> bool {
		self.doc.oplog_vv().is_empty()
	}

	/// The value as it stands. An object's keys come out sorted.
	pub fn value(&self) -> Value {
		grown(&self.leaves())
	}

	/// Makes the value this one, as one change that writes only the leaves that differ. Answers
	/// whether any did.
	pub fn set(&mut self, value: &Value, meta: &Meta) -> Result<bool, HistoryError> {
		let now = self.leaves();
		let mut wanted = BTreeMap::new();
		leaves_of(value, "", &mut wanted);
		// an empty object has no leaves at all
		if value.as_object().is_some_and(Map::is_empty) {
			wanted.clear();
		}
		let map = self.doc.get_map(LEAVES);
		let mut changed = false;
		for path in now.keys().filter(|path| !wanted.contains_key(*path)) {
			map.delete(path).map_err(broken)?;
			changed = true;
		}
		for (path, leaf) in &wanted {
			if now.get(path) != Some(leaf) {
				map.insert(path, to_loro(leaf)).map_err(broken)?;
				changed = true;
			}
		}
		if changed {
			log::commit(&self.doc, &Meta { kind: "tree".into(), ..meta.clone() });
		}
		Ok(changed)
	}

	/// Takes another machine's update. True when the value is different after it.
	pub fn import(&mut self, update: &[u8]) -> Result<bool, HistoryError> {
		let before = self.leaves();
		self.doc.import(update).map_err(|e| HistoryError(format!("That update is not for this value: {e}")))?;
		Ok(self.leaves() != before)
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

impl Synced for TreeHistory {
	fn have(&self) -> Vec<u8> {
		self.doc.oplog_vv().encode()
	}

	fn state(&self) -> Value {
		loro::ToJson::to_json_value(&self.doc.get_deep_value())
	}

	fn updates_since(&self, have: Option<&[u8]>) -> Result<Vec<u8>, HistoryError> {
		log::updates_since(&self.doc, have)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	fn meta(time: u64) -> Meta {
		Meta { time, ..Meta::default() }
	}

	#[test]
	fn a_value_goes_in_and_comes_out_the_same() {
		let mut tree = TreeHistory::new();
		assert_eq!(tree.value(), json!({}));
		let value =
			json!({ "theme": "dark", "shortcuts": { "a/b": "x", "til~de": 1 }, "openWith": {}, "list": [1, { "two": 2 }], "deep": { "er": { "est": null } } });
		assert!(tree.set(&value, &meta(1)).unwrap());
		assert_eq!(tree.value(), value);
		assert!(!tree.set(&value, &meta(2)).unwrap(), "the same again is no change");
		// a key taken out, one changed, an object emptied
		let next = json!({ "theme": "light", "shortcuts": {}, "list": [1, { "two": 2 }], "deep": { "er": { "est": null } } });
		assert!(tree.set(&next, &meta(3)).unwrap());
		assert_eq!(tree.value(), next);
		assert!(tree.set(&json!({}), &meta(4)).unwrap());
		assert_eq!(tree.value(), json!({}));
	}

	#[test]
	fn a_number_written_another_way_is_no_change() {
		let mut tree = TreeHistory::new();
		tree.set(&json!({ "camera": { "x": 120.0, "zoom": 0.5 } }), &meta(1)).unwrap();
		assert!(!tree.set(&json!({ "camera": { "x": 120, "zoom": 0.5 } }), &meta(2)).unwrap());
		assert!(!tree.set(&json!({ "camera": { "x": 120.0, "zoom": 0.5 } }), &meta(3)).unwrap());
	}

	#[test]
	fn two_machines_changing_different_leaves_apart_keep_both() {
		let mut mac = TreeHistory::new();
		mac.set(&json!({ "theme": "system", "desktops": { "#canvas/plan": { "camera": { "x": 0, "y": 0 } } } }), &meta(1)).unwrap();
		let mut phone = TreeHistory::new();
		phone.import(&mac.updates_since(None).unwrap()).unwrap();
		// each makes the same inner object apart, with a key of its own in it
		let mut on_mac = mac.value();
		on_mac["theme"] = json!("dark");
		on_mac["desktops"]["#canvas/new"] = json!({ "camera": { "x": 1 } });
		mac.set(&on_mac, &meta(2)).unwrap();
		let mut on_phone = phone.value();
		on_phone["desktops"]["#canvas/new"] = json!({ "zoom": 2 });
		on_phone["desktops"]["#canvas/plan"]["camera"]["y"] = json!(40);
		phone.set(&on_phone, &meta(2)).unwrap();
		let (from_mac, from_phone) = (mac.updates_since(Some(&phone.have())).unwrap(), phone.updates_since(Some(&mac.have())).unwrap());
		assert!(mac.import(&from_phone).unwrap() && phone.import(&from_mac).unwrap());
		assert_eq!(mac.value(), phone.value());
		assert_eq!(
			mac.value(),
			json!({ "theme": "dark", "desktops": { "#canvas/new": { "camera": { "x": 1 }, "zoom": 2 }, "#canvas/plan": { "camera": { "x": 0, "y": 40 } } } })
		);
	}

	#[test]
	fn a_leaf_and_a_path_under_it_read_as_what_is_under() {
		let mut mac = TreeHistory::new();
		mac.set(&json!({ "a": 1 }), &meta(1)).unwrap();
		let mut phone = TreeHistory::new();
		phone.import(&mac.updates_since(None).unwrap()).unwrap();
		mac.set(&json!({ "a": 2 }), &meta(2)).unwrap();
		phone.set(&json!({ "a": { "b": 3 } }), &meta(2)).unwrap();
		mac.import(&phone.updates_since(Some(&mac.have())).unwrap()).unwrap();
		phone.import(&mac.updates_since(Some(&phone.have())).unwrap()).unwrap();
		assert_eq!(mac.value(), phone.value());
		assert_eq!(mac.value(), json!({ "a": { "b": 3 } }));
	}

	#[test]
	fn it_comes_back_from_its_file() {
		let mut tree = TreeHistory::new();
		tree.set(&json!({ "a": 1 }), &meta(1)).unwrap();
		let mut file = tree.snapshot();
		tree.set(&json!({ "a": 1, "b": [2] }), &meta(2)).unwrap();
		file.extend(tree.save().unwrap());
		let again = TreeHistory::load(&file).unwrap();
		assert_eq!(again.value(), tree.value());
		assert_eq!(again.have(), tree.have());
		assert!(!again.is_empty() && TreeHistory::new().is_empty());
	}
}
