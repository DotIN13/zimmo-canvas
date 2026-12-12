//! A file opened in an app, in its history (spec D.11, D.13): what is put on the file, kept beside
//! it, so the file itself is written from this and nothing is lost between two pages.
//!
//! ```text
//! LoroDoc per file
//!   "marks"  : LoroMap  id → JSON          a PDF's marks (D.13's Mark)
//!   "fields" : LoroMap  name → JSON        form values
//!   "turns"  : LoroMap  page → degrees     quarter turns added, by the page's object number
//!   "gone"   : LoroMap  object → true      annotations of the PDF taken away
//! commit message: { "caller", "turn", "time", "kind": "marks" | "pages" | "outside", "summary" }
//! ```
//!
//! A document's text joins this later as one more container ("text"); nothing here assumes a PDF
//! beyond the names of the four maps.

use crate::json::{from_loro, to_loro};
use crate::log::{self, HistoryError, Meta, Revision, Saved, broken};
use loro::LoroDoc;
use serde_json::{Map, Value};

/// The maps a file's history holds, in the order a state lists them.
pub const PARTS: [&str; 4] = ["marks", "fields", "turns", "gone"];

pub struct FileHistory {
	doc: LoroDoc,
	saved: Saved,
}

impl FileHistory {
	pub fn create() -> FileHistory {
		let doc = LoroDoc::new();
		log::prepare(&doc);
		FileHistory { doc, saved: Saved::default() }
	}

	pub fn load(bytes: &[u8]) -> Result<FileHistory, HistoryError> {
		let doc = log::load(bytes)?;
		let saved = Saved::all_of(&doc);
		Ok(FileHistory { doc, saved })
	}

	/// Everything put on the file: `{ marks, fields, turns, gone }`, each a map (empty ones left out).
	pub fn state(&self) -> Map<String, Value> {
		let mut out = Map::new();
		for part in PARTS {
			if let Value::Object(fields) = from_loro(&self.doc.get_map(part).get_deep_value()) {
				if !fields.is_empty() {
					out.insert(part.to_string(), Value::Object(fields));
				}
			}
		}
		out
	}

	/// Sets entries of the parts as one change: `{ "marks": { "m1": {…}, "m2": null } }`, a null
	/// taking an entry away. Answers whether anything changed.
	pub fn set(&mut self, changes: &Map<String, Value>, meta: &Meta) -> Result<bool, HistoryError> {
		let now = self.state();
		let mut changed = false;
		for (part, entries) in changes {
			if !PARTS.contains(&part.as_str()) {
				return Err(HistoryError(format!("{part} is not part of a file's history: {}", PARTS.join(", "))));
			}
			let Some(entries) = entries.as_object() else { continue };
			let map = self.doc.get_map(part.as_str());
			for (key, value) in entries {
				let was = now.get(part).and_then(|p| p.get(key));
				match value {
					Value::Null if was.is_some() => {
						map.delete(key).map_err(broken)?;
						changed = true;
					}
					Value::Null => {}
					value if was != Some(value) => {
						map.insert(key, to_loro(value)).map_err(broken)?;
						changed = true;
					}
					_ => {}
				}
			}
		}
		if changed {
			let kind = if meta.kind.is_empty() { "marks".to_string() } else { meta.kind.clone() };
			log::commit(&self.doc, &Meta { kind, ..meta.clone() });
		}
		Ok(changed)
	}

	/// Replaces the whole state as one change (a file changed by another program, a version put back).
	pub fn replace(&mut self, state: &Map<String, Value>, meta: &Meta) -> Result<bool, HistoryError> {
		let now = self.state();
		let mut changes = Map::new();
		for part in PARTS {
			let mut entries = Map::new();
			for key in now.get(part).and_then(Value::as_object).into_iter().flatten().map(|(k, _)| k) {
				entries.insert(key.clone(), Value::Null);
			}
			for (key, value) in state.get(part).and_then(Value::as_object).into_iter().flatten() {
				entries.insert(key.clone(), value.clone());
			}
			if !entries.is_empty() {
				changes.insert(part.to_string(), Value::Object(entries));
			}
		}
		self.set(&changes, meta)
	}

	pub fn version(&self) -> String {
		log::revisions(&self.doc).last().map(|r| r.version.clone()).unwrap_or_default()
	}

	pub fn revisions(&self, limit: usize) -> Vec<Revision> {
		let mut all = log::folded(log::revisions(&self.doc));
		all.reverse();
		all.truncate(limit);
		all
	}

	/// The state at a version.
	pub fn state_at(&self, version: &str) -> Result<Map<String, Value>, HistoryError> {
		let then = log::at(&self.doc, version)?;
		Ok(FileHistory { doc: then, saved: Saved::default() }.state())
	}

	pub fn save(&mut self) -> Option<Vec<u8>> {
		self.saved.take(&self.doc)
	}

	pub fn snapshot(&mut self) -> Vec<u8> {
		self.saved.whole(&self.doc)
	}
}

/// A state as the summary of a change says it: "Highlight added".
pub fn summary_of(changes: &Map<String, Value>) -> String {
	let count = |part: &str| changes.get(part).and_then(Value::as_object).map_or(0, Map::len);
	let (marks, fields, turns) = (count("marks"), count("fields"), count("turns"));
	let mut out = vec![];
	if marks > 0 {
		out.push(if marks == 1 { "a mark".to_string() } else { format!("{marks} marks") });
	}
	if fields > 0 {
		out.push(if fields == 1 { "a field".to_string() } else { format!("{fields} fields") });
	}
	if turns > 0 {
		out.push(if turns == 1 { "a page turned".to_string() } else { format!("{turns} pages turned") });
	}
	let said = if out.is_empty() { "Changed".to_string() } else { out.join(", ") };
	let mut chars = said.chars();
	chars.next().map(|c| c.to_uppercase().collect::<String>() + chars.as_str()).unwrap_or(said)
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	fn meta(time: u64) -> Meta {
		Meta { caller: json!({ "kind": "person" }), time, ..Meta::default() }
	}

	#[test]
	fn marks_fields_and_turns_are_set_and_taken_away() {
		let mut h = FileHistory::create();
		assert!(h.state().is_empty());
		let m1 = json!({ "page": 3, "kind": "highlight", "color": "#f5c400", "rects": [[72, 100, 300, 112]] });
		assert!(h.set(&serde_json::from_value(json!({ "marks": { "m1": m1 }, "fields": { "name": "Ines" } })).unwrap(), &meta(1)).unwrap());
		assert_eq!(h.state()["marks"]["m1"]["kind"], "highlight");
		assert!(!h.set(&serde_json::from_value(json!({ "fields": { "name": "Ines" } })).unwrap(), &meta(2)).unwrap(), "the same value is no change");
		let before = h.version();
		h.set(&serde_json::from_value(json!({ "marks": { "m1": null }, "turns": { "3": 90 } })).unwrap(), &meta(3)).unwrap();
		assert!(h.state().get("marks").is_none());
		assert_eq!(h.state()["turns"]["3"], 90);
		assert_eq!(h.state_at(&before).unwrap()["marks"]["m1"]["page"], 3);
		assert!(h.set(&serde_json::from_value(json!({ "words": {} })).unwrap(), &meta(4)).is_err());
		let bytes = h.snapshot();
		assert_eq!(FileHistory::load(&bytes).unwrap().state(), h.state());
	}

	#[test]
	fn a_whole_state_replaces_another() {
		let mut h = FileHistory::create();
		h.set(&serde_json::from_value(json!({ "marks": { "a": { "kind": "pen" } }, "gone": { "12": true } })).unwrap(), &meta(1)).unwrap();
		h.replace(&serde_json::from_value(json!({ "marks": { "b": { "kind": "box" } } })).unwrap(), &meta(2)).unwrap();
		assert_eq!(Value::Object(h.state()), json!({ "marks": { "b": { "kind": "box" } } }));
		assert_eq!(summary_of(&serde_json::from_value(json!({ "marks": { "a": {} } })).unwrap()), "A mark");
	}
}
