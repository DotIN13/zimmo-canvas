//! Resizing: a drag on one of the eight handles of the selection's box.
//!
//! One item is resized along its own axes, so a turned item keeps its turn and the edge across
//! from the handle holds still. Several items are resized as one box, each keeping its share of
//! it. Shift keeps the shape, Option resizes from the middle, and the moving edges snap to what is
//! about unless Command or Control is held. A text made narrower wraps; a group scales what is in
//! it, since a group has no size of its own.

use crate::geometry::{Point, inverse, number, step_through};
use crate::gesture::Gesture;
use crate::items::{Found, find, tops};
use crate::select::Handle;
use crate::snap::{Guide, SNAP_REACH, guides_for, snap_axis, snap_targets};
use crate::{Edit, Editor, Modifiers, Outcome, View};
use engine_scene::Rect;
use engine_scene::geometry::Mat;
use serde_json::json;

/// Something inside a group being resized, as it was when the resize began.
#[derive(Clone, Debug)]
struct Kid {
	id: String,
	x: f64,
	y: f64,
	width: f64,
	height: f64,
	/// A group inside the group has no size to set: what is in it is scaled instead.
	sized: bool,
}

/// One item being resized, as it was when the resize began.
#[derive(Clone, Debug)]
struct ResizedItem {
	id: String,
	kind: String,
	x: f64,
	y: f64,
	width: f64,
	height: f64,
	/// How far a group's box starts from the point its children are counted from.
	offset: Point,
	turn: f64,
	bounds: Rect,
	/// A step on the canvas as a step of this item's x and y.
	into_parent: Mat,
	flow: bool,
	upright: bool,
	kids: Vec<Kid>,
}

#[derive(Clone, Debug)]
pub(crate) struct ResizeDrag {
	handle: Handle,
	start: Point,
	items: Vec<ResizedItem>,
	bounds: Rect,
	targets: Vec<Rect>,
	pub guides: Vec<Guide>,
}

impl ResizeDrag {
	pub fn ids(&self) -> Vec<String> {
		self.items.iter().map(|item| item.id.clone()).collect()
	}

	pub fn handle(&self) -> Handle {
		self.handle
	}
}

fn set(id: &str, key: &str, value: f64) -> Edit {
	Edit::Set { id: id.to_string(), key: key.to_string(), value: Some(number(value)) }
}

/// Everything in a group, through the groups inside it.
fn kids_of(group: &Found) -> Vec<Kid> {
	let mut kids = Vec::new();
	let mut waiting: Vec<Found> = group.children().collect();
	while let Some(kid) = waiting.pop() {
		if !kid.in_document() {
			continue;
		}
		let grouped = kid.kind() == "group";
		let rect = kid.rect();
		kids.push(Kid { id: kid.id().to_string(), x: kid.number("x"), y: kid.number("y"), width: rect.w, height: rect.h, sized: !grouped });
		if grouped {
			waiting.extend(kid.children());
		}
	}
	kids
}

impl Editor {
	/// A press on a resize handle.
	pub(crate) fn begin_resize(&mut self, view: &View, handle: Handle, start: Point) -> Outcome {
		let ids = tops(view.document, &self.selection);
		let mut items = Vec::new();
		for found in ids.iter().filter_map(|id| find(view.scene, id)).filter(|found| found.visible()) {
			let rect = found.rect();
			let origin = found.child_origin();
			let grouped = found.kind() == "group";
			items.push(ResizedItem {
				id: found.id().to_string(),
				kind: found.kind().to_string(),
				x: found.number("x"),
				y: found.number("y"),
				width: rect.w,
				height: rect.h,
				offset: if grouped { (rect.x - origin.0, rect.y - origin.1) } else { (0.0, 0.0) },
				turn: found.turn(),
				bounds: found.bounds(),
				into_parent: found.parent().map_or(Mat::IDENTITY, |parent| inverse(&parent.world())),
				flow: found.in_flow(),
				upright: found.world().is_translation(),
				kids: if grouped { kids_of(&found) } else { Vec::new() },
			});
		}
		let Some(bounds) = items.iter().map(|item| item.bounds).reduce(|all, bounds| all.union(&bounds)) else {
			return Outcome::took();
		};
		self.gesture = Gesture::Resize(ResizeDrag { handle, start, targets: snap_targets(view, &ids, true), items, bounds, guides: Vec::new() });
		Outcome::redrawn()
	}

	/// The resize followed the pointer.
	pub(crate) fn resize_to(&mut self, view: &View, mut drag: ResizeDrag, canvas: Point, modifiers: Modifiers) -> Outcome {
		let mut step = (canvas.0 - drag.start.0, canvas.1 - drag.start.1);
		let handle = drag.handle;
		drag.guides.clear();
		let single = drag.items.len() == 1;
		let upright = !single || drag.items[0].upright;
		// the moving edges snap to what is about, when the box stands upright
		if upright && !(modifiers.meta || modifiers.ctrl) {
			let reach = SNAP_REACH * view.camera.pixel();
			let bounds = drag.bounds;
			if handle.east() || handle.west() {
				let edge = if handle.east() { bounds.right() + step.0 } else { bounds.x + step.0 };
				if let Some(shift) = snap_axis(&[edge], &drag.targets, true, reach) {
					step.0 += shift;
					let moving = Rect { x: edge + shift, y: bounds.y, w: 0.0, h: bounds.h };
					drag.guides.extend(guides_for(&[edge + shift], &moving, &drag.targets, true));
				}
			}
			if handle.north() || handle.south() {
				let edge = if handle.south() { bounds.bottom() + step.1 } else { bounds.y + step.1 };
				if let Some(shift) = snap_axis(&[edge], &drag.targets, false, reach) {
					step.1 += shift;
					let moving = Rect { x: bounds.x, y: edge + shift, w: bounds.w, h: 0.0 };
					drag.guides.extend(guides_for(&[edge + shift], &moving, &drag.targets, false));
				}
			}
		}
		let mut edits = Vec::new();
		if single {
			resize_one(&drag.items[0], handle, step, modifiers, &mut edits);
		} else {
			resize_several(&drag, step, modifiers, &mut edits);
		}
		let lifted = drag.ids();
		self.gesture = Gesture::Resize(drag);
		Outcome { taken: true, edits, lifted, redraw: true, ..Outcome::default() }
	}
}

/// One item, along its own axes.
fn resize_one(item: &ResizedItem, handle: Handle, step: Point, modifiers: Modifiers, edits: &mut Vec<Edit>) {
	// the pointer's step in the box's own axes
	let turn = Mat::turn(item.turn);
	let (along, down) = step_through(&inverse(&turn), step_through(&item.into_parent, step));
	let (mut left, mut top, mut right, mut bottom) = (0.0, 0.0, item.width, item.height);
	if handle.east() {
		right += along;
	}
	if handle.west() {
		left += along;
	}
	if handle.south() {
		bottom += down;
	}
	if handle.north() {
		top += down;
	}
	if modifiers.alt {
		// from the middle: the edge across moves the other way
		if handle.east() {
			left -= along;
		}
		if handle.west() {
			right -= along;
		}
		if handle.south() {
			top -= down;
		}
		if handle.north() {
			bottom -= down;
		}
	}
	let (mut width, mut height) = ((right - left).max(1.0), (bottom - top).max(1.0));
	let (sideways, upways) = (handle.east() || handle.west(), handle.north() || handle.south());
	if modifiers.shift && item.width > 0.0 && item.height > 0.0 {
		let shape = item.width / item.height;
		let by_width = sideways && (!upways || (width - item.width).abs() / item.width >= (height - item.height).abs() / item.height);
		if by_width { height = (width / shape).max(1.0) } else { width = (height * shape).max(1.0) }
	}
	if item.upright {
		width = width.round().max(1.0);
		height = height.round().max(1.0);
	}
	// the box again from the edge that holds still
	let corner = if modifiers.alt {
		((item.width - width) / 2.0, (item.height - height) / 2.0)
	} else {
		let across = if handle.west() {
			item.width - width
		} else if handle.east() {
			0.0
		} else {
			(item.width - width) / 2.0
		};
		let over = if handle.north() {
			item.height - height
		} else if handle.south() {
			0.0
		} else {
			(item.height - height) / 2.0
		};
		(across, over)
	};
	let (shift_x, shift_y) = step_through(&turn, corner);
	size_edits(item, item.x + shift_x, item.y + shift_y, width, height, handle, edits);
}

/// Several items: the box round them is stretched, and each keeps its share of it.
fn resize_several(drag: &ResizeDrag, step: Point, modifiers: Modifiers, edits: &mut Vec<Edit>) {
	let (handle, bounds) = (drag.handle, drag.bounds);
	let (mut left, mut top, mut right, mut bottom) = (bounds.x, bounds.y, bounds.right(), bounds.bottom());
	if handle.east() {
		right += step.0;
	}
	if handle.west() {
		left += step.0;
	}
	if handle.south() {
		bottom += step.1;
	}
	if handle.north() {
		top += step.1;
	}
	let (mut across, mut down) = (((right - left) / bounds.w.max(1e-6)).max(0.01), ((bottom - top) / bounds.h.max(1e-6)).max(0.01));
	let (sideways, upways) = (handle.east() || handle.west(), handle.north() || handle.south());
	if modifiers.shift {
		let both = if sideways && !upways {
			across
		} else if !sideways {
			down
		} else {
			across.max(down)
		};
		across = both;
		down = both;
	}
	// the corner of the whole box that holds still
	let still = (if handle.west() { bounds.right() } else { bounds.x }, if handle.north() { bounds.bottom() } else { bounds.y });
	for item in &drag.items {
		let next = Rect {
			x: still.0 + (item.bounds.x - still.0) * across,
			y: still.1 + (item.bounds.y - still.1) * down,
			w: item.bounds.w * across,
			h: item.bounds.h * down,
		};
		if item.upright {
			let (shift_x, shift_y) = step_through(&item.into_parent, (next.x - item.bounds.x, next.y - item.bounds.y));
			size_edits(item, item.x + shift_x, item.y + shift_y, next.w, next.h, handle, edits);
		} else if !item.flow {
			// a turned item keeps its size and goes where its middle goes
			let (shift_x, shift_y) = step_through(&item.into_parent, (next.cx() - item.bounds.cx(), next.cy() - item.bounds.cy()));
			edits.push(set(&item.id, "x", item.x + shift_x));
			edits.push(set(&item.id, "y", item.y + shift_y));
		}
	}
}

/// The edits that give an item a new corner (as its x and y would be were its box to start at
/// them) and a new size. A group's children are scaled with it.
fn size_edits(item: &ResizedItem, x: f64, y: f64, width: f64, height: f64, handle: Handle, edits: &mut Vec<Edit>) {
	if item.kind == "group" {
		let (across, down) = (width / item.width.max(1e-6), height / item.height.max(1e-6));
		if !item.flow {
			// its box may start away from the point its children are counted from, and that gap scales too
			edits.push(set(&item.id, "x", x + item.offset.0 * (1.0 - across)));
			edits.push(set(&item.id, "y", y + item.offset.1 * (1.0 - down)));
		}
		for kid in &item.kids {
			edits.push(set(&kid.id, "x", kid.x * across));
			edits.push(set(&kid.id, "y", kid.y * down));
			if kid.sized {
				edits.push(set(&kid.id, "width", kid.width * across));
				edits.push(set(&kid.id, "height", kid.height * down));
			}
		}
		return;
	}
	if !item.flow {
		edits.push(set(&item.id, "x", x));
		edits.push(set(&item.id, "y", y));
	}
	let (sideways, upways) = (handle.east() || handle.west(), handle.north() || handle.south());
	if item.kind == "text" {
		// a text made narrower wraps; made shorter or taller it becomes a box
		edits.push(Edit::Set { id: item.id.clone(), key: "textGrowth".into(), value: Some(json!(if upways { "fixed-width-height" } else { "fixed-width" })) });
		edits.push(set(&item.id, "width", width));
		if upways {
			edits.push(set(&item.id, "height", height));
		}
		return;
	}
	if sideways || (width - item.width).abs() > 1e-6 {
		edits.push(set(&item.id, "width", width));
	}
	if upways || (height - item.height).abs() > 1e-6 {
		edits.push(set(&item.id, "height", height));
	}
	// a card is as tall as its contents (D.3) until the person gives it a height of its own, by its top or its bottom
	if item.kind == "card" && upways && !sideways {
		edits.push(Edit::Set { id: item.id.clone(), key: "grow".into(), value: Some(json!(false)) });
	}
}

#[cfg(test)]
#[path = "resize_tests.rs"]
mod tests;
