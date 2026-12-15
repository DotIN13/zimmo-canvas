//! A page's side of a room (spec C.9): the person's deck drawn and edited in a browser, and a
//! guest's one canvas of it. What a page follows and sends of a canvas, what it does to the deck
//! by the deck's own rules (`zimmo-logic`), the cards it runs with their state, and who is here.
//! A machine's side, and what both share, is `rooms.rs`.

use super::{Ear, Listener, Room};
use crate::deck::Refusal;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use zimmo_history::{CanvasHistory, CardHistory, Edit, Meta};
use zimmo_logic::deck::{HOME, history_of};
use zimmo_logic::home;
use zimmo_logic::page::{self, Outgoing};
use zimmo_sync::{Change, FromCell, Why};

/// A card as a room's pages were last told it: its code's version, each part by a number that
/// changes when its text does, and its state.
pub(super) struct CardTold {
	code: String,
	parts: HashMap<String, u64>,
	state: serde_json::Map<String, Value>,
}

impl CardTold {
	fn of(card: &CardHistory) -> CardTold {
		use std::hash::{Hash, Hasher};
		let parts = card
			.files()
			.into_iter()
			.map(|(path, text)| {
				let mut hasher = std::collections::hash_map::DefaultHasher::new();
				text.hash(&mut hasher);
				(path, hasher.finish())
			})
			.collect();
		CardTold { code: card.code_version(), parts, state: card.state() }
	}
}

impl Room {
	/// A page of the cloud's own joins the room (spec C.9). It follows nothing yet: each canvas it
	/// opens is asked for by `page_follow`. `only` names the one history a guest may have.
	pub fn join_page(&mut self, line: u64, page: u64, name: &str, only: Option<String>) {
		self.listeners.insert(line, Listener { machine: String::new(), ear: Ear::Page { page, follows: HashSet::new(), name: name.to_string(), only } });
	}

	/// True when a page may have a history: any of its person's own deck, or the one shared with it.
	fn may_have(&self, line: u64, history: &str) -> bool {
		match self.listeners.get(&line) {
			Some(Listener { ear: Ear::Page { only: Some(only), .. }, .. }) => only == history,
			_ => true,
		}
	}

	/// The pages of the deck's own person: what is said of the whole deck is said to them alone.
	fn own_pages(&self) -> Vec<u64> {
		self.listeners.values().filter_map(|listener| if let Ear::Page { page, only: None, .. } = &listener.ear { Some(*page) } else { None }).collect()
	}

	/// A person says where they are at work on a canvas (spec C.9, E.5): the others following that
	/// canvas are told, as a machine's page is told where an agent works. Kept nowhere but here,
	/// and for as long as the page stays.
	pub fn page_presence(&mut self, line: u64, said: &Value, now: u64) {
		let Some(canvas) = said["canvas"].as_str().map(str::to_string) else { return };
		if !self.may_have(line, &history_of(&canvas)) {
			return;
		}
		let mark = json!({ "items": said.get("items").filter(|items| items.is_array()).cloned().unwrap_or_else(|| json!([])), "position": said.get("position").filter(|at| at.is_object()).cloned() });
		self.here.insert(line, (canvas.clone(), mark));
		self.say_here(line, &canvas, now + HERE_LASTS);
	}

	/// Tells the other pages following a canvas where one person is, until a time; a time that has passed takes the mark away.
	pub(super) fn say_here(&mut self, line: u64, canvas: &str, expires: u64) {
		let Some(Listener { ear: Ear::Page { name, .. }, .. }) = self.listeners.get(&line) else { return };
		let Some((_, mark)) = self.here.get(&line) else { return };
		let data = json!({
			"person": format!("p{line}"), "name": name, "color": HANDS[(line % HANDS.len() as u64) as usize],
			"canvas": canvas, "items": mark["items"], "position": mark["position"], "expires": expires,
		});
		let history = history_of(canvas);
		let pages: Vec<u64> = self
			.listeners
			.iter()
			.filter(|(other, _)| **other != line)
			.filter_map(|(_, listener)| match &listener.ear {
				Ear::Page { page, follows, .. } if follows.contains(&history) => Some(*page),
				_ => None,
			})
			.collect();
		for page in pages {
			self.events += 1;
			self.pages.send(page, Outgoing::Text(page::event(self.events, "person.presence", &data, Some(&format!("#canvas/{canvas}")), crate::now())));
		}
	}

	/// A page follows a history: it is answered what it lacks of it, by the version it holds, and
	/// is sent each change of it from then on. Both in one step, so no change falls between.
	pub fn page_follow(&mut self, line: u64, history: &str, have: Option<&[u8]>) -> Result<Vec<u8>, Refusal> {
		if !self.may_have(line, history) {
			return Err(not_shared());
		}
		let missing = self.deck.missing(history, have)?.ok_or_else(|| Refusal { why: Why::Missing, text: format!("No history goes by {history}") })?;
		if let Some(Listener { ear: Ear::Page { follows, .. }, .. }) = self.listeners.get_mut(&line) {
			follows.insert(history.to_string());
		}
		Ok(missing)
	}

	/// A page follows a history no longer.
	pub fn page_unfollow(&mut self, line: u64, history: &str) {
		if let Some(Listener { ear: Ear::Page { follows, .. }, .. }) = self.listeners.get_mut(&line) {
			follows.remove(history);
		}
	}

	/// A page's own change to a canvas: merged, written and numbered as a machine's push is, and
	/// passed on to every machine and to every other page that follows it. The page that made it
	/// is told the canvas changed, as every page is.
	pub fn page_push(&mut self, line: u64, history: &str, update: &[u8], now: u64) -> Result<(), Refusal> {
		if !self.may_have(line, history) {
			return Err(not_shared());
		}
		// a page changes what is there: a canvas is made by a call, never by an update to a new name
		if !self.deck.holds(history) {
			return Err(Refusal { why: Why::Missing, text: format!("No history goes by {history}") });
		}
		let pushed = self.deck.push(history, update, false, now)?;
		if let Some(change) = pushed.change {
			let history = change.history.clone();
			self.pass_on(line, &FromCell::Change(change));
			self.say_changed(Some(line), &history);
		}
		Ok(())
	}

	// ---- what a page asks the cloud to do to the deck itself (spec C.9). Each is the rule a
	// machine's core keeps (`zimmo_logic::home`), applied to the histories kept here: the cloud is
	// the hand, and the person the page is signed in as is who made the change.

	/// Makes a canvas: a history of its own by a name made from its title, and its tile on Home.
	/// Answers its name. Every machine and every page is told, the one that asked too.
	pub fn make_canvas(&mut self, title: &str, group: Option<&str>, who: &str, now: u64) -> Result<String, Refusal> {
		let title = home::title(title).ok_or_else(|| Refusal { why: Why::Name, text: "A canvas needs a title".into() })?;
		let name = home::free_name(title, "canvas", |name| name == HOME || self.deck.holds(&history_of(name)));
		let made = CanvasHistory::create(&home::new_canvas(title), &made_by(who, now, "")).map_err(unread)?;
		let pushed = self.deck.push(&history_of(&name), &made.export_all(), true, now)?;
		self.tell_all(pushed.change);
		// its tile on Home, when a machine has synced Home: in the group asked for, else in New
		if self.deck.holds(HOME) {
			self.author(HOME, who, now, "", |home| home::place_tile(home, &name, group.unwrap_or(home::NEW_GROUP)))?;
		}
		self.say_deck_changed();
		Ok(name)
	}

	/// Gives a canvas another title. Its name, and every URL to it, stay.
	pub fn rename_canvas(&mut self, canvas: &str, title: &str, who: &str, now: u64) -> Result<(), Refusal> {
		let title = home::title(title).ok_or_else(|| Refusal { why: Why::Name, text: "A canvas needs a title".into() })?;
		if canvas == HOME || !self.deck.holds(&history_of(canvas)) {
			return Err(Refusal { why: Why::Missing, text: format!("There is no canvas called {canvas}") });
		}
		self.author(&history_of(canvas), who, now, "Renamed", |_| home::renamed(title))?;
		self.say_deck_changed();
		Ok(())
	}

	/// Puts a canvas in the trash: its history is taken away as a machine takes one away, held to
	/// come back for as long as the rules say, and its tile leaves Home.
	pub fn trash_canvas(&mut self, canvas: &str, who: &str, now: u64) -> Result<(), Refusal> {
		let history = history_of(canvas);
		if canvas == HOME || !self.deck.holds(&history) {
			return Err(Refusal { why: Why::Missing, text: format!("There is no canvas called {canvas}") });
		}
		// where its tile stood is kept while the room is open, so it is put back there
		if let Some(stood) = self.deck.pen(HOME)?.and_then(|home| home::tile_stood(&home, canvas)) {
			self.stood.insert(canvas.to_string(), stood);
		}
		let (_, change) = self.deck.gone(&history, now)?;
		self.tell_all(change);
		if self.deck.holds(HOME) {
			self.author(HOME, who, now, "", |home| home::remove_tile(home, canvas))?;
		}
		self.say_deck_changed();
		Ok(())
	}

	/// Brings a canvas back out of the trash, while the cloud still holds it: its history whole,
	/// for the machines that let it go, and its tile back where it stood (or in New).
	pub fn untrash_canvas(&mut self, canvas: &str, who: &str, now: u64) -> Result<(), Refusal> {
		let history = history_of(canvas);
		if canvas == HOME || self.deck.holds(&history) {
			return Err(Refusal { why: Why::Taken, text: format!("There is a canvas called {canvas}: rename or trash it first") });
		}
		let whole = self.deck.held(&history)?.ok_or_else(|| Refusal { why: Why::Missing, text: format!("The canvas {canvas} is not in the trash") })?;
		let pushed = self.deck.push(&history, &whole, true, now)?;
		self.tell_all(pushed.change);
		if self.deck.holds(HOME) {
			let stood = self.stood.remove(canvas);
			self.author(HOME, who, now, "", |home| {
				let back = stood.as_ref().and_then(|stood| home::put_back(home, canvas, stood));
				back.unwrap_or_else(|| home::place_tile(home, canvas, stood.as_ref().and_then(|stood| stood["groupName"].as_str()).unwrap_or(home::NEW_GROUP)))
			})?;
		}
		self.say_deck_changed();
		Ok(())
	}

	// ---- cards, for a page that runs them (spec C.9): read from the deck, and their state set
	// by the same rule a machine keeps

	/// A card as the deck holds it now.
	fn card(&mut self, name: &str) -> Result<CardHistory, Refusal> {
		let missing = || Refusal { why: Why::Missing, text: format!("There is no card called {name}") };
		let whole = self.deck.missing(&format!("card/{name}"), None).map_err(|_| missing())?.ok_or_else(missing)?;
		CardHistory::replica(&whole).map_err(unread)
	}

	/// What card.read answers: the card's manifest, parts, state and versions. A page that reads a
	/// card shows it, so from here on the room says what changes of it.
	pub fn card_read(&mut self, name: &str) -> Result<Value, Refusal> {
		let card = self.card(name)?;
		let files = card.files();
		let manifest = files.get("card.json").and_then(|text| serde_json::from_str::<Value>(text).ok()).filter(Value::is_object).unwrap_or_else(
			|| json!({ "version": 1, "title": name.replace('-', " "), "size": { "width": 1000, "height": 625 }, "grow": false, "files": ["index.html"] }),
		);
		self.cards.insert(name.to_string(), CardTold::of(&card));
		Ok(json!({ "manifest": manifest, "files": files, "state": card.state(), "version": card.version(), "codeVersion": card.code_version() }))
	}

	/// The text of one of a card's parts, as the deck holds it now.
	pub fn card_part(&mut self, name: &str, path: &str) -> Result<Option<String>, Refusal> {
		Ok(self.card(name)?.files().remove(path))
	}

	/// Sets one key of a card's state, or takes it away: one change of the card's history, made
	/// by whoever the page says (the person, or the card itself), then passed on as any change is.
	pub fn set_state(&mut self, name: &str, key: &str, value: Option<Value>, caller: Value, now: u64) -> Result<(), Refusal> {
		let mut card = self.card(name)?;
		let have = card.have();
		let (mut keys, mut removed) = (serde_json::Map::new(), vec![]);
		match value {
			Some(value) => drop(keys.insert(key.to_string(), value)),
			None => removed.push(key.to_string()),
		}
		let meta = Meta { caller, time: now, ..Meta::default() };
		if card.set_state(&keys, &removed, &meta).map_err(unread)?.is_empty() {
			return Ok(());
		}
		let update = card.updates_since(Some(&have)).map_err(unread)?;
		let pushed = self.deck.push(&format!("card/{name}"), &update, false, now)?;
		self.tell_all(pushed.change);
		self.say_card(name);
		Ok(())
	}

	/// Tells every page what changed of a card since they were last told: its parts, by
	/// card.changed, and its state, by state.changed, as a machine's core tells its own pages.
	/// A card no page has read is shown by none, and nothing is said of it.
	pub(super) fn say_card(&mut self, name: &str) {
		let pages = self.own_pages();
		if pages.is_empty() {
			self.cards.clear();
			return;
		}
		let Some(before) = self.cards.remove(name) else { return };
		let Ok(card) = self.card(name) else { return };
		let now = CardTold::of(&card);
		let url = format!("#card/{name}");
		let caller = card
			.revisions(1, None)
			.first()
			.map(|revision| revision.caller.clone())
			.filter(Value::is_object)
			.unwrap_or_else(|| json!({ "kind": "person", "id": "" }));
		let mut parts: Vec<&String> = now
			.parts
			.iter()
			.filter(|(path, text)| before.parts.get(*path) != Some(*text))
			.map(|(path, _)| path)
			.chain(before.parts.keys().filter(|path| !now.parts.contains_key(*path)))
			.collect();
		parts.sort();
		let mut keys: Vec<&String> = now
			.state
			.iter()
			.filter(|(key, value)| before.state.get(*key) != Some(*value))
			.map(|(key, _)| key)
			.chain(before.state.keys().filter(|key| !now.state.contains_key(*key)))
			.collect();
		keys.sort();
		let mut said = vec![];
		if !parts.is_empty() || now.code != before.code {
			said.push(("card.changed", json!({ "url": url, "files": parts, "version": now.code, "caller": caller })));
		}
		if !keys.is_empty() {
			said.push(("state.changed", json!({ "url": url, "keys": keys, "version": card.version(), "caller": caller, "state": now.state })));
		}
		for (event, data) in said {
			for page in &pages {
				self.events += 1;
				self.pages.send(*page, Outgoing::Text(page::event(self.events, event, &data, Some(&url), crate::now())));
			}
		}
		self.cards.insert(name.to_string(), now);
	}

	/// Changes a canvas's history as its author: the edits a rule answers for the canvas as it is
	/// now, made by the person, then written, numbered and passed on as any change is.
	fn author(&mut self, history: &str, who: &str, now: u64, summary: &str, rule: impl FnOnce(&Value) -> Vec<Edit>) -> Result<(), Refusal> {
		let whole = self.deck.missing(history, None)?.ok_or_else(|| Refusal { why: Why::Missing, text: format!("No history goes by {history}") })?;
		let mut canvas = CanvasHistory::replica(&whole).map_err(unread)?;
		let edits = rule(canvas.pen());
		if edits.is_empty() {
			return Ok(());
		}
		canvas.edit(&edits, &made_by(who, now, summary)).map_err(unread)?;
		let Some(update) = canvas.take_outgoing() else { return Ok(()) };
		let pushed = self.deck.push(history, &update, false, now)?;
		self.tell_all(pushed.change);
		Ok(())
	}

	/// Passes a change the cloud made on to every machine and every page: nobody here made it.
	fn tell_all(&mut self, change: Option<Change>) {
		if let Some(change) = change {
			self.pass_on(NOBODY, &FromCell::Change(change));
		}
	}

	/// Tells every page the list of canvases changed.
	fn say_deck_changed(&mut self) {
		for page in self.own_pages() {
			self.events += 1;
			self.pages.send(page, Outgoing::Text(page::event(self.events, "deck.changed", &json!({ "what": "canvases" }), None, crate::now())));
		}
	}
}

/// How long a person's mark stays once said, in milliseconds: a page at work says it again before then.
const HERE_LASTS: u64 = 30_000;

/// The colours people at work on one canvas are drawn in, by the order they came.
const HANDS: [&str; 6] = ["#2563eb", "#db2777", "#16a34a", "#d97706", "#7c3aed", "#0891b2"];

/// What a page is told when it asks for more than the one canvas shared with it.
fn not_shared() -> Refusal {
	Refusal { why: Why::Missing, text: "Only one canvas is shared with you here".into() }
}

/// A line number no listener has: a change passed on from it reaches everyone.
const NOBODY: u64 = u64::MAX;

/// Who made a change the cloud wrote for a page: the person signed in there.
fn made_by(who: &str, now: u64, summary: &str) -> Meta {
	Meta { caller: json!({ "kind": "person", "id": who }), time: now, kind: "canvas".into(), summary: summary.into(), ..Meta::default() }
}

fn unread(error: zimmo_history::HistoryError) -> Refusal {
	Refusal { why: Why::Broken, text: error.0 }
}
