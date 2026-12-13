//! An app's or card's instances in its history (spec D.12): each URL it was opened on, with that
//! instance's own state and when it was last shown, beside the app's own state.
//!
//! ```text
//! "instances" : LoroMap  <URL opened on> → LoroMap { "state": LoroMap key → JSON, "used": ms }
//! commit message: { …, "kind": "state", "details": { "keys": [...], "open": <URL opened on> } }
//! ```
//!
//! Each set is one change in the same history as the app's own state, saying which instance it
//! was, so a restore or an agent's turn undone reaches both homes.

use super::CardHistory;
use crate::json::{from_loro, to_loro};
use crate::log::{self, HistoryError, Meta, broken};
use loro::{LoroMap, LoroValue, ValueOrContainer};
use serde_json::{Map, Value, json};

const INSTANCES: &str = "instances";

/// One instance as `state.instances` lists it.
#[derive(Clone, Debug, PartialEq)]
pub struct Opened {
	pub open: String,
	pub used: u64,
}

impl CardHistory {
	fn instance_map(&self, open: &str) -> Option<LoroMap> {
		match self.doc.get_map(INSTANCES).get(open)? {
			ValueOrContainer::Container(loro::Container::Map(map)) => Some(map),
			_ => None,
		}
	}

	fn instance_map_made(&self, open: &str) -> Result<LoroMap, HistoryError> {
		if let Some(map) = self.instance_map(open) {
			return Ok(map);
		}
		let map = self.doc.get_map(INSTANCES).insert_container(open, LoroMap::new()).map_err(broken)?;
		map.insert_container("state", LoroMap::new()).map_err(broken)?;
		Ok(map)
	}

	/// One instance's own state; empty for one never set.
	pub fn instance_state(&self, open: &str) -> Map<String, Value> {
		let Some(map) = self.instance_map(open) else { return Map::new() };
		match map.get("state") {
			Some(ValueOrContainer::Container(loro::Container::Map(state))) => match from_loro(&state.get_deep_value()) {
				Value::Object(fields) => fields,
				_ => Map::new(),
			},
			_ => Map::new(),
		}
	}

	/// Every instance with when it was last shown, newest first.
	pub fn instances(&self) -> Vec<Opened> {
		let mut out = vec![];
		self.doc.get_map(INSTANCES).for_each(|open, _| {
			let used = self.instance_map(open).and_then(|m| m.get("used")).and_then(|v| match v {
				ValueOrContainer::Value(LoroValue::I64(n)) => Some(n.max(0) as u64),
				ValueOrContainer::Value(LoroValue::Double(n)) => Some(n.max(0.0) as u64),
				_ => None,
			});
			out.push(Opened { open: open.to_string(), used: used.unwrap_or(0) });
		});
		out.sort_by(|a, b| b.used.cmp(&a.used).then(a.open.cmp(&b.open)));
		out
	}

	/// Sets keys of one instance's state (`removed` takes keys away) as one change. Answers the keys that changed.
	pub fn set_instance_state(&mut self, open: &str, keys: &Map<String, Value>, removed: &[String], meta: &Meta) -> Result<Vec<String>, HistoryError> {
		let now = self.instance_state(open);
		let mut changed = vec![];
		let map = self.instance_map_made(open)?;
		let state = match map.get("state") {
			Some(ValueOrContainer::Container(loro::Container::Map(state))) => state,
			_ => map.insert_container("state", LoroMap::new()).map_err(broken)?,
		};
		for (key, value) in keys {
			if now.get(key) != Some(value) {
				state.insert(key, to_loro(value)).map_err(broken)?;
				changed.push(key.clone());
			}
		}
		for key in removed.iter().filter(|k| now.contains_key(*k)) {
			state.delete(key).map_err(broken)?;
			changed.push(key.clone());
		}
		map.insert("used", meta.time as i64).map_err(broken)?;
		if changed.is_empty() {
			return Ok(changed);
		}
		let summary = if meta.summary.is_empty() { format!("{} set", changed.join(", ")) } else { meta.summary.clone() };
		log::commit(&self.doc, &Meta { kind: "state".into(), summary, details: Some(json!({ "keys": changed, "open": open })), ..meta.clone() });
		Ok(changed)
	}

	/// Notes that an instance was shown now, so its state is kept 90 days from here. Not a change anyone sees.
	pub fn instance_shown(&mut self, open: &str, time: u64) -> Result<(), HistoryError> {
		self.instance_map_made(open)?.insert("used", time as i64).map_err(broken)?;
		self.doc.commit();
		Ok(())
	}

	/// Drops one instance's state. Answers whether it had any.
	pub fn forget_instance(&mut self, open: &str, meta: &Meta) -> Result<bool, HistoryError> {
		if self.instance_map(open).is_none() {
			return Ok(false);
		}
		self.doc.get_map(INSTANCES).delete(open).map_err(broken)?;
		log::commit(
			&self.doc,
			&Meta { kind: "state".into(), summary: "Forgotten".into(), details: Some(json!({ "open": open, "forgotten": true })), ..meta.clone() },
		);
		Ok(true)
	}

	/// Drops every instance last shown before `before`. Answers those dropped.
	pub fn forget_unused(&mut self, before: u64, meta: &Meta) -> Result<Vec<String>, HistoryError> {
		let old: Vec<String> = self.instances().into_iter().filter(|i| i.used < before).map(|i| i.open).collect();
		for open in &old {
			self.forget_instance(open, meta)?;
		}
		Ok(old)
	}
}

#[cfg(test)]
mod tests {
	use crate::{CardHistory, Meta};
	use serde_json::{Map, json};
	use std::collections::BTreeMap;

	fn meta(time: u64) -> Meta {
		Meta { caller: json!({ "kind": "person" }), time, ..Meta::default() }
	}

	#[test]
	fn each_instance_keeps_its_own_state_beside_the_apps() {
		let mut h = CardHistory::create(&BTreeMap::new(), &Map::new(), &meta(1)).unwrap();
		h.set_state(&Map::from_iter([("typeSize".into(), json!(18))]), &[], &meta(2)).unwrap();
		let a = "#asset/a.pdf";
		let changed = h.set_instance_state(a, &Map::from_iter([("page".into(), json!(3)), ("zoom".into(), json!("width"))]), &[], &meta(3)).unwrap();
		assert_eq!(changed, vec!["page", "zoom"]);
		h.set_instance_state("file:///b.pdf", &Map::from_iter([("page".into(), json!(1))]), &[], &meta(4)).unwrap();
		assert_eq!(h.instance_state(a)["page"], 3);
		assert_eq!(h.state().len(), 1, "the app's own state holds no instance's");
		assert!(!h.state().contains_key("instances"));
		assert_eq!(h.instances().iter().map(|i| i.open.as_str()).collect::<Vec<_>>(), vec!["file:///b.pdf", a]);
		// the same value again is no change
		assert!(h.set_instance_state(a, &Map::from_iter([("page".into(), json!(3))]), &[], &meta(5)).unwrap().is_empty());
		assert_eq!(h.set_instance_state(a, &Map::new(), &["zoom".into()], &meta(6)).unwrap(), vec!["zoom"]);
		let r = &h.revisions(1, Some("state"))[0];
		assert_eq!(r.summary, "zoom set");
	}

	#[test]
	fn an_instance_is_kept_until_forgotten_or_unused() {
		let mut h = CardHistory::create(&BTreeMap::new(), &Map::new(), &meta(1)).unwrap();
		h.set_instance_state("#asset/old.pdf", &Map::from_iter([("page".into(), json!(2))]), &[], &meta(10)).unwrap();
		h.set_instance_state("#asset/new.pdf", &Map::from_iter([("page".into(), json!(2))]), &[], &meta(1000)).unwrap();
		h.instance_shown("#asset/new.pdf", 2000).unwrap();
		assert_eq!(h.instances()[0].used, 2000);
		assert_eq!(h.forget_unused(500, &meta(3000)).unwrap(), vec!["#asset/old.pdf"]);
		assert!(h.instance_state("#asset/old.pdf").is_empty());
		assert!(h.forget_instance("#asset/new.pdf", &meta(3001)).unwrap());
		assert!(h.instances().is_empty());
		// it reads back from its bytes the same
		let bytes = h.snapshot();
		assert!(CardHistory::load(&bytes).unwrap().instances().is_empty());
	}
}
