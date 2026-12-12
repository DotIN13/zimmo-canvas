//! Panning and zooming, in both modes.

use super::*;
use crate::desk::{Desk, META, NONE, SHIFT, boxes};
use crate::{Event, Input, Mode, Pointer, Tool};
use serde_json::json;

fn wheel(x: f64, y: f64, delta_x: f64, delta_y: f64, modifiers: Modifiers, pinch: bool) -> Input {
	Input::Wheel { x, y, delta_x, delta_y, modifiers, pinch }
}

#[test]
fn the_two_maps_are_each_other_s_way_back() {
	let camera = Camera { x: 120.0, y: -40.0, zoom: 2.5 };
	assert_eq!(camera.to_canvas((0.0, 0.0)), (120.0, -40.0));
	assert_eq!(camera.to_canvas((250.0, 100.0)), (220.0, 0.0));
	assert_eq!(camera.to_screen((220.0, 0.0)), (250.0, 100.0));
	assert_eq!(camera.pixel(), 0.4);
	assert_eq!(camera.view_box(1000.0, 500.0), Rect { x: 120.0, y: -40.0, w: 400.0, h: 200.0 });
}

#[test]
fn a_wheel_pans_in_both_modes() {
	for mut desk in [Desk::new(boxes()), Desk::editing(boxes())] {
		let outcome = desk.input(wheel(500.0, 400.0, 30.0, 80.0, NONE, false));
		assert!(outcome.taken && outcome.redraw);
		assert_eq!(outcome.camera, Some(Camera { x: 30.0, y: 80.0, zoom: 1.0 }));
		// at twice the zoom the same wheel covers half the canvas
		desk.camera = Camera { x: 0.0, y: 0.0, zoom: 2.0 };
		assert_eq!(desk.input(wheel(500.0, 400.0, 30.0, 80.0, NONE, false)).camera, Some(Camera { x: 15.0, y: 40.0, zoom: 2.0 }));
		// Shift turns an up and down wheel sideways
		desk.camera = Camera { x: 0.0, y: 0.0, zoom: 1.0 };
		assert_eq!(desk.input(wheel(500.0, 400.0, 0.0, 80.0, SHIFT, false)).camera, Some(Camera { x: 80.0, y: 0.0, zoom: 1.0 }));
		assert_eq!(desk.changes, 0);
	}
}

#[test]
fn a_pinch_zooms_about_the_pointer() {
	for mut desk in [Desk::new(boxes()), Desk::editing(boxes())] {
		desk.camera = Camera { x: 100.0, y: 50.0, zoom: 1.0 };
		let under = desk.camera.to_canvas((400.0, 300.0));
		let outcome = desk.input(wheel(400.0, 300.0, 0.0, -20.0, NONE, true));
		let camera = outcome.camera.expect("a pinch moves the camera");
		assert!(camera.zoom > 1.2 && camera.zoom < 1.25, "{}", camera.zoom);
		let still = camera.to_canvas((400.0, 300.0));
		assert!((still.0 - under.0).abs() < 1e-9 && (still.1 - under.1).abs() < 1e-9, "the canvas point under the pointer stays under it");
		// the wheel with Command or Control held zooms the same way, and the other way out
		let out = desk.input(wheel(400.0, 300.0, 0.0, 20.0, META, false)).camera.unwrap();
		assert!((out.zoom - 1.0).abs() < 1e-9, "{}", out.zoom);
	}
}

#[test]
fn the_zoom_stays_within_its_limits() {
	let mut desk = Desk::new(boxes());
	for _ in 0..200 {
		desk.input(wheel(400.0, 300.0, 0.0, -500.0, NONE, true));
	}
	assert_eq!(desk.camera.zoom, MAX_ZOOM);
	for _ in 0..400 {
		desk.input(wheel(400.0, 300.0, 0.0, 500.0, NONE, true));
	}
	assert_eq!(desk.camera.zoom, MIN_ZOOM);
}

#[test]
fn the_engines_face_can_say_another_range_for_the_zoom() {
	let mut desk = Desk::new(boxes());
	desk.editor.set_zoom_range(0.001, 500.0);
	for _ in 0..200 {
		desk.input(wheel(400.0, 300.0, 0.0, -500.0, NONE, true));
	}
	assert_eq!(desk.camera.zoom, 500.0);
	for _ in 0..400 {
		desk.input(wheel(400.0, 300.0, 0.0, 500.0, NONE, true));
	}
	assert_eq!(desk.camera.zoom, 0.001);
	// two fingers pinch within it too: spread ten times as far apart from a zoom of 100
	desk.camera = Camera { x: 0.0, y: 0.0, zoom: 100.0 };
	desk.input(Input::PointerDown(Desk::finger(1, 490.0, 300.0)));
	desk.input(Input::PointerDown(Desk::finger(2, 510.0, 300.0)));
	desk.input(Input::PointerMove(Desk::finger(2, 690.0, 300.0)));
	assert_eq!(desk.camera.zoom, 500.0);
	desk.input(Input::PointerUp(Desk::finger(2, 690.0, 300.0)));
	desk.input(Input::PointerUp(Desk::finger(1, 490.0, 300.0)));
	// a narrow range holds the commands: a fit that would be 0.96 stops at the greatest, and
	// 100 percent at the least
	desk.editor.set_zoom_range(0.5, 0.75);
	desk.command("zoom-fit", json!({})).unwrap();
	assert_eq!(desk.camera.zoom, 0.75);
	desk.editor.set_zoom_range(2.0, 4.0);
	desk.command("zoom-100", json!({})).unwrap();
	assert_eq!(desk.camera.zoom, 2.0);
	// what is not a range is not taken
	desk.editor.set_zoom_range(3.0, 1.0);
	desk.editor.set_zoom_range(f64::NAN, 1.0);
	desk.command("zoom-out", json!({})).unwrap();
	assert_eq!(desk.camera.zoom, 2.0);
}

#[test]
fn the_space_bar_makes_the_pointer_a_hand_in_both_modes() {
	for mut desk in [Desk::new(boxes()), Desk::editing(boxes())] {
		assert!(desk.key(" ", NONE).taken);
		assert!(desk.take_events().contains(&Event::Cursor("grab".into())));
		// pressed on an item, and the item stays where it is
		desk.down(50.0, 50.0, NONE);
		assert_eq!(desk.gesture(), "pan");
		assert!(desk.take_events().contains(&Event::Cursor("grabbing".into())));
		let moved = desk.move_to(150.0, 20.0, NONE);
		assert_eq!(moved.camera, Some(Camera { x: -100.0, y: 30.0, zoom: 1.0 }));
		desk.move_to(250.0, 20.0, NONE);
		assert_eq!(desk.camera, Camera { x: -200.0, y: 30.0, zoom: 1.0 }, "the point that was pressed stays under the pointer");
		desk.up(250.0, 20.0, NONE);
		assert!(desk.key_up(" ").taken);
		assert!(desk.take_events().contains(&Event::Cursor("default".into())));
		assert!(desk.selection().is_empty());
		assert_eq!((desk.number("a", "x"), desk.changes), (0.0, 0));
	}
}

#[test]
fn the_middle_button_pans_in_both_modes() {
	for mut desk in [Desk::new(boxes()), Desk::editing(boxes())] {
		let middle = |x: f64, y: f64| Pointer { button: 1, ..Desk::pointer(x, y, NONE) };
		assert!(desk.input(Input::PointerDown(middle(50.0, 50.0))).taken);
		assert_eq!(desk.gesture(), "pan");
		desk.input(Input::PointerMove(middle(20.0, 90.0)));
		desk.input(Input::PointerUp(middle(20.0, 90.0)));
		assert_eq!(desk.camera, Camera { x: 30.0, y: -40.0, zoom: 1.0 });
		assert_eq!(desk.gesture(), "none");
	}
}

#[test]
fn the_hand_tool_pans_and_selects_nothing() {
	let mut desk = Desk::editing(boxes());
	desk.set_tool(Tool::Hand);
	assert!(desk.take_events().contains(&Event::Cursor("grab".into())));
	desk.camera = Camera { x: 0.0, y: 0.0, zoom: 2.0 };
	desk.drag((100.0, 100.0), (300.0, 200.0), NONE);
	assert_eq!(desk.camera, Camera { x: -100.0, y: -50.0, zoom: 2.0 }, "at twice the zoom the canvas goes half as far");
	assert!(desk.selection().is_empty());
	assert_eq!(desk.editor.tool(), Tool::Hand, "the hand stays in hand");
}

#[test]
fn zoom_to_fit_shows_everything_with_room_round_it() {
	let mut desk = Desk::new(boxes());
	desk.camera = Camera { x: 5000.0, y: 5000.0, zoom: 8.0 };
	desk.command("zoom-fit", json!({})).unwrap();
	// everything is (0, 0) to (450, 700): the height is what fits, with 64 pixels above and below
	let zoom = (800.0 - 128.0) / 700.0;
	assert!((desk.camera.zoom - zoom).abs() < 1e-9, "{}", desk.camera.zoom);
	let middle = desk.camera.to_canvas((500.0, 400.0));
	assert!((middle.0 - 225.0).abs() < 1e-6 && (middle.1 - 350.0).abs() < 1e-6, "{middle:?}");
}

#[test]
fn zoom_to_the_selection_and_to_100_percent() {
	let mut desk = Desk::editing(boxes());
	desk.click(425.0, 325.0, NONE);
	let answer = desk.command("zoom-selection", json!({})).unwrap();
	// c is 50 by 50: it would fill the screen, but a zoom to fit never comes closer than 2
	assert_eq!(desk.camera.zoom, 2.0);
	assert_eq!(desk.camera.to_canvas((500.0, 400.0)), (425.0, 325.0));
	assert_eq!(answer, json!({ "x": desk.camera.x, "y": desk.camera.y, "zoom": 2.0 }));
	desk.command("zoom-100", json!({})).unwrap();
	assert_eq!(desk.camera.zoom, 1.0);
	assert_eq!(desk.camera.to_canvas((500.0, 400.0)), (425.0, 325.0), "about the middle of the screen");
	// with nothing selected, the selection is everything
	desk.key("Escape", NONE);
	desk.command("zoom-selection", json!({})).unwrap();
	assert!(desk.camera.zoom < 1.0);
	desk.command("zoom-in", json!({})).unwrap();
	let closer = desk.camera.zoom;
	desk.command("zoom-out", json!({})).unwrap();
	assert!((closer / desk.camera.zoom - 1.25).abs() < 1e-9);
}

#[test]
fn an_empty_canvas_fits_with_its_corner_in_the_middle() {
	let mut desk = Desk::new(json!({"children":[]}));
	desk.camera = Camera { x: 900.0, y: 900.0, zoom: 3.0 };
	desk.command("zoom-fit", json!({})).unwrap();
	assert_eq!(desk.camera, Camera { x: -500.0, y: -400.0, zoom: 1.0 });
}

#[test]
fn the_digits_zoom_in_both_modes() {
	for mut desk in [Desk::new(boxes()), Desk::editing(boxes())] {
		desk.camera = Camera { x: 5000.0, y: 5000.0, zoom: 8.0 };
		assert!(desk.key("0", NONE).taken);
		assert!(desk.camera.zoom < 1.0, "0 fits everything");
		assert!(desk.key("1", NONE).taken);
		assert_eq!(desk.camera.zoom, 1.0, "1 is 100 percent");
		if desk.editor.mode() == Mode::Edit {
			desk.click(425.0 - desk.camera.x, 325.0 - desk.camera.y, NONE);
			assert_eq!(desk.selection(), ["c"]);
		}
		assert!(desk.key("2", NONE).taken);
		assert_eq!(desk.camera.zoom == 2.0, desk.editor.mode() == Mode::Edit, "2 goes to the selection");
		// with Shift the key says something else, and its place on the keyboard still counts
		desk.camera.zoom = 5.0;
		assert!(desk.input(Input::KeyDown { key: "!".into(), code: "Digit1".into(), modifiers: SHIFT }).taken);
		assert_eq!(desk.camera.zoom, 1.0);
		assert!(!desk.key("7", NONE).taken);
	}
}
