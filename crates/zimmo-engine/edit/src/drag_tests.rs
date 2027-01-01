//! Moving: drags, snapping, copies, and drops into frames, rows and columns.

use crate::Event;
use crate::desk::{ALT, Desk, META, NONE, SHIFT, boxes};
use serde_json::{Value, json};

#[test]
fn a_drag_moves_an_item_and_is_one_change() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	let release = desk.drag((50.0, 50.0), (50.0, 250.0), NONE);
	assert_eq!(desk.selection(), ["a"]);
	assert_eq!((desk.number("a", "x"), desk.number("a", "y")), (0.0, 200.0));
	assert!(release.commit && release.lifted.is_empty());
	assert_eq!(desk.changes, 1, "one drag, one change");
	desk.undo();
	assert_eq!(desk.file(), before, "and one step of undo takes all of it back");
}

#[test]
fn the_edits_stream_as_the_pointer_goes_and_only_the_release_commits() {
	let mut desk = Desk::editing(boxes());
	let press = desk.down(50.0, 50.0, NONE);
	assert!(press.taken && press.edits.is_empty() && !press.commit);
	assert!(desk.move_to(51.0, 51.0, NONE).edits.is_empty(), "under three pixels it is still a press");
	assert_eq!(desk.gesture(), "press");
	let moved = desk.move_to(50.0, 150.0, META);
	assert_eq!(desk.gesture(), "move");
	assert!(!moved.edits.is_empty() && !moved.commit);
	assert_eq!(moved.lifted, ["a"], "the painter draws what is dragged live");
	assert_eq!(desk.number("a", "y"), 100.0, "the canvas shows the move at once");
	assert!(desk.take_events().contains(&Event::Cursor("grabbing".into())));
	assert!(desk.move_to(50.0, 150.0, META).edits.is_empty(), "no step, no edit");
	let release = desk.up(50.0, 150.0, META);
	assert!(release.commit && release.edits.is_empty());
	assert_eq!(desk.changes, 1);
}

#[test]
fn a_press_that_does_not_travel_changes_nothing() {
	let mut desk = Desk::editing(boxes());
	let release = desk.click(50.0, 50.0, NONE);
	assert!(!release.commit && release.edits.is_empty());
	assert_eq!(desk.changes, 0);
}

#[test]
fn a_moving_item_snaps_to_its_neighbours_and_shows_the_guide() {
	let mut desk = Desk::editing(boxes());
	desk.down(50.0, 50.0, NONE);
	// a's right edge comes within reach of b's left edge at 200
	desk.move_to(147.0, 60.0, NONE);
	assert_eq!(desk.number("a", "x"), 100.0);
	let guides: Vec<_> = desk.overlay().lines.into_iter().filter(|line| line.kind == "guide").collect();
	assert!(guides.iter().any(|guide| guide.x1 == 200.0 && guide.x2 == 200.0), "{guides:?}");
	// with Command held it goes where the pointer goes
	desk.move_to(147.0, 60.0, META);
	assert_eq!(desk.number("a", "x"), 97.0);
	assert!(desk.overlay().lines.iter().all(|line| line.kind != "guide"));
	desk.up(147.0, 60.0, META);
	assert!(desk.overlay().lines.is_empty(), "no guide outlives its drag");
}

#[test]
fn centres_snap_too_and_what_is_out_of_view_does_not_pull() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"rectangle","id":"small","x":0,"y":300,"width":40,"height":40},
		{"type":"rectangle","id":"big","x":200,"y":0,"width":200,"height":200},
		{"type":"rectangle","id":"far","x":5000,"y":333,"width":40,"height":40}
	]}));
	desk.down(20.0, 320.0, NONE);
	// small's centre comes within reach of big's centre line at y 100
	desk.move_to(20.0, 103.0, NONE);
	assert_eq!(desk.number("small", "y"), 80.0);
	// far's top is at 333, well in reach of small's own top, but it is off the screen
	desk.move_to(20.0, 351.0, NONE);
	assert_eq!(desk.number("small", "y"), 331.0);
	desk.up(20.0, 351.0, NONE);
}

#[test]
fn shift_keeps_a_move_to_one_axis() {
	let mut desk = Desk::editing(boxes());
	desk.drag((50.0, 50.0), (60.0, 250.0), crate::Modifiers { shift: true, meta: true, ..NONE });
	assert_eq!((desk.number("a", "x"), desk.number("a", "y")), (0.0, 200.0));
}

#[test]
fn several_items_move_together() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.click(250.0, 50.0, SHIFT);
	desk.drag((50.0, 50.0), (50.0, 180.0), META);
	assert_eq!((desk.number("a", "y"), desk.number("b", "y")), (130.0, 130.0));
	assert_eq!(desk.selection(), ["a", "b"], "a press that became a move does not narrow the selection");
	assert_eq!(desk.changes, 1);
}

#[test]
fn option_drag_carries_copies_and_leaves_the_originals() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.click(250.0, 50.0, SHIFT);
	desk.drag((50.0, 50.0), (50.0, 180.0), crate::Modifiers { alt: true, meta: true, ..NONE });
	assert_eq!((desk.number("a", "y"), desk.number("b", "y")), (0.0, 0.0));
	assert_eq!(desk.ids(None).len(), 6);
	let copies: Vec<String> = desk.selection().iter().map(|id| id.to_string()).collect();
	assert_eq!(copies.len(), 2);
	assert!(copies.iter().all(|id| id != "a" && id != "b"));
	assert_eq!((desk.number(&copies[0], "x"), desk.number(&copies[0], "y")), (0.0, 130.0));
	assert_eq!((desk.number(&copies[1], "x"), desk.number(&copies[1], "y")), (200.0, 130.0));
	assert_eq!(desk.field(&copies[1], "fill"), json!("#0f0"));
	// each copy sits just in front of its original
	assert_eq!(desk.ids(None), ["a", copies[0].as_str(), "b", copies[1].as_str(), "c", "page"]);
	assert_eq!(desk.changes, 1, "the copies and their move are one change");
	desk.undo();
	assert_eq!(desk.ids(None), ["a", "b", "c", "page"]);
	assert!(desk.selection().is_empty(), "what is gone is no longer selected");
}

#[test]
fn a_copy_of_a_frame_is_copied_all_the_way_down_with_ids_of_its_own() {
	let mut desk = Desk::editing(boxes());
	desk.drag((250.0, 650.0), (650.0, 650.0), ALT);
	let copy = desk.selection()[0].to_string();
	assert_ne!(copy, "page");
	let inside = desk.ids(Some(&copy));
	assert_eq!(inside.len(), 2);
	assert!(inside.iter().all(|id| id != "in" && id != "title"));
	assert_eq!(desk.field(&inside[1], "content"), json!("Title"));
	assert_eq!(desk.number(&copy, "x"), 400.0);
	assert_eq!(desk.ids(Some("page")), ["in", "title"]);
}

#[test]
fn escape_drops_a_drag_where_it_started() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	desk.down(50.0, 50.0, NONE);
	desk.move_to(90.0, 250.0, META);
	assert_eq!(desk.number("a", "y"), 200.0);
	let escape = desk.key("Escape", NONE);
	assert!(escape.taken && escape.abandon && !escape.commit, "what was streamed is taken back and abandoned, not closed as a change");
	assert_eq!((desk.changes, desk.abandoned), (0, 1));
	assert_eq!(desk.gesture(), "none");
	assert_eq!(desk.file(), before);
	// the release that follows finds nothing to end
	assert!(!desk.up(90.0, 250.0, NONE).commit);
	assert_eq!(desk.file(), before);
}

#[test]
fn escape_takes_the_copies_of_an_option_drag_away_again() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	desk.down(50.0, 50.0, ALT);
	desk.move_to(50.0, 250.0, ALT);
	assert_eq!(desk.ids(None).len(), 5);
	desk.key("Escape", NONE);
	assert_eq!(desk.file(), before);
	assert_eq!(desk.selection(), ["a"], "the original is the selection again");
}

#[test]
fn an_item_dragged_into_a_frame_becomes_its_child_where_it_was_dropped() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	// c is 50 by 50 at (400, 300); it is carried into the page, whose corner is at (0, 400)
	desk.down(425.0, 325.0, META);
	desk.move_to(225.0, 525.0, META);
	let overlay = desk.overlay();
	assert!(
		overlay.boxes.iter().any(|drop| drop.kind == "slot-frame" && (drop.x, drop.y, drop.w, drop.h) == (0.0, 400.0, 300.0, 300.0)),
		"the frame that would take it is marked: {:?}",
		overlay.boxes
	);
	desk.up(225.0, 525.0, META);
	assert_eq!(desk.ids(Some("page")), ["in", "title", "c"]);
	assert_eq!((desk.number("c", "x"), desk.number("c", "y")), (200.0, 100.0), "its place is counted from the page's corner now");
	assert_eq!(desk.bounds("c").x, 200.0);
	assert_eq!(desk.changes, 1);
	// and out again
	desk.double_click(225.0, 525.0);
	assert_eq!(desk.selection(), ["c"]);
	desk.down(225.0, 525.0, NONE);
	desk.move_to(625.0, 125.0, META);
	desk.up(625.0, 125.0, META);
	assert_eq!(desk.ids(None), ["a", "b", "page", "c"]);
	assert_eq!((desk.number("c", "x"), desk.number("c", "y")), (600.0, 100.0));
	desk.undo();
	desk.undo();
	assert_eq!(desk.file(), before);
}

#[test]
fn a_frame_too_small_for_what_is_dragged_does_not_take_it() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"rectangle","id":"big","x":0,"y":0,"width":400,"height":400},
		{"type":"frame","id":"tiny","layout":"none","x":600,"y":100,"width":60,"height":60}
	]}));
	desk.drag((200.0, 200.0), (630.0, 130.0), META);
	assert_eq!(desk.ids(None), ["big", "tiny"]);
	assert!(desk.ids(Some("tiny")).is_empty());
}

fn row() -> Value {
	json!({"children":[
		{"type":"frame","id":"row","x":100,"y":100,"width":400,"height":100,"gap":10,"padding":10,"children":[
			{"type":"rectangle","id":"one","width":80,"height":80},
			{"type":"rectangle","id":"two","width":80,"height":80},
			{"type":"rectangle","id":"three","width":80,"height":80}
		]},
		{"type":"rectangle","id":"loose","x":600,"y":300,"width":80,"height":80}
	]})
}

#[test]
fn a_child_of_a_row_waits_for_the_release_and_takes_a_new_place() {
	let mut desk = Desk::editing(row());
	desk.double_click(150.0, 150.0);
	assert_eq!(desk.selection(), ["one"]);
	desk.down(150.0, 150.0, NONE);
	let moved = desk.move_to(420.0, 150.0, NONE);
	assert!(moved.edits.is_empty(), "its parent places it: nothing changes until it is dropped");
	let overlay = desk.overlay();
	assert_eq!(desk.editor.carried(), [("one".to_string(), (270.0, 0.0))], "it is drawn under the pointer");
	assert!(overlay.boxes.iter().any(|mark| mark.kind == "selection" && mark.x == 380.0), "and its outline is there: {:?}", overlay.boxes);
	assert!(overlay.lines.iter().any(|slot| slot.kind == "insert"), "and a line shows the place it would take");
	desk.up(420.0, 150.0, NONE);
	assert!(desk.editor.carried().is_empty());
	assert_eq!(desk.ids(Some("row")), ["two", "three", "one"]);
	assert_eq!(desk.field("one", "x"), Value::Null, "a place in a row is not an x");
	assert_eq!(desk.changes, 1);
	// and back to the middle
	desk.drag((330.0, 150.0), (205.0, 150.0), NONE);
	assert_eq!(desk.ids(Some("row")), ["two", "one", "three"]);
}

#[test]
fn a_child_of_a_row_dragged_out_lands_where_it_was_dropped() {
	let mut desk = Desk::editing(row());
	desk.double_click(150.0, 150.0);
	desk.drag((150.0, 150.0), (750.0, 550.0), NONE);
	assert_eq!(desk.ids(Some("row")), ["two", "three"]);
	assert_eq!(desk.ids(None), ["row", "loose", "one"]);
	// it was at (110, 110) and was carried 600 right and 400 down
	assert_eq!((desk.number("one", "x"), desk.number("one", "y")), (710.0, 510.0));
}

#[test]
fn an_item_dropped_into_a_row_takes_the_place_under_the_pointer() {
	let mut desk = Desk::editing(row());
	desk.drag((640.0, 340.0), (205.0, 150.0), META);
	assert_eq!(desk.ids(Some("row")), ["one", "loose", "two", "three"]);
	assert_eq!(desk.bounds("loose").x, 200.0, "the row places it now");
}

#[test]
fn a_dropped_item_keeps_the_turn_it_shows() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"tilted","layout":"none","x":400,"y":400,"width":300,"height":300,"rotation":90},
		{"type":"rectangle","id":"r","x":0,"y":0,"width":40,"height":40}
	]}));
	// the frame, turned a quarter, stands from (400, 100) to (700, 400)
	desk.drag((20.0, 20.0), (550.0, 250.0), META);
	assert_eq!(desk.ids(Some("tilted")), ["r"]);
	assert_eq!(desk.number("r", "rotation"), -90.0, "upright on the canvas is a quarter back inside the frame");
	let bounds = desk.bounds("r");
	assert!(
		(bounds.x - 530.0).abs() < 1e-6 && (bounds.y - 230.0).abs() < 1e-6 && (bounds.w - 40.0).abs() < 1e-6,
		"it is drawn where it was dropped: {bounds:?}"
	);
}

#[test]
fn inside_a_frame_an_item_snaps_to_its_siblings_and_to_the_frame() {
	let mut desk = Desk::editing(boxes());
	desk.double_click(50.0, 450.0);
	assert_eq!(desk.selection(), ["in"]);
	// in is 60 across at (20, 20) in the page; its top is carried to within reach of title's bottom edge
	let title = desk.bounds("title");
	desk.down(50.0, 450.0, NONE);
	desk.move_to(50.0, 450.0 + (title.bottom() - 420.0) + 4.0, NONE);
	assert_eq!(desk.bounds("in").y, title.bottom());
	// and its left edge to the page's own left edge, though the pointer is 3 short
	desk.move_to(33.0, 600.0, NONE);
	assert_eq!(desk.number("in", "x"), 0.0);
	// what is outside the frame does not pull: a's bottom edge at 100 is far from anything here
	desk.up(33.0, 600.0, NONE);
	assert_eq!(desk.ids(Some("page")), ["in", "title"], "moved inside its frame, it stays its frame's");
}

#[test]
fn a_copy_of_a_component_moves_as_one_item() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"button","reusable":true,"x":0,"y":0,"width":100,"height":40,"layout":"none","children":[{"type":"rectangle","id":"face","x":10,"y":10,"width":50,"height":20}]},
		{"type":"ref","id":"copy","ref":"button","x":200,"y":0}
	]}));
	// pressed on a part of it, twice even: there is nothing of the document inside it to go into
	desk.double_click(220.0, 20.0);
	assert_eq!(desk.selection(), ["copy"]);
	desk.drag((220.0, 20.0), (220.0, 220.0), META);
	assert_eq!((desk.number("copy", "x"), desk.number("copy", "y")), (200.0, 200.0));
	assert_eq!(desk.bounds("copy/face").y, 210.0, "its parts go with it");
}

#[test]
fn an_item_in_a_turned_frame_follows_the_pointer() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"tilted","layout":"none","x":400,"y":400,"width":300,"height":300,"rotation":90,"children":[
			{"type":"rectangle","id":"r","x":100,"y":100,"width":40,"height":40}
		]}
	]}));
	let before = desk.bounds("r");
	desk.double_click(before.cx(), before.cy());
	assert_eq!(desk.selection(), ["r"]);
	desk.drag((before.cx(), before.cy()), (before.cx() + 50.0, before.cy() + 20.0), META);
	let after = desk.bounds("r");
	assert!((after.x - before.x - 50.0).abs() < 1e-6 && (after.y - before.y - 20.0).abs() < 1e-6, "{before:?} to {after:?}");
	assert_eq!((desk.number("r", "x"), desk.number("r", "y")), (80.0, 150.0), "right on the screen is down inside the frame, and down is left");
}

#[test]
fn a_move_at_another_zoom_covers_the_canvas_the_pointer_covers() {
	let mut desk = Desk::editing(boxes());
	desk.camera = crate::Camera { x: 0.0, y: 0.0, zoom: 0.5 };
	// a is 50 across on the screen now; 100 pixels of drag are 200 of canvas
	desk.drag((25.0, 25.0), (25.0, 125.0), META);
	assert_eq!(desk.number("a", "y"), 200.0);
	// and the snap reach is six pixels of screen: twelve of canvas here
	desk.drag((25.0, 125.0), (70.0, 125.0), NONE);
	assert_eq!(desk.number("a", "x"), 100.0, "its right edge was 10 short of b's left and was drawn to it");
}
