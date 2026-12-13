//! Selecting: presses, Shift, going in, the marquee, hover and the handles.

use super::*;
use crate::Event;
use crate::desk::{Desk, META, NONE, SHIFT, boxes};
use crate::target::Target;
use serde_json::json;

fn selections(events: &[Event]) -> Vec<Vec<String>> {
	events.iter().filter_map(|event| if let Event::Selection(ids) = event { Some(ids.clone()) } else { None }).collect()
}

#[test]
fn a_press_selects_and_a_press_on_nothing_clears() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["a"]);
	desk.click(250.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["b"]);
	desk.click(50.0, 50.0, SHIFT);
	assert_eq!(desk.selection(), ["b", "a"]);
	desk.click(50.0, 50.0, SHIFT);
	assert_eq!(desk.selection(), ["b"]);
	desk.click(700.0, 50.0, NONE);
	assert!(desk.selection().is_empty());
	assert_eq!(desk.changes, 0, "selecting changes nothing on the canvas");
}

#[test]
fn the_shell_is_told_the_selection_when_it_settles() {
	let mut desk = Desk::editing(boxes());
	desk.down(50.0, 50.0, NONE);
	assert_eq!(selections(&desk.take_events()), [vec!["a".to_string()]], "a press settles it at once");
	desk.up(50.0, 50.0, NONE);
	assert!(selections(&desk.take_events()).is_empty(), "and it is told once");
	// a marquee changes the selection as it goes and tells it at the end
	desk.down(600.0, 200.0, NONE);
	desk.move_to(250.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["b"]);
	desk.move_to(50.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["a", "b"]);
	assert!(selections(&desk.take_events()).is_empty(), "nothing is told while it is still changing");
	desk.up(50.0, 50.0, NONE);
	assert_eq!(selections(&desk.take_events()), [vec!["a".to_string(), "b".to_string()]]);
}

#[test]
fn a_press_takes_what_it_touches_however_deep() {
	let mut desk = Desk::editing(boxes());
	desk.take_events();
	desk.click(50.0, 450.0, NONE);
	assert_eq!(desk.selection(), ["in"], "the child touched, not the frame round it");
	desk.click(120.0, 430.0, NONE);
	assert_eq!(desk.selection(), ["title"]);
	// the page's own fill, with nothing on it, is the page
	desk.click(250.0, 650.0, NONE);
	assert_eq!(desk.selection(), ["page"]);
	desk.click(50.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["a"]);
	// a double press goes into nothing: it is a press like the first
	desk.double_click(50.0, 450.0);
	assert_eq!(desk.selection(), ["in"]);
	assert!(!desk.take_events().iter().any(|event| matches!(event, Event::Entered(Some(_)))), "nothing is gone into");
}

#[test]
fn command_drags_a_child_with_snapping_off() {
	let mut desk = Desk::editing(boxes());
	// with Command held from the press it is still the child that is taken, and it moves exactly
	desk.down(50.0, 450.0, META);
	assert_eq!(desk.selection(), ["in"]);
	desk.move_to(53.0, 451.0, META);
	desk.move_to(57.0, 451.0, META);
	desk.up(57.0, 451.0, META);
	assert_eq!((desk.number("in", "x"), desk.number("in", "y")), (27.0, 21.0), "moved 7 by 1 inside the page, nothing snapped");
	assert_eq!(desk.number("page", "x"), 0.0);
}

#[test]
fn a_marquee_selects_what_it_touches_and_shift_adds_to_what_was() {
	let mut desk = Desk::editing(boxes());
	desk.drag((600.0, 200.0), (150.0, 50.0), NONE);
	assert_eq!(desk.selection(), ["b"]);
	assert_eq!(desk.gesture(), "none");
	desk.drag((500.0, 250.0), (380.0, 380.0), SHIFT);
	assert_eq!(desk.selection(), ["b", "c"]);
	assert_eq!(desk.changes, 0);
}

#[test]
fn a_press_on_one_of_several_narrows_to_it_on_release() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.click(250.0, 50.0, SHIFT);
	desk.down(50.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["a", "b"], "still both while the press may become a move");
	assert_eq!(desk.gesture(), "press");
	desk.up(50.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["a"]);
}

#[test]
fn the_item_under_the_pointer_is_outlined() {
	let mut desk = Desk::editing(boxes());
	let outcome = desk.move_to(50.0, 50.0, NONE);
	assert!(outcome.taken && outcome.redraw);
	let hovered = |desk: &Desk| desk.editor.hover.as_ref().and_then(|target| target.id()).map(str::to_owned);
	assert_eq!(hovered(&desk).as_deref(), Some("a"));
	assert!(!desk.move_to(60.0, 60.0, NONE).redraw, "the same item: nothing to draw again");
	desk.move_to(50.0, 450.0, NONE);
	assert_eq!(hovered(&desk).as_deref(), Some("in"), "what it touches");
	desk.move_to(50.0, 450.0, META);
	assert_eq!(hovered(&desk).as_deref(), Some("in"), "the same with the keys held");
	assert!(desk.move_to(700.0, 50.0, NONE).redraw);
	assert_eq!(desk.editor.hover, Some(Target::Ground(None)), "empty canvas: nothing lights");
}

#[test]
fn the_first_table_corners_edges_turn_zones_and_side_dots_in_that_order() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	let view = crate::View {
		document: &desk.document,
		scene: &desk.scene,
		measure: &engine_scene::layout::Estimate,
		camera: desk.camera,
		width: 1000.0,
		height: 800.0,
	};
	let grab = |x: f64, y: f64| desk.editor.handle_at(&view, (x, y), false);
	// four round corner handles, reached within 8 px
	assert_eq!(grab(200.0, 0.0), Some(Grab::Resize(Handle::NW)));
	assert_eq!(grab(306.0, -4.0), Some(Grab::Resize(Handle::NE)));
	assert_eq!(grab(300.0, 100.0), Some(Grab::Resize(Handle::SE)));
	assert_eq!(grab(200.0, 100.0), Some(Grab::Resize(Handle::SW)));
	// the edges resize too, within 6 px
	assert_eq!(grab(250.0, 0.0), Some(Grab::Resize(Handle::N)));
	assert_eq!(grab(305.0, 50.0), Some(Grab::Resize(Handle::E)));
	assert_eq!(grab(250.0, 100.0), Some(Grab::Resize(Handle::S)));
	assert_eq!(grab(200.0, 50.0), Some(Grab::Resize(Handle::W)));
	// just outside a corner, 8 to 22 px from it, turns
	assert_eq!(grab(310.0, -10.0), Some(Grab::Turn(Handle::NE)));
	assert_eq!(grab(190.0, 112.0), Some(Grab::Turn(Handle::SW)));
	assert_eq!(grab(320.0, -20.0), None, "28 px out is past the turn zone");
	// a link handle 20 px outside the middle of each side, reached within 8 px
	assert_eq!(grab(320.0, 50.0), Some(Grab::Dot("b".into(), engine_scene::arrows::Side::Right)));
	assert_eq!(grab(250.0, -20.0), Some(Grab::Dot("b".into(), engine_scene::arrows::Side::Top)));
	assert_eq!(grab(250.0, 50.0), None);
	assert_eq!(grab(250.0, -50.0), None);
	// a finger reaches twice as far
	assert_eq!(desk.editor.handle_at(&view, (310.0, 108.0), false), Some(Grab::Turn(Handle::SE)));
	assert_eq!(desk.editor.handle_at(&view, (310.0, 108.0), true), Some(Grab::Resize(Handle::SE)));
}

#[test]
fn the_handles_follow_the_camera_and_a_turned_box() {
	let mut desk = Desk::editing(json!({"children":[{"type":"rectangle","id":"r","x":300,"y":300,"width":100,"height":40,"rotation":90}]}));
	// turned a quarter counter-clockwise about its corner: it now stands from (300, 200) to (340, 300)
	desk.click(320.0, 250.0, NONE);
	assert_eq!(desk.selection(), ["r"]);
	desk.camera = crate::Camera { x: 100.0, y: 100.0, zoom: 2.0 };
	let view = crate::View {
		document: &desk.document,
		scene: &desk.scene,
		measure: &engine_scene::layout::Estimate,
		camera: desk.camera,
		width: 1000.0,
		height: 800.0,
	};
	let selection_box = desk.editor.selection_box(&view).unwrap();
	assert!(!selection_box.upright);
	// its east handle is the middle of its own right edge, which is now on top: canvas (320, 200)
	let east = selection_box.handle_point(Handle::E);
	assert!((east.0 - 320.0).abs() < 1e-9 && (east.1 - 200.0).abs() < 1e-9, "{east:?}");
	assert_eq!(desk.editor.handle_at(&view, (440.0, 200.0), false), Some(Grab::Resize(Handle::E)));
	// the dot of its own right side, which is now on top, stands 14 screen pixels above it
	assert_eq!(desk.editor.handle_at(&view, (440.0, 186.0), false), Some(Grab::Dot("r".into(), engine_scene::arrows::Side::Right)));
}

#[test]
fn the_cursor_says_what_a_press_would_do() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	desk.take_events();
	let mut cursor_at = |x: f64, y: f64| {
		desk.move_to(x, y, NONE);
		desk.take_events().into_iter().rev().find_map(|event| if let Event::Cursor(cursor) = event { Some(cursor) } else { None })
	};
	assert_eq!(cursor_at(300.0, 100.0).as_deref(), Some("nwse-resize"));
	assert_eq!(cursor_at(300.0, 50.0).as_deref(), Some("ew-resize"));
	assert_eq!(cursor_at(250.0, 0.0).as_deref(), Some("ns-resize"));
	assert_eq!(cursor_at(300.0, 0.0).as_deref(), Some("nesw-resize"));
	assert_eq!(cursor_at(310.0, -10.0).as_deref(), Some("turn"));
	assert_eq!(cursor_at(250.0, 50.0).as_deref(), Some("default"), "over an item, the default cursor");
	assert_eq!(cursor_at(260.0, 50.0), None, "told only when it changes");
	assert_eq!(cursor_at(700.0, 50.0), None, "the ground has the default cursor too");
	assert_eq!(cursor_at(320.0, 50.0).as_deref(), Some("crosshair"), "a link handle draws an arrow");
}

#[test]
fn a_press_on_an_arrow_s_line_selects_the_arrow_within_six_pixels() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"rectangle","id":"from","x":0,"y":0,"width":100,"height":100},
		{"type":"rectangle","id":"to","x":400,"y":0,"width":100,"height":100},
		{"type":"path","id":"x","metadata":{"type":"arrow","start":{"item":"from"},"end":{"item":"to"}}}
	]}));
	desk.click(250.0, 55.0, NONE);
	assert_eq!(desk.selection(), ["x"]);
	desk.key("Escape", NONE);
	desk.click(260.0, 58.0, NONE);
	assert!(desk.selection().is_empty(), "eight pixels off the line is the canvas");
}

#[test]
fn the_secondary_button_selects_what_the_menu_is_about_and_leaves_the_press_to_the_shell() {
	let mut desk = Desk::editing(boxes());
	let outcome = desk.input(crate::Input::PointerDown(crate::Pointer { button: 2, ..Desk::pointer(50.0, 50.0, NONE) }));
	assert!(!outcome.taken);
	assert_eq!(desk.selection(), ["a"]);
	assert_eq!(desk.gesture(), "none");
	// on one of several selected, the selection stays
	desk.click(250.0, 50.0, SHIFT);
	desk.input(crate::Input::PointerDown(crate::Pointer { button: 2, ..Desk::pointer(250.0, 50.0, NONE) }));
	assert_eq!(desk.selection(), ["a", "b"]);
}

#[test]
fn only_items_of_the_document_are_ever_selected() {
	let mut desk = Desk::editing(boxes());
	desk.command("select", json!({ "ids": ["a", "nobody", "a", "in"] })).unwrap();
	assert_eq!(desk.selection(), ["a", "in"]);
}

#[test]
fn a_press_takes_a_child_of_a_group() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"group","id":"g","x":100,"y":100,"children":[
			{"type":"rectangle","id":"p","x":0,"y":0,"width":50,"height":50},
			{"type":"rectangle","id":"q","x":100,"y":0,"width":50,"height":50}
		]}
	]}));
	desk.click(120.0, 120.0, NONE);
	assert_eq!(desk.selection(), ["p"], "one press takes the child it touches");
	desk.click(220.0, 120.0, NONE);
	assert_eq!(desk.selection(), ["q"]);
	// the gap between its children belongs to nothing
	desk.click(163.0, 120.0, NONE);
	assert!(desk.selection().is_empty());
	desk.click(120.0, 120.0, META);
	assert_eq!(desk.selection(), ["p"], "Command changes nothing about what a press takes");
}

#[test]
fn what_is_hidden_is_not_there_to_press() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"rectangle","id":"under","x":0,"y":0,"width":100,"height":100},
		{"type":"rectangle","id":"ghost","enabled":false,"x":0,"y":0,"width":100,"height":100}
	]}));
	desk.click(50.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["under"]);
	desk.command("select-all", json!({})).unwrap();
	assert_eq!(desk.selection(), ["under"]);
}

#[test]
fn control_changes_nothing_about_what_a_press_takes() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 450.0, crate::Modifiers { ctrl: true, ..NONE });
	assert_eq!(desk.selection(), ["in"]);
}

#[test]
fn a_press_lands_on_what_is_under_it_wherever_the_camera_is() {
	let mut desk = Desk::editing(boxes());
	desk.camera = crate::Camera { x: 350.0, y: 250.0, zoom: 4.0 };
	// c is at (400, 300) and 50 across: on the screen it runs from (200, 200) to (400, 400)
	desk.click(300.0, 300.0, NONE);
	assert_eq!(desk.selection(), ["c"]);
	// 30 px left of it, past its left side dot (14 px out), is the canvas
	desk.click(170.0, 300.0, NONE);
	assert!(desk.selection().is_empty());
	// a marquee drawn on the screen selects by what it covers on the canvas
	desk.drag((150.0, 150.0), (250.0, 250.0), NONE);
	assert_eq!(desk.selection(), ["c"]);
}
