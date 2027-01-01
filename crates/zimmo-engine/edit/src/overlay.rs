//! What the editor asks the painter to draw over the canvas (spec C.8, "the look"): hover by the
//! item's own shape, the selection square to its box, round handles, side dots, an arrow's
//! handles, the marks while an end is dragged, the marquee, guides, the size while resizing, and
//! a card's tab. This file only says what goes where, in canvas units, each piece with the kind
//! the painter knows it by (`engine_paint::overlay`). Browse mode has no overlay at all, and the
//! selection's handles are painted under the select tool only.

use crate::arrow::ArrowDraft;
use crate::drag::MoveDrag;
use crate::draw::Draft;
use crate::geometry::{Point, distance, rect_around};
use crate::gesture::Gesture;
use crate::handles::{Grab, Handle, Which, arrow_handles, is_arrow, is_host};
use crate::items::{Found, find};
use crate::rules;
use crate::snap::Guide;
use crate::target::{Target, tab_box};
use crate::{Editor, Mode, Tool, View};
use engine_paint::look::Look;
use engine_paint::overlay::{Overlay, OverlayBox, OverlayDot, OverlayLabel, OverlayLine, OverlayPath};
use engine_scene::Rect;
use engine_scene::arrows::Side;
use engine_scene::connectors::Joint;
use engine_scene::shapes;

fn rgb(color: [f32; 4]) -> [f32; 3] {
	[color[0], color[1], color[2]]
}

fn boxed(rect: &Rect, kind: &str) -> OverlayBox {
	OverlayBox { x: rect.x, y: rect.y, w: rect.w, h: rect.h, r: 0.0, kind: kind.to_string() }
}

fn line(start: Point, end: Point, kind: &str) -> OverlayLine {
	OverlayLine { x1: start.0, y1: start.1, x2: end.0, y2: end.1, kind: kind.to_string() }
}

fn dot(point: Point, px: f64, kind: &str) -> OverlayDot {
	OverlayDot { x: point.0, y: point.1, px: px as f32, kind: kind.to_string() }
}

/// An outline square to four corners: one box when it stands upright, four lines of the same kind
/// when it is turned, so the outline turns with the item.
fn outline(overlay: &mut Overlay, corners: &[Point; 4], upright: bool, kind: &str) {
	if upright {
		overlay.boxes.push(boxed(&rect_around(corners), kind));
		return;
	}
	for at in 0..4 {
		overlay.lines.push(line(corners[at], corners[(at + 1) % 4], kind));
	}
}

fn square_of(overlay: &mut Overlay, found: &Found, kind: &str) {
	square_at(overlay, found, (0.0, 0.0), kind);
}

/// An item's outline where it is drawn, `shift` from where the document has it.
fn square_at(overlay: &mut Overlay, found: &Found, shift: Point, kind: &str) {
	outline(overlay, &found.corners().map(|corner| (corner.0 + shift.0, corner.1 + shift.1)), found.world().is_translation(), kind);
}

/// How far from its place an item is drawn: as far as the one of `shifts` it is, or is inside.
fn shift_of(shifts: &[(String, Point)], found: &Found) -> Point {
	let mut at = (!shifts.is_empty()).then_some(*found);
	while let Some(one) = at {
		if let Some((_, shift)) = shifts.iter().find(|(id, _)| id == one.id()) {
			return *shift;
		}
		at = one.parent();
	}
	(0.0, 0.0)
}

/// An item's own outline (round on a round item, along the line of an arrow), as a path.
fn shape_of(view: &View, overlay: &mut Overlay, found: &Found, kind: &str) {
	if let Some(routed) = view.scene.arrows.get(found.id()) {
		let d = shapes::line_path(&routed.points, routed.route == engine_scene::arrows::Route::Curved);
		overlay.paths.push(OverlayPath { x: 0.0, y: 0.0, d, kind: kind.to_string(), turn: 0.0 });
		return;
	}
	let rect = found.rect();
	let corner = found.corners()[0];
	let turn = crate::geometry::turn_of(&found.world());
	overlay.paths.push(OverlayPath { x: corner.0, y: corner.1, d: shapes::outline(found.item(), rect.w, rect.h), kind: kind.to_string(), turn });
}

fn guides(overlay: &mut Overlay, guides: &[Guide]) {
	overlay.lines.extend(guides.iter().map(|guide| line(guide.start, guide.end, "guide")));
}

impl Editor {
	/// What is drawn away from its place now: carried by a drag, or on its way after one.
	fn shifts(&self) -> Vec<(String, Point)> {
		let carried = self.carried();
		if carried.is_empty() { self.gliding.clone() } else { carried }
	}

	pub(crate) fn overlay_now(&self, view: &View) -> Overlay {
		let look = Look::of(view.scene.dark);
		let mut overlay = Overlay { accent: rgb(look.accent), guide: rgb(look.red), panel: rgb(look.paper), ..Overlay::default() };
		if self.mode == Mode::Browse {
			return overlay;
		}
		// a region with no stroke of its own, faintly, so it can be seen and its edge found (C.8)
		for root in &view.scene.roots {
			for index in 0..root.tree.items.len() as u32 {
				let found = Found { scene: view.scene, root, index };
				if found.visible() && found.in_document() && crate::items::is_region(&found) && found.item().get("stroke").is_none() {
					square_of(&mut overlay, &found, "kin-child");
				}
			}
		}
		// hover: exactly what a press would take, by its own shape
		let hover = self.hover.as_ref().filter(|target| target.lights() && !self.gesture.is_active() && self.typing.is_none());
		if let Some(found) = hover.and_then(|target| target.id()).and_then(|id| find(view.scene, id)) {
			shape_of(view, &mut overlay, &found, "hover");
		}
		self.selection_overlay(view, &mut overlay);
		self.tabs(view, &mut overlay);
		// the arrow tool shows the dots of the item under it
		if self.tool == Tool::Arrow
			&& !self.gesture.is_active()
			&& let Some(found) = self.tool_item.as_deref().and_then(|id| find(view.scene, id)).filter(|found| found.visible() && !is_arrow(found))
		{
			self.dots(view, &mut overlay, &found);
		}
		match &self.gesture {
			Gesture::Marquee { start, now, .. } => overlay.boxes.push(boxed(&crate::geometry::rect_between(*start, *now), "marquee")),
			Gesture::Move(drag) => move_overlay(&mut overlay, drag),
			Gesture::Resize(drag) => {
				guides(&mut overlay, &drag.guides);
				self.size_label(view, &mut overlay);
			}
			Gesture::Draw(draft) => draft_overlay(&mut overlay, draft),
			Gesture::Arrow(draft) => {
				overlay.lines.push(line(self.draft_origin(view, draft), draft.now, "draft"));
				self.join_marks(view, &mut overlay);
				arrow_draft_from(view, &mut overlay, draft);
			}
			Gesture::End(_) => self.join_marks(view, &mut overlay),
			Gesture::Link(drag) => {
				if let Some(target) = drag.target.as_deref().and_then(|id| find(view.scene, id)) {
					square_of(&mut overlay, &target, "join");
				}
				if let Some(source) = find(view.scene, &drag.source) {
					overlay.lines.push(line(source.centre(), drag.now, "draft"));
				}
			}
			_ => {}
		}
		overlay
	}

	/// The outline of each selected item, the box round several, and the handles on it.
	fn selection_overlay(&self, view: &View, overlay: &mut Overlay) {
		let selected: Vec<Found> = self.selection.iter().filter_map(|id| find(view.scene, id)).filter(|found| found.visible()).collect();
		let Some(mut selection_box) = self.selection_box(view) else { return };
		let shifts = self.shifts();
		if let (false, Some(first)) = (shifts.is_empty(), selected.first()) {
			// where they are drawn: one item's own corners, or the box round them all
			let boxes = selected.iter().map(|found| crate::geometry::shifted(&found.bounds(), shift_of(&shifts, found)));
			if let (2.., Some(all)) = (selected.len(), boxes.reduce(|all, one| all.union(&one))) {
				selection_box.corners = [(all.x, all.y), (all.right(), all.y), (all.right(), all.bottom()), (all.x, all.bottom())];
			} else {
				let shift = shift_of(&shifts, first);
				selection_box.corners = selection_box.corners.map(|corner| (corner.0 + shift.0, corner.1 + shift.1));
			}
		}
		if let [one] = selected.as_slice() {
			if is_arrow(one) {
				shape_of(view, overlay, one, "selection-line");
			} else {
				square_at(overlay, one, shift_of(&shifts, one), "selection");
			}
		} else {
			for found in &selected {
				if is_arrow(found) {
					shape_of(view, overlay, found, "selection-thin-line");
				} else {
					square_at(overlay, found, shift_of(&shifts, found), "selection-thin");
				}
			}
			outline(overlay, &selection_box.corners, true, "selection-box");
		}
		// what is still on its way to its place has no handles to take yet
		if !self.shows_handles() || !shifts.is_empty() {
			return;
		}
		// while a box is resized or turned its corners stay, unfilled
		// four corner handles; the sides resize when taken, and draw nothing (C.8, 0.19)
		let handles: Vec<Handle> = Handle::CORNERS.to_vec();
		if matches!(self.gesture, Gesture::Resize(_) | Gesture::Turn(_)) {
			for handle in &handles {
				overlay.dots.push(dot(selection_box.handle_point(*handle), rules::LOOK_HANDLE_SIZE, "handle"));
			}
			return;
		}
		if !matches!(self.gesture, Gesture::None | Gesture::Press { .. } | Gesture::End(_) | Gesture::Bend(_)) {
			return;
		}
		let under = match &self.hover {
			Some(Target::Handle(grab)) if !self.gesture.is_active() => Some(grab.clone()),
			_ => None,
		};
		if let [one] = selected.as_slice()
			&& is_arrow(one)
		{
			let Some((start, end, middle)) = arrow_handles(view, one.id()) else { return };
			let spec = crate::handles::spec_of(view, one.id());
			let held = match &self.gesture {
				Gesture::End(drag) => Some(drag.which),
				_ => None,
			};
			for (which, point) in [(Which::Start, start), (Which::End, end)] {
				let joint = spec.as_ref().map(|spec| if which == Which::Start { &spec.start } else { &spec.end });
				let joined = matches!(joint, Some(Joint::Item { .. }));
				let on = under == Some(Grab::End(one.id().to_string(), which)) || held == Some(which);
				// a joined end's handle is filled, a free one's a ring; the one under the pointer fills
				// a free end is the square, a joined end the square stood on its corner; the one under the pointer fills
				let kind = match (on, joined) {
					(true, _) => "handle-on",
					(false, true) => "end-joined",
					(false, false) => "end",
				};
				overlay.dots.push(dot(point, rules::LOOK_HANDLE_SIZE, kind));
			}
			if let Some(middle) = middle.filter(|_| held.is_none()) {
				let on = under == Some(Grab::Middle(one.id().to_string())) || matches!(self.gesture, Gesture::Bend(_));
				overlay.dots.push(dot(middle, rules::LOOK_HANDLE_SIZE, if on { "handle-on" } else { "handle" }));
			}
			return;
		}
		if self.gesture.is_active() && !matches!(self.gesture, Gesture::Press { .. }) {
			return;
		}
		for handle in handles {
			let on = under == Some(Grab::Resize(handle));
			overlay.dots.push(dot(selection_box.handle_point(handle), rules::LOOK_HANDLE_SIZE, if on { "handle-on" } else { "handle" }));
		}
		if let [one] = selected.as_slice() {
			self.dots(view, overlay, one);
		}
	}

	/// The side dots of an item: 8 across, solid accent, 14 px outside the middle of each side; the
	/// one under the pointer grows to 12.
	fn dots(&self, view: &View, overlay: &mut Overlay, found: &Found) {
		for (side, point) in self.dots_shown(view, found) {
			let on = matches!(&self.hover, Some(Target::Handle(Grab::Dot(id, s))) if id == found.id() && *s == side);
			let (px, kind) = if on { (rules::LOOK_DOT_GROWN, "dot-on") } else { (rules::LOOK_DOT_SIZE, "dot") };
			// link handles: the accent at 55%, whole and grown to 12 under the pointer
			overlay.dots.push(dot(point, px, kind));
		}
	}

	/// The selection's size, only while it is resized: a turned item says its own width and height.
	fn size_label(&self, view: &View, overlay: &mut Overlay) {
		let Some(selection_box) = self.selection_box(view) else { return };
		let corners = &selection_box.corners;
		let around = rect_around(corners);
		let size = format!("{} × {}", tidy(distance(corners[0], corners[1])), tidy(distance(corners[1], corners[2])));
		overlay.labels.push(OverlayLabel { x: around.cx(), y: around.bottom(), text: size, kind: "size".into() });
	}

	/// Each card's or app's tab, while it is hovered or selected: its name above its top left corner.
	fn tabs(&self, view: &View, overlay: &mut Overlay) {
		let hovered = match &self.hover {
			Some(Target::Host(id) | Target::Tab(id) | Target::Card(id)) if !self.gesture.is_active() => Some(id.as_str()),
			_ => None,
		};
		let shifts = self.shifts();
		for (r, i) in view.scene.hosts() {
			let found = Found { scene: view.scene, root: &view.scene.roots[r as usize], index: i };
			if !found.visible() || !found.in_document() || !is_host(&found) {
				continue;
			}
			let selected = self.selection.iter().any(|id| id == found.id());
			if !selected && hovered != Some(found.id()) {
				continue;
			}
			let Some((name, _)) = tab_box(view, &found) else { continue };
			let (corner, shift) = (found.corners()[0], shift_of(&shifts, &found));
			let corner = (corner.0 + shift.0, corner.1 + shift.1);
			let on = selected || matches!(&self.hover, Some(Target::Tab(id)) if id == found.id());
			overlay.labels.push(OverlayLabel { x: corner.0, y: corner.1, text: name, kind: if on { "tab-on" } else { "tab" }.into() });
		}
	}

	/// While an end is dragged: the item under it outlined, and the middles of its four sides marked.
	fn join_marks(&self, view: &View, overlay: &mut Overlay) {
		let Some(join) = self.joining() else { return };
		let Some(found) = find(view.scene, &join.item) else { return };
		shape_of(view, overlay, &found, "join");
		let b = found.bounds();
		let kept = match &join.joint {
			Joint::Item { side, .. } => *side,
			_ => None,
		};
		for (side, point) in [(Side::Top, (b.cx(), b.y)), (Side::Right, (b.right(), b.cy())), (Side::Bottom, (b.cx(), b.bottom())), (Side::Left, (b.x, b.cy()))]
		{
			overlay.dots.push(dot(point, 8.0, if kept == Some(side) { "anchor-on" } else { "anchor" }));
		}
	}
}

/// The item a new arrow leaves, outlined thinly.
fn arrow_draft_from(view: &View, overlay: &mut Overlay, draft: &ArrowDraft) {
	if let Some(found) = draft.start.item().and_then(|id| find(view.scene, id)) {
		square_of(overlay, &found, "selection-thin");
	}
}

/// A length as the person reads it: whole when it is whole to a hundredth, else to one place.
fn tidy(length: f64) -> String {
	let whole = length.round();
	if (length - whole).abs() < 0.005 { format!("{whole}") } else { format!("{length:.1}") }
}

/// A move's marks: its snap guides, the frame that would take the drop, and the line at the place it would take.
fn move_overlay(overlay: &mut Overlay, drag: &MoveDrag) {
	guides(overlay, &drag.guides);
	let Some(drop) = &drag.drop else { return };
	if let Some(corners) = &drop.frame {
		overlay.boxes.push(boxed(&rect_around(corners), "slot-frame"));
	}
	if let Some([start, end]) = drop.line {
		overlay.lines.push(line(start, end, "insert"));
	}
}

/// The item being drawn, before the release makes it.
fn draft_overlay(overlay: &mut Overlay, draft: &Draft) {
	if !draft.dragged {
		return;
	}
	match draft.tool {
		Tool::Ellipse => overlay.boxes.push(boxed(&draft.area(), "draft-ellipse")),
		Tool::Text => {
			// only the width is dragged out: the words set the height
			let (left, right) = (draft.start.0.min(draft.now.0), draft.start.0.max(draft.now.0));
			overlay.lines.push(line((left, draft.start.1), (right, draft.start.1), "draft"));
		}
		// a note is its usual size wherever the pointer goes
		Tool::Note => {}
		_ => overlay.boxes.push(boxed(&draft.area(), "draft")),
	}
}

#[cfg(test)]
#[path = "overlay_tests.rs"]
mod tests;
