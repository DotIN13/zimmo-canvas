//! What a machine and its deck's cell say to each other (spec B.7), and how one message sits in
//! one WebSocket frame.
//!
//! ```text
//! frame:  4 bytes, the head's length | the head, JSON | the body, bytes as they are
//! ```
//!
//! The head says what the message is; the body is the Loro update or the version it carries, so
//! no bytes are ever written as text. A message has at most one body.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A machine to its cell.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToCell {
	/// The first thing said: which deck (the account's one deck, by its id, and its name),
	/// and how far this machine has its changes.
	Hello {
		deck: String,
		#[serde(default)]
		name: String,
		generation: Option<String>,
		after: u64,
	},
	/// Changes to one history: the Loro updates the cell lacks. `first` says the cell has confirmed
	/// none of this history to this machine, so the update is the whole of it: a history already
	/// there under the name is then checked to be the same one before the two are merged.
	Push {
		id: u64,
		history: String,
		#[serde(default)]
		first: bool,
		#[serde(skip)]
		update: Vec<u8>,
	},
	/// A history goes by another name now.
	Moved { id: u64, history: String, name: String },
	/// A history was taken away (trashed).
	Gone { id: u64, history: String },
	/// Send this history whole: an update for it stood on changes this machine lacks.
	Want { history: String },
	/// Where this machine's person and agents are; passed on, never kept.
	Presence { presence: Value },
	/// What this machine holds of each history it has nothing waiting for: which changes, and
	/// the name of its state. Asked about once an hour, to find a copy that was damaged.
	Same { histories: Vec<crate::same::Held> },
}

/// A cell to a machine.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum FromCell {
	/// The answer to Hello. `reset` says the deck was put back from a backup since this machine
	/// last joined: every change follows from the first, and the machine sends all it holds.
	Welcome { generation: String, number: u64, reset: bool },
	/// A push was merged and written. `version` is what the cell holds of that history now;
	/// `number` the deck's change it became, or the history's last when it brought nothing new;
	/// `name` the name the history goes by now, when it was moved meanwhile.
	Pushed {
		id: u64,
		history: String,
		number: u64,
		name: Option<String>,
		#[serde(skip)]
		version: Vec<u8>,
	},
	/// A move or a taking away was written.
	Done { id: u64, number: u64 },
	/// What was asked was not done.
	Refused { id: u64, why: Why, text: String },
	/// A change another machine made, or one of the changes this machine was away for.
	Change(Change),
	/// Every change up to `number` has been sent: what follows is live.
	Caught { number: u64 },
	/// Another machine's presence.
	Presence { machine: String, presence: Value },
	/// The answer to Same: how many histories both hold the same changes of, and which of those
	/// the two hold differently. One of the two copies of each is damaged.
	Differ { compared: usize, histories: Vec<String> },
}

/// Why a cell refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
	/// Not a name a history may go by.
	Name,
	/// More bytes than one push may carry.
	Large,
	/// Another history, made apart from this one, already goes by that name.
	Taken,
	/// The update could not be read.
	Broken,
	/// No history goes by that name.
	Missing,
	/// The account is past what it may keep or do.
	Limit,
	/// Hello was not said first, or named a deck this machine may not open.
	Hello,
	/// The cell could not write it down; nothing was taken, and trying again later is right.
	Trouble,
	/// Hello named a deck that is not the account's: the machine asks which is, and joins that.
	Deck,
}

/// One change of a deck, as its cell numbered it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Change {
	pub number: u64,
	pub history: String,
	pub kind: Kind,
	/// The new name, for a move.
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub name: Option<String>,
	/// The Loro update, for an update or a whole history.
	#[serde(skip)]
	pub update: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
	/// Loro updates to merge.
	Update,
	/// A history's whole state, for a machine that may hold none of it. Merges like an update.
	Whole,
	/// The history goes by `name` now.
	Moved,
	/// The history was taken away.
	Gone,
}

/// Why a frame could not be read.
#[derive(Clone, Debug, PartialEq)]
pub struct Unreadable(pub String);

impl std::fmt::Display for Unreadable {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		f.write_str(&self.0)
	}
}

impl std::error::Error for Unreadable {}

/// A message that goes in a frame.
pub trait Framed: Serialize + for<'de> Deserialize<'de> {
	/// The bytes it carries beside its head.
	fn body(&self) -> &[u8];
	fn body_mut(&mut self) -> Option<&mut Vec<u8>>;

	/// The message as one frame.
	fn frame(&self) -> Vec<u8> {
		let head = serde_json::to_vec(self).unwrap_or_default();
		let body = self.body();
		let mut out = Vec::with_capacity(4 + head.len() + body.len());
		out.extend_from_slice(&(head.len() as u32).to_le_bytes());
		out.extend_from_slice(&head);
		out.extend_from_slice(body);
		out
	}

	/// The message a frame holds.
	fn unframe(frame: &[u8]) -> Result<Self, Unreadable> {
		let (length, rest) = frame.split_at_checked(4).ok_or_else(|| Unreadable("A frame shorter than its own length".into()))?;
		let length = u32::from_le_bytes([length[0], length[1], length[2], length[3]]) as usize;
		let (head, body) = rest.split_at_checked(length).ok_or_else(|| Unreadable("A frame shorter than its head".into()))?;
		let mut message: Self = serde_json::from_slice(head).map_err(|e| Unreadable(format!("A frame's head could not be read: {e}")))?;
		match message.body_mut() {
			Some(place) => *place = body.to_vec(),
			None if !body.is_empty() => return Err(Unreadable("A message that carries no bytes came with some".into())),
			None => {}
		}
		Ok(message)
	}
}

impl Framed for ToCell {
	fn body(&self) -> &[u8] {
		match self {
			ToCell::Push { update, .. } => update,
			_ => &[],
		}
	}
	fn body_mut(&mut self) -> Option<&mut Vec<u8>> {
		match self {
			ToCell::Push { update, .. } => Some(update),
			_ => None,
		}
	}
}

impl Framed for FromCell {
	fn body(&self) -> &[u8] {
		match self {
			FromCell::Pushed { version, .. } => version,
			FromCell::Change(change) => &change.update,
			_ => &[],
		}
	}
	fn body_mut(&mut self) -> Option<&mut Vec<u8>> {
		match self {
			FromCell::Pushed { version, .. } => Some(version),
			FromCell::Change(change) => Some(&mut change.update),
			_ => None,
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	#[test]
	fn every_message_comes_back_from_its_frame() {
		let to_cell = [
			ToCell::Hello { deck: "d1".into(), name: "Work".into(), generation: None, after: 0 },
			ToCell::Hello { deck: "d1".into(), name: String::new(), generation: Some("g2".into()), after: 41 },
			ToCell::Push { id: 7, history: "canvas/launch".into(), first: true, update: vec![0, 1, 2, 255, b'{'] },
			ToCell::Moved { id: 8, history: "canvas/launch".into(), name: "canvas/launch-plan".into() },
			ToCell::Gone { id: 9, history: "card/old".into() },
			ToCell::Want { history: "card/pricing".into() },
			ToCell::Presence { presence: json!({ "canvas": "launch", "at": [10, 20] }) },
		];
		for message in to_cell {
			assert_eq!(ToCell::unframe(&message.frame()).unwrap(), message);
		}
		let from_cell = [
			FromCell::Welcome { generation: "g2".into(), number: 41, reset: false },
			FromCell::Pushed { id: 7, history: "canvas/launch".into(), number: 42, name: None, version: vec![9, 9] },
			FromCell::Done { id: 8, number: 43 },
			FromCell::Refused { id: 9, why: Why::Taken, text: "Another canvas goes by that name".into() },
			FromCell::Change(Change { number: 44, history: "card/pricing".into(), kind: Kind::Update, name: None, update: vec![1, 2, 3] }),
			FromCell::Change(Change { number: 45, history: "card/pricing".into(), kind: Kind::Moved, name: Some("card/prices".into()), update: vec![] }),
			FromCell::Caught { number: 45 },
			FromCell::Presence { machine: "m2".into(), presence: json!({}) },
		];
		for message in from_cell {
			assert_eq!(FromCell::unframe(&message.frame()).unwrap(), message);
		}
	}

	#[test]
	fn a_frame_cut_short_or_carrying_bytes_it_should_not_is_refused() {
		let frame = ToCell::Push { id: 1, history: "home".into(), first: false, update: vec![1, 2, 3] }.frame();
		assert!(ToCell::unframe(&frame[..3]).is_err());
		assert!(ToCell::unframe(&frame[..10]).is_err());
		let mut gone = ToCell::Gone { id: 1, history: "home".into() }.frame();
		gone.push(1);
		assert!(ToCell::unframe(&gone).is_err());
		assert!(ToCell::unframe(b"\x02\x00\x00\x00{}").is_err(), "a head that says nothing");
	}
}
