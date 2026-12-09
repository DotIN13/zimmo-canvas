//! Fingers: which are on the glass, and what two of them do together.
//!
//! One finger is a pointer like any other, with touch's own rules for what a drag means
//! (`gesture.rs`). A second finger turns whatever the first was doing into a pan and a pinch at
//! once: the canvas point that was between the two fingers stays between them, and the zoom
//! follows how far apart they are. When either lifts the pinch is over, and the finger left on
//! the glass does nothing more until it lifts too.

use crate::geometry::{Point, distance};
use crate::gesture::Gesture;
use crate::{Camera, Editor, Outcome, Pointer, View};

/// The fingers on the glass, by pointer number, with where each is on the screen.
#[derive(Default)]
pub(crate) struct Fingers {
	down: Vec<(u32, Point)>,
}

impl Fingers {
	fn place(&mut self, pointer: u32, screen: Point) {
		match self.down.iter_mut().find(|(known, _)| *known == pointer) {
			Some(finger) => finger.1 = screen,
			None => self.down.push((pointer, screen)),
		}
	}

	fn position(&self, pointer: u32) -> Option<Point> {
		self.down.iter().find(|(known, _)| *known == pointer).map(|(_, screen)| *screen)
	}

	/// Takes a finger off the glass. Answers whether it was on it.
	pub fn lift(&mut self, pointer: u32) -> bool {
		let before = self.down.len();
		self.down.retain(|(known, _)| *known != pointer);
		self.down.len() != before
	}

	pub fn clear(&mut self) {
		self.down.clear();
	}
}

/// Two fingers on the canvas, as they were when the second came down.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Pinch {
	first: u32,
	second: u32,
	/// The point between the fingers, on the screen.
	middle: Point,
	/// How far apart the fingers were.
	spread: f64,
	camera: Camera,
}

fn between(first: Point, second: Point) -> Point {
	((first.0 + second.0) / 2.0, (first.1 + second.1) / 2.0)
}

impl Editor {
	/// A finger came down. None when it is the only one: it goes on as a press. A second finger
	/// takes back what the first was doing and starts a pinch; a third does nothing.
	pub(crate) fn finger_down(&mut self, view: &View, pointer: &Pointer) -> Option<Outcome> {
		self.fingers.place(pointer.pointer, (pointer.x, pointer.y));
		match self.fingers.down.as_slice() {
			[_] => None,
			[(first, first_at), (second, second_at)] => {
				let pinch = Pinch {
					first: *first,
					second: *second,
					middle: between(*first_at, *second_at),
					spread: distance(*first_at, *second_at).max(1.0),
					camera: view.camera,
				};
				let mut outcome = self.cancel_gesture();
				self.gesture = Gesture::Pinch(pinch);
				outcome.taken = true;
				Some(outcome)
			}
			_ => Some(Outcome::took()),
		}
	}

	/// A finger moved. Some when the move was the pinch's.
	pub(crate) fn finger_moved(&mut self, pointer: &Pointer) -> Option<Outcome> {
		self.fingers.place(pointer.pointer, (pointer.x, pointer.y));
		let Gesture::Pinch(pinch) = &self.gesture else { return None };
		let (Some(first), Some(second)) = (self.fingers.position(pinch.first), self.fingers.position(pinch.second)) else {
			return Some(Outcome::took());
		};
		// the canvas point that was between the fingers stays between them, at the new zoom
		let zoom = (pinch.camera.zoom * distance(first, second).max(1.0) / pinch.spread).clamp(crate::camera::MIN_ZOOM, crate::camera::MAX_ZOOM);
		let held = pinch.camera.to_canvas(pinch.middle);
		let middle = between(first, second);
		let camera = Camera { x: held.0 - middle.0 / zoom, y: held.1 - middle.1 / zoom, zoom };
		Some(Outcome { taken: true, camera: Some(camera), redraw: true, ..Outcome::default() })
	}

	/// A finger lifted. Some when that ended a pinch.
	pub(crate) fn finger_up(&mut self, pointer: u32) -> Option<Outcome> {
		self.fingers.lift(pointer);
		if matches!(self.gesture, Gesture::Pinch(_)) {
			self.gesture = Gesture::None;
			return Some(Outcome::took());
		}
		None
	}
}

#[cfg(test)]
#[path = "touch_tests.rs"]
mod tests;
