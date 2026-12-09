//! What the editor asks the painter to draw over the canvas: the hover and selection outlines, the
//! handles, the selection's size, the marquee, snap guides, the place a dragged item would drop,
//! the item being drawn and the link being dragged.
//!
//! The look is the spec's (3.2) and the painter's to keep: thin square outlines in the accent
//! colour, one pixel on hover and one and a half when selected, small square handles, no rounded
//! corners, glow or shadow. This file only says what goes where, in canvas units, each piece with
//! the kind the painter knows it by. Browse mode has no overlay at all.

use crate::drag::MoveDrag;
use crate::draw::Draft;
use crate::geometry::{Point, distance, rect_around};
use crate::gesture::Gesture;
use crate::items::{Found, find};
use crate::select::{HANDLE_SIZE, Handle};
use crate::snap::Guide;
use crate::{Editor, Mode, Tool, View};
use engine_paint::look::Look;
use engine_paint::overlay::{Overlay, OverlayBox, OverlayDot, OverlayLabel, OverlayLine};
use engine_scene::Rect;

/// An edge shorter than this on the screen has no handle in its middle: the corners are enough.
const ROOM_FOR_EDGE_HANDLE: f64 = 32.0;

fn rgb(color: [f32; 4]) -> [f32; 3] {
	[color[0], color[1], color[2]]
}

fn boxed(rect: &Rect, kind: &str) -> OverlayBox {
	OverlayBox { x: rect.x, y: rect.y, w: rect.w, h: rect.h, r: 0.0, kind: kind.to_string() }
}

fn line(start: Point, end: Point, kind: &str) -> OverlayLine {
	OverlayLine { x1: start.0, y1: start.1, x2: end.0, y2: end.1, kind: kind.to_string() }
}

/// An outline round four corners: one box when it stands upright, four lines of the same kind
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

fn outline_of(overlay: &mut Overlay, found: &Found, kind: &str) {
	outline(overlay, &found.corners(), found.world().is_translation(), kind);
}

fn guides(overlay: &mut Overlay, guides: &[Guide]) {
	overlay.lines.extend(guides.iter().map(|guide| line(guide.start, guide.end, "guide")));
}

impl Editor {
	pub(crate) fn overlay_now(&self, view: &View) -> Overlay {
		let look = Look::of(view.scene.dark);
		let mut overlay = Overlay { accent: rgb(look.accent), guide: rgb(look.red), panel: rgb(look.paper), ..Overlay::default() };
		if self.mode == Mode::Browse {
			return overlay;
		}
		// the frame or group gone into, faintly, so it is plain where presses pick from
		if let Some(scope) = self.scope.as_deref().and_then(|id| find(view.scene, id)).filter(|scope| !self.selection.iter().any(|id| id == scope.id())) {
			outline_of(&mut overlay, &scope, "kin");
		}
		let hovered = self.hover.as_deref().filter(|id| !self.selection.iter().any(|selected| selected == id)).and_then(|id| find(view.scene, id));
		if let Some(hovered) = hovered.filter(|_| !self.gesture.is_active()) {
			outline_of(&mut overlay, &hovered, "hover");
		}
		self.selection_overlay(view, &mut overlay);
		match &self.gesture {
			Gesture::Marquee { start, now, .. } => overlay.boxes.push(boxed(&crate::geometry::rect_between(*start, *now), "marquee")),
			Gesture::Move(drag) => move_overlay(&mut overlay, drag),
			Gesture::Resize(drag) => guides(&mut overlay, &drag.guides),
			Gesture::Draw(draft) => draft_overlay(view, &mut overlay, draft),
			Gesture::Link(drag) => {
				if let Some(target) = drag.target.as_deref().and_then(|id| find(view.scene, id)) {
					outline_of(&mut overlay, &target, "join");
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
		let Some(selection_box) = self.selection_box(view) else { return };
		if let [one] = selected.as_slice() {
			outline_of(overlay, one, "selection");
		} else {
			for found in &selected {
				outline_of(overlay, found, "selection-thin");
			}
			outline(overlay, &selection_box.corners, true, "selection-box");
		}
		// the selection's size, under the middle of its foot: a turned item's own width and height
		let corners = &selection_box.corners;
		let around = rect_around(corners);
		let size = format!("{} × {}", tidy(distance(corners[0], corners[1])), tidy(distance(corners[1], corners[2])));
		overlay.labels.push(OverlayLabel { x: around.cx(), y: around.bottom(), text: size, kind: "size".into() });
		// handles show while nothing is being dragged: a moving box with handles on it is noise
		if !self.shows_handles() || !matches!(self.gesture, Gesture::None | Gesture::Press { .. }) {
			return;
		}
		let corners = selection_box.corners.map(|corner| view.camera.to_screen(corner));
		let (wide, tall) = (distance(corners[0], corners[1]), distance(corners[1], corners[2]));
		for handle in Handle::ALL {
			let on_side = matches!(handle, Handle::E | Handle::W);
			let on_top = matches!(handle, Handle::N | Handle::S);
			if (on_top && wide < ROOM_FOR_EDGE_HANDLE) || (on_side && tall < ROOM_FOR_EDGE_HANDLE) {
				continue;
			}
			let (x, y) = selection_box.handle_point(handle);
			overlay.dots.push(OverlayDot { x, y, px: HANDLE_SIZE, kind: "handle".into() });
		}
		let pixel = view.camera.pixel();
		let (x, y) = selection_box.turn_point(pixel);
		overlay.dots.push(OverlayDot { x, y, px: HANDLE_SIZE, kind: "handle-round".into() });
		if selected.len() == 1 {
			let (x, y) = selection_box.link_point(pixel);
			overlay.dots.push(OverlayDot { x, y, px: HANDLE_SIZE, kind: "side".into() });
		}
	}
}

/// A length as the person reads it: whole when it is whole to a hundredth, else to one place.
fn tidy(length: f64) -> String {
	let whole = length.round();
	if (length - whole).abs() < 0.005 { format!("{whole}") } else { format!("{length:.1}") }
}

/// A move's marks: its snap guides, a faint box for each item that waits for the release to move,
/// the frame that would take the drop, and the line at the place it would take.
fn move_overlay(overlay: &mut Overlay, drag: &MoveDrag) {
	guides(overlay, &drag.guides);
	overlay.boxes.extend(drag.ghosts().iter().map(|ghost| boxed(ghost, "kin")));
	let Some(drop) = &drag.drop else { return };
	if let Some(corners) = &drop.frame {
		overlay.boxes.push(boxed(&rect_around(corners), "slot-frame"));
	}
	if let Some([start, end]) = drop.line {
		overlay.lines.push(line(start, end, "insert"));
	}
}

/// The item being drawn, before the release makes it.
fn draft_overlay(view: &View, overlay: &mut Overlay, draft: &Draft) {
	if let (Some(source), Tool::Arrow) = (draft.source.as_deref().and_then(|id| find(view.scene, id)), draft.tool) {
		// an arrow pressed on an item may become a link: the item it would join is marked
		if let Some(target) = draft.target.as_deref().and_then(|id| find(view.scene, id)) {
			outline_of(overlay, &target, "join");
			outline_of(overlay, &source, "selection-thin");
		}
	}
	if !draft.dragged {
		return;
	}
	match draft.tool {
		Tool::Arrow => {
			let (start, end) = draft.line();
			overlay.lines.push(line(start, end, "draft"));
		}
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
