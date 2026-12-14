//! What a machine keeps about the line (spec B.7): the deck's generation, the number of the last
//! change it holds, and for each history the version the cell last confirmed.
//!
//! The history is its own outbox. Nothing here lists changes to send: what a history holds past
//! its confirmed version is what the cell lacks, and that is asked of the history when the line
//! is up. A push whose answer was lost is simply made again; the cell merges it to nothing.
//!
//! One push a history is in the air at a time, so an answer always says what to send next.

use crate::message::{Change, Kind, ToCell};
use crate::rules;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use zimmo_history::replica::{includes, joined, reach_of};
use zimmo_history::{HistoryError, Synced};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ledger {
	/// Which life of the deck in the cloud this machine last joined; a deck put back from a
	/// backup starts another.
	pub generation: Option<String>,
	/// The last of the deck's changes this machine holds.
	pub number: u64,
	/// For each history, what the cell is known to hold.
	confirmed: BTreeMap<String, Vec<u8>>,
	/// Pushes sent and not yet answered, by history.
	flying: BTreeMap<String, u64>,
	last_id: u64,
}

impl Ledger {
	/// What to say first when the line comes up.
	pub fn hello(&self, deck: &str, name: &str) -> ToCell {
		ToCell::Hello { deck: deck.to_string(), name: name.to_string(), generation: self.generation.clone(), after: self.number }
	}

	/// Takes the cell's welcome. True when the deck there is not the one this machine last joined
	/// (its first time, or the deck was put back): nothing is confirmed any more, and every change
	/// follows from the first.
	pub fn welcome(&mut self, generation: &str) -> bool {
		self.flying.clear();
		if self.generation.as_deref() == Some(generation) {
			return false;
		}
		self.generation = Some(generation.to_string());
		self.number = 0;
		self.confirmed.clear();
		true
	}

	/// The line went down: what was in the air may or may not have arrived, and is sent again.
	pub fn lost(&mut self) {
		self.flying.clear();
	}

	/// True when a history holds changes the cell is not known to have.
	pub fn ahead(&self, history: &str, held: &dyn Synced) -> bool {
		match self.confirmed.get(history) {
			Some(confirmed) => !includes(confirmed, &held.have()).unwrap_or(false),
			None => !held.have().is_empty(),
		}
	}

	/// True when the cell has confirmed this history at all.
	pub fn knows(&self, history: &str) -> bool {
		self.confirmed.contains_key(history)
	}

	/// The histories the cell has confirmed.
	pub fn known(&self) -> impl Iterator<Item = &str> {
		self.confirmed.keys().map(String::as_str)
	}

	/// The push that brings the cell up to this history, or None when it lacks nothing or a push
	/// of this history is still in the air.
	pub fn push(&mut self, history: &str, held: &dyn Synced) -> Result<Option<ToCell>, HistoryError> {
		if self.flying.contains_key(history) || !self.ahead(history, held) {
			return Ok(None);
		}
		let update = held.updates_since(self.confirmed.get(history).map(Vec::as_slice))?;
		if update.len() > rules().push.largest {
			return Err(HistoryError(format!("{history} has {} bytes to send, more than one push may carry", update.len())));
		}
		let id = self.next_id();
		self.flying.insert(history.to_string(), id);
		Ok(Some(ToCell::Push { id, history: history.to_string(), first: !self.confirmed.contains_key(history), update }))
	}

	/// An id for a message that is answered.
	pub fn next_id(&mut self) -> u64 {
		self.last_id += 1;
		self.last_id
	}

	/// The cell's answer to a push: what it holds of that history now. Gives the history's name,
	/// to push again when it still holds more.
	pub fn pushed(&mut self, id: u64, number: u64, version: &[u8]) -> Option<String> {
		let history = self.flying.iter().find(|(_, flying)| **flying == id).map(|(history, _)| history.clone())?;
		self.flying.remove(&history);
		self.confirmed.insert(history.clone(), version.to_vec());
		self.number = self.number.max(number);
		Some(history)
	}

	/// The cell refused a push: it is not in the air any more. Gives the history's name.
	pub fn refused(&mut self, id: u64) -> Option<String> {
		let history = self.flying.iter().find(|(_, flying)| **flying == id).map(|(history, _)| history.clone())?;
		self.flying.remove(&history);
		Some(history)
	}

	/// A change from the cell was taken into this machine's deck.
	pub fn took(&mut self, change: &Change) {
		self.number = self.number.max(change.number);
		match change.kind {
			Kind::Update | Kind::Whole => {
				// the cell holds what it sent: the next push need not send it back
				let reach = reach_of(&change.update).unwrap_or_default();
				let before = self.confirmed.get(&change.history).cloned().unwrap_or_default();
				self.confirmed.insert(change.history.clone(), joined(&before, &reach).unwrap_or(before));
			}
			Kind::Moved => {
				if let Some(name) = &change.name {
					self.moved(&change.history, name);
				}
			}
			Kind::Gone => self.gone(&change.history),
		}
	}

	/// Every change up to `number` has come.
	pub fn caught(&mut self, number: u64) {
		self.number = self.number.max(number);
	}

	/// A history goes by another name.
	pub fn moved(&mut self, history: &str, name: &str) {
		if let Some(confirmed) = self.confirmed.remove(history) {
			self.confirmed.insert(name.to_string(), confirmed);
		}
		if let Some(id) = self.flying.remove(history) {
			self.flying.insert(name.to_string(), id);
		}
	}

	/// A history was taken away.
	pub fn gone(&mut self, history: &str) {
		self.confirmed.remove(history);
		self.flying.remove(history);
	}

	/// The ledger as it is kept in `.zc/sync/`: versions as hexadecimal.
	pub fn to_json(&self) -> Value {
		let confirmed: Map<String, Value> = self.confirmed.iter().map(|(history, version)| (history.clone(), json!(hex(version)))).collect();
		json!({ "generation": self.generation, "number": self.number, "confirmed": confirmed })
	}

	/// A ledger read back; one that cannot be read starts over, which costs only sending again.
	pub fn from_json(kept: &Value) -> Ledger {
		let confirmed = kept.get("confirmed").and_then(Value::as_object);
		Ledger {
			generation: kept.get("generation").and_then(Value::as_str).map(str::to_string),
			number: kept.get("number").and_then(Value::as_u64).unwrap_or(0),
			confirmed: confirmed.into_iter().flatten().filter_map(|(history, version)| Some((history.clone(), unhex(version.as_str()?)?))).collect(),
			flying: BTreeMap::new(),
			last_id: 0,
		}
	}
}

/// Bytes as hexadecimal.
pub fn hex(bytes: &[u8]) -> String {
	bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The bytes hexadecimal stands for.
pub fn unhex(text: &str) -> Option<Vec<u8>> {
	if !text.len().is_multiple_of(2) || !text.is_ascii() {
		return None;
	}
	(0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok()).collect()
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;
	use zimmo_history::{CanvasHistory, Edit, Meta, Replica};

	fn canvas() -> CanvasHistory {
		let pen = json!({ "version": "2.26", "children": [{ "type": "text", "id": "title", "content": "Plan", "x": 0, "y": 0 }] });
		CanvasHistory::create(&pen, &Meta { time: 1_000, kind: "canvas".into(), ..Meta::default() }).unwrap()
	}

	fn nudge(history: &mut CanvasHistory, x: i64) {
		let edit = Edit::Set { id: "title".into(), key: "x".into(), value: Some(json!(x)) };
		history.edit(&[edit], &Meta { time: 2_000, kind: "canvas".into(), ..Meta::default() }).unwrap();
	}

	fn update_of(push: Option<ToCell>) -> (u64, Vec<u8>) {
		match push {
			Some(ToCell::Push { id, update, .. }) => (id, update),
			other => panic!("not a push: {other:?}"),
		}
	}

	#[test]
	fn what_to_send_is_what_the_history_holds_past_what_was_confirmed() {
		let mut canvas = canvas();
		let mut cell = Replica::new();
		let mut ledger = Ledger::default();
		assert!(ledger.ahead("canvas/plan", &canvas));
		let (id, update) = update_of(ledger.push("canvas/plan", &canvas).unwrap());
		assert!(ledger.push("canvas/plan", &canvas).unwrap().is_none(), "one push a history at a time");
		cell.take(&update).unwrap();
		assert_eq!(ledger.pushed(id, 1, &cell.have()).as_deref(), Some("canvas/plan"));
		assert!(!ledger.ahead("canvas/plan", &canvas));
		assert!(ledger.push("canvas/plan", &canvas).unwrap().is_none(), "nothing to send");

		nudge(&mut canvas, 40);
		let (id, update) = update_of(ledger.push("canvas/plan", &canvas).unwrap());
		assert!(update.len() < canvas.export_all().len(), "only what the cell lacks");
		cell.take(&update).unwrap();
		ledger.pushed(id, 2, &cell.have());
		assert_eq!((ledger.number, cell.have()), (2, canvas.have()));
	}

	#[test]
	fn a_push_whose_answer_was_lost_is_made_again() {
		let canvas = canvas();
		let mut ledger = Ledger::default();
		let (_, first) = update_of(ledger.push("canvas/plan", &canvas).unwrap());
		ledger.lost();
		let (_, again) = update_of(ledger.push("canvas/plan", &canvas).unwrap());
		let mut cell = Replica::new();
		assert!(cell.take(&first).unwrap());
		assert!(!cell.take(&again).unwrap(), "the second merges to nothing");
	}

	#[test]
	fn a_change_taken_from_the_cell_is_not_sent_back() {
		let mut theirs = canvas();
		let mut ledger = Ledger::default();
		let whole = Change { number: 1, history: "canvas/plan".into(), kind: Kind::Whole, name: None, update: theirs.export_all() };
		let mine = CanvasHistory::replica(&whole.update).unwrap();
		ledger.took(&whole);
		assert!(!ledger.ahead("canvas/plan", &mine));
		let before = theirs.have();
		nudge(&mut theirs, 40);
		let mut mine = mine;
		let update = Change { number: 2, history: "canvas/plan".into(), kind: Kind::Update, name: None, update: theirs.updates_since(Some(&before)).unwrap() };
		mine.import(&update.update).unwrap();
		ledger.took(&update);
		assert!(!ledger.ahead("canvas/plan", &mine));
		assert_eq!(ledger.number, 2);
		nudge(&mut mine, 60);
		assert!(ledger.ahead("canvas/plan", &mine));
	}

	#[test]
	fn a_deck_put_back_confirms_nothing_any_more() {
		let canvas = canvas();
		let mut ledger = Ledger::default();
		assert!(ledger.welcome("g1"), "the first time");
		let (id, _) = update_of(ledger.push("canvas/plan", &canvas).unwrap());
		ledger.pushed(id, 5, &canvas.have());
		assert!(!ledger.welcome("g1"));
		assert_eq!(ledger.hello("d1", "Work"), ToCell::Hello { deck: "d1".into(), name: "Work".into(), generation: Some("g1".into()), after: 5 });
		assert!(ledger.welcome("g2"));
		assert_eq!(ledger.number, 0);
		assert!(ledger.ahead("canvas/plan", &canvas), "everything is sent again");
	}

	#[test]
	fn it_follows_a_move_and_a_taking_away_and_comes_back_from_its_file() {
		let canvas = canvas();
		let mut ledger = Ledger::default();
		ledger.welcome("g1");
		let (id, _) = update_of(ledger.push("canvas/plan", &canvas).unwrap());
		ledger.pushed(id, 1, &canvas.have());
		ledger.took(&Change { number: 2, history: "canvas/plan".into(), kind: Kind::Moved, name: Some("canvas/launch".into()), update: vec![] });
		assert!(!ledger.knows("canvas/plan") && !ledger.ahead("canvas/launch", &canvas));
		let again = Ledger::from_json(&ledger.to_json());
		assert_eq!(again.to_json(), ledger.to_json());
		assert!(!again.ahead("canvas/launch", &canvas));
		ledger.took(&Change { number: 3, history: "canvas/launch".into(), kind: Kind::Gone, name: None, update: vec![] });
		assert!(!ledger.knows("canvas/launch") && ledger.number == 3);
		assert_eq!(Ledger::from_json(&json!("nonsense")), Ledger::default());
		assert_eq!(unhex(&hex(&[0, 15, 255])), Some(vec![0, 15, 255]));
	}
}
