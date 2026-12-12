//! Turning by the handle above the box.

use crate::Event;
use crate::desk::{Desk, NONE, SHIFT, boxes};
use crate::items::find;
use serde_json::Value;

#[test]
fn just_outside_a_corner_turns_it_about_its_middle() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	desk.click(250.0, 50.0, NONE);
	// b's middle is (250, 50); 14 px outside its top right corner, straight out, turns it
	desk.down(310.0, -10.0, NONE);
	assert_eq!(desk.gesture(), "turn");
	// carried a quarter of the way round, clockwise on the screen
	let moved = desk.move_to(310.0, 110.0, NONE);
	assert!(!moved.commit && moved.lifted == ["b"]);
	assert!(desk.take_events().contains(&Event::Cursor("turn".into())));
	assert!(desk.up(310.0, 110.0, NONE).commit);
	assert_eq!(desk.number("b", "rotation"), -90.0, "pen counts turns counter-clockwise");
	let centre = find(&desk.scene, "b").unwrap().centre();
	assert!((centre.0 - 250.0).abs() < 0.01 && (centre.1 - 50.0).abs() < 0.01, "the middle stayed put: {centre:?}");
	assert_eq!(desk.changes, 1);
	desk.undo();
	assert_eq!(desk.file(), before);
	assert_eq!(desk.field("b", "rotation"), Value::Null);
}

#[test]
fn one_item_turns_in_whole_degrees_and_with_shift_in_fifteens() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	desk.drag((310.0, -10.0), (320.1, 2.2), NONE);
	let turn = desk.number("b", "rotation");
	assert_eq!(turn.fract(), 0.0, "{turn}");
	assert!(turn < 0.0 && turn > -20.0, "{turn}");
	desk.undo();
	desk.click(250.0, 50.0, NONE);
	// a third of a quarter turn round, with Shift: thirty degrees
	desk.down(310.0, -10.0, NONE);
	let (cx, cy, r) = (250.0, 50.0, 60.0f64.hypot(60.0));
	let at = (-45.0f64 + 28.0).to_radians();
	desk.move_to(cx + r * at.cos(), cy + r * at.sin(), SHIFT);
	desk.up(cx + r * at.cos(), cy + r * at.sin(), SHIFT);
	assert_eq!(desk.number("b", "rotation"), -30.0);
}

#[test]
fn several_items_turn_about_the_middle_of_them_all() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.click(250.0, 50.0, SHIFT);
	// the box round a and b is (0, 0) to (300, 100): its middle is (150, 50); half a turn round it
	desk.down(310.0, -10.0, NONE);
	assert_eq!(desk.gesture(), "turn");
	desk.move_to(-10.0, 110.0, NONE);
	desk.up(-10.0, 110.0, NONE);
	assert_eq!((desk.number("a", "rotation"), desk.number("b", "rotation")), (180.0, 180.0));
	// half a turn about (150, 50) swaps the two
	let (a, b) = (desk.bounds("a"), desk.bounds("b"));
	assert!((a.x - 200.0).abs() < 0.01 && (a.y - 0.0).abs() < 0.01, "{a:?}");
	assert!((b.x - 0.0).abs() < 0.01 && (b.y - 0.0).abs() < 0.01, "{b:?}");
	assert_eq!(desk.changes, 1);
}

#[test]
fn a_child_of_a_turned_frame_turns_about_its_own_middle() {
	let mut desk = Desk::editing(serde_json::json!({"children":[
		{"type":"frame","id":"tilted","layout":"none","x":400,"y":400,"width":300,"height":300,"rotation":90,"children":[
			{"type":"rectangle","id":"r","x":100,"y":100,"width":100,"height":50}
		]}
	]}));
	let centre = find(&desk.scene, "r").unwrap().centre();
	desk.double_click(centre.0, centre.1);
	assert_eq!(desk.selection(), ["r"]);
	let view = crate::View {
		document: &desk.document,
		scene: &desk.scene,
		measure: &engine_scene::layout::Estimate,
		camera: desk.camera,
		width: 1000.0,
		height: 800.0,
	};
	// a point just outside its top right corner, straight away from its middle
	let corner = desk.editor.selection_box(&view).unwrap().corners[1];
	let (away_x, away_y) = (corner.0 - centre.0, corner.1 - centre.1);
	let length = away_x.hypot(away_y);
	let handle = (corner.0 + away_x / length * 14.0, corner.1 + away_y / length * 14.0);
	desk.down(handle.0, handle.1, NONE);
	assert_eq!(desk.gesture(), "turn");
	// a quarter of the way round the item's middle, clockwise on the screen
	let from = (handle.0 - centre.0, handle.1 - centre.1);
	let to = (centre.0 - from.1, centre.1 + from.0);
	desk.move_to(to.0, to.1, NONE);
	desk.up(to.0, to.1, NONE);
	assert_eq!(desk.number("r", "rotation"), -90.0);
	let after = find(&desk.scene, "r").unwrap().centre();
	assert!((after.0 - centre.0).abs() < 0.01 && (after.1 - centre.1).abs() < 0.01, "{after:?} was {centre:?}");
}

#[test]
fn escape_puts_a_turn_back() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	desk.click(250.0, 50.0, NONE);
	desk.down(310.0, -10.0, NONE);
	desk.move_to(310.0, 110.0, NONE);
	assert_eq!(desk.number("b", "rotation"), -90.0);
	desk.key("Escape", NONE);
	assert_eq!(desk.file(), before);
}
