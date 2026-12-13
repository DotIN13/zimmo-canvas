//! Fingers: one that taps, drags or holds, and two that pan and pinch.

use crate::desk::{Desk, boxes};
use crate::{Camera, Event, Input, Pointer};
use serde_json::json;

fn down(desk: &mut Desk, pointer: u32, x: f64, y: f64) -> crate::Outcome {
	desk.input(Input::PointerDown(Desk::finger(pointer, x, y)))
}

fn slide(desk: &mut Desk, pointer: u32, x: f64, y: f64) -> crate::Outcome {
	desk.input(Input::PointerMove(Desk::finger(pointer, x, y)))
}

fn lift(desk: &mut Desk, pointer: u32, x: f64, y: f64) -> crate::Outcome {
	desk.input(Input::PointerUp(Desk::finger(pointer, x, y)))
}

#[test]
fn two_fingers_pan_and_pinch_at_once_in_both_modes() {
	for mut desk in [Desk::new(boxes()), Desk::editing(boxes())] {
		down(&mut desk, 1, 400.0, 300.0);
		down(&mut desk, 2, 600.0, 300.0);
		assert_eq!(desk.gesture(), "pinch");
		// both fingers slide 50 right: a pan, the zoom as it was
		slide(&mut desk, 1, 450.0, 300.0);
		let panned = slide(&mut desk, 2, 650.0, 300.0);
		assert_eq!(panned.camera, Some(Camera { x: -50.0, y: 0.0, zoom: 1.0 }));
		// the fingers spread to twice as far apart about the same middle: twice the zoom
		slide(&mut desk, 1, 350.0, 300.0);
		slide(&mut desk, 2, 750.0, 300.0);
		assert_eq!(desk.camera.zoom, 2.0);
		// the canvas point that was between the fingers when they came down is between them still
		assert_eq!(desk.camera.to_canvas((550.0, 300.0)), (500.0, 300.0));
		lift(&mut desk, 2, 750.0, 300.0);
		assert_eq!(desk.gesture(), "none");
		// the finger left on the glass does nothing more
		let camera = desk.camera;
		slide(&mut desk, 1, 100.0, 100.0);
		lift(&mut desk, 1, 100.0, 100.0);
		assert_eq!(desk.camera, camera);
		assert!(desk.selection().is_empty());
		assert_eq!(desk.changes, 0);
	}
}

#[test]
fn a_second_finger_takes_back_what_the_first_was_dragging() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	// a tap selects, then a drag on what is selected moves it
	down(&mut desk, 1, 50.0, 50.0);
	lift(&mut desk, 1, 50.0, 50.0);
	assert_eq!(desk.selection(), ["a"]);
	down(&mut desk, 1, 50.0, 50.0);
	slide(&mut desk, 1, 50.0, 250.0);
	assert_eq!(desk.gesture(), "move");
	assert_ne!(desk.file(), before);
	let second = down(&mut desk, 2, 300.0, 300.0);
	assert!(second.taken && second.abandon && !second.commit);
	assert_eq!(desk.gesture(), "pinch");
	assert_eq!(desk.file(), before, "the item is back where the drag found it");
}

#[test]
fn in_edit_mode_a_finger_taps_to_select_and_drags_to_pan() {
	let mut desk = Desk::editing(boxes());
	down(&mut desk, 1, 250.0, 50.0);
	assert_eq!(desk.gesture(), "finger");
	assert!(desk.selection().is_empty(), "not yet: it may be a pan");
	lift(&mut desk, 1, 250.0, 50.0);
	assert_eq!(desk.selection(), ["b"]);
	// a drag that starts on something not selected pans the canvas and moves nothing
	down(&mut desk, 1, 50.0, 50.0);
	slide(&mut desk, 1, 54.0, 52.0);
	assert_eq!(desk.gesture(), "finger", "a finger is not as steady as a pointer");
	slide(&mut desk, 1, 150.0, 90.0);
	assert_eq!(desk.gesture(), "pan");
	lift(&mut desk, 1, 150.0, 90.0);
	assert_eq!(desk.camera, Camera { x: -100.0, y: -40.0, zoom: 1.0 });
	assert_eq!(desk.selection(), ["b"]);
	assert_eq!((desk.number("a", "x"), desk.changes), (0.0, 0));
	// a tap on empty canvas clears the selection
	down(&mut desk, 1, 800.0, 100.0);
	lift(&mut desk, 1, 800.0, 100.0);
	assert!(desk.selection().is_empty());
}

#[test]
fn a_drag_that_starts_on_the_selection_moves_it() {
	let mut desk = Desk::editing(boxes());
	down(&mut desk, 1, 50.0, 50.0);
	lift(&mut desk, 1, 50.0, 50.0);
	down(&mut desk, 1, 50.0, 50.0);
	assert_eq!(desk.gesture(), "press");
	slide(&mut desk, 1, 50.0, 250.0);
	let release = lift(&mut desk, 1, 50.0, 250.0);
	assert!(release.commit);
	assert_eq!(desk.number("a", "y"), 200.0);
	assert_eq!(desk.camera.x, 0.0);
}

#[test]
fn a_finger_resizes_by_a_handle_it_only_roughly_hits() {
	let mut desk = Desk::editing(boxes());
	down(&mut desk, 1, 250.0, 50.0);
	lift(&mut desk, 1, 250.0, 50.0);
	// ten pixels off b's bottom-right corner
	down(&mut desk, 1, 308.0, 106.0);
	assert_eq!(desk.gesture(), "resize");
	slide(&mut desk, 1, 358.0, 156.0);
	lift(&mut desk, 1, 358.0, 156.0);
	assert_eq!((desk.number("b", "width"), desk.number("b", "height")), (150.0, 150.0));
}

#[test]
fn a_long_press_selects_and_the_drag_that_follows_moves() {
	let mut desk = Desk::editing(boxes());
	down(&mut desk, 1, 50.0, 50.0);
	let held = desk.input(Input::Hold { pointer: 1 });
	assert!(held.taken && held.redraw);
	assert_eq!(desk.selection(), ["a"]);
	assert!(desk.take_events().contains(&Event::Selection(vec!["a".into()])));
	slide(&mut desk, 1, 50.0, 250.0);
	assert_eq!(desk.gesture(), "move");
	lift(&mut desk, 1, 50.0, 250.0);
	assert_eq!(desk.number("a", "y"), 200.0);
	assert_eq!(desk.camera, Camera { x: 0.0, y: 0.0, zoom: 1.0 }, "nothing panned");
	assert_eq!(desk.changes, 1);
}

#[test]
fn a_long_press_on_empty_canvas_starts_a_marquee() {
	let mut desk = Desk::editing(boxes());
	down(&mut desk, 1, 600.0, 200.0);
	desk.input(Input::Hold { pointer: 1 });
	assert_eq!(desk.gesture(), "marquee");
	slide(&mut desk, 1, 50.0, 50.0);
	lift(&mut desk, 1, 50.0, 50.0);
	assert_eq!(desk.selection(), ["a", "b"]);
}

#[test]
fn a_hold_means_nothing_once_the_finger_has_moved_or_in_browse_mode() {
	let mut desk = Desk::editing(boxes());
	down(&mut desk, 1, 50.0, 50.0);
	slide(&mut desk, 1, 150.0, 50.0);
	assert!(!desk.input(Input::Hold { pointer: 1 }).taken);
	assert_eq!(desk.gesture(), "pan");
	lift(&mut desk, 1, 150.0, 50.0);
	assert!(!desk.input(Input::Hold { pointer: 1 }).taken, "no finger is down");
	let mut browsing = Desk::new(boxes());
	down(&mut browsing, 1, 50.0, 50.0);
	assert!(!browsing.input(Input::Hold { pointer: 1 }).taken);
	assert!(browsing.selection().is_empty());
}

#[test]
fn in_browse_mode_a_finger_drags_to_pan_and_taps_to_follow() {
	let mut desk = Desk::new(json!({"children":[
		{"type":"link","id":"docs","href":"https://pen.dev/docs","label":"Docs","x":100,"y":100},
		{"type":"rectangle","id":"plain","x":100,"y":300,"width":100,"height":100}
	]}));
	down(&mut desk, 1, 110.0, 110.0);
	lift(&mut desk, 1, 110.0, 110.0);
	assert_eq!(desk.take_events(), [Event::Follow("https://pen.dev/docs".into())]);
	// a drag that starts on the link pans, and follows nothing
	down(&mut desk, 1, 110.0, 110.0);
	slide(&mut desk, 1, 110.0, 310.0);
	lift(&mut desk, 1, 110.0, 310.0);
	assert_eq!(desk.camera, Camera { x: 0.0, y: -200.0, zoom: 1.0 });
	assert!(!desk.take_events().iter().any(|event| matches!(event, Event::Follow(_))));
	// a tap on something that is no link does nothing
	down(&mut desk, 1, 150.0, 550.0);
	let tap = lift(&mut desk, 1, 150.0, 550.0);
	assert!(tap.events.is_empty());
	assert!(desk.selection().is_empty());
}

#[test]
fn a_tap_takes_what_it_touches_and_a_double_tap_goes_into_nothing() {
	let mut desk = Desk::editing(boxes());
	down(&mut desk, 1, 50.0, 450.0);
	lift(&mut desk, 1, 50.0, 450.0);
	assert_eq!(desk.selection(), ["in"]);
	desk.input(Input::PointerDown(Pointer { clicks: 2, ..Desk::finger(1, 50.0, 450.0) }));
	lift(&mut desk, 1, 50.0, 450.0);
	assert_eq!(desk.selection(), ["in"]);
	// a tap on empty canvas first: a finger near the selected box's corner would turn it
	down(&mut desk, 1, 700.0, 700.0);
	lift(&mut desk, 1, 700.0, 700.0);
	down(&mut desk, 1, 120.0, 430.0);
	lift(&mut desk, 1, 120.0, 430.0);
	assert_eq!(desk.selection(), ["title"]);
}

#[test]
fn a_cancelled_finger_takes_its_drag_back() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	down(&mut desk, 1, 50.0, 50.0);
	desk.input(Input::Hold { pointer: 1 });
	slide(&mut desk, 1, 50.0, 250.0);
	assert_ne!(desk.file(), before);
	let cancelled = desk.input(Input::PointerCancel { pointer: 1 });
	assert!(cancelled.taken && cancelled.abandon && !cancelled.commit);
	assert_eq!(desk.file(), before);
	assert_eq!(desk.gesture(), "none");
	// and a cancelled pinch just ends
	down(&mut desk, 1, 400.0, 300.0);
	down(&mut desk, 2, 600.0, 300.0);
	desk.input(Input::PointerCancel { pointer: 2 });
	assert_eq!(desk.gesture(), "none");
}
