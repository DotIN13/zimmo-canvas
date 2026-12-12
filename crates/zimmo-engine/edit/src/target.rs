//! What is under the pointer and what a press there would do: one answer (spec 5.4, C.8). The
//! hover outline, the cursor and the press all read it, so what lights up is what a press takes.
//!
//! The selection's own handles come first (C.8's first table), then what is drawn under the
//! pointer (its second table): a card's tab, its edge or its inside; a frame's name; a region's
//! edge; a link chip; the solid item or arrow a press takes; and last the ground, the canvas's or
//! a region's.

use crate::geometry::{Point, distance};
use crate::handles::{Grab, is_host};
use crate::items::{Found, find, is_region};
use crate::pick::pick;
use crate::rules::{self, HANDLE_ROWS, POINTER_ROWS, Row};
use crate::{Editor, Modifiers, Tool, View};
use engine_scene::Rect;
use engine_scene::hosts::host_of;
use engine_scene::layout::{DEFAULT_FONT, TextStyle};

/// The one answer.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Target {
	/// One of the selection's handles (the first table).
	Handle(Grab),
	/// A card's or an app's tab: its name above its top left corner.
	Tab(String),
	/// Inside a card or an app: the card's own, and a press selects it.
	Host(String),
	/// Just outside a card's or an app's box: picks it up.
	CardEdge(String),
	/// A frame's name, drawn above its corner: picks the frame up.
	Name(String),
	/// A region's edge: picks the region up, with what is on it.
	RegionEdge(String),
	/// A link chip: one of an item's links, or a `link` item.
	Chip(String),
	/// An arrow's line.
	Arrow(String),
	/// A solid item, taken whole.
	Item(String),
	/// Empty canvas, or the ground of a region or of the frame gone into (named).
	Ground(Option<String>),
	/// The hand: the hand tool or the space bar.
	Hand,
	/// A drawing tool over the canvas.
	Place(Tool),
}

impl Target {
	/// The item the answer is about, if any.
	pub fn id(&self) -> Option<&str> {
		match self {
			Target::Handle(Grab::Dot(id, _) | Grab::End(id, _) | Grab::Middle(id)) => Some(id),
			Target::Tab(id) | Target::Host(id) | Target::CardEdge(id) | Target::Name(id) | Target::RegionEdge(id) | Target::Chip(id) | Target::Arrow(id) | Target::Item(id) => Some(id),
			Target::Ground(region) => region.as_deref(),
			_ => None,
		}
	}

	/// The row of C.8's tables that says what it does.
	#[cfg_attr(not(test), allow(dead_code))]
	pub fn row(&self) -> Option<&'static Row> {
		let named = |name: &str| HANDLE_ROWS.iter().chain(POINTER_ROWS.iter()).find(|row| row.row == name);
		match self {
			Target::Handle(Grab::Resize(handle)) => named(if is_corner(*handle) { "corner" } else { "side" }),
			Target::Handle(Grab::Turn(_)) => named("turn"),
			Target::Handle(Grab::Dot(..)) => named("dot"),
			Target::Handle(Grab::End(..)) => named("end"),
			Target::Handle(Grab::Middle(_)) => named("middle"),
			Target::Tab(_) | Target::CardEdge(_) => named("card"),
			Target::Host(_) => named("inside"),
			Target::Name(_) | Target::RegionEdge(_) => named("region"),
			Target::Chip(_) => named("chip"),
			Target::Arrow(_) => named("arrow"),
			Target::Item(_) => named("solid"),
			Target::Ground(_) => named("ground"),
			Target::Hand | Target::Place(_) => None,
		}
	}

	/// Whether it lights the item it is about: the second table's "lights up" column.
	pub fn lights(&self) -> bool {
		matches!(self, Target::Tab(_) | Target::Host(_) | Target::CardEdge(_) | Target::Name(_) | Target::RegionEdge(_) | Target::Chip(_) | Target::Arrow(_) | Target::Item(_))
	}

	/// The CSS cursor that says what a press here will do.
	pub fn cursor(&self) -> &'static str {
		match self {
			Target::Handle(Grab::Resize(handle)) => handle.cursor(),
			Target::Handle(Grab::Turn(_)) => "turn",
			Target::Handle(Grab::Dot(..) | Grab::End(..)) => "crosshair",
			Target::Handle(Grab::Middle(_)) => "move",
			Target::Host(_) => "auto",
			Target::Ground(_) => "default",
			Target::Hand => "grab",
			Target::Place(Tool::Text) => "text",
			Target::Place(_) => "crosshair",
			_ => "move",
		}
	}
}

fn is_corner(handle: crate::handles::Handle) -> bool {
	crate::handles::Handle::CORNERS.contains(&handle)
}

/// The words a name or a tab is set in: 14 px, as C.8 says.
fn label_style() -> TextStyle {
	TextStyle { family: DEFAULT_FONT.into(), size: rules::LOOK_NAME_FONT, weight: 500.0, italic: false, letter_spacing: 0.0, line_height: None }
}

/// A frame's name, as drawn above it: the text, and the box it takes on the screen.
pub(crate) fn name_box(view: &View, found: &Found) -> Option<(String, Rect)> {
	let name = engine_scene::frame_name(found.item())?.to_owned();
	let corner = view.camera.to_screen(found.corners()[0]);
	let width = view.measure.measure(&name, &label_style(), None, found.item()).0 + 2.0;
	let h = rules::LOOK_NAME_HEIGHT;
	Some((name, Rect { x: corner.0, y: corner.1 - rules::LOOK_NAME_GAP - h, w: width, h }))
}

/// A card's or an app's tab: its name, and the box it takes on the screen, 24 px tall and 4 px
/// above its top left corner.
pub(crate) fn tab_box(view: &View, found: &Found) -> Option<(String, Rect)> {
	let host = host_of(found.item())?;
	let name = found.item().get("name").and_then(serde_json::Value::as_str).map(str::trim).filter(|name| !name.is_empty()).map(str::to_owned).unwrap_or(host.title);
	let corner = view.camera.to_screen(found.corners()[0]);
	let style = TextStyle { size: rules::LOOK_TAB_FONT, ..label_style() };
	let width = view.measure.measure(&name, &style, None, found.item()).0 + rules::LOOK_TAB_PAD * 2.0;
	let h = rules::LOOK_TAB_HEIGHT;
	Some((name, Rect { x: corner.0, y: corner.1 - rules::LOOK_TAB_GAP - h, w: width, h }))
}

/// Where a screen point is in an item's own space, in screen pixels from its corner.
fn local_screen(view: &View, found: &Found, screen: Point) -> (f64, f64, f64, f64) {
	let canvas = view.camera.to_canvas(screen);
	let (x, y) = crate::geometry::inverse(&found.world()).apply(canvas.0, canvas.1);
	let rect = found.rect();
	let zoom = view.camera.zoom;
	(x * zoom, y * zoom, rect.w * zoom, rect.h * zoom)
}

impl Editor {
	/// The one answer for a screen point.
	pub(crate) fn target_at(&self, view: &View, screen: Point, modifiers: Modifiers, touch: bool) -> Target {
		if self.space_held || self.tool == Tool::Hand {
			return Target::Hand;
		}
		if self.tool == Tool::Select
			&& let Some(grab) = self.handle_at(view, screen, touch)
		{
			return Target::Handle(grab);
		}
		if self.tool == Tool::Arrow
			&& let Some(grab) = self.tool_dot_at(view, screen)
		{
			return Target::Handle(grab);
		}
		let under = self.under_at(view, screen, modifiers, touch);
		match self.tool {
			Tool::Select => under,
			// cards and apps stay live under every tool
			_ if matches!(under, Target::Host(_)) => under,
			tool => Target::Place(tool),
		}
	}

	/// What is drawn under a screen point, as the select tool would take it.
	pub(crate) fn under_at(&self, view: &View, screen: Point, modifiers: Modifiers, touch: bool) -> Target {
		let finger = if touch { rules::REACH_FINGER } else { 1.0 };
		let canvas = view.camera.to_canvas(screen);
		// cards and apps are over the drawing: their tab, their edge, their inside
		// a portal has no page of its own: it is a solid item, gone into by opening its canvas
		let live = |found: &Found| host_of(found.item()).is_some_and(|host| host.kind != engine_scene::hosts::HostKind::Portal);
		let hosts: Vec<Found> = view.scene.hosts().map(|(r, i)| Found { scene: view.scene, root: &view.scene.roots[r as usize], index: i }).filter(|found| found.visible() && found.in_document() && live(found)).collect();
		for found in hosts.iter().rev() {
			if tab_box(view, found).is_some_and(|(_, rect)| rect.contains(screen.0, screen.1)) {
				return Target::Tab(found.id().to_string());
			}
			let (x, y, w, h) = local_screen(view, found, screen);
			if x >= 0.0 && y >= 0.0 && x <= w && y <= h {
				return Target::Host(found.id().to_string());
			}
			let edge = rules::REACH_CARD_EDGE * finger;
			if x >= -edge && y >= -edge && x <= w + edge && y <= h + edge {
				return Target::CardEdge(found.id().to_string());
			}
		}
		let deep = modifiers.meta || modifiers.ctrl;
		let picked = pick(view, self.scope.as_deref(), canvas, deep);
		// a frame's name, and a region's edge, unless something drawn above takes the point
		let named_or_edged = self.region_at(view, screen, finger);
		if let Some(target) = named_or_edged {
			let region = target.id().unwrap_or_default();
			let item_above = picked.as_deref().is_some_and(|id| id != region && painted_above(view, id, region));
			if !item_above {
				return target;
			}
		}
		if let Some(chip) = view.scene.links.chips.iter().rev().find(|chip| chip.rect.contains(canvas.0, canvas.1)) {
			if view.document.get(&chip.item).is_some() {
				return Target::Chip(chip.item.clone());
			}
		}
		match picked {
			Some(id) => match find(view.scene, &id) {
				Some(found) if crate::handles::is_arrow(&found) => Target::Arrow(id),
				Some(found) if found.kind() == "link" => Target::Chip(id),
				Some(found) if is_host(&found) && live(&found) => Target::Host(id),
				_ => Target::Item(id),
			},
			None => Target::Ground(self.ground_of(view, canvas)),
		}
	}

	/// A frame's name or a region's edge under a screen point, topmost first.
	fn region_at(&self, view: &View, screen: Point, finger: f64) -> Option<Target> {
		for root in view.scene.roots.iter().rev() {
			for index in (0..root.tree.items.len() as u32).rev() {
				let found = Found { scene: view.scene, root, index };
				if !found.visible() || !found.in_document() || found.kind() != "frame" {
					continue;
				}
				if name_box(view, &found).is_some_and(|(_, rect)| rect.contains(screen.0, screen.1)) {
					return Some(Target::Name(found.id().to_string()));
				}
				if !is_region(&found) || crate::pick::hidden_in_solid(view, &found, self.scope.as_deref()) {
					continue;
				}
				let (x, y, w, h) = local_screen(view, &found, screen);
				let edge = rules::REACH_REGION_EDGE * finger;
				let outer = x >= -edge && y >= -edge && x <= w + edge && y <= h + edge;
				let inner = x > edge && y > edge && x < w - edge && y < h - edge;
				if outer && !inner {
					return Some(Target::RegionEdge(found.id().to_string()));
				}
			}
		}
		None
	}

	/// Whose ground a canvas point is on: the topmost region there, or the frame gone into.
	pub(crate) fn ground_of(&self, view: &View, canvas: Point) -> Option<String> {
		for root in view.scene.roots.iter().rev() {
			if !root.extent.contains(canvas.0, canvas.1) {
				continue;
			}
			for index in (0..root.tree.items.len() as u32).rev() {
				let found = Found { scene: view.scene, root, index };
				// a group has no ground of its own: the gap between its children is the canvas's
				let scoped = self.scope.as_deref() == Some(found.id()) && found.kind() != "group";
				if !found.visible() || !found.in_document() || !(is_region(&found) || scoped) {
					continue;
				}
				let (x, y) = crate::geometry::inverse(&found.world()).apply(canvas.0, canvas.1);
				let rect = found.rect();
				if x >= 0.0 && y >= 0.0 && x <= rect.w && y <= rect.h {
					return Some(found.id().to_string());
				}
			}
		}
		None
	}
}

/// Whether item `a` is painted above item `b`: later in the order, or inside it.
pub(crate) fn painted_above(view: &View, a: &str, b: &str) -> bool {
	match (view.scene.find(a), view.scene.find(b)) {
		(Some(a), Some(b)) => a > b,
		_ => false,
	}
}

#[allow(dead_code)]
pub(crate) fn near(a: Point, b: Point, reach: f64) -> bool {
	distance(a, b) <= reach
}

#[cfg(test)]
#[path = "target_tests.rs"]
mod tests;
