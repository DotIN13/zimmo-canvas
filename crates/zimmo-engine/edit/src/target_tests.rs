//! C.8 row by row: each row of its two tables, and the rules under them, on a small whiteboard
//! like the mockup's (canvas decks-rewrite, "Whiteboard editing, as C.8 says it").

use super::Target;
use crate::desk::{Desk, META, NONE, SHIFT};
use crate::handles::{Grab, Handle, Which};
use crate::rules::{HANDLE_ROWS, POINTER_ROWS};
use crate::{Event, Input, Pointer, Tool};
use engine_scene::arrows::Side;
use serde_json::{Value, json};

/// The board: shapes, a region with notes on it, a solid frame, a live card, a chip, and arrows.
fn board() -> Value {
	json!({"version":"2.26","children":[
		{"type":"rectangle","id":"box","x":40,"y":80,"width":150,"height":90,"cornerRadius":14,"fill":"#d5e0ee"},
		{"type":"ellipse","id":"oval","x":260,"y":80,"width":150,"height":90,"fill":"#d8e9dc"},
		{"type":"note","id":"note","x":560,"y":70,"width":100,"height":100,"content":"A note"},
		{"type":"frame","id":"ideas","name":"Ideas","x":450,"y":250,"width":330,"height":180,"layout":"none","children":[
			{"type":"rectangle","id":"i1","x":15,"y":40,"width":90,"height":90,"fill":"#f3e3a1"},
			{"type":"rectangle","id":"i2","x":120,"y":40,"width":90,"height":90,"fill":"#d6e8cf"}
		]},
		{"type":"frame","id":"diagram","name":"Diagram","x":40,"y":260,"width":360,"height":160,"layout":"none","fill":"#e6ebf1","children":[
			{"type":"rectangle","id":"d1","x":20,"y":60,"width":90,"height":50,"fill":"#f8fafc"}
		]},
		{"type":"card","id":"live","name":"Counter","url":"#card/counter","x":840,"y":260,"width":220,"height":150},
		{"type":"link","id":"chip","x":40,"y":500,"width":170,"height":34,"href":"#canvas/launch-plan"},
		{"type":"path","id":"a-auto","metadata":{"type":"arrow","start":{"item":"box"},"end":{"item":"oval"}}},
		{"type":"path","id":"a-free","metadata":{"type":"arrow","start":{"item":"chip","side":"right"},"end":{"x":330,"y":517}}},
		{"type":"path","id":"a-elbow","metadata":{"type":"arrow","start":{"item":"oval"},"end":{"item":"i1"},"route":"elbow"}}
	]})
}

fn whiteboard() -> Desk {
	let mut desk = Desk::editing(board());
	desk.width = 1100.0;
	desk.height = 688.0;
	desk
}

fn metadata(desk: &Desk, id: &str) -> Value {
	desk.field(id, "metadata")
}

#[test]
fn every_row_of_both_tables_is_in_the_rules() {
	let rows: Vec<&str> = HANDLE_ROWS.iter().chain(POINTER_ROWS.iter()).map(|row| row.row).collect();
	assert_eq!(rows, ["corner", "side", "turn", "dot", "end", "middle", "solid", "region", "ground", "arrow", "inside", "active", "card", "chip"]);
	let desk = whiteboard();
	// each answer names its row
	assert_eq!(desk.target(115.0, 125.0).row().unwrap().row, "solid");
	assert_eq!(desk.target(900.0, 600.0).row().unwrap().row, "ground");
	assert_eq!(desk.target(950.0, 300.0).row().unwrap().row, "inside");
}

// ---- the first table: a handle is under the pointer

#[test]
fn row_corner_a_corner_handle_fills_and_resizes() {
	let mut desk = whiteboard();
	desk.click(115.0, 125.0, NONE);
	assert_eq!(desk.target(190.0, 170.0), Target::Handle(Grab::Resize(Handle::SE)));
	desk.move_to(190.0, 170.0, NONE);
	assert_eq!(desk.overlay().dots.iter().filter(|dot| dot.kind == "handle-on").count(), 1);
	desk.drag((190.0, 170.0), (220.0, 190.0), META);
	assert_eq!(desk.frame("box"), (40.0, 80.0, 180.0, 110.0));
}

#[test]
fn row_side_an_edge_of_the_selection_resizes_that_side() {
	let mut desk = whiteboard();
	desk.click(115.0, 125.0, NONE);
	assert_eq!(desk.target(194.0, 125.0), Target::Handle(Grab::Resize(Handle::E)));
	desk.drag((194.0, 125.0), (234.0, 155.0), META);
	assert_eq!(desk.frame("box"), (40.0, 80.0, 190.0, 90.0));
}

#[test]
fn row_turn_just_outside_a_corner_turns() {
	let mut desk = whiteboard();
	desk.click(115.0, 125.0, NONE);
	assert_eq!(desk.target(200.0, 70.0), Target::Handle(Grab::Turn(Handle::NE)));
	assert_eq!(desk.target(200.0, 70.0).cursor(), "turn");
	desk.drag((200.0, 70.0), (200.0, 180.0), NONE);
	assert!(desk.number("box", "rotation") < -45.0, "{}", desk.number("box", "rotation"));
}

#[test]
fn row_dot_a_side_dot_grows_and_draws_an_arrow_out_of_that_side() {
	let mut desk = whiteboard();
	desk.click(610.0, 120.0, NONE);
	assert_eq!(desk.target(610.0, 184.0), Target::Handle(Grab::Dot("note".into(), Side::Bottom)));
	desk.drag((610.0, 184.0), (615.0, 292.0), NONE);
	let arrow = desk.selection()[0].to_string();
	assert_eq!(metadata(&desk, &arrow)["start"], json!({ "item": "note", "side": "bottom" }));
	assert_eq!(metadata(&desk, &arrow)["end"], json!({ "item": "i2", "side": "top" }), "dropped within 12 px of i2's top edge, near its middle");
}

#[test]
fn row_end_an_end_joins_near_an_edge_deep_inside_with_no_side_or_goes_free() {
	let mut desk = whiteboard();
	desk.click(270.0, 517.0, NONE);
	assert_eq!(desk.selection(), ["a-free"]);
	let ends: Vec<&str> = desk
		.overlay()
		.dots
		.iter()
		.filter(|dot| dot.kind.starts_with("end"))
		.map(|dot| dot.kind.as_str())
		.collect::<Vec<_>>()
		.into_iter()
		.map(|kind| if kind == "end-joined" { "filled" } else { "ring" })
		.collect();
	assert_eq!(ends, ["filled", "ring"], "a joined end's handle is filled, a free one's a ring");
	assert_eq!(desk.target(330.0, 517.0), Target::Handle(Grab::End("a-free".into(), Which::End)));
	// near i1's bottom edge, off its middle: that side, at the place along it
	desk.down(330.0, 517.0, NONE);
	desk.move_to(485.0, 386.0, NONE);
	let overlay = desk.overlay();
	assert!(overlay.paths.iter().any(|path| path.kind == "join"), "the item under it is outlined");
	assert_eq!(overlay.dots.iter().filter(|dot| dot.kind.starts_with("anchor")).count(), 4, "and its four side middles marked");
	desk.up(485.0, 386.0, NONE);
	let end = &metadata(&desk, "a-free")["end"];
	assert_eq!((end["item"].as_str(), end["side"].as_str()), (Some("i1"), Some("bottom")));
	assert!((end["along"].as_f64().unwrap() - 20.0 / 90.0).abs() < 0.01);
	// deep inside: no side
	desk.drag((485.0, 380.0), (510.0, 335.0), NONE);
	assert_eq!(metadata(&desk, "a-free")["end"], json!({ "item": "i1" }));
	// anywhere else, or with Command held: a free point
	let end = desk.editor.selection()[0].clone();
	assert_eq!(end, "a-free");
	let now = desk.scene.arrows["a-free"].last();
	desk.drag((now[0], now[1]), (700.0, 600.0), NONE);
	assert_eq!(metadata(&desk, "a-free")["end"], json!({ "x": 700, "y": 600 }));
	desk.drag((700.0, 600.0), (610.0, 120.0), META);
	assert_eq!(metadata(&desk, "a-free")["end"], json!({ "x": 610, "y": 120 }));
}

#[test]
fn row_middle_the_middle_bends_slides_an_elbow_and_a_double_press_straightens() {
	let mut desk = whiteboard();
	desk.click(225.0, 125.0, NONE);
	assert_eq!(desk.selection(), ["a-auto"]);
	assert_eq!(desk.target(225.0, 125.0), Target::Handle(Grab::Middle("a-auto".into())));
	desk.drag((225.0, 125.0), (225.0, 85.0), NONE);
	assert_eq!((metadata(&desk, "a-auto")["route"].clone(), metadata(&desk, "a-auto")["bend"].clone()), (json!("curved"), json!([0, -40])));
	let middle = desk.scene.arrows["a-auto"].middle();
	assert!((middle[1] - 85.0).abs() < 0.01, "the curve's middle is where it was dropped: {middle:?}");
	desk.double_click(middle[0], middle[1]);
	assert_eq!(metadata(&desk, "a-auto").get("bend"), None);
	// an elbow's turn slides
	desk.key("Escape", NONE);
	let elbow = desk.scene.arrows["a-elbow"].clone();
	assert_eq!(elbow.points.len(), 4);
	let at = elbow.middle();
	desk.click(elbow.points[0][0], elbow.points[0][1] + 20.0, NONE);
	assert_eq!(desk.selection(), ["a-elbow"]);
	desk.drag((at[0], at[1]), (at[0], at[1] + 30.0), NONE);
	let turn = metadata(&desk, "a-elbow")["bend"].as_f64().unwrap();
	assert!(turn > 0.7 && turn < 0.8, "{turn}");
	// an elbow with no turn to slide (its ends line up) shows no middle handle
	desk.command("insert", json!({ "item": { "type": "path", "id": "level", "metadata": { "type": "arrow", "start": { "x": 600, "y": 600 }, "end": { "x": 800, "y": 600 }, "route": "elbow" } } })).unwrap();
	desk.click(700.0, 600.0, NONE);
	assert_eq!(desk.selection(), ["level"]);
	assert_eq!(desk.overlay().dots.iter().filter(|dot| dot.kind.starts_with("handle")).count(), 0);
}

// ---- the second table: what the pointer is over

#[test]
fn row_solid_lights_by_its_shape_selects_what_it_touches_on_the_way_down_and_moves_after_three_pixels() {
	let mut desk = whiteboard();
	assert_eq!(desk.target(264.0, 84.0), Target::Ground(None), "the corner of the ellipse's box is not the ellipse");
	assert_eq!(desk.target(335.0, 125.0), Target::Item("oval".into()));
	desk.down(335.0, 125.0, NONE);
	assert_eq!(desk.selection(), ["oval"], "selected on the way down");
	desk.move_to(337.0, 125.0, NONE);
	assert_eq!((desk.gesture(), desk.number("oval", "x")), ("press", 260.0), "2 px is still a press");
	desk.move_to(338.0, 175.0, META);
	assert_eq!(desk.gesture(), "move");
	// the arrow that joins it follows in the same frame: level with what box and oval share now
	assert_eq!(desk.scene.arrows["a-auto"].last()[1], 150.0);
	desk.up(338.0, 175.0, META);
	// and its line is written into the file with the change
	let routed = desk.scene.arrows["a-auto"].shape.clone();
	assert_eq!(desk.field("a-auto", "geometry"), json!(routed.geometry));
	// inside a filled frame, what the pointer touches is lit and taken, not the frame round it
	assert_eq!(desk.target(105.0, 345.0), Target::Item("d1".into()));
	desk.click(105.0, 345.0, NONE);
	assert_eq!(desk.selection(), ["d1"]);
	// a double press goes into nothing: d1 stays the selection
	desk.double_click(105.0, 345.0);
	assert_eq!(desk.selection(), ["d1"]);
	// Command changes nothing about what is taken: it only turns snapping off in a drag
	assert_eq!(desk.target_with(105.0, 345.0, META), Target::Item("d1".into()));
}

#[test]
fn row_region_is_picked_up_by_its_name_or_edge_with_what_is_on_it_and_renamed() {
	let mut desk = whiteboard();
	assert_eq!(desk.target(460.0, 243.0), Target::Name("ideas".into()));
	assert_eq!(desk.target(460.0, 233.0), Target::Arrow("a-elbow".into()), "an arrow drawn over the name takes the press");
	assert_eq!(desk.target(453.0, 400.0), Target::RegionEdge("ideas".into()));
	assert_eq!(desk.target(445.0, 400.0), Target::RegionEdge("ideas".into()), "6 px outside too");
	assert_eq!(desk.target(700.0, 410.0), Target::Ground(Some("ideas".into())), "its ground is the canvas's own");
	assert_eq!(desk.target(510.0, 335.0), Target::Item("i1".into()), "what is on it is pressed directly");
	desk.drag((460.0, 243.0), (490.0, 253.0), META);
	assert_eq!(desk.selection(), ["ideas"]);
	assert_eq!((desk.number("ideas", "x"), desk.bounds("i1").x), (480.0, 495.0), "moved with what is on it");
	desk.double_click(490.0, 253.0);
	assert!(desk.take_events().iter().any(|event| matches!(event, Event::EditText { id, text, .. } if id == "ideas" && text == "Ideas")));
	desk.set_text("ideas", "Plans");
	assert_eq!(desk.field("ideas", "name"), json!("Plans"));
}

#[test]
fn row_ground_clears_draws_a_marquee_and_starts_a_text() {
	let mut desk = whiteboard();
	desk.click(115.0, 125.0, NONE);
	desk.click(700.0, 600.0, NONE);
	assert!(desk.selection().is_empty());
	// a marquee from the region's ground: what it touches, an arrow it crosses, not the region
	desk.drag((470.0, 410.0), (620.0, 270.0), NONE);
	let mut taken = desk.selection().iter().map(|id| id.to_string()).collect::<Vec<_>>();
	taken.sort();
	assert_eq!(taken, ["a-elbow", "i1", "i2"]);
	// the region only when it lies wholly inside
	desk.drag((440.0, 220.0), (790.0, 440.0), NONE);
	assert!(desk.selection().contains(&"ideas"));
	// a double press on empty canvas starts a text there
	desk.take_events();
	desk.double_click(700.0, 600.0);
	assert!(desk.take_events().iter().any(|event| matches!(event, Event::EditText { .. })));
}

#[test]
fn row_arrow_lights_along_the_line_moves_free_ends_bends_when_joined_and_types_its_label() {
	let mut desk = whiteboard();
	assert_eq!(desk.target(270.0, 522.0), Target::Arrow("a-free".into()));
	desk.move_to(270.0, 522.0, NONE);
	assert_eq!(desk.overlay().paths.iter().map(|path| path.kind.as_str()).collect::<Vec<_>>(), ["hover"], "lit along its line");
	// one end joined: the line moves the free end and leaves the joined one
	desk.drag((270.0, 517.0), (300.0, 527.0), META);
	assert_eq!(metadata(&desk, "a-free")["start"], json!({ "item": "chip", "side": "right" }));
	assert_eq!(metadata(&desk, "a-free")["end"], json!({ "x": 360, "y": 527 }));
	assert_eq!(metadata(&desk, "a-free").get("bend"), None);
	// joined at both ends: the line bends
	desk.key("Escape", NONE);
	desk.drag((215.0, 125.0), (215.0, 105.0), NONE);
	assert_eq!(metadata(&desk, "a-auto")["route"], json!("curved"));
	// a double press on the line types its label, even where the first press brought the middle handle up
	desk.key("Escape", NONE);
	desk.click(700.0, 600.0, NONE);
	desk.take_events();
	let line = desk.scene.arrows["a-elbow"].clone();
	let at = (line.points[0][0], line.points[0][1] + 20.0);
	desk.double_click(at.0, at.1);
	assert!(desk.take_events().iter().any(|event| matches!(event, Event::EditText { id, .. } if id == "a-elbow")));
	desk.set_text("a-elbow", "feeds");
	assert_eq!(metadata(&desk, "a-elbow")["label"], json!("feeds"));
}

#[test]
fn row_inside_a_card_a_press_selects_a_drag_moves_and_a_double_click_makes_it_active() {
	let mut desk = whiteboard();
	assert_eq!(desk.target(950.0, 330.0), Target::Card("live".into()));
	assert_eq!(desk.target(950.0, 330.0).cursor(), "default");
	desk.down(950.0, 330.0, META);
	desk.move_to(980.0, 350.0, META);
	assert!(desk.take_events().contains(&Event::Cursor("grabbing".into())), "a drag shows the closed hand");
	desk.up(980.0, 350.0, META);
	desk.undo();
	// a drag moves it, as any item
	desk.drag((950.0, 330.0), (980.0, 350.0), META);
	assert_eq!((desk.number("live", "x"), desk.number("live", "y")), (870.0, 280.0));
	assert_eq!(desk.selection(), ["live"]);
	assert!(desk.editor.host.is_none(), "a drag does not make it active");
	// one click selects it, and no more
	desk.take_events();
	desk.click(980.0, 350.0, NONE);
	assert!(!desk.take_events().iter().any(|event| matches!(event, Event::Entered(Some(_)))));
	assert_eq!(desk.target(980.0, 350.0), Target::Card("live".into()));
	// a double click makes it active: its own from now, with the keyboard
	desk.double_click(980.0, 350.0);
	assert!(desk.take_events().contains(&Event::Entered(Some("live".into()))));
	assert_eq!(desk.target(980.0, 350.0), Target::Host("live".into()));
	assert!(!desk.key("Backspace", NONE).taken, "the keyboard is the card's");
	// while a gesture is in hand the card does not take the pointer
	desk.key("Escape", NONE);
	desk.down(115.0, 125.0, NONE);
	desk.move_to(130.0, 125.0, NONE);
	assert!(!desk.input(Input::HostPointer { x: 980.0, y: 350.0, down: true, modifiers: NONE }).redraw);
	desk.up(130.0, 125.0, NONE);
	assert_eq!(desk.selection(), ["box"]);
}

#[test]
fn row_active_inside_the_active_card_the_press_is_its_own() {
	let mut desk = whiteboard();
	desk.double_click(950.0, 330.0);
	let press = desk.input(Input::HostPointer { x: 950.0, y: 330.0, down: true, modifiers: NONE });
	assert!(!press.taken);
	assert_eq!(desk.selection(), ["live"]);
	assert_eq!(desk.target(950.0, 330.0).row().unwrap().row, "active");
	// a press on the canvas takes it back
	desk.take_events();
	desk.click(700.0, 600.0, NONE);
	assert!(desk.take_events().contains(&Event::Entered(None)));
	assert_eq!(desk.target(950.0, 330.0), Target::Card("live".into()));
}

#[test]
fn row_card_its_tab_picks_it_up_its_sides_resize_it_and_a_double_press_opens_a_window() {
	let mut desk = whiteboard();
	assert_eq!(desk.target(850.0, 244.0), Target::Tab("live".into()), "the tab can be pressed before it shows");
	desk.drag((850.0, 244.0), (830.0, 224.0), META);
	assert_eq!(desk.frame("live").0, 820.0);
	// its sides resize it, as any item's
	assert_eq!(desk.target(1040.0, 310.0), Target::Handle(Grab::Resize(Handle::E)));
	desk.drag((1040.0, 310.0), (1080.0, 310.0), META);
	assert_eq!(desk.number("live", "width"), 260.0);
	desk.take_events();
	desk.double_click(830.0, 224.0);
	assert!(desk.take_events().contains(&Event::Open("#card/counter".into())));
}

#[test]
fn row_chip_selects_moves_and_a_double_press_follows() {
	let mut desk = whiteboard();
	assert_eq!(desk.target(100.0, 517.0), Target::Chip("chip".into()));
	desk.drag((100.0, 517.0), (130.0, 517.0), META);
	assert_eq!((desk.selection(), desk.number("chip", "x")), (vec!["chip"], 70.0));
	// the arrow joined to it follows
	assert_eq!(desk.scene.arrows["a-free"].first()[0], desk.bounds("chip").right());
	desk.take_events();
	desk.double_click(130.0, 517.0);
	assert!(desk.take_events().contains(&Event::Follow("#canvas/launch-plan".into())));
}

// ---- the rules under the tables

#[test]
fn a_removed_item_leaves_each_arrow_it_joined_a_free_end_where_it_was() {
	let mut desk = whiteboard();
	desk.click(335.0, 125.0, NONE);
	desk.key("Delete", NONE);
	assert!(!desk.has("oval"));
	assert_eq!(metadata(&desk, "a-auto")["end"], json!({ "x": 260, "y": 125 }));
	assert_eq!(metadata(&desk, "a-elbow")["start"], json!({ "x": 335, "y": 170 }));
	assert!(desk.has("a-auto") && desk.has("a-elbow"), "nothing removes an arrow but removing it");
}

#[test]
fn option_carries_a_copy_and_an_arrow_copied_with_what_it_joins_joins_the_copies() {
	let mut desk = whiteboard();
	desk.click(115.0, 125.0, NONE);
	desk.click(335.0, 125.0, SHIFT);
	desk.click(215.0, 125.0, SHIFT);
	assert_eq!(desk.selection(), ["box", "oval", "a-auto"]);
	let alt = crate::Modifiers { alt: true, meta: true, ..NONE };
	desk.drag((335.0, 125.0), (335.0, 425.0), alt);
	let copies: Vec<String> = desk.selection().iter().map(|id| id.to_string()).collect();
	assert_eq!(copies.len(), 3);
	assert_eq!((desk.number("box", "y"), desk.number(&copies[0], "y")), (80.0, 380.0));
	let meta = metadata(&desk, &copies[2]);
	assert_eq!((meta["start"]["item"].as_str(), meta["end"]["item"].as_str()), (Some(copies[0].as_str()), Some(copies[1].as_str())));
	// copied alone, its joined ends become points
	desk.click(700.0, 600.0, NONE);
	desk.click(215.0, 125.0, NONE);
	desk.command("duplicate", Value::Null).unwrap();
	let alone = metadata(&desk, desk.selection()[0]);
	assert!(alone["start"]["x"].is_number() && alone["end"]["x"].is_number(), "{alone}");
}

#[test]
fn a_drag_near_the_screen_s_edge_pans_the_canvas_along_up_to_eighteen_pixels_a_frame() {
	let mut desk = whiteboard();
	desk.down(115.0, 125.0, META);
	desk.move_to(1095.0, 125.0, META);
	let before = desk.camera.x;
	desk.input(Input::Frame);
	let step = desk.camera.x - before;
	assert!(step > 10.0 && step <= 18.0, "5 px from the edge: {step}");
	assert!(desk.number("box", "x") > 1000.0, "the item went along");
	desk.up(1095.0, 125.0, META);
	// with nothing in hand a frame does nothing
	assert!(!desk.input(Input::Frame).taken);
}

#[test]
fn the_arrow_s_bar_sets_route_heads_dashes_flip_and_label_each_one_change() {
	let mut desk = whiteboard();
	desk.click(215.0, 125.0, NONE);
	let changes = desk.changes;
	desk.command("arrow", json!({ "route": "elbow" })).unwrap();
	desk.command("arrow", json!({ "heads": "both" })).unwrap();
	desk.command("arrow", json!({ "dashed": true })).unwrap();
	desk.command("arrow", json!({ "flip": true })).unwrap();
	desk.command("arrow", json!({ "label": "leads to" })).unwrap();
	assert_eq!(desk.changes, changes + 5);
	let meta = metadata(&desk, "a-auto");
	assert_eq!(
		(meta["route"].clone(), meta["heads"].clone(), meta["start"].clone(), meta["label"].clone()),
		(json!("elbow"), json!("both"), json!({ "item": "oval" }), json!("leads to"))
	);
	assert_eq!(desk.field("a-auto", "strokeDash"), json!("dashed"));
	assert!(desk.command("arrow", json!({ "route": "zigzag" })).is_err());
	desk.click(115.0, 125.0, NONE);
	assert!(desk.command("arrow", json!({ "heads": "none" })).is_err(), "no arrow selected");
}

#[test]
fn a_double_press_is_judged_by_what_the_first_press_was_on() {
	let mut desk = whiteboard();
	desk.take_events();
	// the first press on a-auto's line selects it and brings its middle handle up under the pointer
	desk.click(225.0, 125.0, NONE);
	desk.input(Input::PointerDown(Pointer { clicks: 2, ..Desk::pointer(225.0, 125.0, NONE) }));
	desk.up(225.0, 125.0, NONE);
	assert!(desk.take_events().iter().any(|event| matches!(event, Event::EditText { id, .. } if id == "a-auto")), "the label, not a straightening");
}

#[test]
fn escape_never_leaves_edit_mode_and_cards_are_live_under_the_select_tool_only() {
	let mut desk = whiteboard();
	for _ in 0..4 {
		desk.key("Escape", NONE);
	}
	assert_eq!(desk.editor.mode(), crate::Mode::Edit);
	assert_eq!(desk.target(950.0, 330.0), Target::Card("live".into()));
	// any other tool draws or pans over a card (C.8)
	desk.set_tool(Tool::Note);
	assert_eq!(desk.target(950.0, 330.0), Target::Place(Tool::Note));
	assert!(!desk.input(Input::HostPointer { x: 950.0, y: 330.0, down: true, modifiers: NONE }).redraw, "the card is not selected through the note tool");
	desk.set_tool(Tool::Hand);
	assert_eq!(desk.target(950.0, 330.0), Target::Hand);
	desk.drag((950.0, 330.0), (900.0, 330.0), NONE);
	assert_eq!(desk.camera.x, 50.0, "the hand pans across a card");
}

#[test]
fn four_square_corner_handles_and_the_sides_resize() {
	let mut desk = whiteboard();
	desk.click(115.0, 125.0, NONE);
	let handles: Vec<(f64, f64)> = desk.overlay().dots.iter().filter(|dot| dot.kind == "handle").map(|dot| (dot.x, dot.y)).collect();
	assert_eq!(handles, [(40.0, 80.0), (190.0, 80.0), (190.0, 170.0), (40.0, 170.0)]);
	assert!(desk.overlay().dots.iter().filter(|dot| dot.kind.starts_with("handle")).all(|dot| dot.px == 8.0), "8 px squares");
	// a side resizes
	assert_eq!(desk.target(115.0, 80.0), Target::Handle(Grab::Resize(Handle::N)));
	desk.drag((115.0, 80.0), (115.0, 60.0), META);
	assert_eq!(desk.frame("box"), (40.0, 60.0, 150.0, 110.0));
}

#[test]
fn on_a_small_box_the_corners_give_way_so_its_edges_can_be_taken() {
	let mut desk = whiteboard();
	desk.command("insert", json!({ "item": { "type": "rectangle", "id": "tiny", "x": 600, "y": 500, "width": 20, "height": 20, "fill": "#ccc" } })).unwrap();
	desk.click(610.0, 510.0, NONE);
	// a quarter of its 20 px side: 5 px of reach for a corner, so 6 px from it is its edge
	assert_eq!(desk.target(606.0, 500.0), Target::Handle(Grab::Resize(Handle::N)));
	assert_eq!(desk.target(603.0, 500.0), Target::Handle(Grab::Resize(Handle::NW)));
}

#[test]
fn a_side_dot_let_go_on_nothing_asks_what_to_link_to_and_an_item_named_gets_an_arrow() {
	let mut desk = whiteboard();
	desk.click(115.0, 125.0, NONE);
	let had = desk.ids(None).len();
	desk.take_events();
	desk.drag((115.0, 184.0), (300.0, 620.0), NONE);
	assert_eq!(desk.ids(None).len(), had, "nothing made");
	assert!(desk.take_events().contains(&Event::LinkTarget { item: "box".into(), x: 300.0, y: 620.0 }));
	// the launcher answered with an item of this canvas: an arrow to it
	let answer = desk.command("link", json!({ "item": "box", "href": "#item/desk/note", "label": "see" })).unwrap();
	let arrow = answer["arrow"].as_str().unwrap().to_string();
	assert_eq!(metadata(&desk, &arrow), json!({ "type": "arrow", "start": { "item": "box" }, "end": { "item": "note" }, "label": "see" }));
	// with anything else, a link
	desk.command("link", json!({ "item": "box", "href": "#card/pricing", "show": "chip" })).unwrap();
	assert_eq!(desk.field("box", "links"), json!([{ "href": "#card/pricing", "show": "chip" }]));
}

#[test]
fn four_link_handles_always_even_where_an_arrow_leaves_that_side() {
	let mut desk = whiteboard();
	desk.click(115.0, 125.0, NONE);
	// a-auto leaves box's right side: its link handle still shows, and a press on it is the handle's
	let dots: Vec<(f64, f64)> = desk.overlay().dots.iter().filter(|dot| dot.kind == "dot").map(|dot| (dot.x, dot.y)).collect();
	assert_eq!(dots, [(115.0, 60.0), (210.0, 125.0), (115.0, 190.0), (20.0, 125.0)]);
	assert_eq!(desk.target(210.0, 125.0), Target::Handle(Grab::Dot("box".into(), Side::Right)));
}

#[test]
fn a_region_with_no_stroke_is_drawn_faintly_in_edit_mode() {
	let desk = whiteboard();
	assert!(desk.overlay().boxes.iter().any(|piece| piece.kind == "kin-child" && piece.x == 450.0), "the region ideas");
}

/// Not a check but a measure: hover and a drag step over a big canvas. Run with
/// `cargo test -p engine-edit --release -- --ignored --nocapture big_canvas`.
#[test]
#[ignore]
fn big_canvas_hover_and_drag_time() {
	let mut children = Vec::new();
	for i in 0..6000 {
		children.push(json!({"type":"rectangle","id":format!("r{i}"),"x":(i % 100) * 140,"y":(i / 100) * 120,"width":100,"height":80}));
	}
	for i in 0..60 {
		children.push(
			json!({"type":"path","id":format!("a{i}"),"metadata":{"type":"arrow","start":{"item":format!("r{}", i * 7)},"end":{"item":format!("r{}", i * 7 + 1)}}}),
		);
	}
	children.push(json!({"type":"frame","id":"region","layout":"none","x":0,"y":0,"width":3000,"height":3000,"children":[]}));
	let mut desk = Desk::editing(json!({ "children": children }));
	let started = std::time::Instant::now();
	for step in 0..200 {
		desk.move_to(50.0 + f64::from(step % 50), 40.0, NONE);
	}
	let hover = started.elapsed().as_secs_f64() * 1000.0 / 200.0;
	desk.down(50.0, 40.0, META);
	let started = std::time::Instant::now();
	for step in 0..60 {
		desk.move_to(60.0 + f64::from(step) * 3.0, 40.0, META);
	}
	let drag = started.elapsed().as_secs_f64() * 1000.0 / 60.0;
	desk.up(240.0, 40.0, META);
	println!("6,000 items: a hover {hover:.2} ms, a drag step {drag:.2} ms (with the desk's own layout)");
}
