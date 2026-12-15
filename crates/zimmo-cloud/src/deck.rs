//! One deck as a cell keeps it (spec B.7): every history merged, every change numbered.
//!
//! ```text
//! <deck's folder>/
//!   deck.json        { generation, folded, nextFile, histories: { <name>: { file, last } },
//!                      gone: { <name>: { number, time, to?, file?, last? } } }
//!   changes.log      the changes since the last fold (changes.rs)
//!   h<file>.loro     a history whole, as it stood at the last fold
//! ```
//!
//! A push is merged into the cell's own copy of the history, appended to the change list and
//! synced, and only then answered. The list numbers every change of the deck from 1; a machine
//! that was away asks for the changes after the last number it holds. When the list grows long it
//! is folded: each history is written whole, and the list starts again from there. A machine that
//! was away past a fold is sent each changed history whole, which merges like any update.
//!
//! A history that was moved leaves its old name pointing at the new one, so a push that still
//! uses the old name lands. A history taken away is held for a while longer, and a push to it
//! brings it back: an edit made on one machine is never lost to a deletion made on another.
//!
//! A history is read from disk the first time it is touched, not when the deck opens.

use crate::changes::{Changes, Head};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io;
use std::path::{Path, PathBuf};
use zimmo_history::replica::{reach_of, related};
use zimmo_history::{Replica, Synced};
use zimmo_sync::{Change, Kind, Why, name, rules};

/// Why the cell did not do what was asked.
#[derive(Clone, Debug, PartialEq)]
pub struct Refusal {
	pub why: Why,
	pub text: String,
}

impl Refusal {
	fn new(why: Why, text: impl Into<String>) -> Refusal {
		Refusal { why, text: text.into() }
	}

	fn trouble(e: impl std::fmt::Display) -> Refusal {
		Refusal::new(Why::Trouble, format!("The cloud could not write this down: {e}"))
	}
}

/// What a push came to.
#[derive(Clone, Debug, PartialEq)]
pub struct Pushed {
	/// The deck's change it became; the history's last change when it brought nothing new.
	pub number: u64,
	/// What the cell holds of the history now.
	pub version: Vec<u8>,
	/// The name the history goes by, when that is not the name pushed to.
	pub name: Option<String>,
	/// The change to pass on to the deck's other machines; None when nothing was new.
	pub change: Option<Change>,
}

/// A history the cell holds.
struct Held {
	/// Which `h<file>.loro` is its own.
	file: u64,
	/// The last change that touched it.
	last: u64,
	/// The history itself, once it has been touched.
	replica: Option<Replica>,
}

/// What stands at a name no history goes by any more.
struct Tomb {
	number: u64,
	time: u64,
	/// The name the history moved to; None when it was taken away.
	moved_to: Option<String>,
	/// A history taken away, held to come back.
	held: Option<Held>,
}

pub struct Deck {
	folder: PathBuf,
	generation: String,
	/// The last change taken.
	number: u64,
	/// The last change folded into the histories' own files.
	folded: u64,
	next_file: u64,
	histories: BTreeMap<String, Held>,
	gone: BTreeMap<String, Tomb>,
	changes: Changes,
	/// For each change in the list that carries an update, the file of the history it is for.
	files: BTreeMap<u64, u64>,
	/// When the last change was taken, epoch milliseconds; 0 for a deck nothing was ever pushed to.
	changed: u64,
}

impl Deck {
	/// Opens the deck kept in a folder, making it when the folder holds none.
	pub fn open(folder: &Path) -> io::Result<Deck> {
		fs::create_dir_all(folder)?;
		let kept: Value = match fs::read(folder.join("deck.json")) {
			Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| io::Error::other(format!("deck.json could not be read: {e}")))?,
			Err(_) => Value::Null,
		};
		let number_of = |value: &Value, key: &str| value.get(key).and_then(Value::as_u64).unwrap_or(0);
		let held_of = |value: &Value| value.get("file").and_then(Value::as_u64).map(|file| Held { file, last: number_of(value, "last"), replica: None });
		let histories = kept.get("histories").and_then(Value::as_object).into_iter().flatten();
		let gone = kept.get("gone").and_then(Value::as_object).into_iter().flatten();
		let mut deck = Deck {
			folder: folder.to_path_buf(),
			generation: kept.get("generation").and_then(Value::as_str).map(str::to_string).unwrap_or_else(fresh),
			number: number_of(&kept, "folded"),
			folded: number_of(&kept, "folded"),
			next_file: number_of(&kept, "nextFile").max(1),
			histories: histories.filter_map(|(name, value)| Some((name.clone(), held_of(value)?))).collect(),
			gone: gone
				.map(|(name, value)| {
					let moved_to = value.get("to").and_then(Value::as_str).map(str::to_string);
					(name.clone(), Tomb { number: number_of(value, "number"), time: number_of(value, "time"), moved_to, held: held_of(value) })
				})
				.collect(),
			changes: Changes::open(&folder.join("changes.log"))?,
			files: BTreeMap::new(),
			changed: number_of(&kept, "changed"),
		};
		if kept.is_null() {
			deck.write_books()?;
		}
		// what the list holds past the last fold is done again, in order, on the books alone
		for head in deck.changes.heads().to_vec() {
			if head.number > deck.folded {
				deck.note(&head);
			}
		}
		Ok(deck)
	}

	/// Which life of the deck this is: another after it was put back from a backup.
	pub fn generation(&self) -> &str {
		&self.generation
	}

	/// The number of the last change taken.
	pub fn number(&self) -> u64 {
		self.number
	}

	/// The names of the histories held.
	pub fn histories(&self) -> impl Iterator<Item = &str> {
		self.histories.keys().map(String::as_str)
	}

	/// Merges a machine's update into a history, writes it down and numbers it. `first` says the
	/// machine has had nothing of this history confirmed: its update is the whole of it.
	pub fn push(&mut self, history: &str, update: &[u8], first: bool, now: u64) -> Result<Pushed, Refusal> {
		if !name::is_name(history) {
			return Err(Refusal::new(Why::Name, format!("{history} is not a name a history may go by")));
		}
		if update.len() > rules().push.largest {
			return Err(Refusal::new(Why::Large, format!("{} bytes are more than one push may carry", update.len())));
		}
		let reach = reach_of(update).map_err(|e| Refusal::new(Why::Broken, e.0))?;
		let mut lands = self.lands(history);
		if lands != history && first && self.histories.contains_key(&lands) {
			// a whole history sent to a name that moved away is the one that moved, or a new one made
			// under the name it left free
			let replica = self.take_replica(&lands)?;
			let same = related(&replica.have(), &reach).unwrap_or(false);
			self.put_replica(&lands, replica);
			if !same {
				lands = history.to_string();
			}
		}
		let moved = (lands != history).then(|| lands.clone());

		if self.histories.contains_key(&lands) {
			let mut replica = self.take_replica(&lands)?;
			if first && !replica.is_empty() && !related(&replica.have(), &reach).unwrap_or(false) {
				self.put_replica(&lands, replica);
				return Err(Refusal::new(Why::Taken, format!("Another history, made apart from this one, already goes by {lands}")));
			}
			let changed = replica.take(update).map_err(|e| Refusal::new(Why::Broken, e.0))?;
			let version = replica.have();
			if !changed {
				let number = self.histories.get(&lands).map(|held| held.last).unwrap_or(0);
				self.put_replica(&lands, replica);
				return Ok(Pushed { number, version, name: moved, change: None });
			}
			let change = Change { number: self.number + 1, history: lands.clone(), kind: Kind::Update, name: None, update: update.to_vec() };
			// not kept in memory when it could not be written: the next touch reads what the disk holds
			self.write(&change, now)?;
			self.put_replica(&lands, replica);
			return Ok(Pushed { number: change.number, version, name: moved, change: Some(change) });
		}

		// taken away, and still held: a push to it brings it back, whole, for the machines that let it go
		let comes_back = self.gone.get(&lands).is_some_and(|tomb| tomb.moved_to.is_none() && tomb.held.is_some());
		if comes_back {
			let mut replica = self.load_gone(&lands)?;
			if !first || related(&replica.have(), &reach).unwrap_or(false) {
				replica.take(update).map_err(|e| Refusal::new(Why::Broken, e.0))?;
				let version = replica.have();
				let change = Change { number: self.number + 1, history: lands.clone(), kind: Kind::Whole, name: None, update: replica.whole() };
				self.write(&change, now)?;
				self.put_replica(&lands, replica);
				return Ok(Pushed { number: change.number, version, name: moved, change: Some(change) });
			}
		}

		// a history the cell has not seen
		let mut replica = Replica::new();
		let changed = replica.take(update).map_err(|e| Refusal::new(Why::Broken, e.0))?;
		if !changed {
			// it stands on changes the cell lacks: answered that nothing is held, the machine sends all of it
			return Ok(Pushed { number: 0, version: vec![], name: moved, change: None });
		}
		let version = replica.have();
		let change = Change { number: self.number + 1, history: lands.clone(), kind: Kind::Update, name: None, update: update.to_vec() };
		self.write(&change, now)?;
		self.put_replica(&lands, replica);
		Ok(Pushed { number: change.number, version, name: moved, change: Some(change) })
	}

	/// A history goes by another name. Gives the change to pass on; None when it was already so.
	pub fn moved(&mut self, history: &str, name: &str, now: u64) -> Result<(u64, Option<Change>), Refusal> {
		if !name::is_name(name) {
			return Err(Refusal::new(Why::Name, format!("{name} is not a name a history may go by")));
		}
		if !self.histories.contains_key(history) {
			return match self.gone.get(history) {
				Some(tomb) if tomb.moved_to.as_deref() == Some(name) => Ok((tomb.number, None)),
				_ => Err(Refusal::new(Why::Missing, format!("No history goes by {history}"))),
			};
		}
		if self.histories.contains_key(name) {
			return Err(Refusal::new(Why::Taken, format!("Another history already goes by {name}")));
		}
		let change = Change { number: self.number + 1, history: history.to_string(), kind: Kind::Moved, name: Some(name.to_string()), update: vec![] };
		self.write(&change, now)?;
		Ok((change.number, Some(change)))
	}

	/// A history was taken away. It is held for a while, to come back.
	pub fn gone(&mut self, history: &str, now: u64) -> Result<(u64, Option<Change>), Refusal> {
		if !self.histories.contains_key(history) {
			return match self.gone.get(history) {
				Some(tomb) if tomb.moved_to.is_none() => Ok((tomb.number, None)),
				_ => Err(Refusal::new(Why::Missing, format!("No history goes by {history}"))),
			};
		}
		let change = Change { number: self.number + 1, history: history.to_string(), kind: Kind::Gone, name: None, update: vec![] };
		self.write(&change, now)?;
		Ok((change.number, Some(change)))
	}

	/// The changes after a number, in order: what a machine that was away is sent. Past a fold
	/// they are each changed history whole, and what was moved or taken away since.
	pub fn after(&mut self, number: u64) -> Result<Vec<Change>, Refusal> {
		if number >= self.folded {
			let heads: Vec<Head> = self.changes.heads().iter().filter(|head| head.number > number && head.number > self.folded).cloned().collect();
			return heads.iter().map(|head| self.changes.change(head).map_err(Refusal::trouble)).collect();
		}
		let mut out: Vec<(u64, u8, Change)> = vec![];
		for (history, tomb) in &self.gone {
			if tomb.number > number {
				let kind = if tomb.moved_to.is_some() { Kind::Moved } else { Kind::Gone };
				out.push((tomb.number, 0, Change { number: tomb.number, history: history.clone(), kind, name: tomb.moved_to.clone(), update: vec![] }));
			}
		}
		let changed: Vec<(String, u64)> =
			self.histories.iter().filter(|(_, held)| held.last > number).map(|(history, held)| (history.clone(), held.last)).collect();
		for (history, last) in changed {
			let replica = self.take_replica(&history)?;
			out.push((last, 1, Change { number: last, history: history.clone(), kind: Kind::Whole, name: None, update: replica.whole() }));
			self.put_replica(&history, replica);
		}
		// by number; a move or a taking away before the history that then stands at that number
		out.sort_by_key(|(number, order, _)| (*number, *order));
		Ok(out.into_iter().map(|(_, _, change)| change).collect())
	}

	/// One history whole, for a machine that asks.
	pub fn whole(&mut self, history: &str) -> Result<Change, Refusal> {
		let lands = self.lands(history);
		if !self.histories.contains_key(&lands) {
			return Err(Refusal::new(Why::Missing, format!("No history goes by {history}")));
		}
		let replica = self.take_replica(&lands)?;
		let last = self.histories.get(&lands).map(|held| held.last).unwrap_or(0);
		let change = Change { number: last, history: lands.clone(), kind: Kind::Whole, name: None, update: replica.whole() };
		self.put_replica(&lands, replica);
		Ok(change)
	}

	/// What the cell holds of a history, as a version.
	pub fn version(&mut self, history: &str) -> Result<Vec<u8>, Refusal> {
		let lands = self.lands(history);
		if !self.histories.contains_key(&lands) {
			return Ok(vec![]);
		}
		let replica = self.take_replica(&lands)?;
		let version = replica.have();
		self.put_replica(&lands, replica);
		Ok(version)
	}

	/// What a history holds now, as JSON: to compare with a machine's.
	pub fn value(&mut self, history: &str) -> Result<Value, Refusal> {
		let lands = self.lands(history);
		if !self.histories.contains_key(&lands) {
			return Ok(Value::Null);
		}
		let replica = self.take_replica(&lands)?;
		let value = replica.value();
		self.put_replica(&lands, replica);
		Ok(value)
	}

	/// True when a history goes by this name now.
	pub fn holds(&self, history: &str) -> bool {
		self.histories.contains_key(&self.lands(history))
	}

	/// Everything a holder that has `have` of a history lacks, as one update: what a page that
	/// follows a canvas is sent first (spec C.9). None when no history goes by the name.
	pub fn missing(&mut self, history: &str, have: Option<&[u8]>) -> Result<Option<Vec<u8>>, Refusal> {
		let lands = self.lands(history);
		if !self.histories.contains_key(&lands) {
			return Ok(None);
		}
		let replica = self.take_replica(&lands)?;
		let missing = replica.updates_since(have).map_err(|e| Refusal::new(Why::Broken, e.0));
		self.put_replica(&lands, replica);
		missing.map(Some)
	}

	/// A canvas as a pen tree, read from its history: what `canvas.read` answers a page. None when
	/// no history goes by the name. Nothing is drawn.
	pub fn pen(&mut self, history: &str) -> Result<Option<Value>, Refusal> {
		let lands = self.lands(history);
		if !self.histories.contains_key(&lands) {
			return Ok(None);
		}
		let replica = self.take_replica(&lands)?;
		let whole = replica.whole();
		self.put_replica(&lands, replica);
		let canvas = zimmo_history::CanvasHistory::replica(&whole).map_err(|e| Refusal::new(Why::Broken, e.0))?;
		Ok(Some(canvas.pen().clone()))
	}

	/// Every canvas of the deck by its name, with its title and how many items it holds, in the
	/// order of their titles. Home is not among them: it is the desktop they are tiles on.
	pub fn canvases(&mut self) -> Result<Vec<Value>, Refusal> {
		fn items(nodes: &Value) -> u64 {
			nodes.as_array().map(|nodes| nodes.iter().map(|node| 1 + items(&node["children"])).sum()).unwrap_or(0)
		}
		let names: Vec<String> = self.histories.keys().filter(|history| name::kind_of(history) == "canvas").cloned().collect();
		// the group each canvas's tile stands in on Home, where a machine has synced Home
		let home = self.pen(zimmo_logic::deck::HOME)?;
		let mut canvases = vec![];
		for history in &names {
			let held = self.value(history)?;
			let called = name::rest_of(history);
			let title = held["doc"]["name"].as_str().filter(|title| !title.trim().is_empty()).unwrap_or(called);
			let mut canvas = json!({ "name": called, "title": title, "items": items(&held["tree"]) });
			if let Some(home) = &home {
				canvas["group"] = json!(zimmo_logic::home::group_of(home, called));
			}
			canvases.push(canvas);
		}
		canvases.sort_by_key(|canvas| (canvas["title"].as_str().unwrap_or_default().to_lowercase(), canvas["name"].as_str().unwrap_or_default().to_string()));
		Ok(canvases)
	}

	/// What the deck holds, for its owner to read on the cloud's page (spec 3.24, B.7): each canvas
	/// by its title with how many items are on it, how many cards there are, and the files with
	/// their size. Read from the histories themselves; nothing is drawn.
	pub fn summary(&mut self) -> Result<Value, Refusal> {
		let canvases = self.canvases()?;
		let names: Vec<String> = self.histories.keys().cloned().collect();
		let (mut cards, mut files, mut bytes) = (0u64, 0u64, 0u64);
		for history in &names {
			match name::kind_of(history) {
				"card" => cards += 1,
				"files" => {
					let held = self.value(history)?;
					for entry in held["files"].as_object().into_iter().flatten().map(|(_, entry)| entry) {
						let entry: Value = entry.as_str().and_then(|text| serde_json::from_str(text).ok()).unwrap_or(Value::Null);
						files += 1;
						bytes += entry["s"].as_u64().unwrap_or(0);
					}
				}
				_ => {}
			}
		}
		Ok(json!({ "number": self.number, "changed": self.changed, "canvases": canvases, "cards": cards, "files": { "count": files, "bytes": bytes } }))
	}

	/// The fingerprint and size of the file a project's list names at a path; None when it names
	/// none there. What a page that shows a picture is answered from (spec C.9).
	pub fn file(&mut self, project: &str, path: &str) -> Result<Option<(String, u64)>, Refusal> {
		let held = self.value(&format!("files/{project}"))?;
		let entry = held["files"].get(path).and_then(Value::as_str).and_then(|text| serde_json::from_str::<Value>(text).ok());
		Ok(entry.and_then(|entry| Some((entry["f"].as_str()?.to_string(), entry["s"].as_u64().unwrap_or(0)))))
	}

	/// The fingerprint of every file this deck names: in the manifests of its projects, and in
	/// those taken away and still held to come back. A manifest that does not read as one is an
	/// error, never "no files": what is swept is decided from this.
	pub fn named_files(&mut self) -> Result<std::collections::HashSet<String>, Refusal> {
		fn gather(history: &str, value: &Value, into: &mut std::collections::HashSet<String>) -> Result<(), Refusal> {
			let unread = || Refusal::new(Why::Broken, format!("{history} does not read as a list of files"));
			// a manifest holds each path's entry as words: { "f": fingerprint, "s": size, … }
			let Some(files) = value.get("files").and_then(Value::as_object) else {
				// one that never held a file has no list yet
				return if value.as_object().is_some_and(|all| all.is_empty()) || value.is_null() { Ok(()) } else { Err(unread()) };
			};
			for entry in files.values() {
				let entry: Value = entry.as_str().and_then(|text| serde_json::from_str(text).ok()).ok_or_else(unread)?;
				into.insert(entry.get("f").and_then(Value::as_str).ok_or_else(unread)?.to_string());
			}
			Ok(())
		}
		let mut named = std::collections::HashSet::new();
		let here: Vec<String> = self.histories.keys().filter(|name| name.starts_with("files/")).cloned().collect();
		for history in here {
			let replica = self.take_replica(&history)?;
			let gathered = gather(&history, &replica.value(), &mut named);
			self.put_replica(&history, replica);
			gathered?;
		}
		let held: Vec<String> =
			self.gone.iter().filter(|(name, tomb)| name.starts_with("files/") && tomb.held.is_some()).map(|(name, _)| name.clone()).collect();
		for history in held {
			gather(&history, &self.load_gone(&history)?.value(), &mut named)?;
		}
		Ok(named)
	}

	/// True when the list has grown past what is kept before a fold.
	pub fn wants_fold(&self) -> bool {
		self.changes.bytes() > rules().changes.fold_past
	}

	/// Folds the change list into the histories' own files: each history changed since the last
	/// fold is written whole, then the books, then the list starts again. Stopped anywhere, the
	/// deck opens as it was: a history written whole merges the list's changes to nothing.
	pub fn fold(&mut self, now: u64) -> io::Result<()> {
		let touched: Vec<String> = self.histories.iter().filter(|(_, held)| held.last > self.folded).map(|(history, _)| history.clone()).collect();
		for history in touched {
			let mut replica = self.take_replica(&history).map_err(|e| io::Error::other(e.text))?;
			let file = self.histories.get(&history).map(|held| held.file).unwrap_or(0);
			let written = self.write_history(file, &mut replica);
			self.put_replica(&history, replica);
			written?;
		}
		// a history taken away since the last fold is written whole too: the list will not hold it any more
		let gone: Vec<String> =
			self.gone.iter().filter(|(_, tomb)| tomb.held.is_some() && tomb.number > self.folded).map(|(history, _)| history.clone()).collect();
		for history in gone {
			let mut replica = self.load_gone(&history).map_err(|e| io::Error::other(e.text))?;
			let file = self.gone.get(&history).and_then(|tomb| tomb.held.as_ref()).map(|held| held.file).unwrap_or(0);
			self.write_history(file, &mut replica)?;
		}
		// what was taken away long enough ago is let go for good; its name stays, to say it went
		let kept_for = rules().gone.kept_days * 24 * 60 * 60 * 1000;
		let mut dropped = vec![];
		for tomb in self.gone.values_mut() {
			if tomb.held.is_some() && now.saturating_sub(tomb.time) > kept_for {
				dropped.extend(tomb.held.take().map(|held| held.file));
			}
		}
		let folded = self.number;
		let before = std::mem::replace(&mut self.folded, folded);
		if let Err(e) = self.write_books() {
			self.folded = before;
			return Err(e);
		}
		self.changes.drop_through(folded)?;
		self.files.retain(|number, _| *number > folded);
		for file in dropped {
			let _ = fs::remove_file(self.history_path(file));
		}
		Ok(())
	}

	/// The deck was put back from a backup: it starts another life, so every machine sends what
	/// it holds that this copy lacks.
	pub fn put_back(&mut self) -> io::Result<()> {
		let before = std::mem::replace(&mut self.generation, fresh());
		if let Err(e) = self.write_books() {
			self.generation = before;
			return Err(e);
		}
		Ok(())
	}

	/// Lets go of the histories held in memory; each is read again when next touched.
	pub fn rest(&mut self) {
		for held in self.histories.values_mut() {
			held.replica = None;
		}
	}

	// ---- inside

	/// The name a push to `history` lands on: the name it was moved to, as far as moves go.
	fn lands(&self, history: &str) -> String {
		let mut lands = history.to_string();
		// a ring of moves cannot be written, but a walk that never ends must not be possible either
		for _ in 0..32 {
			if self.histories.contains_key(&lands) {
				break;
			}
			match self.gone.get(&lands).and_then(|tomb| tomb.moved_to.clone()) {
				Some(to) => lands = to,
				None => break,
			}
		}
		lands
	}

	/// Writes a change down, then does it on the books.
	fn write(&mut self, change: &Change, now: u64) -> Result<(), Refusal> {
		self.changes.append(change, now).map_err(Refusal::trouble)?;
		if let Some(head) = self.changes.heads().last().cloned() {
			self.note(&head);
		}
		Ok(())
	}

	/// Does one change of the list on the books: which history goes by which name, which change
	/// touched it last. The same for a change just written and for one read when the deck opens.
	fn note(&mut self, head: &Head) {
		self.number = self.number.max(head.number);
		self.changed = self.changed.max(head.time);
		match head.kind {
			Kind::Update | Kind::Whole => {
				if !self.histories.contains_key(&head.history) {
					// a whole history at a name where one was taken away is that one, back; anything
					// else at a free name is a new history, and what was held there is let go
					let back = match head.kind {
						Kind::Whole => self.gone.get_mut(&head.history).filter(|tomb| tomb.moved_to.is_none()).and_then(|tomb| tomb.held.take()),
						_ => None,
					};
					self.gone.remove(&head.history);
					let held = back.unwrap_or_else(|| {
						self.next_file += 1;
						Held { file: self.next_file - 1, last: 0, replica: None }
					});
					self.histories.insert(head.history.clone(), held);
				}
				if let Some(held) = self.histories.get_mut(&head.history) {
					held.last = head.number;
					self.files.insert(head.number, held.file);
				}
			}
			Kind::Moved => {
				let (Some(mut held), Some(name)) = (self.histories.remove(&head.history), head.name.clone()) else { return };
				held.last = head.number;
				self.gone.remove(&name);
				self.histories.insert(name.clone(), held);
				self.gone.insert(head.history.clone(), Tomb { number: head.number, time: head.time, moved_to: Some(name), held: None });
			}
			Kind::Gone => {
				let Some(mut held) = self.histories.remove(&head.history) else { return };
				held.replica = None;
				self.gone.insert(head.history.clone(), Tomb { number: head.number, time: head.time, moved_to: None, held: Some(held) });
			}
		}
	}

	fn history_path(&self, file: u64) -> PathBuf {
		self.folder.join(format!("h{file}.loro"))
	}

	/// A history read from disk: as it stood at the last fold, then the list's changes for it.
	fn load(&mut self, file: u64) -> Result<Replica, Refusal> {
		let mut replica = match fs::read(self.history_path(file)) {
			Ok(bytes) => Replica::load(&bytes).map_err(Refusal::trouble)?,
			Err(e) if e.kind() == io::ErrorKind::NotFound => Replica::new(),
			Err(e) => return Err(Refusal::trouble(e)),
		};
		let heads: Vec<Head> = self.changes.heads().iter().filter(|head| self.files.get(&head.number) == Some(&file)).cloned().collect();
		for head in heads {
			let update = self.changes.update(&head).map_err(Refusal::trouble)?;
			replica.take(&update).map_err(Refusal::trouble)?;
		}
		Ok(replica)
	}

	/// Takes a history out of the books to work on; `put_replica` gives it back.
	fn take_replica(&mut self, history: &str) -> Result<Replica, Refusal> {
		let (file, loaded) = match self.histories.get_mut(history) {
			Some(held) => (held.file, held.replica.take()),
			None => return Err(Refusal::new(Why::Missing, format!("No history goes by {history}"))),
		};
		match loaded {
			Some(replica) => Ok(replica),
			None => self.load(file),
		}
	}

	fn put_replica(&mut self, history: &str, replica: Replica) {
		if let Some(held) = self.histories.get_mut(history) {
			held.replica = Some(replica);
		}
	}

	/// The whole of a history that was taken away and is still held to come back; None when
	/// nothing by that name is held. Pushed again as a first push, it comes back.
	pub fn held(&mut self, history: &str) -> Result<Option<Vec<u8>>, Refusal> {
		let held = self.gone.get(history).is_some_and(|tomb| tomb.moved_to.is_none() && tomb.held.is_some());
		if !held || self.histories.contains_key(history) {
			return Ok(None);
		}
		Ok(Some(self.load_gone(history)?.whole()))
	}

	/// A history that was taken away, read from disk.
	fn load_gone(&mut self, history: &str) -> Result<Replica, Refusal> {
		let file = self.gone.get(history).and_then(|tomb| tomb.held.as_ref()).map(|held| held.file);
		match file {
			Some(file) => self.load(file),
			None => Err(Refusal::new(Why::Missing, format!("No history goes by {history}"))),
		}
	}

	/// Writes a history whole to its own file: beside it first, then in its place.
	fn write_history(&self, file: u64, replica: &mut Replica) -> io::Result<()> {
		put(&self.history_path(file), &replica.snapshot())
	}

	/// Writes `deck.json`.
	fn write_books(&self) -> io::Result<()> {
		let held = |held: &Held| json!({ "file": held.file, "last": held.last });
		let histories: Map<String, Value> = self.histories.iter().map(|(history, entry)| (history.clone(), held(entry))).collect();
		let gone: Map<String, Value> = self
			.gone
			.iter()
			.map(|(history, tomb)| {
				let mut entry = Map::new();
				entry.insert("number".into(), json!(tomb.number));
				entry.insert("time".into(), json!(tomb.time));
				if let Some(name) = &tomb.moved_to {
					entry.insert("to".into(), json!(name));
				}
				if let Some(Value::Object(fields)) = tomb.held.as_ref().map(held) {
					entry.extend(fields);
				}
				(history.clone(), Value::Object(entry))
			})
			.collect();
		let books = json!({ "generation": self.generation, "folded": self.folded, "nextFile": self.next_file, "changed": self.changed, "histories": histories, "gone": gone });
		put(&self.folder.join("deck.json"), books.to_string().as_bytes())
	}
}

/// Writes a file whole or not at all: beside itself, synced, then put in its place.
pub(crate) fn put(path: &Path, bytes: &[u8]) -> io::Result<()> {
	use std::io::Write;
	let beside = path.with_extension("next");
	let mut file = fs::File::create(&beside)?;
	file.write_all(bytes)?;
	file.sync_data()?;
	fs::rename(&beside, path)
}

/// A name no other life of a deck has: the time and what the system gives every new hasher.
fn fresh() -> String {
	let chance = std::collections::hash_map::RandomState::new().build_hasher().finish();
	let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
	format!("g{time:x}{chance:016x}")
}

#[cfg(test)]
#[path = "deck_tests.rs"]
mod tests;
