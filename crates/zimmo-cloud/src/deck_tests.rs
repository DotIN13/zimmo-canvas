//! What a deck in a cell must do, case by case: several machines and one cell in one process,
//! every message passed through its frame as the line would carry it.

use super::*;
use serde_json::json;
use std::collections::BTreeMap;
use zimmo_history::{CanvasHistory, Edit, Meta};
use zimmo_sync::message::Framed;
use zimmo_sync::{FromCell, Ledger, ToCell};

fn scratch(name: &str) -> PathBuf {
	let folder = std::env::temp_dir().join(format!("zc-cloud-deck-{name}-{}", std::process::id()));
	let _ = fs::remove_dir_all(&folder);
	folder
}

fn meta(time: u64) -> Meta {
	Meta { caller: json!({ "kind": "person", "id": "you" }), time, kind: "canvas".into(), ..Meta::default() }
}

fn canvas(title: &str) -> CanvasHistory {
	let pen = json!({ "version": "2.26", "children": [{ "type": "text", "id": "title", "content": title, "x": 0, "y": 0 }] });
	CanvasHistory::create(&pen, &meta(1_000)).unwrap()
}

fn set(history: &mut CanvasHistory, id: &str, key: &str, value: Value) {
	history.edit(&[Edit::Set { id: id.into(), key: key.into(), value: Some(value) }], &meta(2_000)).unwrap();
}

fn add(history: &mut CanvasHistory, id: &str) {
	let fields = json!({ "type": "rectangle", "x": 10, "y": 10 }).as_object().unwrap().clone();
	history.edit(&[Edit::Insert { id: id.into(), parent: None, index: 99, fields }], &meta(3_000)).unwrap();
}

/// A machine as far as the line goes: its canvases and its ledger. What the core's sync does,
/// without a core.
#[derive(Default)]
struct Machine {
	ledger: Ledger,
	canvases: BTreeMap<String, CanvasHistory>,
	/// What it was refused, to look at.
	refused: Vec<Why>,
}

impl Machine {
	/// Joins, takes what it was away for, then sends what it holds that the cell lacks.
	fn sync(&mut self, cell: &mut Deck) {
		let ToCell::Hello { generation, after, .. } = over(&self.ledger.hello("d1", "Work")) else { panic!() };
		let reset = generation.as_deref() != Some(cell.generation());
		self.ledger.welcome(cell.generation());
		for change in cell.after(if reset { 0 } else { after }).unwrap() {
			self.take(&FromCell::Change(change));
		}
		self.ledger.caught(cell.number());
		self.push_all(cell);
	}

	/// Sends every history that is ahead, and again while the answers leave it ahead.
	fn push_all(&mut self, cell: &mut Deck) -> Vec<Change> {
		let mut passed_on = vec![];
		for history in self.canvases.keys().cloned().collect::<Vec<_>>() {
			for _ in 0..4 {
				let Some(held) = self.canvases.get(&history) else { break };
				let Some(push) = self.ledger.push(&history, held).unwrap() else { break };
				let ToCell::Push { id, history: pushed_to, first, update } = over(&push) else { panic!() };
				match cell.push(&pushed_to, &update, first, 5_000) {
					Ok(pushed) => {
						passed_on.extend(pushed.change.clone());
						let answer = back(&FromCell::Pushed { id, history: pushed_to, number: pushed.number, name: pushed.name, version: pushed.version });
						let FromCell::Pushed { id, number, version, name, .. } = answer else { panic!() };
						self.ledger.pushed(id, number, &version);
						if let Some(name) = name {
							self.rename(&history, &name);
							break;
						}
					}
					Err(refusal) => {
						self.ledger.refused(id);
						self.refused.push(refusal.why);
						break;
					}
				}
			}
		}
		passed_on
	}

	fn rename(&mut self, history: &str, name: &str) {
		if let Some(held) = self.canvases.remove(history) {
			self.canvases.insert(name.to_string(), held);
		}
		self.ledger.moved(history, name);
	}

	/// Takes one message from the cell.
	fn take(&mut self, message: &FromCell) {
		let FromCell::Change(change) = back(message) else { return };
		match change.kind {
			Kind::Update | Kind::Whole => match self.canvases.get_mut(&change.history) {
				Some(held) => {
					held.import(&change.update).unwrap();
				}
				None => {
					self.canvases.insert(change.history.clone(), CanvasHistory::replica(&change.update).unwrap());
				}
			},
			Kind::Moved => {
				if let Some(held) = self.canvases.remove(&change.history) {
					self.canvases.insert(change.name.clone().unwrap(), held);
				}
			}
			Kind::Gone => {
				// a history with changes the cell has not seen is not let go: it is pushed, and comes back
				let ahead = self.canvases.get(&change.history).is_some_and(|held| self.ledger.ahead(&change.history, held));
				if !ahead {
					self.canvases.remove(&change.history);
				}
			}
		}
		let kept = change.kind == Kind::Gone && self.canvases.contains_key(&change.history);
		if kept {
			self.ledger.caught(change.number);
		} else {
			self.ledger.took(&change);
		}
	}

	fn pen(&self, history: &str) -> Value {
		self.canvases[history].pen().clone()
	}
}

/// A message as it arrives at the cell: through its frame.
fn over(message: &ToCell) -> ToCell {
	ToCell::unframe(&message.frame()).unwrap()
}

/// A message as it arrives at a machine.
fn back(message: &FromCell) -> FromCell {
	FromCell::unframe(&message.frame()).unwrap()
}

#[test]
fn two_machines_changing_one_canvas_apart_come_to_hold_the_same() {
	let mut cell = Deck::open(&scratch("same")).unwrap();
	let (mut ada, mut ben) = (Machine::default(), Machine::default());
	ada.canvases.insert("canvas/launch".into(), canvas("Launch"));
	ada.sync(&mut cell);
	assert_eq!(cell.number(), 1);
	ben.sync(&mut cell);
	assert_eq!(ben.pen("canvas/launch"), ada.pen("canvas/launch"));
	assert_eq!(ben.ledger.number, 1);

	// apart: one moves the title and adds a box, the other colours the title and adds another
	set(ada.canvases.get_mut("canvas/launch").unwrap(), "title", "x", json!(40));
	add(ada.canvases.get_mut("canvas/launch").unwrap(), "box-a");
	set(ben.canvases.get_mut("canvas/launch").unwrap(), "title", "fill", json!("#ff0000"));
	add(ben.canvases.get_mut("canvas/launch").unwrap(), "box-b");
	ada.sync(&mut cell);
	ben.sync(&mut cell);
	ada.sync(&mut cell);
	let pen = ada.pen("canvas/launch");
	assert_eq!(ben.pen("canvas/launch"), pen);
	assert_eq!((pen["children"][0]["x"].clone(), pen["children"][0]["fill"].clone()), (json!(40), json!("#ff0000")), "both changes to one item stand");
	let ids: Vec<&str> = pen["children"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap()).collect();
	assert!(ids.contains(&"box-a") && ids.contains(&"box-b"), "{ids:?}");
	assert_eq!(cell.version("canvas/launch").unwrap(), ada.canvases["canvas/launch"].have());
	assert_eq!((ada.ledger.number, ben.ledger.number, cell.number()), (3, 3, 3));
	// in step: nothing more to say
	assert!(ada.push_all(&mut cell).is_empty() && ben.push_all(&mut cell).is_empty());
	assert_eq!(cell.number(), 3);
}

#[test]
fn a_push_made_twice_is_one_change() {
	let mut cell = Deck::open(&scratch("twice")).unwrap();
	let launch = canvas("Launch");
	let first = cell.push("canvas/launch", &launch.export_all(), true, 10).unwrap();
	let again = cell.push("canvas/launch", &launch.export_all(), true, 20).unwrap();
	assert_eq!((first.number, again.number, cell.number()), (1, 1, 1));
	assert!(first.change.is_some() && again.change.is_none());
	assert_eq!(first.version, again.version);
	assert_eq!(cell.after(0).unwrap().len(), 1);
}

#[test]
fn a_machine_that_was_away_is_sent_the_changes_after_its_number_in_order() {
	let mut cell = Deck::open(&scratch("away")).unwrap();
	let mut ada = Machine::default();
	ada.canvases.insert("canvas/launch".into(), canvas("Launch"));
	ada.canvases.insert("canvas/notes".into(), canvas("Notes"));
	ada.sync(&mut cell);
	let mut ben = Machine::default();
	ben.sync(&mut cell);
	for x in 1..=4 {
		set(ada.canvases.get_mut("canvas/launch").unwrap(), "title", "x", json!(x));
		ada.sync(&mut cell);
	}
	let changes = cell.after(ben.ledger.number).unwrap();
	assert_eq!(changes.iter().map(|c| c.number).collect::<Vec<_>>(), vec![3, 4, 5, 6]);
	assert!(changes.iter().all(|c| c.history == "canvas/launch" && c.kind == Kind::Update));
	ben.sync(&mut cell);
	assert_eq!(ben.pen("canvas/launch"), ada.pen("canvas/launch"));
	assert_eq!(ben.ledger.number, 6);
	assert!(cell.after(6).unwrap().is_empty());
}

#[test]
fn the_deck_is_there_when_the_cell_starts_again() {
	let folder = scratch("again");
	let mut ada = Machine::default();
	ada.canvases.insert("canvas/launch".into(), canvas("Launch"));
	let (generation, version) = {
		let mut cell = Deck::open(&folder).unwrap();
		ada.sync(&mut cell);
		set(ada.canvases.get_mut("canvas/launch").unwrap(), "title", "x", json!(7));
		ada.sync(&mut cell);
		(cell.generation().to_string(), cell.version("canvas/launch").unwrap())
	};
	let mut cell = Deck::open(&folder).unwrap();
	assert_eq!((cell.generation(), cell.number()), (generation.as_str(), 2));
	assert_eq!(cell.version("canvas/launch").unwrap(), version);
	let mut ben = Machine::default();
	ben.sync(&mut cell);
	assert_eq!(ben.pen("canvas/launch"), ada.pen("canvas/launch"));
	// and it goes on numbering from where it was
	set(ben.canvases.get_mut("canvas/launch").unwrap(), "title", "x", json!(9));
	ben.sync(&mut cell);
	assert_eq!(cell.number(), 3);
}

#[test]
fn folding_keeps_every_history_and_sends_a_machine_away_past_it_whole_histories() {
	let folder = scratch("fold");
	let mut cell = Deck::open(&folder).unwrap();
	let (mut ada, mut ben, mut cy) = (Machine::default(), Machine::default(), Machine::default());
	ada.canvases.insert("canvas/launch".into(), canvas("Launch"));
	ada.canvases.insert("canvas/notes".into(), canvas("Notes"));
	ada.sync(&mut cell);
	ben.sync(&mut cell);
	for x in 1..=3 {
		set(ada.canvases.get_mut("canvas/launch").unwrap(), "title", "x", json!(x));
		ada.sync(&mut cell);
	}
	assert!(!cell.wants_fold());
	cell.fold(9_000).unwrap();
	assert!(cell.after(5).unwrap().is_empty());
	// away since before the fold: the changed history comes whole, the other not at all
	let sent = cell.after(ben.ledger.number).unwrap();
	assert_eq!(sent.iter().map(|c| (c.history.as_str(), c.kind, c.number)).collect::<Vec<_>>(), vec![("canvas/launch", Kind::Whole, 5)]);
	ben.sync(&mut cell);
	assert_eq!(ben.pen("canvas/launch"), ada.pen("canvas/launch"));
	// a machine that never joined gets both
	cy.sync(&mut cell);
	assert_eq!((cy.pen("canvas/launch"), cy.pen("canvas/notes")), (ada.pen("canvas/launch"), ada.pen("canvas/notes")));
	// changes after the fold are a list again, and the deck opens from files and list together
	set(ben.canvases.get_mut("canvas/notes").unwrap(), "title", "x", json!(50));
	ben.sync(&mut cell);
	assert_eq!(cell.after(5).unwrap().iter().map(|c| c.kind).collect::<Vec<_>>(), vec![Kind::Update]);
	drop(cell);
	let mut cell = Deck::open(&folder).unwrap();
	assert_eq!(cell.number(), 6);
	assert_eq!(cell.version("canvas/notes").unwrap(), ben.canvases["canvas/notes"].have());
	assert_eq!(cell.version("canvas/launch").unwrap(), ada.canvases["canvas/launch"].have());
	ada.sync(&mut cell);
	assert_eq!(ada.pen("canvas/notes"), ben.pen("canvas/notes"));
}

#[test]
fn a_fold_stopped_before_its_books_were_written_leaves_the_deck_as_it_was() {
	let folder = scratch("stopped");
	let mut ada = Machine::default();
	ada.canvases.insert("canvas/launch".into(), canvas("Launch"));
	let mut cell = Deck::open(&folder).unwrap();
	ada.sync(&mut cell);
	set(ada.canvases.get_mut("canvas/launch").unwrap(), "title", "x", json!(3));
	ada.sync(&mut cell);
	let books = fs::read(folder.join("deck.json")).unwrap();
	let list = fs::read(folder.join("changes.log")).unwrap();
	cell.fold(9_000).unwrap();
	drop(cell);
	// as if the cell had stopped after writing the histories whole: the old books and the old list
	fs::write(folder.join("deck.json"), books).unwrap();
	fs::write(folder.join("changes.log"), list).unwrap();
	let mut cell = Deck::open(&folder).unwrap();
	assert_eq!(cell.number(), 2);
	assert_eq!(cell.version("canvas/launch").unwrap(), ada.canvases["canvas/launch"].have());
	assert_eq!(cell.after(0).unwrap().len(), 2);
}

#[test]
fn a_push_to_a_name_that_moved_lands_on_the_history_where_it_is_now() {
	let folder = scratch("moved");
	let mut cell = Deck::open(&folder).unwrap();
	let (mut ada, mut ben) = (Machine::default(), Machine::default());
	ada.canvases.insert("canvas/launch".into(), canvas("Launch"));
	ada.sync(&mut cell);
	ben.sync(&mut cell);
	let (number, change) = cell.moved("canvas/launch", "canvas/plan", 10).unwrap();
	assert_eq!((number, change.as_ref().map(|c| c.kind)), (2, Some(Kind::Moved)));
	assert_eq!(cell.moved("canvas/launch", "canvas/plan", 20).unwrap(), (2, None), "said twice, done once");
	ada.rename("canvas/launch", "canvas/plan");
	// ben changed it under its old name while away
	set(ben.canvases.get_mut("canvas/launch").unwrap(), "title", "x", json!(40));
	let passed_on = ben.push_all(&mut cell);
	assert_eq!(passed_on.iter().map(|c| c.history.as_str()).collect::<Vec<_>>(), vec!["canvas/plan"]);
	assert!(ben.canvases.contains_key("canvas/plan") && !ben.canvases.contains_key("canvas/launch"), "told its new name with the answer");
	ada.sync(&mut cell);
	ben.sync(&mut cell);
	assert_eq!(ada.pen("canvas/plan"), ben.pen("canvas/plan"));
	assert_eq!(ada.pen("canvas/plan")["children"][0]["x"], json!(40));
	// a machine that joins later goes through the move in order
	let mut cy = Machine::default();
	cy.sync(&mut cell);
	assert_eq!(cy.canvases.keys().collect::<Vec<_>>(), vec!["canvas/plan"]);
	// a new canvas may take the name that was left
	let mut dee = Machine { ledger: cy.ledger.clone(), ..Machine::default() };
	dee.canvases.insert("canvas/launch".into(), canvas("Another launch"));
	dee.push_all(&mut cell);
	assert_eq!(dee.refused, vec![]);
	assert_eq!(cell.histories().collect::<Vec<_>>(), vec!["canvas/launch", "canvas/plan"]);
	// and the books say the same after a fold and a restart
	cell.fold(9_000).unwrap();
	drop(cell);
	let cell = Deck::open(&folder).unwrap();
	assert_eq!(cell.histories().collect::<Vec<_>>(), vec!["canvas/launch", "canvas/plan"]);
}

#[test]
fn a_history_taken_away_comes_back_when_a_machine_had_changed_it() {
	let folder = scratch("gone");
	let mut cell = Deck::open(&folder).unwrap();
	let (mut ada, mut ben, mut cy) = (Machine::default(), Machine::default(), Machine::default());
	ada.canvases.insert("canvas/launch".into(), canvas("Launch"));
	ada.sync(&mut cell);
	ben.sync(&mut cell);
	cy.sync(&mut cell);
	// ada takes it away; cy, who changed nothing, lets it go
	ada.canvases.remove("canvas/launch");
	ada.ledger.gone("canvas/launch");
	assert_eq!(cell.gone("canvas/launch", 10).unwrap().0, 2);
	assert_eq!(cell.gone("canvas/launch", 20).unwrap(), (2, None));
	cy.sync(&mut cell);
	assert!(cy.canvases.is_empty());
	assert_eq!(cell.histories().count(), 0);
	// ben had changed it meanwhile: it comes back, with ben's change, for everyone
	set(ben.canvases.get_mut("canvas/launch").unwrap(), "title", "x", json!(40));
	ben.sync(&mut cell);
	assert_eq!(cell.histories().collect::<Vec<_>>(), vec!["canvas/launch"]);
	ada.sync(&mut cell);
	cy.sync(&mut cell);
	assert_eq!(ada.pen("canvas/launch"), ben.pen("canvas/launch"));
	assert_eq!(cy.pen("canvas/launch")["children"][0]["x"], json!(40));
	drop(cell);
	let mut cell = Deck::open(&folder).unwrap();
	assert_eq!(cell.version("canvas/launch").unwrap(), ben.canvases["canvas/launch"].have());
}

#[test]
fn what_was_taken_away_is_held_thirty_days_and_then_let_go() {
	let folder = scratch("let-go");
	let mut cell = Deck::open(&folder).unwrap();
	let launch = canvas("Launch");
	cell.push("canvas/launch", &launch.export_all(), true, 0).unwrap();
	cell.gone("canvas/launch", 1_000).unwrap();
	let day = 24 * 60 * 60 * 1000;
	cell.fold(29 * day).unwrap();
	assert!(folder.join("h1.loro").exists());
	// still held: pushed again it is the same history, back
	let back = cell.push("canvas/launch", &launch.export_all(), true, 29 * day).unwrap();
	assert_eq!(back.change.map(|c| c.kind), Some(Kind::Whole));
	cell.gone("canvas/launch", 30 * day).unwrap();
	cell.fold(61 * day).unwrap();
	assert!(!folder.join("h1.loro").exists(), "let go for good");
	assert_eq!(cell.gone("canvas/launch", 62 * day).unwrap().1, None, "its name still says it went");
	// a machine away past the fold is told it went
	let sent = Deck::open(&folder).unwrap().after(1).unwrap();
	assert_eq!(sent.iter().map(|c| (c.history.as_str(), c.kind)).collect::<Vec<_>>(), vec![("canvas/launch", Kind::Gone)]);
}

#[test]
fn two_histories_made_apart_under_one_name_are_not_merged() {
	let mut cell = Deck::open(&scratch("apart")).unwrap();
	let (mut ada, mut ben) = (Machine::default(), Machine::default());
	ada.canvases.insert("canvas/launch".into(), canvas("Ada's launch"));
	ben.canvases.insert("canvas/launch".into(), canvas("Ben's launch"));
	ada.sync(&mut cell);
	ben.ledger.welcome(cell.generation());
	ben.push_all(&mut cell);
	assert_eq!(ben.refused, vec![Why::Taken]);
	assert_eq!(cell.number(), 1);
	assert_eq!(cell.version("canvas/launch").unwrap(), ada.canvases["canvas/launch"].have());
	// under a name of its own it is taken
	ben.rename("canvas/launch", "canvas/launch-2");
	ben.push_all(&mut cell);
	assert_eq!(cell.histories().collect::<Vec<_>>(), vec!["canvas/launch", "canvas/launch-2"]);
}

#[test]
fn a_deck_put_back_from_a_backup_is_filled_in_by_its_machines() {
	let folder = scratch("put-back");
	let kept = scratch("put-back-kept");
	let (mut ada, mut ben) = (Machine::default(), Machine::default());
	ada.canvases.insert("canvas/launch".into(), canvas("Launch"));
	{
		let mut cell = Deck::open(&folder).unwrap();
		ada.sync(&mut cell);
		ben.sync(&mut cell);
		// the backup is taken here
		fs::create_dir_all(&kept).unwrap();
		for entry in fs::read_dir(&folder).unwrap().flatten() {
			fs::copy(entry.path(), kept.join(entry.file_name())).unwrap();
		}
		// and both machines go on: changes the backup never saw
		set(ada.canvases.get_mut("canvas/launch").unwrap(), "title", "x", json!(40));
		ada.sync(&mut cell);
		ben.canvases.insert("canvas/notes".into(), canvas("Notes"));
		ben.sync(&mut cell);
		assert_eq!(cell.number(), 3);
	}
	let mut cell = Deck::open(&kept).unwrap();
	let before = cell.generation().to_string();
	cell.put_back().unwrap();
	assert_ne!(cell.generation(), before);
	assert_eq!(cell.number(), 1);
	ben.sync(&mut cell);
	ada.sync(&mut cell);
	ben.sync(&mut cell);
	assert_eq!(ada.pen("canvas/launch"), ben.pen("canvas/launch"));
	assert_eq!(ada.pen("canvas/launch")["children"][0]["x"], json!(40), "what the backup never saw is back");
	assert_eq!(ada.pen("canvas/notes"), ben.pen("canvas/notes"));
	assert_eq!(cell.histories().collect::<Vec<_>>(), vec!["canvas/launch", "canvas/notes"]);
	assert_eq!(ada.ledger.generation.as_deref(), Some(cell.generation()));
	assert_eq!(Deck::open(&kept).unwrap().generation(), cell.generation());
}

#[test]
fn what_cannot_be_taken_is_refused_and_changes_nothing() {
	let mut cell = Deck::open(&scratch("refused")).unwrap();
	let launch = canvas("Launch");
	let why = |refused: Result<Pushed, Refusal>| refused.unwrap_err().why;
	assert_eq!(why(cell.push("canvas/../launch", &launch.export_all(), true, 0)), Why::Name);
	assert_eq!(why(cell.push("canvas/launch", b"not an update", true, 0)), Why::Broken);
	assert_eq!(why(cell.push("canvas/launch", &vec![0; rules().push.largest + 1], true, 0)), Why::Large);
	assert_eq!(cell.moved("canvas/launch", "canvas/plan", 0).unwrap_err().why, Why::Missing);
	assert_eq!(cell.gone("canvas/launch", 0).unwrap_err().why, Why::Missing);
	assert_eq!(cell.whole("canvas/launch").unwrap_err().why, Why::Missing);
	assert_eq!(cell.number(), 0);
	// an update that stands on changes the cell lacks is answered that nothing is held
	let mut launch = launch;
	let start = launch.have();
	set(&mut launch, "title", "x", json!(4));
	let later = cell.push("canvas/launch", &launch.updates_since(Some(&start)).unwrap(), false, 0).unwrap();
	assert_eq!((later.number, later.version.len(), later.change), (0, 0, None));
	cell.push("canvas/launch", &launch.export_all(), true, 0).unwrap();
	cell.push("canvas/notes", &canvas("Notes").export_all(), true, 0).unwrap();
	assert_eq!(cell.moved("canvas/launch", "canvas/notes", 0).unwrap_err().why, Why::Taken);
	assert_eq!(cell.moved("canvas/launch", "canvas/a b", 0).unwrap_err().why, Why::Name);
}

/// Numbers that look random and are the same on every run, so a failure can be run again.
struct Dice(u64);

impl Dice {
	fn roll(&mut self, sides: usize) -> usize {
		self.0 ^= self.0 << 13;
		self.0 ^= self.0 >> 7;
		self.0 ^= self.0 << 17;
		(self.0 % sides as u64) as usize
	}
}

#[test]
fn five_machines_editing_at_random_with_lines_cut_and_answers_lost_end_holding_the_same() {
	for seed in [0x9e37_79b9_7f4a_7c15u64, 0x0123_4567_89ab_cdef, 0xdead_beef_cafe_f00d, 0x5151_5151_1234_4321, 0x0f0f_f0f0_aaaa_5555] {
		let folder = scratch(&format!("random-{seed:x}"));
		let mut dice = Dice(seed);
		let mut cell = Deck::open(&folder).unwrap();
		let mut machines: Vec<Machine> = (0..5).map(|_| Machine::default()).collect();
		machines[0].canvases.insert("canvas/launch".into(), canvas("Launch"));
		for machine in &mut machines {
			machine.sync(&mut cell);
		}
		let mut made = 0;
		for round in 0..600 {
			let who = dice.roll(5);
			let machine = &mut machines[who];
			match dice.roll(10) {
				// the line is up for a moment: it catches up and sends
				0 | 1 => machine.sync(&mut cell),
				// a push whose answer never arrives: the cell has it, the machine does not know
				2 => {
					let held = &machine.canvases["canvas/launch"];
					if let Some(push) = machine.ledger.push("canvas/launch", held).unwrap() {
						let ToCell::Push { history, first, update, .. } = over(&push) else { panic!() };
						cell.push(&history, &update, first, 5_000 + round).unwrap();
					}
				}
				// the cell stops and starts again from its disk
				3 if round % 7 == 0 => {
					drop(cell);
					cell = Deck::open(&folder).unwrap();
				}
				// an edit made with no line at all
				_ => {
					let history = machine.canvases.get_mut("canvas/launch").unwrap();
					// every item on the canvas, with whether it is a frame and whether it stands at the top
					let mut items: Vec<(String, bool, bool)> = vec![];
					for item in history.pen()["children"].as_array().unwrap() {
						let frame = item["type"] == "frame";
						items.push((item["id"].as_str().unwrap().to_string(), frame, true));
						for inner in item["children"].as_array().into_iter().flatten() {
							items.push((inner["id"].as_str().unwrap().to_string(), false, false));
						}
					}
					let frames: Vec<String> = items.iter().filter(|(_, frame, _)| *frame).map(|(id, _, _)| id.clone()).collect();
					let (one, is_frame, _) = items[dice.roll(items.len())].clone();
					let top = items.iter().filter(|(_, _, top)| *top).count();
					let edit = match dice.roll(9) {
						0 | 1 => {
							made += 1;
							let fields = json!({ "type": "rectangle", "x": dice.roll(900), "y": dice.roll(600) }).as_object().unwrap().clone();
							Edit::Insert { id: format!("m{who}-{made}"), parent: None, index: dice.roll(top + 1), fields }
						}
						2 => {
							made += 1;
							let fields =
								json!({ "type": "frame", "x": dice.roll(900), "y": dice.roll(600), "width": 300, "height": 200 }).as_object().unwrap().clone();
							Edit::Insert { id: format!("f{who}-{made}"), parent: None, index: dice.roll(top + 1), fields }
						}
						// off the canvas, a frame with everything in it
						3 if items.len() > 4 && one != "title" => Edit::Remove { id: one },
						// to another place at the top
						4 => Edit::Place { id: one, parent: None, index: dice.roll(top) },
						// into a frame, which another machine may be taking off just now
						5 | 6 if !is_frame && !frames.is_empty() => {
							Edit::Place { id: one, parent: Some(frames[dice.roll(frames.len())].clone()), index: dice.roll(3) }
						}
						7 => Edit::Set { id: one, key: "fill".into(), value: Some(json!(format!("#{:06x}", dice.roll(0xff_ffff)))) },
						_ => Edit::Set { id: one, key: "x".into(), value: Some(json!(dice.roll(1200))) },
					};
					history.edit(&[edit], &meta(3_000 + round)).unwrap();
				}
			}
		}
		// every line comes up; twice round, so each has what the last to send sent
		for _ in 0..2 {
			for machine in &mut machines {
				machine.sync(&mut cell);
			}
		}
		let pen = machines[0].pen("canvas/launch");
		assert!(pen["children"].as_array().unwrap().len() > 3, "seed {seed:x}: the canvas holds what was made");
		let numbered = cell.number();
		for (at, machine) in machines.iter_mut().enumerate() {
			assert_eq!(machine.pen("canvas/launch"), pen, "seed {seed:x}: machine {at} holds what the first holds");
			assert!(machine.push_all(&mut cell).is_empty(), "seed {seed:x}: machine {at} has nothing the cell lacks");
			assert!(machine.refused.is_empty(), "seed {seed:x}: nothing was refused");
			assert_eq!(machine.ledger.number, numbered, "seed {seed:x}: machine {at} has every change the cell numbered");
		}
		assert_eq!(cell.number(), numbered, "seed {seed:x}: and none of that made a change");
		// a machine that joins only now is given the same canvas
		let mut late = Machine::default();
		late.sync(&mut cell);
		assert_eq!(late.pen("canvas/launch"), pen, "seed {seed:x}: and so does one that joins at the end");
		// the cell's own copy, summed as the hourly comparison sums it, is the machines'
		let theirs = zimmo_sync::same::sameness(&cell.value("canvas/launch").unwrap());
		let ours = zimmo_sync::same::sameness(&zimmo_history::Synced::state(&machines[0].canvases["canvas/launch"]));
		assert_eq!(theirs, ours, "seed {seed:x}: the cell holds the same state");
	}
}
