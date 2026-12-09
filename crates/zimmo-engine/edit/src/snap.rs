//! Snapping: a moving box's edges and centre are drawn onto the edges and centres of what is
//! about it, and a guide is shown along each line they then share.

use crate::View;
use crate::geometry::Point;
use crate::items::find;
use engine_scene::Rect;

/// How near a line has to come to snap, in screen pixels.
pub(crate) const SNAP_REACH: f64 = 6.0;
/// The most boxes a moving item is tried against: enough for any screenful.
const MOST_TARGETS: usize = 300;

/// A guide: a line on the canvas from one point to another.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Guide {
	pub start: Point,
	pub end: Point,
}

/// The three lines of a box along one axis: its near edge, its centre, its far edge.
pub(crate) fn lines(rect: &Rect, x_axis: bool) -> [f64; 3] {
	if x_axis { [rect.x, rect.cx(), rect.right()] } else { [rect.y, rect.cy(), rect.bottom()] }
}

/// The smallest shift that brings one of `values` onto a line of the targets, within `reach`.
pub(crate) fn snap_axis(values: &[f64], targets: &[Rect], x_axis: bool, reach: f64) -> Option<f64> {
	let mut best: Option<f64> = None;
	for target in targets {
		for line in lines(target, x_axis) {
			for value in values {
				let shift = line - value;
				if shift.abs() <= reach && best.is_none_or(|best| shift.abs() < best.abs() - 1e-9) {
					best = Some(shift);
				}
			}
		}
	}
	best
}

/// The guides for the lines of `moving` that now sit on a target's line: each runs from the
/// moving box to the farthest target that shares it.
pub(crate) fn guides_for(values: &[f64], moving: &Rect, targets: &[Rect], x_axis: bool) -> Vec<Guide> {
	let mut guides = Vec::new();
	for &value in values {
		let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
		for target in targets {
			if lines(target, x_axis).iter().any(|line| (line - value).abs() < 0.01) {
				let (near, far) = if x_axis { (target.y, target.bottom()) } else { (target.x, target.right()) };
				low = low.min(near);
				high = high.max(far);
			}
		}
		if low.is_finite() {
			let (near, far) = if x_axis { (moving.y, moving.bottom()) } else { (moving.x, moving.right()) };
			let (low, high) = (low.min(near), high.max(far));
			guides.push(if x_axis { Guide { start: (value, low), end: (value, high) } } else { Guide { start: (low, value), end: (high, value) } });
		}
	}
	guides
}

/// The boxes a moving selection snaps to: its siblings and the item they are all in, or at the top
/// level whatever else is in view. With `leave_out` the moving items are not among them.
pub(crate) fn snap_targets(view: &View, moving: &[String], leave_out: bool) -> Vec<Rect> {
	let mut targets = Vec::new();
	// copies carried off by an Option drag snap to the originals they leave behind
	let stays = |id: &str| !leave_out || !moving.iter().any(|moved| moved == id);
	let parent = moving.first().and_then(|id| find(view.scene, id)).and_then(|found| found.parent());
	match parent {
		Some(parent) => {
			targets.push(parent.bounds());
			targets.extend(parent.children().filter(|child| child.visible() && stays(child.id())).map(|child| child.bounds()));
		}
		None => {
			let in_view = view.camera.view_box(view.width, view.height);
			for root in &view.scene.roots {
				let shown = root.placed.first().is_some_and(|placed| placed.visible);
				if shown && stays(&root.id) && root.bounds[0].meets(&in_view) {
					targets.push(root.bounds[0]);
					if targets.len() >= MOST_TARGETS {
						break;
					}
				}
			}
		}
	}
	targets
}

/// A box moved by a step, snapped: the step to take instead, and the guides to show. With nothing
/// to snap to along an axis the box lands on a whole number there.
pub(crate) fn snapped_step(bounds: &Rect, step: Point, targets: &[Rect], reach: f64, snap: bool) -> (Point, Vec<Guide>) {
	let moved = crate::geometry::shifted(bounds, step);
	let shift_x = if snap { snap_axis(&lines(&moved, true), targets, true, reach) } else { None };
	let shift_y = if snap { snap_axis(&lines(&moved, false), targets, false, reach) } else { None };
	let step = (
		shift_x.map_or((bounds.x + step.0).round() - bounds.x, |shift| step.0 + shift),
		shift_y.map_or((bounds.y + step.1).round() - bounds.y, |shift| step.1 + shift),
	);
	let moved = crate::geometry::shifted(bounds, step);
	let mut guides = Vec::new();
	if shift_x.is_some() {
		guides.extend(guides_for(&lines(&moved, true), &moved, targets, true));
	}
	if shift_y.is_some() {
		guides.extend(guides_for(&lines(&moved, false), &moved, targets, false));
	}
	(step, guides)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
		Rect { x, y, w, h }
	}

	#[test]
	fn the_nearest_line_within_reach_wins() {
		let targets = [rect(200.0, 0.0, 100.0, 100.0)];
		// a box whose right edge is 4 short of the target's left edge
		assert_eq!(snap_axis(&[96.0, 146.0, 196.0], &targets, true, 6.0), Some(4.0));
		// too far for any line
		assert_eq!(snap_axis(&[0.0, 50.0, 100.0], &targets, true, 6.0), None);
		// two lines in reach: the nearer
		assert_eq!(snap_axis(&[198.0, 245.0], &targets, true, 6.0), Some(2.0));
	}

	#[test]
	fn a_guide_runs_from_the_moving_box_to_the_target() {
		let targets = [rect(200.0, 300.0, 100.0, 100.0)];
		let moving = rect(100.0, 0.0, 100.0, 50.0);
		let guides = guides_for(&lines(&moving, true), &moving, &targets, true);
		assert_eq!(guides, vec![Guide { start: (200.0, 0.0), end: (200.0, 400.0) }]);
		assert!(guides_for(&lines(&moving, false), &moving, &targets, false).is_empty());
	}

	#[test]
	fn a_step_snaps_on_one_axis_and_lands_on_whole_numbers_on_the_other() {
		let targets = [rect(200.0, 0.0, 100.0, 100.0)];
		let bounds = rect(0.0, 0.3, 100.0, 100.0);
		let (step, guides) = snapped_step(&bounds, (97.2, 40.4), &targets, 6.0, true);
		assert!((step.0 - 100.0).abs() < 1e-9, "the right edge onto the target's left: {}", step.0);
		assert!((bounds.y + step.1 - 41.0).abs() < 1e-9, "a whole number where nothing is near: {}", step.1);
		assert_eq!(guides.len(), 1);
		let (step, guides) = snapped_step(&bounds, (97.2, 40.4), &targets, 6.0, false);
		assert_eq!((step.0, guides.len()), (97.0, 0), "snapping turned off");
	}
}
