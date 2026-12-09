//! Turning: a drag on the handle above the selection's box turns it about its middle.
//!
//! pen turns an item about its own corner, counter-clockwise, so turning about the middle is two
//! changes at once: the item's `rotation`, and the x and y that carry its corner round the middle.
//! One item turns in whole degrees, and with Shift in steps of fifteen.

use crate::geometry::{Point, inverse, normal_angle, number, step_through};
use crate::gesture::Gesture;
use crate::items::{find, tops};
use crate::{Edit, Editor, Modifiers, Outcome, View};
use engine_scene::geometry::Mat;

/// One item being turned, as it was when the turn began.
#[derive(Clone, Debug)]
struct TurnedItem {
	id: String,
	x: f64,
	y: f64,
	turn: f64,
	/// Its corner on the canvas.
	corner: Point,
	/// A step on the canvas as a step of this item's x and y.
	into_parent: Mat,
	flow: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct TurnDrag {
	/// The point everything turns about, on the canvas.
	centre: Point,
	/// The angle from the centre to where the press was, as the screen measures it.
	start_angle: f64,
	items: Vec<TurnedItem>,
}

impl TurnDrag {
	pub fn ids(&self) -> Vec<String> {
		self.items.iter().map(|item| item.id.clone()).collect()
	}
}

impl Editor {
	/// A press on the turn handle.
	pub(crate) fn begin_turn(&mut self, view: &View, start: Point) -> Outcome {
		let ids = tops(view.document, &self.selection);
		let found: Vec<_> = ids.iter().filter_map(|id| find(view.scene, id)).filter(|found| found.visible()).collect();
		let centre = match found.as_slice() {
			[] => return Outcome::took(),
			[one] => one.centre(),
			several => {
				let bounds = several.iter().skip(1).fold(several[0].bounds(), |all, found| all.union(&found.bounds()));
				(bounds.cx(), bounds.cy())
			}
		};
		let items = found
			.iter()
			.map(|found| TurnedItem {
				id: found.id().to_string(),
				x: found.number("x"),
				y: found.number("y"),
				turn: found.turn(),
				corner: found.world().apply(0.0, 0.0),
				into_parent: found.parent().map_or(Mat::IDENTITY, |parent| inverse(&parent.world())),
				flow: found.in_flow(),
			})
			.collect();
		self.gesture = Gesture::Turn(TurnDrag { centre, start_angle: (start.1 - centre.1).atan2(start.0 - centre.0), items });
		Outcome::redrawn()
	}

	/// The turn followed the pointer.
	pub(crate) fn turn_to(&mut self, drag: TurnDrag, canvas: Point, modifiers: Modifiers) -> Outcome {
		let now = (canvas.1 - drag.centre.1).atan2(canvas.0 - drag.centre.0);
		// pen's degrees run counter-clockwise; the screen's angle, with y growing down, runs clockwise
		let mut turned = -(now - drag.start_angle).to_degrees();
		if let Some(first) = drag.items.first() {
			if modifiers.shift {
				turned = ((first.turn + turned) / 15.0).round() * 15.0 - first.turn;
			} else if drag.items.len() == 1 {
				turned = (first.turn + turned).round() - first.turn;
			}
		}
		let (sine, cosine) = (-turned).to_radians().sin_cos();
		let mut edits = Vec::new();
		for item in &drag.items {
			edits.push(Edit::Set { id: item.id.clone(), key: "rotation".into(), value: Some(number(normal_angle(item.turn + turned))) });
			if item.flow {
				continue;
			}
			// its corner goes round the centre
			let (from_x, from_y) = (item.corner.0 - drag.centre.0, item.corner.1 - drag.centre.1);
			let corner = (drag.centre.0 + from_x * cosine - from_y * sine, drag.centre.1 + from_x * sine + from_y * cosine);
			let (shift_x, shift_y) = step_through(&item.into_parent, (corner.0 - item.corner.0, corner.1 - item.corner.1));
			edits.push(Edit::Set { id: item.id.clone(), key: "x".into(), value: Some(number(item.x + shift_x)) });
			edits.push(Edit::Set { id: item.id.clone(), key: "y".into(), value: Some(number(item.y + shift_y)) });
		}
		let lifted = drag.ids();
		self.gesture = Gesture::Turn(drag);
		Outcome { taken: true, edits, lifted, redraw: true, ..Outcome::default() }
	}
}

#[cfg(test)]
#[path = "turn_tests.rs"]
mod tests;
