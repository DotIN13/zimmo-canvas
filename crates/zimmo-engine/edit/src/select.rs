//! The selection: which items are selected, what a press with the select tool does to it, the
//! marquee, the box drawn round it and the handles on that box.
//!
//! A press on an item selects it, Shift adds it or takes it out, and a press on nothing clears the
//! selection and starts a marquee. A press takes the top-level item; a double press goes in: into
//! a frame or a group (presses then take its children), into a text to type, into a card so its
//! own buttons work. Command or Control picks the deepest item straight away.

use crate::geometry::{Point, distance, rect_between};
use crate::gesture::Gesture;
use crate::items::{WORDED, find, is_inside, parent_id};
use crate::pick::{in_box, pick};
use crate::{Editor, Event, Modifiers, Outcome, Pointer, Tool, View};
use engine_scene::hosts::{HostKind, host_of};

/// The size of a handle's square on the screen, in pixels.
pub(crate) const HANDLE_SIZE: f32 = 8.0;
/// How far above the box's top edge the turn handle stands, and how far right of its right edge
/// the link handle, in screen pixels.
pub(crate) const TURN_HANDLE_OUT: f64 = 24.0;
pub(crate) const LINK_HANDLE_OUT: f64 = 20.0;
/// How near the pointer has to come to a handle that stands away from the box, in screen pixels.
const HANDLE_REACH: f64 = 8.0;
/// How near an edge the pointer takes hold of it, and the shortest edge that can be held between
/// its corners.
const EDGE_REACH: f64 = 4.0;
const SHORTEST_EDGE: f64 = 12.0;
/// A finger is wider than a pointer: every reach is this many times larger for it.
const FINGER: f64 = 2.0;

/// One of the eight places a selection is resized from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Handle {
	N,
	NE,
	E,
	SE,
	S,
	SW,
	W,
	NW,
}

impl Handle {
	pub const ALL: [Handle; 8] = [Handle::NW, Handle::N, Handle::NE, Handle::E, Handle::SE, Handle::S, Handle::SW, Handle::W];

	pub fn west(self) -> bool {
		matches!(self, Handle::NW | Handle::W | Handle::SW)
	}
	pub fn east(self) -> bool {
		matches!(self, Handle::NE | Handle::E | Handle::SE)
	}
	pub fn north(self) -> bool {
		matches!(self, Handle::NW | Handle::N | Handle::NE)
	}
	pub fn south(self) -> bool {
		matches!(self, Handle::SW | Handle::S | Handle::SE)
	}

	/// Where the handle is on a box, as shares of its width and height.
	pub fn share(self) -> Point {
		(
			if self.west() {
				0.0
			} else if self.east() {
				1.0
			} else {
				0.5
			},
			if self.north() {
				0.0
			} else if self.south() {
				1.0
			} else {
				0.5
			},
		)
	}

	/// The CSS cursor that says which way the handle pulls.
	pub fn cursor(self) -> &'static str {
		match self {
			Handle::N | Handle::S => "ns-resize",
			Handle::E | Handle::W => "ew-resize",
			Handle::NW | Handle::SE => "nwse-resize",
			Handle::NE | Handle::SW => "nesw-resize",
		}
	}
}

/// What a press on the selection's box takes hold of.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Grab {
	Resize(Handle),
	Turn,
	/// The handle a link is drawn from.
	Link,
}

/// The box drawn round the selection: one item's own box, turned as it is, or the upright box
/// round several.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SelectionBox {
	/// Top-left, top-right, bottom-right, bottom-left, on the canvas.
	pub corners: [Point; 4],
	/// Whether the box stands upright: an upright box is drawn as one box, a turned one as four lines.
	pub upright: bool,
}

impl SelectionBox {
	/// A point of the box by shares of its width and height.
	fn point(&self, share: Point) -> Point {
		let [top_left, top_right, _, bottom_left] = self.corners;
		(
			top_left.0 + (top_right.0 - top_left.0) * share.0 + (bottom_left.0 - top_left.0) * share.1,
			top_left.1 + (top_right.1 - top_left.1) * share.0 + (bottom_left.1 - top_left.1) * share.1,
		)
	}

	pub fn handle_point(&self, handle: Handle) -> Point {
		self.point(handle.share())
	}

	/// A point `out` canvas units outside the middle of an edge, straight away from the box.
	fn outside(&self, edge_share: Point, inner_share: Point, fallback: Point, out: f64) -> Point {
		let (edge, inner) = (self.point(edge_share), self.point(inner_share));
		let length = distance(edge, inner);
		let away = if length > 1e-9 { ((edge.0 - inner.0) / length, (edge.1 - inner.1) / length) } else { fallback };
		(edge.0 + away.0 * out, edge.1 + away.1 * out)
	}

	/// Where the turn handle stands: above the middle of the top edge.
	pub fn turn_point(&self, pixel: f64) -> Point {
		self.outside((0.5, 0.0), (0.5, 1.0), (0.0, -1.0), TURN_HANDLE_OUT * pixel)
	}

	/// Where the link handle stands: right of the middle of the right edge.
	pub fn link_point(&self, pixel: f64) -> Point {
		self.outside((1.0, 0.5), (0.0, 0.5), (1.0, 0.0), LINK_HANDLE_OUT * pixel)
	}
}

impl Editor {
	/// Makes these the selected items: the ones the document has, each once. Presses then pick
	/// among the siblings of the first, and a card that was entered is left.
	pub(crate) fn select(&mut self, view: &View, ids: Vec<String>) {
		let mut next: Vec<String> = Vec::with_capacity(ids.len());
		for id in ids {
			if view.document.get(&id).is_some() && !next.contains(&id) {
				next.push(id);
			}
		}
		self.selection = next;
		self.follow_scope(view);
	}

	/// The frame or group presses pick inside is the one the selection is in, so with a child of
	/// a frame selected its siblings are one press away.
	pub(crate) fn follow_scope(&mut self, view: &View) {
		if let Some(first) = self.selection.first() {
			self.scope = parent_id(view.document, first);
		}
		if self.host.as_ref().is_some_and(|host| self.selection.len() != 1 || self.selection[0] != *host) {
			self.host = None;
		}
	}

	/// The box round the selection, if anything selected is drawn.
	pub(crate) fn selection_box(&self, view: &View) -> Option<SelectionBox> {
		let mut drawn = self.selection.iter().filter_map(|id| find(view.scene, id)).filter(|found| found.visible());
		let first = drawn.next()?;
		let Some(second) = drawn.next() else {
			return Some(SelectionBox { corners: first.corners(), upright: first.world().is_translation() });
		};
		let bounds = drawn.fold(first.bounds().union(&second.bounds()), |all, found| all.union(&found.bounds()));
		Some(SelectionBox {
			corners: [(bounds.x, bounds.y), (bounds.right(), bounds.y), (bounds.right(), bounds.bottom()), (bounds.x, bounds.bottom())],
			upright: true,
		})
	}

	/// Whether the selection shows its handles: with the select tool, and not while a text is
	/// typed in or a card has the pointer.
	pub(crate) fn shows_handles(&self) -> bool {
		self.tool == Tool::Select && self.typing.is_none() && self.host.is_none()
	}

	/// The handle under a screen point: a corner or an edge to resize by, the turn handle, or the
	/// link handle of a single selected item.
	pub(crate) fn grab_at(&self, view: &View, screen: Point, touch: bool) -> Option<Grab> {
		if !self.shows_handles() {
			return None;
		}
		let selection_box = self.selection_box(view)?;
		let finger = if touch { FINGER } else { 1.0 };
		let pixel = view.camera.pixel();
		let near = |canvas: Point, reach: f64| distance(view.camera.to_screen(canvas), screen) <= reach * finger;
		if near(selection_box.turn_point(pixel), HANDLE_REACH) {
			return Some(Grab::Turn);
		}
		if self.selection.len() == 1 && near(selection_box.link_point(pixel), HANDLE_REACH) {
			return Some(Grab::Link);
		}
		let corners = selection_box.corners.map(|corner| view.camera.to_screen(corner));
		// on a small box the corners give way, so that its edges can still be taken hold of
		let shortest = distance(corners[0], corners[1]).min(distance(corners[1], corners[2]));
		let corner_reach = (shortest / 3.0).clamp(3.0, 7.0) * finger;
		for (corner, handle) in corners.iter().zip([Handle::NW, Handle::NE, Handle::SE, Handle::SW]) {
			if distance(*corner, screen) <= corner_reach {
				return Some(Grab::Resize(handle));
			}
		}
		for (at, handle) in [Handle::N, Handle::E, Handle::S, Handle::W].into_iter().enumerate() {
			let (start, end) = (corners[at], corners[(at + 1) % 4]);
			let (along_x, along_y) = (end.0 - start.0, end.1 - start.1);
			let length_squared = along_x * along_x + along_y * along_y;
			if length_squared < SHORTEST_EDGE * SHORTEST_EDGE {
				continue;
			}
			let share = ((screen.0 - start.0) * along_x + (screen.1 - start.1) * along_y) / length_squared;
			if share > 0.0 && share < 1.0 && distance((start.0 + along_x * share, start.1 + along_y * share), screen) <= EDGE_REACH * finger {
				return Some(Grab::Resize(handle));
			}
		}
		None
	}

	/// A press with the select tool.
	pub(crate) fn select_down(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let screen = (pointer.x, pointer.y);
		let canvas = view.camera.to_canvas(screen);
		if let Some(grab) = self.grab_at(view, screen, pointer.touch) {
			return match grab {
				Grab::Resize(handle) => self.begin_resize(view, handle, canvas),
				Grab::Turn => self.begin_turn(view, canvas),
				Grab::Link => match self.selection.first().cloned() {
					Some(source) => self.begin_link(source, canvas),
					None => Outcome::took(),
				},
			};
		}
		let deep = pointer.modifiers.meta || pointer.modifiers.ctrl;
		let Some(id) = pick(view, self.scope.as_deref(), canvas, deep) else {
			return self.press_on_nothing(view, canvas, pointer.modifiers, false);
		};
		// the ground of the frame gone into is empty canvas to its children: a marquee starts there
		if !deep && self.scope.as_deref() == Some(id.as_str()) {
			return self.press_on_nothing(view, canvas, pointer.modifiers, true);
		}
		if pointer.clicks >= 2
			&& let Some(outcome) = self.enter(view, &id, canvas)
		{
			return outcome;
		}
		self.press_on_item(view, id, screen, canvas, pointer.modifiers, deep)
	}

	/// A press on an item: it is selected, and the press may become a move.
	pub(crate) fn press_on_item(&mut self, view: &View, id: String, screen: Point, canvas: Point, modifiers: Modifiers, deep: bool) -> Outcome {
		let was_selected = self.selection.contains(&id) || (!deep && self.selection.iter().any(|selected| is_inside(view.document, &id, selected)));
		if modifiers.shift {
			let mut next = self.selection.clone();
			match next.iter().position(|selected| *selected == id) {
				Some(at) => {
					next.remove(at);
				}
				None => next.push(id.clone()),
			}
			self.select(view, next);
			if !self.selection.contains(&id) {
				return Outcome::redrawn();
			}
		} else if !was_selected {
			self.select(view, vec![id.clone()]);
		}
		// a press on one of several selected items narrows to it on release, unless it becomes a move
		let narrow = was_selected && !modifiers.shift && self.selection.len() > 1;
		self.gesture = Gesture::Press { screen, canvas, id, narrow };
		Outcome::redrawn()
	}

	/// A press on nothing: the selection is cleared and a marquee begins. On open canvas the frame
	/// or group gone into is left too; on that frame's own ground (`inside`) it is kept. The arrow
	/// or the chip of a link is not an item, so a press on one selects the item that carries the link.
	fn press_on_nothing(&mut self, view: &View, canvas: Point, modifiers: Modifiers, inside: bool) -> Outcome {
		let linked = view.scene.href_at(canvas.0, canvas.1, 3.0 * view.camera.pixel(), view.measure).filter(|link| view.document.get(&link.item).is_some());
		if let Some(link) = linked {
			self.select(view, vec![link.item]);
			return Outcome::redrawn();
		}
		let base = if modifiers.shift { self.selection.clone() } else { Vec::new() };
		if !modifiers.shift {
			self.selection.clear();
			self.host = None;
		}
		if !inside && !modifiers.shift {
			self.scope = None;
		}
		self.gesture = Gesture::Marquee { start: canvas, now: canvas, base };
		Outcome::redrawn()
	}

	/// A double press: into a text to type, into a card so its own buttons work, into a frame or a
	/// group so presses take its children. None when the item is none of these, and the press is
	/// a press like the first.
	pub(crate) fn enter(&mut self, view: &View, id: &str, canvas: Point) -> Option<Outcome> {
		let found = find(view.scene, id)?;
		if WORDED.contains(&found.kind()) {
			self.select(view, vec![id.to_string()]);
			return Some(self.begin_typing(view, id));
		}
		if let Some(host) = host_of(found.item()) {
			self.select(view, vec![id.to_string()]);
			// a portal has no page of its own to hand the pointer to: going in is opening its canvas
			if host.kind == HostKind::Portal {
				return Some(Outcome { events: vec![Event::Open(host.url)], ..Outcome::redrawn() });
			}
			self.host = Some(id.to_string());
			return Some(Outcome::redrawn());
		}
		if !found.children().any(|child| child.in_document()) {
			return None;
		}
		if !self.selection.iter().any(|selected| selected == id) {
			self.select(view, vec![id.to_string()]);
		}
		self.scope = Some(id.to_string());
		// a frame or group holding only words (a button and its label) is typed in from a double
		// press anywhere on it, as a note is: one path into words, wherever they sit
		let lone_words = if found.item().children.len() == 1 { found.children().next().filter(|child| WORDED.contains(&child.kind())).map(|child| child.item().id.clone()) } else { None };
		if let Some(words) = lone_words {
			self.select(view, vec![words.clone()]);
			return Some(self.begin_typing(view, &words));
		}
		let Some(child) = pick(view, Some(id), canvas, false).filter(|child| child != id) else {
			return Some(Outcome::redrawn());
		};
		self.select(view, vec![child]);
		Some(Outcome::redrawn())
	}

	/// The marquee followed the pointer: it selects what it touches, on top of what Shift kept.
	pub(crate) fn marquee_to(&mut self, view: &View, start: Point, base: Vec<String>, canvas: Point) -> Outcome {
		let mut next = base.clone();
		for id in in_box(view, &rect_between(start, canvas), self.scope.as_deref()) {
			if !next.contains(&id) {
				next.push(id);
			}
		}
		self.selection = next;
		self.gesture = Gesture::Marquee { start, now: canvas, base };
		Outcome::redrawn()
	}

	/// The pointer moved with nothing held: the item a press would take is outlined.
	pub(crate) fn hover_at(&mut self, view: &View, screen: Point, modifiers: Modifiers) -> Outcome {
		let hover = match self.tool {
			Tool::Select | Tool::Link | Tool::Arrow if self.grab_at(view, screen, false).is_none() => {
				pick(view, self.scope.as_deref(), view.camera.to_canvas(screen), modifiers.meta || modifiers.ctrl)
			}
			_ => None,
		};
		let changed = hover != self.hover;
		self.hover = hover;
		Outcome { taken: true, redraw: changed, ..Outcome::default() }
	}
}

#[cfg(test)]
#[path = "select_tests.rs"]
mod tests;
