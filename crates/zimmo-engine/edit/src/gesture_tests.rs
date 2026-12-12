//! The gesture machine as a whole: what begins, what ends, and what is taken back.

use crate::desk::{Desk, META, NONE, boxes};
use crate::{Event, Input, Mode, Outcome, Pointer, Tool};
use engine_doc::Change;
use engine_scene::layout::Estimate;
use serde_json::json;

fn hosts() -> serde_json::Value {
	json!({"children":[
		{"type":"card","id":"pricing","url":"#card/pricing","x":100,"y":100,"width":300,"height":200},
		{"type":"browser","id":"notes","url":"#app/notes","x":500,"y":100,"width":300,"height":200},
		{"type":"card","id":"door","url":"#canvas/launch","x":100,"y":400,"width":300,"height":200},
		{"type":"rectangle","id":"plain","x":500,"y":400,"width":100,"height":100}
	]})
}

#[test]
fn each_press_begins_the_gesture_its_place_and_tool_call_for() {
	let mut desk = Desk::editing(boxes());
	let begins = |desk: &mut Desk, x: f64, y: f64| {
		desk.down(x, y, NONE);
		let name = desk.gesture();
		desk.key("Escape", NONE);
		name
	};
	assert_eq!(begins(&mut desk, 50.0, 50.0), "press");
	assert_eq!(begins(&mut desk, 700.0, 50.0), "marquee");
	desk.click(250.0, 50.0, NONE);
	assert_eq!(begins(&mut desk, 300.0, 100.0), "resize");
	assert_eq!(begins(&mut desk, 305.0, 50.0), "resize");
	assert_eq!(begins(&mut desk, 310.0, -10.0), "turn");
	assert_eq!(begins(&mut desk, 314.0, 50.0), "draw");
	for (tool, name) in [
		(Tool::Hand, "pan"),
		(Tool::Frame, "draw"),
		(Tool::Text, "draw"),
		(Tool::Note, "draw"),
		(Tool::Rectangle, "draw"),
		(Tool::Ellipse, "draw"),
		(Tool::Arrow, "draw"),
		(Tool::Card, "draw"),
		(Tool::Link, "link"),
	] {
		desk.set_tool(tool);
		assert_eq!(begins(&mut desk, 50.0, 50.0), name, "{tool:?}");
	}
	assert_eq!(desk.changes, 0, "and Escape left the canvas as it was each time");
}

#[test]
fn escape_steps_out_of_one_thing_at_a_time() {
	let mut desk = Desk::editing(boxes());
	desk.double_click(50.0, 450.0);
	desk.set_tool(Tool::Rectangle);
	desk.down(600.0, 600.0, NONE);
	desk.move_to(700.0, 700.0, NONE);
	// the gesture first
	desk.key("Escape", NONE);
	assert_eq!((desk.gesture(), desk.editor.tool()), ("none", Tool::Rectangle));
	// then the tool
	desk.take_events();
	desk.key("Escape", NONE);
	assert_eq!(desk.editor.tool(), Tool::Select);
	assert!(desk.take_events().contains(&Event::Tool(Tool::Select)));
	assert_eq!(desk.selection(), ["in"]);
	// then the frame gone into: it is selected in place of its child
	desk.key("Escape", NONE);
	assert_eq!(desk.selection(), ["page"]);
	assert!(desk.take_events().contains(&Event::Entered(None)));
	// then the selection
	desk.key("Escape", NONE);
	assert!(desk.selection().is_empty());
	assert_eq!(desk.editor.mode(), Mode::Edit);
	// and never edit mode itself (C.8)
	assert!(!desk.key("Escape", NONE).taken);
	assert_eq!(desk.editor.mode(), Mode::Edit);
	assert_eq!(desk.changes, 0);
}

/// The pointer inside a card, as the page reports it.
fn inside(desk: &mut Desk, x: f64, y: f64, down: bool) -> Outcome {
	desk.input(Input::HostPointer { x, y, down, modifiers: NONE })
}

#[test]
fn a_press_inside_a_card_is_the_card_s_own_and_selects_it_and_gives_it_the_keyboard_until_escape() {
	let mut desk = Desk::editing(hosts());
	desk.take_events();
	// the pointer over it lights it, and its tab shows
	assert!(!inside(&mut desk, 250.0, 200.0, false).taken);
	assert!(desk.overlay().paths.iter().any(|outline| outline.kind == "hover"));
	assert!(desk.overlay().labels.iter().any(|tab| tab.kind == "tab" && tab.text == "Pricing"));
	// a press inside: the card's own, and it selects the card
	let press = inside(&mut desk, 250.0, 200.0, true);
	assert!(!press.taken, "the card takes the press");
	assert_eq!(desk.selection(), ["pricing"]);
	assert!(desk.take_events().contains(&Event::Entered(Some("pricing".into()))));
	// the keyboard is the card's: the keys on it are not the editor's
	assert!(!desk.key("Backspace", NONE).taken);
	assert!(!desk.key("v", NONE).taken);
	assert!(desk.has("pricing"));
	// a card is resized by its corners only: it has four round handles and no turn
	let overlay = desk.overlay();
	assert_eq!(overlay.dots.iter().filter(|dot| dot.kind == "handle").count(), 4);
	// Escape gives the keyboard back, and the card stays selected
	assert!(desk.key("Escape", NONE).taken);
	assert!(desk.take_events().contains(&Event::Entered(None)));
	assert_eq!(desk.selection(), ["pricing"]);
	assert!(desk.key("Backspace", NONE).taken);
	assert!(!desk.has("pricing"));
}

#[test]
fn a_card_is_picked_up_by_its_tab_or_its_edge_and_resized_by_its_corners() {
	let mut desk = Desk::editing(hosts());
	// its tab, 24 px tall and 4 px above its top left corner (100, 100)
	desk.drag((110.0, 84.0), (110.0, 144.0), META);
	assert_eq!((desk.number("pricing", "x"), desk.number("pricing", "y")), (100.0, 160.0));
	assert_eq!(desk.selection(), ["pricing"]);
	// its edge, within 6 px outside its box: selected, the edge still moves it and does not resize it
	desk.drag((403.0, 300.0), (423.0, 300.0), META);
	assert_eq!((desk.number("pricing", "x"), desk.number("pricing", "width")), (120.0, 300.0));
	// its corner resizes it
	desk.drag((420.0, 360.0), (380.0, 320.0), META);
	assert_eq!((desk.number("pricing", "width"), desk.number("pricing", "height")), (260.0, 160.0));
	// just outside a corner it does not turn
	desk.down(428.0, 368.0, NONE);
	assert_ne!(desk.gesture(), "turn");
	desk.key("Escape", NONE);
	// a double press on its tab opens it in a window
	desk.take_events();
	desk.double_click(130.0, 144.0);
	assert!(desk.take_events().contains(&Event::Open("#card/pricing".into())));
}

#[test]
fn a_press_on_the_canvas_takes_the_keyboard_back_from_a_card() {
	let mut desk = Desk::editing(hosts());
	inside(&mut desk, 650.0, 200.0, true);
	assert!(desk.take_events().contains(&Event::Entered(Some("notes".into()))));
	desk.click(550.0, 450.0, NONE);
	assert_eq!(desk.selection(), ["plain"]);
	assert!(desk.take_events().contains(&Event::Entered(None)));
	// a portal has no page of its own: it is a solid item, and two presses open its canvas
	desk.double_click(250.0, 500.0);
	assert!(desk.take_events().contains(&Event::Open("#canvas/launch".into())));
	assert_eq!(desk.selection(), ["door"]);
}

#[test]
fn only_the_pointer_that_began_a_gesture_goes_on_with_it() {
	let mut desk = Desk::editing(boxes());
	desk.down(50.0, 50.0, META);
	let other = |x: f64, y: f64| Pointer { pointer: 9, ..Desk::pointer(x, y, META) };
	assert!(desk.input(Input::PointerMove(other(400.0, 400.0))).edits.is_empty());
	assert_eq!(desk.gesture(), "press");
	desk.move_to(50.0, 150.0, META);
	// another button pressed in the middle of a drag changes nothing, and another pointer's release does not end it
	desk.input(Input::PointerDown(Pointer { button: 2, ..Desk::pointer(50.0, 150.0, META) }));
	desk.input(Input::PointerUp(other(400.0, 400.0)));
	assert_eq!(desk.gesture(), "move");
	desk.move_to(50.0, 250.0, META);
	desk.up(50.0, 250.0, META);
	assert_eq!(desk.number("a", "y"), 200.0);
	assert_eq!(desk.changes, 1);
}

#[test]
fn a_cancelled_pointer_takes_its_drag_back() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	desk.down(50.0, 50.0, META);
	desk.move_to(80.0, 250.0, META);
	let cancelled = desk.input(Input::PointerCancel { pointer: 1 });
	assert!(cancelled.taken && cancelled.abandon && !cancelled.commit);
	assert_eq!(desk.file(), before);
	assert_eq!(desk.gesture(), "none");
	assert!(!desk.input(Input::PointerCancel { pointer: 1 }).taken, "nothing in hand, nothing to cancel");
}

#[test]
fn a_cancelled_drag_is_abandoned_and_the_history_never_hears_of_it() {
	let mut desk = Desk::editing(boxes());
	let (before, revisions) = (desk.file(), desk.history.revisions(100).len());
	// a drag streams its moves, and Escape takes it back
	desk.down(50.0, 50.0, META);
	desk.move_to(80.0, 250.0, META);
	desk.move_to(90.0, 260.0, META);
	assert!(!desk.uncommitted.is_empty());
	let escape = desk.key("Escape", NONE);
	assert!(escape.abandon && !escape.commit && !escape.edits.is_empty(), "the edits put the item back, and nothing is closed");
	assert_eq!(desk.file(), before);
	assert_eq!((desk.changes, desk.abandoned, desk.open), (0, 1, false));
	assert_eq!(desk.history.revisions(100).len(), revisions, "no change that comes to nothing is kept");
	assert_eq!(desk.history.pen()["children"], before["children"]);
	desk.up(90.0, 260.0, NONE);
	// a press that is let go where it came down streamed nothing: Escape has nothing to abandon
	desk.down(50.0, 50.0, META);
	let nothing = desk.key("Escape", NONE);
	assert!(!nothing.abandon && !nothing.commit && nothing.edits.is_empty());
	desk.up(50.0, 50.0, NONE);
	// the next drag is one change, of its own moves alone
	desk.down(50.0, 50.0, META);
	desk.move_to(80.0, 250.0, META);
	assert!(desk.up(80.0, 250.0, META).commit);
	assert_eq!((desk.changes, desk.abandoned), (1, 1));
	assert_eq!(desk.history.revisions(100).len(), revisions + 1);
	// and undo takes back that drag, not the abandoned one
	desk.undo();
	assert_eq!(desk.file(), before);
}

#[test]
fn changing_the_mode_or_the_tool_in_the_middle_of_a_drag_takes_it_back() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	desk.down(50.0, 50.0, META);
	desk.move_to(80.0, 250.0, META);
	desk.set_tool(Tool::Frame);
	assert_eq!(desk.file(), before);
	assert_eq!((desk.gesture(), desk.editor.tool()), ("none", Tool::Frame));
	desk.set_tool(Tool::Select);
	desk.down(50.0, 50.0, META);
	desk.move_to(80.0, 250.0, META);
	let outcome = desk.editor.set_mode(Mode::Browse);
	assert!(outcome.abandon && !outcome.commit && !outcome.edits.is_empty());
}

#[test]
fn a_tool_is_only_taken_up_in_edit_mode() {
	let mut desk = Desk::new(boxes());
	assert!(!desk.editor.set_tool(Tool::Rectangle).taken);
	assert_eq!(desk.editor.tool(), Tool::Select);
	let mut desk = Desk::editing(boxes());
	let outcome = desk.editor.set_tool(Tool::Rectangle);
	assert!(outcome.taken && outcome.events.contains(&Event::Tool(Tool::Rectangle)) && outcome.events.contains(&Event::Cursor("crosshair".into())));
	assert!(!desk.editor.set_tool(Tool::Rectangle).taken, "already in hand");
	desk.set_tool(Tool::Text);
	assert!(desk.take_events().contains(&Event::Cursor("text".into())));
}

#[test]
fn what_someone_else_removes_is_let_go() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 450.0, META);
	desk.click(50.0, 50.0, crate::desk::SHIFT);
	assert_eq!(desk.selection(), ["in", "a"]);
	desk.take_events();
	// someone else removes the page, and a with it is still there
	let applied = desk.document.apply(&[Change::Remove { id: "page".into() }]).unwrap();
	desk.scene.update(&desk.document, Some(&applied), &Estimate);
	let view = crate::View { document: &desk.document, scene: &desk.scene, measure: &Estimate, camera: desk.camera, width: 1000.0, height: 800.0 };
	let outcome = desk.editor.document_changed(&view);
	assert!(outcome.redraw && !outcome.taken && outcome.edits.is_empty());
	assert!(outcome.events.contains(&Event::Selection(vec!["a".into()])));
	assert_eq!(desk.selection(), ["a"]);
	// a change that takes nothing the editor holds is nothing to it
	let quiet = desk.editor.document_changed(&view);
	assert!(!quiet.redraw && quiet.events.is_empty());
}

#[test]
fn a_drag_whose_item_is_removed_under_it_ends_where_it_stands() {
	let mut desk = Desk::editing(boxes());
	desk.down(50.0, 50.0, META);
	desk.move_to(50.0, 150.0, META);
	assert_eq!(desk.gesture(), "move");
	let applied = desk.document.apply(&[Change::Remove { id: "a".into() }]).unwrap();
	desk.scene.update(&desk.document, Some(&applied), &Estimate);
	let view = crate::View { document: &desk.document, scene: &desk.scene, measure: &Estimate, camera: desk.camera, width: 1000.0, height: 800.0 };
	let outcome = desk.editor.document_changed(&view);
	assert_eq!(desk.gesture(), "none");
	assert!(outcome.edits.is_empty(), "nothing is put back: the item is gone");
	assert!(outcome.commit, "what the drag had streamed is closed as a change");
	assert!(desk.selection().is_empty());
}

#[test]
fn a_gesture_commits_once_and_a_gesture_with_no_edits_not_at_all() {
	let mut desk = Desk::editing(boxes());
	let mut commits = 0;
	let mut count = |outcome: crate::Outcome| commits += usize::from(outcome.commit);
	count(desk.down(50.0, 50.0, META));
	for step in 1..=10 {
		count(desk.move_to(50.0, 50.0 + f64::from(step) * 10.0, META));
	}
	count(desk.up(50.0, 150.0, META));
	// a marquee, a pan and a press change nothing and close nothing
	count(desk.drag((700.0, 50.0), (900.0, 300.0), NONE));
	count(desk.click(250.0, 50.0, NONE));
	desk.set_tool(Tool::Hand);
	count(desk.drag((700.0, 50.0), (900.0, 300.0), NONE));
	assert_eq!(commits, 1);
	assert_eq!(desk.changes, 1);
}

#[test]
fn a_card_on_a_region_is_pressed_directly_and_gives_the_keyboard_back_on_escape() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"board","layout":"none","x":0,"y":0,"width":600,"height":400,"children":[
			{"type":"card","id":"pricing","url":"#card/pricing","x":100,"y":100,"width":300,"height":200}
		]}
	]}));
	let entered = |desk: &mut Desk| desk.take_events().into_iter().filter(|event| matches!(event, Event::Entered(_))).collect::<Vec<_>>();
	desk.take_events();
	inside(&mut desk, 250.0, 200.0, true);
	assert_eq!(desk.selection(), ["pricing"]);
	assert_eq!(entered(&mut desk), [Event::Entered(Some("pricing".into()))], "a region is seen through: nothing to go into first");
	desk.key("Escape", NONE);
	assert_eq!(entered(&mut desk), [Event::Entered(None)]);
	assert_eq!(desk.selection(), ["pricing"]);
}
