//! Events: what the core tells pages (spec A.2, A.4).
//!
//! Every event has a place in one sequence. Pages hear them over the WebSocket; the last two
//! minutes are remembered, so a page that reconnects with the last sequence number it saw is sent
//! what it missed and nothing twice.

use crate::api;
use parking_lot::Mutex;
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::broadcast;

/// How long an event is remembered for a page that reconnects.
const REMEMBERED_FOR: u64 = 2 * 60 * 1000;

#[derive(Clone, Debug)]
pub struct Event {
	pub seq: u64,
	pub time: u64,
	pub name: &'static str,
	pub data: Value,
	/// The URL the event is about, for events that only watchers of it hear.
	pub about: Option<String>,
}

pub struct Events {
	sender: broadcast::Sender<Arc<Event>>,
	recent: Mutex<VecDeque<Arc<Event>>>,
	seq: AtomicU64,
}

impl Events {
	/// `after` is the last sequence number an earlier run of the core gave out.
	pub fn new(after: u64) -> Events {
		let (sender, _) = broadcast::channel(2048);
		Events { sender, recent: Mutex::new(VecDeque::new()), seq: AtomicU64::new(after) }
	}

	/// Tells everyone who should hear it. The name must be an event of the schema.
	pub fn emit(&self, name: &str, data: Value, about: Option<&str>) -> Arc<Event> {
		let name = api::event(name).map(|e| e.name).unwrap_or_else(|| panic!("{name} is not an event of the schema"));
		let event = Arc::new(Event { seq: self.seq.fetch_add(1, Ordering::SeqCst) + 1, time: crate::now(), name, data, about: about.map(str::to_string) });
		let mut recent = self.recent.lock();
		recent.push_back(event.clone());
		while recent.front().is_some_and(|old| event.time.saturating_sub(old.time) > REMEMBERED_FOR) {
			recent.pop_front();
		}
		drop(recent);
		// no page listening is not an error
		let _ = self.sender.send(event.clone());
		event
	}

	pub fn listen(&self) -> broadcast::Receiver<Arc<Event>> {
		self.sender.subscribe()
	}

	/// The newest sequence number given out.
	pub fn seq(&self) -> u64 {
		self.seq.load(Ordering::SeqCst)
	}

	/// The events after a sequence number; None when some of them are no longer remembered, and
	/// the page must read what it shows again.
	pub fn since(&self, seq: u64) -> Option<Vec<Arc<Event>>> {
		let recent = self.recent.lock();
		if seq >= self.seq() {
			return Some(vec![]);
		}
		match recent.front() {
			Some(oldest) if oldest.seq <= seq + 1 => Some(recent.iter().filter(|e| e.seq > seq).cloned().collect()),
			_ => None,
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	#[test]
	fn a_page_that_reconnects_gets_what_it_missed_and_nothing_twice() {
		let events = Events::new(100);
		let first = events.emit("deck.changed", json!({ "what": "canvases" }), None);
		events.emit("deck.changed", json!({ "what": "cards" }), None);
		assert_eq!(first.seq, 101);
		assert_eq!(events.since(101).unwrap().len(), 1);
		assert_eq!(events.since(102).unwrap().len(), 0);
		assert!(events.since(50).is_none(), "too far back: read again");
		assert_eq!(events.since(100).unwrap().len(), 2);
	}

	#[tokio::test]
	async fn a_listener_hears_events_in_order() {
		let events = Events::new(0);
		let mut heard = events.listen();
		events.emit("deck.changed", json!({ "what": "canvases" }), None);
		events.emit("canvas.changed", json!({ "canvas": "plan" }), Some("#canvas/plan"));
		assert_eq!(heard.recv().await.unwrap().seq, 1);
		let second = heard.recv().await.unwrap();
		assert_eq!((second.seq, second.about.as_deref()), (2, Some("#canvas/plan")));
	}
}
