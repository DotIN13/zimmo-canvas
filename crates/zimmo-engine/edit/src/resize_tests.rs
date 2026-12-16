//! Resizing by the eight handles.

use crate::Modifiers;
use crate::desk::{Desk, META, NONE, SHIFT, boxes};
use serde_json::json;

#[test]
fn each_of_the_eight_handles_moves_its_own_edges() {
	// b is 100 by 100 at (200, 0); each handle is dragged 20 right and 10 down
	let cases = [
		("nw", (200.0, 0.0), (220.0, 10.0, 80.0, 90.0)),
		("n", (250.0, 0.0), (200.0, 10.0, 100.0, 90.0)),
		("ne", (300.0, 0.0), (200.0, 10.0, 120.0, 90.0)),
		("e", (300.0, 50.0), (200.0, 0.0, 120.0, 100.0)),
		("se", (300.0, 100.0), (200.0, 0.0, 120.0, 110.0)),
		("s", (250.0, 100.0), (200.0, 0.0, 100.0, 110.0)),
		("sw", (200.0, 100.0), (220.0, 0.0, 80.0, 110.0)),
		("w", (200.0, 50.0), (220.0, 0.0, 80.0, 100.0)),
	];
	for (name, handle, wanted) in cases {
		let mut desk = Desk::editing(boxes());
		let before = desk.file();
		desk.click(250.0, 50.0, NONE);
		desk.down(handle.0, handle.1, META);
		assert_eq!(desk.gesture(), "resize", "handle {name}");
		let moved = desk.move_to(handle.0 + 20.0, handle.1 + 10.0, META);
		assert!(!moved.commit && moved.lifted == ["b"], "handle {name}");
		assert!(desk.up(handle.0 + 20.0, handle.1 + 10.0, META).commit, "handle {name}");
		assert_eq!(desk.frame("b"), wanted, "handle {name}");
		assert_eq!(desk.changes, 1, "handle {name}: one change");
		desk.undo();
		assert_eq!(desk.file(), before, "handle {name}: one step of undo");
	}
}

#[test]
fn shift_keeps_the_shape_and_option_resizes_from_the_middle() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	desk.drag((300.0, 100.0), (350.0, 110.0), Modifiers { shift: true, meta: true, ..NONE });
	assert_eq!(desk.frame("b"), (200.0, 0.0, 150.0, 150.0));
	desk.undo();
	desk.drag((300.0, 100.0), (310.0, 120.0), Modifiers { alt: true, meta: true, ..NONE });
	assert_eq!(desk.frame("b"), (190.0, -20.0, 120.0, 140.0));
}

#[test]
fn a_resized_edge_snaps_to_a_neighbour_and_shows_the_guide() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	// a's right edge is dragged to within reach of b's left edge at 200
	desk.down(100.0, 50.0, NONE);
	desk.move_to(197.0, 50.0, NONE);
	assert_eq!(desk.number("a", "width"), 200.0);
	assert!(desk.overlay().lines.iter().any(|line| line.kind == "guide" && line.x1 == 200.0));
	desk.up(197.0, 50.0, NONE);
	assert!(desk.overlay().lines.is_empty());
}

#[test]
fn a_card_given_a_height_by_hand_no_longer_follows_its_contents() {
	let mut desk = Desk::editing(json!({"children":[{"type":"card","id":"c","url":"#card/plan","x":0,"y":0,"width":200,"height":100}]}));
	desk.command("select", json!({ "ids": ["c"] })).unwrap();
	desk.drag((200.0, 100.0), (260.0, 160.0), META);
	assert!(!desk.file().to_string().contains("grow"), "wider by a corner, it goes on following them");
	desk.drag((130.0, 160.0), (130.0, 200.0), META);
	assert!(desk.file().to_string().contains("\"grow\":false"), "{}", desk.file());
}

#[test]
fn a_box_is_never_resized_to_nothing() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	desk.drag((300.0, 100.0), (100.0, -200.0), META);
	assert_eq!(desk.frame("b"), (200.0, 0.0, 1.0, 1.0));
}

#[test]
fn a_turned_item_resizes_along_its_own_axes() {
	let mut desk = Desk::editing(json!({"children":[{"type":"rectangle","id":"r","x":300,"y":300,"width":100,"height":40,"rotation":90}]}));
	// turned a quarter counter-clockwise about its corner: its right edge is now its top, at y 200
	desk.click(320.0, 250.0, NONE);
	assert_eq!(desk.selection(), ["r"]);
	// the east handle sits at the middle of that top edge; pulled 50 up, the box grows 50 wider
	desk.drag((320.0, 200.0), (320.0, 150.0), META);
	assert_eq!((desk.number("r", "width"), desk.number("r", "height")), (150.0, 40.0));
	assert_eq!((desk.number("r", "x"), desk.number("r", "y")), (300.0, 300.0), "the opposite edge held still");
}

#[test]
fn several_items_resize_as_one_box() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.click(250.0, 50.0, SHIFT);
	// the box round a and b is 300 wide; its right edge is dragged 300 further
	desk.drag((300.0, 50.0), (600.0, 50.0), META);
	assert_eq!((desk.number("a", "x"), desk.number("a", "width")), (0.0, 200.0));
	assert_eq!((desk.number("b", "x"), desk.number("b", "width")), (400.0, 200.0));
	assert_eq!(desk.number("b", "height"), 100.0);
	assert_eq!(desk.changes, 1);
}

#[test]
fn a_group_resized_scales_what_is_in_it() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"group","id":"g","x":100,"y":100,"children":[
			{"type":"rectangle","id":"p","x":0,"y":0,"width":50,"height":50},
			{"type":"rectangle","id":"q","x":50,"y":50,"width":50,"height":50}
		]}
	]}));
	desk.command("select", json!({ "ids": ["g"] })).unwrap();
	assert_eq!(desk.selection(), ["g"]);
	desk.drag((200.0, 200.0), (300.0, 300.0), META);
	assert_eq!(desk.frame("q"), (100.0, 100.0, 100.0, 100.0));
	assert_eq!(desk.number("p", "width"), 100.0);
	assert_eq!((desk.number("g", "x"), desk.number("g", "y")), (100.0, 100.0));
	let bounds = desk.bounds("g");
	assert_eq!((bounds.x, bounds.y, bounds.w, bounds.h), (100.0, 100.0, 200.0, 200.0));
}

#[test]
fn a_group_whose_box_starts_away_from_its_corner_keeps_its_far_edge_still() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"group","id":"g","x":100,"y":100,"children":[{"type":"rectangle","id":"only","x":40,"y":40,"width":100,"height":100}]}
	]}));
	// the group's box is the rectangle's: (140, 140) to (240, 240)
	desk.command("select", json!({ "ids": ["g"] })).unwrap();
	assert_eq!(desk.selection(), ["g"]);
	// its top-left handle is pulled 50 out each way
	desk.drag((140.0, 140.0), (90.0, 90.0), META);
	let bounds = desk.bounds("g");
	assert!((bounds.x - 90.0).abs() < 1e-6 && (bounds.right() - 240.0).abs() < 1e-6 && (bounds.bottom() - 240.0).abs() < 1e-6, "{bounds:?}");
	assert_eq!(desk.number("only", "width"), 150.0);
}

#[test]
fn a_text_made_narrower_wraps_and_made_taller_becomes_a_box() {
	let mut desk = Desk::editing(json!({"children":[{"type":"text","id":"t","x":400,"y":100,"content":"aaaa bbbb cccc","fontSize":10}]}));
	// fourteen letters at 5.5 each: 77 wide and one line of 12
	let bounds = desk.bounds("t");
	assert_eq!((bounds.w, bounds.h), (77.0, 12.0));
	// a text 12 tall: at twice the size its edge is clear of its corner handles' reach (8 px)
	desk.camera = crate::Camera { x: 0.0, y: 0.0, zoom: 2.0 };
	desk.click(820.0, 210.0, NONE);
	desk.drag((954.0, 212.0), (880.0, 212.0), META);
	assert_eq!((desk.field("t", "textGrowth"), desk.number("t", "width")), (json!("fixed-width"), 40.0));
	assert_eq!(desk.bounds("t").h, 36.0, "three lines now");
	assert_eq!(desk.field("t", "height"), serde_json::Value::Null);
	// by its bottom edge it becomes a box of the size it is given
	desk.drag((840.0, 272.0), (840.0, 400.0), META);
	assert_eq!((desk.field("t", "textGrowth"), desk.number("t", "height")), (json!("fixed-width-height"), 100.0));
}

#[test]
fn a_child_of_a_row_is_resized_where_the_row_put_it() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"row","x":100,"y":100,"width":400,"height":100,"gap":10,"padding":10,"children":[
			{"type":"rectangle","id":"one","width":80,"height":80},
			{"type":"rectangle","id":"two","width":80,"height":80}
		]}
	]}));
	desk.double_click(150.0, 150.0);
	assert_eq!(desk.selection(), ["one"]);
	desk.drag((190.0, 150.0), (230.0, 150.0), META);
	assert_eq!(desk.number("one", "width"), 120.0);
	assert_eq!(desk.field("one", "x"), serde_json::Value::Null, "the row places it: it is given no x");
	assert_eq!(desk.bounds("two").x, 240.0, "and the row moves what comes after");
}

#[test]
fn escape_puts_a_resize_back() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	desk.click(250.0, 50.0, NONE);
	desk.down(300.0, 100.0, META);
	desk.move_to(380.0, 190.0, META);
	assert_eq!(desk.frame("b"), (200.0, 0.0, 180.0, 190.0));
	desk.key("Escape", NONE);
	assert_eq!(desk.file(), before);
	assert_eq!(desk.selection(), ["b"]);
}

#[test]
fn several_items_with_shift_keep_their_shapes() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.click(250.0, 50.0, SHIFT);
	// the box round a and b, 300 by 100, is pulled out by its bottom-right corner to twice the width
	desk.drag((300.0, 100.0), (600.0, 130.0), Modifiers { shift: true, meta: true, ..NONE });
	assert_eq!(desk.frame("a"), (0.0, 0.0, 200.0, 200.0));
	assert_eq!(desk.frame("b"), (400.0, 0.0, 200.0, 200.0));
}

#[test]
fn a_handle_is_where_it_is_drawn_at_any_zoom() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	desk.camera = crate::Camera { x: 100.0, y: -100.0, zoom: 2.0 };
	// b's bottom-right corner, canvas (300, 100), is at screen (400, 400)
	desk.down(400.0, 400.0, META);
	assert_eq!(desk.gesture(), "resize");
	desk.move_to(440.0, 420.0, META);
	desk.up(440.0, 420.0, META);
	assert_eq!(desk.frame("b"), (200.0, 0.0, 120.0, 110.0), "40 pixels of screen are 20 of canvas");
}
