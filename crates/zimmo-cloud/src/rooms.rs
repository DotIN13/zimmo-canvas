//! The decks a cell has open, each with the machines on its line (spec B.7).
//!
//! A room is one deck and the machines joined to it. Everything that touches the deck runs whole
//! while holding the room: a push is merged, written and numbered, and passed to the other
//! machines' queues, before the next push is looked at. So every machine is sent the deck's
//! changes in the order of their numbers, and a machine that joins is sent what it was away for
//! and put on the list of the listening in one step, with nothing lost in between.
//!
//! Each machine has a queue of frames waiting to be sent. One that is full means a machine too
//! slow to follow: it is let go, and catches up by number when it joins again.
//!
//! A room's work reads and writes the disk, so the line calls it away from the threads that
//! serve the sockets.

use crate::deck::{Deck, Refusal};
use parking_lot::Mutex;
use serde_json::Value;
use std::collections::HashMap;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::mpsc;
use zimmo_sync::message::Framed;
use zimmo_sync::{Change, FromCell, Why, rules};

/// One machine's place on a deck's line.
struct Listener {
	machine: String,
	queue: mpsc::Sender<Vec<u8>>,
}

pub struct Room {
	deck: Deck,
	listeners: HashMap<u64, Listener>,
}

/// An account and one of its decks.
type Key = (String, String);

pub struct Rooms {
	data: PathBuf,
	open: Mutex<HashMap<Key, Arc<Mutex<Room>>>>,
	last_line: AtomicU64,
}

impl Rooms {
	/// The rooms of a cell that keeps its decks under `data`.
	pub fn new(data: PathBuf) -> Rooms {
		Rooms { data, open: Mutex::new(HashMap::new()), last_line: AtomicU64::new(0) }
	}

	/// A number for one line, to tell it from the account's others.
	pub fn next_line(&self) -> u64 {
		self.last_line.fetch_add(1, Ordering::Relaxed) + 1
	}

	/// An account's deck, opened when it is not open yet.
	pub fn room(&self, account: &str, deck: &str) -> io::Result<Arc<Mutex<Room>>> {
		let key = (account.to_string(), deck.to_string());
		let mut open = self.open.lock();
		if let Some(room) = open.get(&key) {
			return Ok(room.clone());
		}
		let folder = self.data.join("decks").join(account).join(deck);
		let room = Arc::new(Mutex::new(Room { deck: Deck::open(&folder)?, listeners: HashMap::new() }));
		open.insert(key, room.clone());
		Ok(room)
	}

	/// The decks an account keeps here, by their ids.
	pub fn decks_of(&self, account: &str) -> Vec<String> {
		fs_names(&self.data.join("decks").join(account))
	}

	/// The accounts that keep decks here.
	pub fn accounts(&self) -> Vec<String> {
		fs_names(&self.data.join("decks"))
	}

	/// Closes the rooms nobody is in, folding a change list that has grown long on the way.
	pub fn tidy(&self, now: u64) {
		let mut open = self.open.lock();
		open.retain(|(account, deck), room| {
			// a room someone else holds is in use: looked at again next time
			let Some(mut room) = room.try_lock() else { return true };
			if room.deck.wants_fold()
				&& let Err(e) = room.deck.fold(now)
			{
				eprintln!("zimmo-cloud: the deck {account}/{deck} could not be folded: {e}");
			}
			if room.listeners.is_empty() {
				return false;
			}
			true
		});
	}

	/// Lets go of every line of a machine, in every room: it was removed from its account.
	pub fn drop_machine(&self, machine: &str) {
		for room in self.open.lock().values() {
			room.lock().listeners.retain(|_, listener| listener.machine != machine);
		}
	}

	/// How many decks are open and how many machines are on their lines.
	pub fn counts(&self) -> (usize, usize) {
		let open = self.open.lock();
		(open.len(), open.values().map(|room| room.lock().listeners.len()).sum())
	}
}

fn fs_names(folder: &std::path::Path) -> Vec<String> {
	std::fs::read_dir(folder)
		.into_iter()
		.flatten()
		.flatten()
		.filter(|entry| entry.path().is_dir())
		.filter_map(|entry| entry.file_name().to_str().map(str::to_string))
		.collect()
}

fn refused(id: u64, refusal: Refusal) -> FromCell {
	FromCell::Refused { id, why: refusal.why, text: refusal.text }
}

impl Room {
	/// A machine joins: it is welcomed, sent every change after the number it holds, told it has
	/// caught up, and listens from then on. What it is sent comes back in order, to go out before
	/// anything from its queue.
	pub fn join(&mut self, line: u64, machine: &str, generation: Option<&str>, after: u64, queue: mpsc::Sender<Vec<u8>>) -> Result<Vec<FromCell>, Refusal> {
		let reset = generation.is_some_and(|known| known != self.deck.generation());
		// a machine that joins another life of the deck, or its first, starts from the first change
		let after = if generation == Some(self.deck.generation()) { after } else { 0 };
		let mut out = vec![FromCell::Welcome { generation: self.deck.generation().to_string(), number: self.deck.number(), reset }];
		out.extend(self.deck.after(after)?.into_iter().map(FromCell::Change));
		out.push(FromCell::Caught { number: self.deck.number() });
		self.listeners.insert(line, Listener { machine: machine.to_string(), queue });
		Ok(out)
	}

	/// A machine's line ended.
	pub fn leave(&mut self, line: u64) {
		self.listeners.remove(&line);
	}

	/// True while a line is still listening: one let go for being slow, or because its machine
	/// was removed, is not.
	pub fn listens(&self, line: u64) -> bool {
		self.listeners.contains_key(&line)
	}

	pub fn push(&mut self, line: u64, id: u64, history: &str, update: &[u8], first: bool, now: u64) -> FromCell {
		match self.deck.push(history, update, first, now) {
			Ok(pushed) => {
				if let Some(change) = pushed.change {
					self.pass_on(line, &FromCell::Change(change));
				}
				FromCell::Pushed { id, history: history.to_string(), number: pushed.number, name: pushed.name, version: pushed.version }
			}
			Err(refusal) => refused(id, refusal),
		}
	}

	pub fn moved(&mut self, line: u64, id: u64, history: &str, name: &str, now: u64) -> FromCell {
		let done = self.deck.moved(history, name, now);
		self.done(line, id, done)
	}

	pub fn gone(&mut self, line: u64, id: u64, history: &str, now: u64) -> FromCell {
		let done = self.deck.gone(history, now);
		self.done(line, id, done)
	}

	fn done(&mut self, line: u64, id: u64, done: Result<(u64, Option<Change>), Refusal>) -> FromCell {
		match done {
			Ok((number, change)) => {
				if let Some(change) = change {
					self.pass_on(line, &FromCell::Change(change));
				}
				FromCell::Done { id, number }
			}
			Err(refusal) => refused(id, refusal),
		}
	}

	/// One history whole, for a machine that asks.
	pub fn want(&mut self, history: &str) -> FromCell {
		match self.deck.whole(history) {
			Ok(change) => FromCell::Change(change),
			Err(refusal) => refused(0, refusal),
		}
	}

	/// Compares what a machine says it holds with what the cell holds. Only a history both
	/// have the same changes of is compared: with other changes, the two are simply not level yet.
	pub fn same(&mut self, held: &[zimmo_sync::same::Held]) -> FromCell {
		let (mut compared, mut histories) = (0, vec![]);
		for one in held {
			let Ok(version) = self.deck.version(&one.history) else { continue };
			if version.is_empty() || zimmo_sync::ledger::hex(&version) != one.version {
				continue;
			}
			let Ok(value) = self.deck.value(&one.history) else { continue };
			compared += 1;
			if zimmo_sync::same::sameness(&value) != one.state {
				eprintln!("zimmo-cloud: ALARM: {} is held differently by a machine that has the same changes of it", one.history);
				histories.push(one.history.clone());
			}
		}
		FromCell::Differ { compared, histories }
	}

	/// A machine's presence, passed to the others and kept nowhere.
	pub fn presence(&mut self, line: u64, presence: Value) {
		let Some(machine) = self.listeners.get(&line).map(|listener| listener.machine.clone()) else { return };
		self.pass_on(line, &FromCell::Presence { machine, presence });
	}

	/// Puts the answer to what a machine said in that machine's own queue, behind the changes
	/// already waiting there: a machine must never be told its change became number 12 before it
	/// has been sent number 11.
	pub fn answer(&mut self, line: u64, message: &FromCell) {
		let sent = self.listeners.get(&line).is_some_and(|listener| listener.queue.try_send(message.frame()).is_ok());
		if !sent {
			self.listeners.remove(&line);
		}
	}

	/// Puts a message in the queue of every machine but the one it came from. A machine whose
	/// queue is full is let go.
	fn pass_on(&mut self, from: u64, message: &FromCell) {
		let frame = message.frame();
		self.listeners.retain(|line, listener| *line == from || listener.queue.try_send(frame.clone()).is_ok());
	}

	pub fn deck(&mut self) -> &mut Deck {
		&mut self.deck
	}
}

/// A queue for one machine's frames, as long as the rules say.
pub fn queue() -> (mpsc::Sender<Vec<u8>>, mpsc::Receiver<Vec<u8>>) {
	mpsc::channel(rules().line.queue)
}

/// What a machine is told when what it said could not be read.
pub fn unreadable(text: String) -> FromCell {
	FromCell::Refused { id: 0, why: Why::Broken, text }
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;
	use zimmo_history::{CanvasHistory, Meta};

	fn rooms(name: &str) -> Rooms {
		let folder = std::env::temp_dir().join(format!("zc-cloud-rooms-{name}-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&folder);
		Rooms::new(folder)
	}

	fn canvas() -> CanvasHistory {
		let pen = json!({ "version": "2.26", "children": [{ "type": "text", "id": "title", "content": "Plan", "x": 0, "y": 0 }] });
		CanvasHistory::create(&pen, &Meta { time: 1_000, kind: "canvas".into(), ..Meta::default() }).unwrap()
	}

	fn next(queue: &mut mpsc::Receiver<Vec<u8>>) -> Option<FromCell> {
		queue.try_recv().ok().map(|frame| FromCell::unframe(&frame).unwrap())
	}

	#[test]
	fn a_push_is_answered_to_its_machine_and_passed_to_the_others() {
		let rooms = rooms("pass");
		let room = rooms.room("a1", "d1").unwrap();
		let mut room = room.lock();
		let (ada, mut ada_queue) = queue();
		let (ben, mut ben_queue) = queue();
		let welcome = room.join(1, "m-ada", None, 0, ada).unwrap();
		assert!(matches!(welcome[..], [FromCell::Welcome { number: 0, reset: false, .. }, FromCell::Caught { number: 0 }]));
		room.join(2, "m-ben", None, 0, ben).unwrap();
		let answer = room.push(1, 7, "canvas/plan", &canvas().export_all(), true, 10);
		assert!(matches!(answer, FromCell::Pushed { id: 7, number: 1, .. }));
		assert!(next(&mut ada_queue).is_none(), "its own change is not sent back");
		assert!(matches!(next(&mut ben_queue), Some(FromCell::Change(change)) if change.number == 1 && change.history == "canvas/plan"));
		// an answer goes out behind what already waits for that machine
		let second = room.push(2, 3, "canvas/notes", &canvas().export_all(), true, 15);
		room.answer(2, &second);
		assert!(matches!(next(&mut ben_queue), Some(FromCell::Pushed { id: 3, number: 2, .. })));
		assert!(matches!(next(&mut ada_queue), Some(FromCell::Change(change)) if change.number == 2));
		room.presence(2, json!({ "canvas": "plan" }));
		assert_eq!(next(&mut ada_queue), Some(FromCell::Presence { machine: "m-ben".into(), presence: json!({ "canvas": "plan" }) }));
		assert!(matches!(room.moved(2, 8, "canvas/plan", "canvas/launch", 20), FromCell::Done { id: 8, number: 3 }));
		assert!(matches!(next(&mut ada_queue), Some(FromCell::Change(change)) if change.name.as_deref() == Some("canvas/launch")));
		assert!(matches!(room.gone(1, 9, "canvas/nowhere", 30), FromCell::Refused { id: 9, why: Why::Missing, .. }));
	}

	#[test]
	fn a_machine_that_joins_later_is_sent_what_it_was_away_for_then_listens() {
		let rooms = rooms("later");
		let room = rooms.room("a1", "d1").unwrap();
		let mut room = room.lock();
		let (ada, _ada_queue) = queue();
		room.join(1, "m-ada", None, 0, ada).unwrap();
		room.push(1, 1, "canvas/plan", &canvas().export_all(), true, 10);
		let generation = room.deck().generation().to_string();
		let (ben, mut ben_queue) = queue();
		let sent = room.join(2, "m-ben", Some(&generation), 0, ben).unwrap();
		assert!(matches!(&sent[..], [FromCell::Welcome { number: 1, reset: false, .. }, FromCell::Change(_), FromCell::Caught { number: 1 }]));
		room.push(1, 2, "canvas/notes", &canvas().export_all(), true, 20);
		assert!(matches!(next(&mut ben_queue), Some(FromCell::Change(change)) if change.number == 2));
		// a machine that knew another life of the deck is told so, and sent everything
		let (cy, _cy_queue) = queue();
		let sent = room.join(3, "m-cy", Some("another-life"), 2, cy).unwrap();
		assert!(matches!(&sent[..], [FromCell::Welcome { reset: true, .. }, FromCell::Change(_), FromCell::Change(_), FromCell::Caught { number: 2 }]));
	}

	#[test]
	fn a_machine_too_slow_to_follow_is_let_go() {
		let rooms = rooms("slow");
		let room = rooms.room("a1", "d1").unwrap();
		let mut room = room.lock();
		let (ada, _ada_queue) = queue();
		let (slow, _slow_queue) = mpsc::channel(2);
		room.join(1, "m-ada", None, 0, ada).unwrap();
		room.join(2, "m-slow", None, 0, slow).unwrap();
		for n in 0..3 {
			room.presence(1, json!({ "n": n }));
		}
		assert!(room.listens(1) && !room.listens(2));
	}

	#[test]
	fn a_room_nobody_is_in_is_closed_and_opens_again_as_it_was() {
		let rooms = rooms("tidy");
		{
			let room = rooms.room("a1", "d1").unwrap();
			let mut room = room.lock();
			let (ada, _queue) = queue();
			room.join(1, "m-ada", None, 0, ada).unwrap();
			room.push(1, 1, "canvas/plan", &canvas().export_all(), true, 10);
			room.leave(1);
		}
		assert_eq!(rooms.counts(), (1, 0));
		rooms.tidy(100);
		assert_eq!(rooms.counts(), (0, 0));
		assert_eq!(rooms.room("a1", "d1").unwrap().lock().deck().number(), 1);
		// two accounts' decks of one id are two decks
		assert_eq!(rooms.room("a2", "d1").unwrap().lock().deck().number(), 0);
	}
}
