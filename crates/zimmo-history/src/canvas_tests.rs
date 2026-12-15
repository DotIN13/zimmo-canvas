//! What a canvas's history must do, case by case.

use super::*;
use serde_json::json;

fn by(who: &str, turn: Option<&str>, time: u64) -> Meta {
	Meta {
		caller: json!({ "kind": if who == "you" { "person" } else { "agent" }, "id": who }),
		turn: turn.map(str::to_string),
		time,
		kind: "canvas".into(),
		summary: String::new(),
		details: None,
	}
}

fn canvas() -> CanvasHistory {
	let pen = json!({ "version": "2.26", "children": [
		{ "type": "text", "id": "title", "content": "Launch plan", "x": 0, "y": 0 },
		{ "type": "frame", "id": "pricing", "x": 0, "y": 100, "children": [{ "type": "card", "id": "pricing-card", "url": "#card/pricing", "x": 20, "y": 20, "width": 470, "height": 310 }] }
	] });
	CanvasHistory::create(&pen, &by("you", None, 1_000)).unwrap()
}

fn add(id: &str, parent: Option<&str>) -> Edit {
	Edit::Insert {
		id: id.into(),
		parent: parent.map(str::to_string),
		index: 99,
		fields: json!({ "type": "rectangle", "x": 10.0, "y": 10 }).as_object().unwrap().clone(),
	}
}

fn ids(pen: &Value) -> Vec<&str> {
	pen["children"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap()).collect()
}

#[test]
fn it_holds_the_pen_document_it_was_made_from() {
	let history = canvas();
	assert_eq!(history.pen()["version"], "2.26");
	assert_eq!(ids(history.pen()), vec!["title", "pricing"]);
	assert_eq!(history.pen()["children"][1]["children"][0]["url"], "#card/pricing");
	assert_eq!(history.file(), *history.pen());
	assert_eq!(
		history.file()["children"][0].as_object().unwrap().keys().take(3).collect::<Vec<_>>(),
		vec!["type", "id", "x"],
		"the file's fields come in one fixed order"
	);
}

#[test]
fn each_change_is_a_revision_with_who_and_when() {
	let mut history = canvas();
	history.edit(&[add("box", None)], &by("ada", Some("u1"), 5_000)).unwrap();
	history.edit(&[Edit::Set { id: "box".into(), key: "x".into(), value: Some(json!(40)) }], &by("you", None, 6_000)).unwrap();
	let revisions = history.revisions(10);
	assert_eq!(revisions.len(), 3, "made, then two changes: {revisions:#?}");
	assert_eq!((revisions[1].rev, revisions[1].time, revisions[1].turn.as_deref()), (2, 5_000, Some("u1")));
	assert_eq!(revisions[1].caller["id"], "ada");
	assert_eq!(revisions[1].summary, "1 item added");
	assert_eq!(revisions[0].summary, "1 item changed");
	assert_eq!(history.pen()["children"][2]["x"], 40, "a whole number is one value however it was written");
}

#[test]
fn a_refused_edit_changes_nothing() {
	let mut history = canvas();
	let before = history.pen().clone();
	let refused = history.edit(&[add("box", None), Edit::Remove { id: "nobody".into() }], &by("you", None, 2_000));
	assert!(refused.is_err());
	assert_eq!(*history.pen(), before);
	assert_eq!(history.revisions(10).len(), 1);
}

#[test]
fn a_replica_follows_by_updates_and_gets_the_edits_to_mirror() {
	let mut core = canvas();
	let mut page = CanvasHistory::replica(&core.export_all()).unwrap();
	assert_eq!(page.pen(), core.pen());

	// the page draws a box: its own change goes out once, and the core's mirror learns what changed
	page.edit(&[add("box", Some("pricing"))], &by("you", None, 2_000)).unwrap();
	let out = page.take_outgoing().unwrap();
	assert!(page.take_outgoing().is_none());
	let edits = core.import(&out).unwrap();
	assert!(matches!(&edits[..], [Edit::Insert { id, .. }] if id == "box"), "{edits:?}");
	assert_eq!(core.revisions(1)[0].caller["id"], "you", "who made it travels with the change");

	// an agent changes the canvas through the core: the page hears it, and does not send it back
	core.edit(&[Edit::Set { id: "title".into(), key: "content".into(), value: Some(json!("Plan B")) }], &by("ada", Some("u1"), 3_000)).unwrap();
	let to_page = core.updates_since(Some(&page.have())).unwrap();
	let edits = page.import(&to_page).unwrap();
	assert_eq!(edits, vec![Edit::Set { id: "title".into(), key: "content".into(), value: Some(json!("Plan B")) }]);
	assert!(page.take_outgoing().is_none(), "what arrived is not handed back");
	assert_eq!(page.pen(), core.pen());
}

#[test]
fn two_people_moving_one_item_leave_one_item() {
	let mut here = canvas();
	let mut there = CanvasHistory::replica(&here.export_all()).unwrap();
	here.edit(&[Edit::Place { id: "pricing-card".into(), parent: None, index: 0 }], &by("you", None, 2_000)).unwrap();
	there.edit(&[add("new-frame", None)], &by("ada", Some("u1"), 2_000)).unwrap();
	there.edit(&[Edit::Place { id: "pricing-card".into(), parent: Some("new-frame".into()), index: 0 }], &by("ada", Some("u1"), 2_500)).unwrap();
	let (to_there, to_here) = (here.updates_since(Some(&there.have())).unwrap(), there.updates_since(Some(&here.have())).unwrap());
	there.import(&to_there).unwrap();
	here.import(&to_here).unwrap();
	assert_eq!(here.pen(), there.pen());
	let text = here.pen().to_string();
	assert_eq!(text.matches("\"pricing-card\"").count(), 1, "one card, wherever it ended up: {text}");
}

#[test]
fn an_item_one_takes_off_while_another_moves_it_can_still_be_changed_where_it_stays() {
	// whichever of the two changes wins when they meet, both holders show the same canvas, and
	// every item it shows can be changed and taken off: the list of ids never loses one the tree kept
	let mut stayed = 0;
	for mover_last in [false, true] {
		let mut here = canvas();
		let mut there = CanvasHistory::replica(&here.export_all()).unwrap();
		here.edit(&[add("box", None)], &by("you", None, 2_000)).unwrap();
		there.import(&here.updates_since(Some(&there.have())).unwrap()).unwrap();
		let take_off = |history: &mut CanvasHistory| history.edit(&[Edit::Remove { id: "box".into() }], &by("you", None, 3_000)).unwrap();
		let move_it = |history: &mut CanvasHistory| {
			// several moves, so this holder's changes are the later ones
			for index in [0, 2, 0, 1] {
				history.edit(&[Edit::Place { id: "box".into(), parent: None, index }], &by("ada", Some("u1"), 3_500)).unwrap();
			}
		};
		if mover_last {
			take_off(&mut here);
			move_it(&mut there);
		} else {
			move_it(&mut here);
			take_off(&mut there);
		}
		let (to_there, to_here) = (here.updates_since(Some(&there.have())).unwrap(), there.updates_since(Some(&here.have())).unwrap());
		there.import(&to_there).unwrap();
		here.import(&to_here).unwrap();
		assert_eq!(here.pen(), there.pen());
		let stays = here.pen().to_string().contains("\"box\"");
		for holder in [&mut here, &mut there] {
			let changed = holder.edit(&[Edit::Set { id: "box".into(), key: "x".into(), value: Some(json!(77)) }], &by("you", None, 4_000));
			assert_eq!(changed.is_ok(), stays, "an item on the canvas can be changed, one that is off cannot: {changed:?}");
		}
		let (to_there, to_here) = (here.updates_since(Some(&there.have())).unwrap(), there.updates_since(Some(&here.have())).unwrap());
		there.import(&to_there).unwrap();
		here.import(&to_here).unwrap();
		assert_eq!(here.pen(), there.pen());
		if stays {
			stayed += 1;
			here.edit(&[Edit::Remove { id: "box".into() }], &by("you", None, 5_000)).unwrap();
			assert!(!here.pen().to_string().contains("\"box\""), "and taken off");
		}
	}
	assert!(stayed > 0, "the move won at least once, so the case this is about was met");
}

#[test]
fn the_persons_own_changes_can_be_taken_back_and_brought_again() {
	let mut page = CanvasHistory::replica(&canvas().export_all()).unwrap();
	page.track_undo();
	page.edit(&[add("box", None)], &by("you", None, 2_000)).unwrap();
	page.edit(&[Edit::Set { id: "title".into(), key: "x".into(), value: Some(json!(300)) }], &by("you", None, 3_000)).unwrap();

	let edits = page.undo(&by("you", None, 4_000)).unwrap();
	assert_eq!(edits, vec![Edit::Set { id: "title".into(), key: "x".into(), value: Some(json!(0)) }]);
	let edits = page.undo(&by("you", None, 5_000)).unwrap();
	assert_eq!(edits, vec![Edit::Remove { id: "box".into() }]);
	assert!(page.undo(&by("you", None, 6_000)).unwrap().is_empty(), "what the canvas was made with is not the person's to take back");
	let edits = page.redo(&by("you", None, 7_000)).unwrap();
	assert!(matches!(&edits[..], [Edit::Insert { id, .. }] if id == "box"));
	assert_eq!(ids(page.pen()), vec!["title", "pricing", "box"]);
}

#[test]
fn it_reads_back_from_its_file_and_a_torn_write_loses_only_itself() {
	let mut history = canvas();
	let mut file = history.snapshot();
	history.edit(&[add("box", None)], &by("ada", Some("u1"), 5_000)).unwrap();
	let more = history.save().unwrap();
	assert!(history.save().is_none(), "nothing new to save");

	let torn = [file.clone(), more[..more.len() / 2].to_vec()].concat();
	assert_eq!(ids(CanvasHistory::load(&torn).unwrap().pen()), vec!["title", "pricing"]);

	file.extend(more);
	let mut again = CanvasHistory::load(&file).unwrap();
	assert_eq!(ids(again.pen()), vec!["title", "pricing", "box"]);
	assert_eq!(again.revisions(1)[0].caller["id"], "ada");
	again.edit(&[add("more", None)], &by("you", None, 6_000)).unwrap();
	assert_eq!(again.revisions(10).len(), 3);
}

#[test]
fn a_file_edited_by_hand_is_taken_in_as_the_edits_that_differ() {
	let mut history = canvas();
	let mut found = history.file();
	found["children"][0]["x"] = json!(120.0);
	found["children"].as_array_mut().unwrap().push(json!({ "type": "note", "name": "By hand", "content": "hello" }));
	let edits = history.take_in(&found, &Meta { caller: json!({ "kind": "file", "path": "canvases/plan/canvas.pen" }), ..by("you", None, 4_000) }).unwrap();
	assert_eq!(edits.len(), 2, "{edits:?}");
	assert_eq!(history.pen()["children"][2]["id"], "by-hand", "an item written without an id is given one");
	assert!(history.take_in(&history.file(), &by("you", None, 5_000)).unwrap().is_empty(), "the same file again changes nothing");
	assert_eq!(history.revisions(10).len(), 2);
}

#[test]
fn a_file_edited_from_an_older_version_keeps_what_changed_since() {
	let mut history = canvas();
	// the file as written, and the version it holds
	let base = history.pen().clone();
	let mut found = history.file();
	// meanwhile an agent adds an item and moves the title
	history.edit(&[add("box", None), Edit::Set { id: "title".into(), key: "y".into(), value: Some(json!(40)) }], &by("ada", Some("t1"), 2_000)).unwrap();
	// and by hand, from the older file: the title moved across, a note added
	found["children"][0]["x"] = json!(120);
	found["children"].as_array_mut().unwrap().push(json!({ "type": "note", "name": "By hand", "content": "hello" }));
	let file = Meta { caller: json!({ "kind": "file", "path": "canvases/plan/canvas.pen" }), ..by("you", None, 3_000) };
	let edits = history.take_in_from(&base, &found, &file).unwrap();
	assert_eq!(edits.len(), 2, "only the file's own edits: {edits:?}");
	// the note goes where the file put it among the items it knew; the agent's item stays
	assert_eq!(ids(history.pen()), ["title", "pricing", "by-hand", "box"]);
	assert_eq!(history.pen()["children"][0]["x"], 120, "the file's field is taken");
	assert_eq!(history.pen()["children"][0]["y"], 40, "the field changed meanwhile stays");
	assert_eq!(history.revisions(1)[0].caller["kind"], "file", "the change is the file's, and the newest");
	// the same file again, from itself, changes nothing
	let mut next = found.clone();
	pen::ensure_ids(&mut next);
	pen::normalize(&mut next);
	assert!(history.take_in_from(&next, &found, &file).unwrap().is_empty());
}

#[test]
fn a_file_that_changes_an_item_removed_meanwhile_leaves_it_removed() {
	let mut history = canvas();
	let base = history.pen().clone();
	let mut found = history.file();
	history.edit(&[Edit::Remove { id: "title".into() }], &by("ada", Some("t1"), 2_000)).unwrap();
	found["children"][0]["content"] = json!("Launch plan, v2");
	history.take_in_from(&base, &found, &by("you", None, 3_000)).unwrap();
	assert_eq!(ids(history.pen()), ["pricing"]);
}

#[test]
fn going_back_is_a_new_change_and_can_be_undone() {
	let mut history = canvas();
	let first = history.version();
	history.edit(&[add("box", None)], &by("ada", Some("u1"), 5_000)).unwrap();
	let with_box = history.version();
	assert_ne!(first, with_box);
	history.restore(&first, &by("you", None, 6_000)).unwrap();
	assert_eq!(ids(history.pen()), vec!["title", "pricing"]);
	assert_eq!(history.revisions(10).len(), 3, "nothing was erased");
	history.restore(&with_box, &by("you", None, 7_000)).unwrap();
	assert_eq!(ids(history.pen()), vec!["title", "pricing", "box"]);
	assert_eq!(ids(&history.state_at(&first).unwrap()), vec!["title", "pricing"]);
}

#[test]
fn undoing_a_turn_takes_back_only_that_turn_and_names_what_it_kept() {
	let mut history = canvas();
	history.edit(&[add("ada-1", None)], &by("ada", Some("u1"), 2_000)).unwrap();
	history.edit(&[add("mine", None)], &by("you", None, 3_000)).unwrap();
	history
		.edit(
			&[
				Edit::Set { id: "title".into(), key: "content".into(), value: Some(json!("Plan B")) },
				Edit::Set { id: "title".into(), key: "x".into(), value: Some(json!(50)) },
			],
			&by("ada", Some("u1"), 4_000),
		)
		.unwrap();
	history.edit(&[add("ada-next-turn", None)], &by("ada", Some("u2"), 5_000)).unwrap();
	history.edit(&[Edit::Set { id: "title".into(), key: "x".into(), value: Some(json!(80)) }], &by("you", None, 6_000)).unwrap();

	let (edits, clashes) = history.undo_turn("ada", "u1", &by("you", None, 7_000)).unwrap();
	assert!(!edits.is_empty());
	assert_eq!(ids(history.pen()), vec!["title", "pricing", "mine", "ada-next-turn"]);
	assert_eq!(history.pen()["children"][0]["content"], "Launch plan");
	assert_eq!(history.pen()["children"][0]["x"], 80, "moved by hand since: kept");
	assert_eq!(clashes.len(), 1, "{clashes:?}");
	assert_eq!(history.revisions(1)[0].caller["id"], "you");
}

#[test]
fn a_named_version_keeps_its_name_and_a_name_is_not_a_change() {
	let mut history = canvas();
	let first = history.version();
	history.label(&first, "Before the redesign", 2_000).unwrap();
	let again = CanvasHistory::load(&history.snapshot()).unwrap();
	let revisions = again.revisions(10);
	assert_eq!(revisions.len(), 1);
	assert_eq!(revisions[0].label.as_deref(), Some("Before the redesign"));
	assert!(history.label("nonsense", "x", 3_000).is_err());
}

#[test]
fn a_drag_is_many_edits_and_one_change() {
	let mut page = CanvasHistory::replica(&canvas().export_all()).unwrap();
	page.track_undo();
	for x in [10, 20, 30] {
		page.apply(&[Edit::Set { id: "title".into(), key: "x".into(), value: Some(json!(x)) }]).unwrap();
		assert_eq!(page.pen()["children"][0]["x"], x, "each step shows at once");
	}
	page.commit(&by("you", None, 2_000));
	page.commit(&by("you", None, 2_001));
	assert_eq!(page.revisions(10).len(), 2, "made, then the drag");
	let edits = page.undo(&by("you", None, 3_000)).unwrap();
	assert_eq!(edits, vec![Edit::Set { id: "title".into(), key: "x".into(), value: Some(json!(0)) }], "one undo takes the whole drag back");
}

#[test]
fn two_items_added_apart_under_one_id_are_told_apart_the_same_way_by_every_holder() {
	// two machines hold one canvas, and each adds an item called "first" while apart
	let mut here = canvas();
	let mut there = CanvasHistory::replica(&here.updates_since(None).unwrap()).unwrap();
	let fields = |content: &str| json!({ "type": "note", "content": content }).as_object().cloned().unwrap();
	here.edit(&[Edit::Insert { id: "first".into(), parent: None, index: 0, fields: fields("made here") }], &by("you", None, 2_000)).unwrap();
	there.edit(&[Edit::Insert { id: "first".into(), parent: None, index: 0, fields: fields("made there") }], &by("ada", Some("u1"), 2_000)).unwrap();
	assert!(here.mend(&by("core", None, 2_500)).unwrap().is_empty(), "nothing to mend while each holds one");
	let (mine, theirs) = (here.updates_since(None).unwrap(), there.updates_since(None).unwrap());
	here.import(&theirs).unwrap();
	there.import(&mine).unwrap();
	assert_eq!(ids(here.pen()).iter().filter(|id| **id == "first").count(), 2, "both are on the canvas, under one id");

	// each holder mends on its own, and both make the same change
	let given = here.mend(&by("core", None, 3_000)).unwrap();
	assert_eq!(given, [("first".to_string(), "first-2".to_string())]);
	assert_eq!(there.mend(&by("core", None, 3_000)).unwrap(), given);
	let (mine, theirs) = (here.updates_since(None).unwrap(), there.updates_since(None).unwrap());
	here.import(&theirs).unwrap();
	there.import(&mine).unwrap();
	assert_eq!(here.pen(), there.pen());
	let named: Vec<&str> = ids(here.pen()).into_iter().filter(|id| id.starts_with("first")).collect();
	assert_eq!(named.len(), 2);
	assert!(named.contains(&"first") && named.contains(&"first-2"), "{named:?}");
	assert!(here.mend(&by("core", None, 4_000)).unwrap().is_empty(), "mended once");

	// an edit by either id now means one item, on every holder
	let before = here.have();
	here.edit(
		&[Edit::Set { id: "first-2".into(), key: "content".into(), value: Some(json!("changed")) }, Edit::Remove { id: "first".into() }],
		&by("you", None, 5_000),
	)
	.unwrap();
	there.import(&here.updates_since(Some(&before)).unwrap()).unwrap();
	assert_eq!(here.pen(), there.pen());
	let left: Vec<&Value> =
		here.pen()["children"].as_array().unwrap().iter().filter(|item| item["id"].as_str().is_some_and(|id| id.starts_with("first"))).collect();
	assert_eq!(left.len(), 1);
	assert_eq!((left[0]["id"].as_str(), left[0]["content"].as_str()), (Some("first-2"), Some("changed")));
	assert!(here.revisions(10).iter().any(|r| r.summary == "Told apart items that shared an id"));
}
