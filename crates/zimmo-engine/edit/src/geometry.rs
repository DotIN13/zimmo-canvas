//! Points, steps and boxes: the small arithmetic every gesture shares.

use engine_scene::Rect;
use engine_scene::geometry::Mat;
use serde_json::{Value, json};

/// A point or a step, x then y.
pub(crate) type Point = (f64, f64);

/// The box with two points at opposite corners, whichever way round they are.
pub(crate) fn rect_between(first: Point, second: Point) -> Rect {
	let (x, y) = (first.0.min(second.0), first.1.min(second.1));
	Rect { x, y, w: (first.0 - second.0).abs(), h: (first.1 - second.1).abs() }
}

/// The upright box round some points.
pub(crate) fn rect_around(points: &[Point]) -> Rect {
	let mut corners = points.iter();
	let Some(&(x, y)) = corners.next() else { return Rect::default() };
	let (mut left, mut top, mut right, mut bottom) = (x, y, x, y);
	for &(x, y) in corners {
		left = left.min(x);
		top = top.min(y);
		right = right.max(x);
		bottom = bottom.max(y);
	}
	Rect { x: left, y: top, w: right - left, h: bottom - top }
}

/// A box moved by a step.
pub(crate) fn shifted(rect: &Rect, step: Point) -> Rect {
	Rect { x: rect.x + step.0, y: rect.y + step.1, ..*rect }
}

pub(crate) fn distance(first: Point, second: Point) -> f64 {
	(first.0 - second.0).hypot(first.1 - second.1)
}

/// A step taken through a map: its turn and scale, without its shift.
pub(crate) fn step_through(map: &Mat, step: Point) -> Point {
	let [a, b, c, d, ..] = map.0;
	(a * step.0 + c * step.1, b * step.0 + d * step.1)
}

/// The map that takes steps on the canvas back into a turned space, or no change when the space
/// cannot be turned back (it is squashed flat).
pub(crate) fn inverse(map: &Mat) -> Mat {
	map.invert().unwrap_or(Mat::IDENTITY)
}

/// How far a map turns what goes through it, in pen's degrees (counter-clockwise).
pub(crate) fn turn_of(map: &Mat) -> f64 {
	let [a, b, ..] = map.0;
	(-b).atan2(a).to_degrees()
}

/// An angle as pen writes it: more than -180 and at most 180.
pub(crate) fn normal_angle(degrees: f64) -> f64 {
	let turned = degrees.rem_euclid(360.0);
	if turned > 180.0 { turned - 360.0 } else { turned }
}

/// A number as a field's value: hundredths at most, and a whole number as an integer, so a
/// document changed by hand stays as tidy as one written by hand.
pub(crate) fn number(value: f64) -> Value {
	let rounded = (value * 100.0).round() / 100.0;
	if rounded.fract() == 0.0 && rounded.abs() < 9e15 { json!(rounded as i64) } else { json!(rounded) }
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_box_between_two_points_does_not_mind_their_order() {
		assert_eq!(rect_between((10.0, 40.0), (30.0, 5.0)), Rect { x: 10.0, y: 5.0, w: 20.0, h: 35.0 });
		assert_eq!(rect_around(&[(3.0, 4.0), (-1.0, 9.0), (2.0, 0.0)]), Rect { x: -1.0, y: 0.0, w: 4.0, h: 9.0 });
	}

	#[test]
	fn a_turn_is_read_back_from_its_map() {
		for degrees in [0.0, 30.0, 90.0, -45.0, 180.0] {
			assert!((turn_of(&Mat::turn(degrees)) - degrees).abs() < 1e-9, "{degrees}");
		}
		assert_eq!(normal_angle(270.0), -90.0);
		assert_eq!(normal_angle(-180.0), 180.0);
		assert_eq!(normal_angle(360.0), 0.0);
	}

	#[test]
	fn numbers_are_written_tidily() {
		assert_eq!(number(120.0), json!(120));
		assert_eq!(number(0.126), json!(0.13));
		assert_eq!(number(-3.0), json!(-3));
	}

	#[test]
	fn a_step_through_a_map_leaves_its_shift_behind() {
		let map = Mat::translate(500.0, 500.0).then(&Mat::turn(90.0));
		let (x, y) = step_through(&map, (10.0, 0.0));
		assert!(x.abs() < 1e-9 && (y + 10.0).abs() < 1e-9);
	}
}
