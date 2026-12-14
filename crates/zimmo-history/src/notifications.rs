//! The person's notifications in a history of their own (spec B.9): one Loro document, a map of
//! notifications by id, each a map of its fields. Kept per person, so an answer given on two devices
//! merges field by field when the history syncs (B.7), and the last answer's time decides which
//! one stands.
//!
//! ```text
//! LoroDoc per person
//!   "notifications" : LoroMap  <id> → LoroMap { <field> → JSON }
//! commit message: { "caller", "time", "kind": "notify", "summary" }
//! ```
//!
//! The history holds what is still kept; settled notifications past their time are deleted from it,
//! and `compacted` starts the file afresh from what remains, so it does not grow without end.

use crate::json::{from_loro, to_loro};
use crate::log::{self, HistoryError, Meta, Saved, broken};
use crate::replica::Synced;
use loro::{Container, LoroDoc, LoroMap, ValueOrContainer};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

const NOTIFICATIONS: &str = "notifications";

pub struct NotificationHistory {
	doc: LoroDoc,
	saved: Saved,
}

impl Default for NotificationHistory {
	fn default() -> Self {
		NotificationHistory::new()
	}
}

impl NotificationHistory {
	/// An empty history.
	pub fn new() -> NotificationHistory {
		let doc = LoroDoc::new();
		log::prepare(&doc);
		NotificationHistory { doc, saved: Saved::default() }
	}

	/// The history in its file: framed pieces, as `save` and `snapshot` write them.
	pub fn load(bytes: &[u8]) -> Result<NotificationHistory, HistoryError> {
		let doc = log::load(bytes)?;
		let saved = Saved::all_of(&doc);
		Ok(NotificationHistory { doc, saved })
	}

	fn map_of(&self, id: &str) -> Option<LoroMap> {
		match self.doc.get_map(NOTIFICATIONS).get(id)? {
			ValueOrContainer::Container(Container::Map(map)) => Some(map),
			_ => None,
		}
	}

	/// One notification's fields; None when there is none of that id.
	pub fn get(&self, id: &str) -> Option<Map<String, Value>> {
		match from_loro(&self.map_of(id)?.get_deep_value()) {
			Value::Object(fields) => Some(fields),
			_ => None,
		}
	}

	/// Every notification, in no particular order.
	pub fn all(&self) -> Vec<Map<String, Value>> {
		let mut out = vec![];
		self.doc.get_map(NOTIFICATIONS).for_each(|id, _| {
			if let Some(fields) = self.get(id) {
				out.push(fields);
			}
		});
		out
	}

	/// Writes a notification's fields as one change: those that differ are set, a null removes one.
	/// Answers whether anything changed.
	pub fn put(&mut self, id: &str, fields: &Map<String, Value>, meta: &Meta) -> Result<bool, HistoryError> {
		let now = self.get(id).unwrap_or_default();
		let map = match self.map_of(id) {
			Some(map) => map,
			None => self.doc.get_map(NOTIFICATIONS).insert_container(id, LoroMap::new()).map_err(broken)?,
		};
		let mut changed = false;
		for (key, value) in fields {
			if value.is_null() {
				if now.contains_key(key) {
					map.delete(key).map_err(broken)?;
					changed = true;
				}
			} else if now.get(key) != Some(value) {
				map.insert(key, to_loro(value)).map_err(broken)?;
				changed = true;
			}
		}
		if changed || now.is_empty() {
			log::commit(&self.doc, &Meta { kind: "notify".into(), ..meta.clone() });
		}
		Ok(changed || now.is_empty())
	}

	/// Deletes notifications for good. Answers how many there were.
	pub fn remove(&mut self, ids: &[String], meta: &Meta) -> Result<usize, HistoryError> {
		let map = self.doc.get_map(NOTIFICATIONS);
		let mut gone = 0;
		for id in ids {
			if self.map_of(id).is_some() {
				map.delete(id).map_err(broken)?;
				gone += 1;
			}
		}
		if gone > 0 {
			log::commit(&self.doc, &Meta { kind: "notify".into(), ..meta.clone() });
		}
		Ok(gone)
	}

	/// Takes another machine's update (B.7). Answers the ids of the notifications that are
	/// different after it, those that are gone among them.
	pub fn import(&mut self, update: &[u8]) -> Result<Vec<String>, HistoryError> {
		let before: BTreeMap<String, Map<String, Value>> = self.by_id();
		self.doc.import(update).map_err(|e| HistoryError(format!("That update is not for the notifications: {e}")))?;
		let after = self.by_id();
		let mut changed: Vec<String> = after.iter().filter(|(id, fields)| before.get(*id) != Some(fields)).map(|(id, _)| id.clone()).collect();
		changed.extend(before.keys().filter(|id| !after.contains_key(*id)).cloned());
		Ok(changed)
	}

	fn by_id(&self) -> BTreeMap<String, Map<String, Value>> {
		let mut out = BTreeMap::new();
		self.doc.get_map(NOTIFICATIONS).for_each(|id, _| {
			if let Some(fields) = self.get(id) {
				out.insert(id.to_string(), fields);
			}
		});
		out
	}

	/// What was added since the last save, framed to append to the history's file.
	pub fn save(&mut self) -> Option<Vec<u8>> {
		self.saved.take(&self.doc)
	}

	/// The whole history, to write its file afresh.
	pub fn snapshot(&mut self) -> Vec<u8> {
		self.saved.whole(&self.doc)
	}

	/// A history holding only what this one holds now, without the changes that led here: for a file
	/// grown long with notifications long gone.
	pub fn compacted(&self, meta: &Meta) -> Result<NotificationHistory, HistoryError> {
		let mut fresh = NotificationHistory::new();
		for fields in self.all() {
			if let Some(id) = fields.get("id").and_then(Value::as_str).map(str::to_string) {
				fresh.put(&id, &fields, meta)?;
			}
		}
		Ok(fresh)
	}
}

impl Synced for NotificationHistory {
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
		Meta { caller: json!({ "kind": "core" }), time, summary: "test".into(), ..Meta::default() }
	}

	fn fields(value: Value) -> Map<String, Value> {
		value.as_object().cloned().unwrap()
	}

	#[test]
	fn a_notification_is_kept_field_by_field_and_read_back_from_its_file() {
		let mut history = NotificationHistory::new();
		assert!(
			history
				.put("n1", &fields(json!({ "id": "n1", "kind": "ask", "title": "Warm or cool?", "answers": [{ "id": "warm", "label": "Warm" }] })), &meta(1))
				.unwrap()
		);
		// the same fields again change nothing
		assert!(!history.put("n1", &fields(json!({ "title": "Warm or cool?" })), &meta(2)).unwrap());
		assert!(history.put("n1", &fields(json!({ "state": "answered", "answer": { "id": "warm" } })), &meta(3)).unwrap());
		let mut file = history.snapshot();
		assert!(history.save().is_none(), "nothing new since the snapshot");
		history.put("n2", &fields(json!({ "id": "n2", "kind": "done", "title": "Fixed" })), &meta(4)).unwrap();
		file.extend(history.save().unwrap());
		let back = NotificationHistory::load(&file).unwrap();
		assert_eq!(back.get("n1").unwrap()["answer"], json!({ "id": "warm" }));
		assert_eq!(back.get("n1").unwrap()["answers"][0]["label"], "Warm");
		assert_eq!(back.all().len(), 2);
	}

	#[test]
	fn a_null_takes_a_field_away_and_removed_ones_are_gone_from_a_compacted_history() {
		let mut history = NotificationHistory::new();
		history.put("n1", &fields(json!({ "id": "n1", "text": "Why", "title": "A" })), &meta(1)).unwrap();
		history.put("n1", &fields(json!({ "text": null })), &meta(2)).unwrap();
		assert!(!history.get("n1").unwrap().contains_key("text"));
		history.put("n2", &fields(json!({ "id": "n2", "title": "B" })), &meta(3)).unwrap();
		assert_eq!(history.remove(&["n2".into(), "n9".into()], &meta(4)).unwrap(), 1);
		let mut compact = history.compacted(&meta(5)).unwrap();
		let back = NotificationHistory::load(&compact.snapshot()).unwrap();
		assert_eq!(back.all().len(), 1);
		assert_eq!(back.get("n1").unwrap()["title"], "A");
	}

	#[test]
	fn an_update_from_another_machine_says_which_notifications_it_changed() {
		let mut mac = NotificationHistory::new();
		mac.put("n1", &fields(json!({ "id": "n1", "title": "Allow?", "state": "waiting" })), &meta(1)).unwrap();
		mac.put("n2", &fields(json!({ "id": "n2", "title": "Done" })), &meta(2)).unwrap();
		let mut phone = NotificationHistory::new();
		assert_eq!(phone.import(&mac.updates_since(None).unwrap()).unwrap(), ["n1", "n2"]);
		phone.put("n1", &fields(json!({ "state": "answered" })), &meta(3)).unwrap();
		phone.remove(&["n2".into()], &meta(4)).unwrap();
		let changed = mac.import(&phone.updates_since(Some(&mac.have())).unwrap()).unwrap();
		assert_eq!(changed, ["n1", "n2"]);
		assert_eq!(mac.get("n1").unwrap()["state"], "answered");
		assert!(mac.get("n2").is_none());
		assert!(mac.import(&phone.updates_since(Some(&mac.have())).unwrap()).unwrap().is_empty(), "nothing new the second time");
	}

	#[test]
	fn two_devices_answering_merge_into_one_history() {
		let mut one = NotificationHistory::new();
		one.put("n1", &fields(json!({ "id": "n1", "title": "Allow?", "state": "waiting" })), &meta(1)).unwrap();
		let two = NotificationHistory::load(&one.snapshot()).unwrap();
		let mut two = two;
		two.put("n1", &fields(json!({ "seen": true })), &meta(2)).unwrap();
		one.put("n1", &fields(json!({ "state": "answered" })), &meta(3)).unwrap();
		one.doc.import(&two.doc.export(loro::ExportMode::all_updates()).unwrap()).unwrap();
		let merged = one.get("n1").unwrap();
		assert_eq!((merged["state"].clone(), merged["seen"].clone()), (json!("answered"), json!(true)));
	}
}
