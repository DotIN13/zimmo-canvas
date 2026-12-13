//! The box round a selection and what can be taken hold of on it (spec C.8, the first table):
//! four round corner handles, the edges, the turn zones just outside the corners, the side dots of
//! one selected item, and an arrow's three handles. The first that fits is the answer, in the
//! table's order: corner, edge, turn, dot, end, middle.

use crate::geometry::{Point, distance};
use crate::items::{Found, find};
use crate::rules;
use crate::{Editor, Tool, View};
use engine_scene::arrows::{Route, Side};
use engine_scene::connectors::Spec;
use engine_scene::hosts::host_of;

/// One of the eight places a selection is resized from: the four corners, and the four edges.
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
	pub const CORNERS: [Handle; 4] = [Handle::NW, Handle::NE, Handle::SE, Handle::SW];
	pub const EDGES: [Handle; 4] = [Handle::N, Handle::E, Handle::S, Handle::W];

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
		let across = if self.west() {
			0.0
		} else if self.east() {
			1.0
		} else {
			0.5
		};
		let down = if self.north() {
			0.0
		} else if self.south() {
			1.0
		} else {
			0.5
		};
		(across, down)
	}

	/// The CSS cursor that says which way the handle pulls, on an upright box.
	pub fn cursor(self) -> &'static str {
		match self {
			Handle::N | Handle::S => "ns-resize",
			Handle::E | Handle::W => "ew-resize",
			Handle::NW | Handle::SE => "nwse-resize",
			Handle::NE | Handle::SW => "nesw-resize",
		}
	}
}

/// Which end of an arrow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Which {
	Start,
	End,
}

impl Which {
	pub fn key(self) -> &'static str {
		match self {
			Which::Start => "start",
			Which::End => "end",
		}
	}
}

/// What a press on the selection's own handles takes hold of.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Grab {
	/// A corner handle, or an edge of the selection: resizes.
	Resize(Handle),
	/// Just outside a corner: turns.
	Turn(Handle),
	/// A side dot of the item: draws an arrow out of that side.
	Dot(String, Side),
	/// An arrow's end handle: moves that end.
	End(String, Which),
	/// An arrow's middle handle: bends the line.
	Middle(String),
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
	pub fn point(&self, share: Point) -> Point {
		let [top_left, top_right, _, bottom_left] = self.corners;
		(
			top_left.0 + (top_right.0 - top_left.0) * share.0 + (bottom_left.0 - top_left.0) * share.1,
			top_left.1 + (top_right.1 - top_left.1) * share.0 + (bottom_left.1 - top_left.1) * share.1,
		)
	}

	pub fn handle_point(&self, handle: Handle) -> Point {
		self.point(handle.share())
	}

	/// The point `out` canvas units outside the middle of a side, straight away from the box.
	pub fn outside(&self, side: Side, out: f64) -> Point {
		let (edge, inner) = match side {
			Side::Top => ((0.5, 0.0), (0.5, 1.0)),
			Side::Right => ((1.0, 0.5), (0.0, 0.5)),
			Side::Bottom => ((0.5, 1.0), (0.5, 0.0)),
			Side::Left => ((0.0, 0.5), (1.0, 0.5)),
		};
		let (edge, inner) = (self.point(edge), self.point(inner));
		let length = distance(edge, inner);
		let away = if length > 1e-9 { ((edge.0 - inner.0) / length, (edge.1 - inner.1) / length) } else { (0.0, -1.0) };
		(edge.0 + away.0 * out, edge.1 + away.1 * out)
	}
}

pub(crate) const SIDES: [Side; 4] = [Side::Top, Side::Right, Side::Bottom, Side::Left];

/// How near a handle the pointer takes it: 8 px, but on a box under 32 px on a side a quarter of
/// that side, 3 px at least, so its edges can still be taken (C.8).
pub(crate) fn handle_reach(corners: &[Point; 4]) -> f64 {
	let shortest = distance(corners[0], corners[1]).min(distance(corners[1], corners[2]));
	if shortest < rules::SMALL_BOX_UNDER { (shortest * rules::SMALL_BOX_SHARE).clamp(rules::SMALL_BOX_LEAST, rules::REACH_HANDLE) } else { rules::REACH_HANDLE }
}

/// An arrow's three handles on the canvas: its two ends and its middle. An elbow with no turn to
/// slide has no middle handle (C.8).
pub(crate) fn arrow_handles(view: &View, id: &str) -> Option<(Point, Point, Option<Point>)> {
	let routed = view.scene.arrows.get(id)?;
	let (first, last) = (routed.first(), routed.last());
	let turnless = routed.route == Route::Elbow && routed.points.len() != 4;
	let middle = (!turnless).then(|| routed.middle()).map(|m| (m[0], m[1]));
	Some(((first[0], first[1]), (last[0], last[1]), middle))
}

/// Whether an item is an arrow.
pub(crate) fn is_arrow(found: &Found) -> bool {
	engine_scene::connectors::is_arrow(found.item())
}

/// Whether an item is a card, an app or a portal: resized by its corners only, never turned.
pub(crate) fn is_host(found: &Found) -> bool {
	host_of(found.item()).is_some()
}

impl Editor {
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

	/// Whether the selection shows its handles: under the select tool, and not while a text is typed in.
	pub(crate) fn shows_handles(&self) -> bool {
		self.tool == Tool::Select && self.typing.is_none()
	}

	/// The one selected item, when exactly one is selected and drawn.
	pub(crate) fn one_selected<'a>(&self, view: &'a View) -> Option<Found<'a>> {
		match self.selection.as_slice() {
			[one] => find(view.scene, one).filter(|found| found.visible()),
			_ => None,
		}
	}

	/// The side dots of an item, on the canvas: 14 px outside the middle of each side.
	pub(crate) fn dots_of(&self, view: &View, found: &Found) -> [(Side, Point); 4] {
		let selection_box = SelectionBox { corners: found.corners(), upright: found.world().is_translation() };
		SIDES.map(|side| (side, selection_box.outside(side, rules::LOOK_DOT_OUT * view.camera.pixel())))
	}

	/// The four link handles, one outside the middle of each side, always all four (C.8).
	pub(crate) fn dots_shown(&self, view: &View, found: &Found) -> Vec<(Side, Point)> {
		self.dots_of(view, found).to_vec()
	}

	/// The handle under a screen point, in the order of C.8's first table, or None.
	pub(crate) fn handle_at(&self, view: &View, screen: Point, touch: bool) -> Option<Grab> {
		if !self.shows_handles() {
			return None;
		}
		let finger = if touch { rules::REACH_FINGER } else { 1.0 };
		let near = |canvas: Point, reach: f64| distance(view.camera.to_screen(canvas), screen) <= reach * finger;
		let one = self.one_selected(view);
		// an arrow has its ends and its middle, and no box
		if let Some(arrow) = one.filter(is_arrow) {
			let (start, end, middle) = arrow_handles(view, arrow.id())?;
			if near(start, rules::REACH_HANDLE) {
				return Some(Grab::End(arrow.id().to_string(), Which::Start));
			}
			if near(end, rules::REACH_HANDLE) {
				return Some(Grab::End(arrow.id().to_string(), Which::End));
			}
			return middle.filter(|middle| near(*middle, rules::REACH_HANDLE)).map(|_| Grab::Middle(arrow.id().to_string()));
		}
		let selection_box = self.selection_box(view)?;
		let host = one.as_ref().is_some_and(is_host);
		let several_hold_a_host = self.selection.iter().filter_map(|id| find(view.scene, id)).any(|found| is_host(&found));
		let corners = selection_box.corners.map(|corner| view.camera.to_screen(corner));
		// on a small box the corners give way, so its edges can still be taken (C.8)
		let reach = handle_reach(&corners);
		for handle in Handle::CORNERS {
			if near(selection_box.handle_point(handle), reach) {
				return Some(Grab::Resize(handle));
			}
		}
		// the sides resize, a card's too (C.8, 0.19)
		{
			for (at, handle) in Handle::EDGES.into_iter().enumerate() {
				let (start, end) = (corners[at], corners[(at + 1) % 4]);
				let (along_x, along_y) = (end.0 - start.0, end.1 - start.1);
				let length_squared = along_x * along_x + along_y * along_y;
				if length_squared < 1.0 {
					continue;
				}
				let share = ((screen.0 - start.0) * along_x + (screen.1 - start.1) * along_y) / length_squared;
				if share > 0.0
					&& share < 1.0 && distance((start.0 + along_x * share, start.1 + along_y * share), screen) <= rules::REACH_SELECTION_EDGE * finger
				{
					return Some(Grab::Resize(handle));
				}
			}
		}
		// just outside a corner: 8 to 22 px from it, beyond the box
		if !host && !several_hold_a_host {
			for (at, handle) in Handle::CORNERS.into_iter().enumerate() {
				let corner = corners[at];
				let away = distance(corner, screen);
				if away < rules::REACH_TURN_FROM * finger || away > rules::REACH_TURN_TO * finger {
					continue;
				}
				// beyond the corner: further from the middle than the corner along both of the box's sides
				let (prev, next) = (corners[(at + 3) % 4], corners[(at + 1) % 4]);
				let beyond = |toward: Point| {
					let (ax, ay) = (corner.0 - toward.0, corner.1 - toward.1);
					((screen.0 - corner.0) * ax + (screen.1 - corner.1) * ay) / (ax * ax + ay * ay).sqrt().max(1e-9)
				};
				let (out_a, out_b) = (beyond(prev), beyond(next));
				let outside = out_a > 0.0 || out_b > 0.0;
				let near_corner = out_a > -rules::REACH_TURN_FROM * finger && out_b > -rules::REACH_TURN_FROM * finger;
				if outside && near_corner {
					return Some(Grab::Turn(handle));
				}
			}
		}
		// the side dots of one selected item
		if let Some(found) = one {
			for (side, point) in self.dots_shown(view, &found) {
				if near(point, rules::REACH_HANDLE) {
					return Some(Grab::Dot(found.id().to_string(), side));
				}
			}
		}
		None
	}

	/// The side dot under a screen point among the dots of the item under the arrow tool.
	pub(crate) fn tool_dot_at(&self, view: &View, screen: Point) -> Option<Grab> {
		let found = self.tool_item.as_deref().and_then(|id| find(view.scene, id)).filter(|found| found.visible() && !is_arrow(found))?;
		self.dots_shown(view, &found)
			.into_iter()
			.find(|(_, point)| distance(view.camera.to_screen(*point), screen) <= rules::REACH_HANDLE)
			.map(|(side, _)| Grab::Dot(found.id().to_string(), side))
	}

	/// Whether the item under the arrow tool keeps its dots: the pointer is within reach of one.
	pub(crate) fn keeps_tool_dots(&self, view: &View, screen: Point) -> bool {
		let Some(found) = self.tool_item.as_deref().and_then(|id| find(view.scene, id)) else { return false };
		let reach = (rules::LOOK_DOT_OUT + rules::REACH_HANDLE) * view.camera.pixel();
		let bounds = found.bounds();
		let canvas = view.camera.to_canvas(screen);
		canvas.0 >= bounds.x - reach && canvas.1 >= bounds.y - reach && canvas.0 <= bounds.right() + reach && canvas.1 <= bounds.bottom() + reach
	}
}

/// An arrow's metadata, read from the scene.
pub(crate) fn spec_of(view: &View, id: &str) -> Option<Spec> {
	find(view.scene, id).and_then(|found| Spec::read(found.item()))
}
