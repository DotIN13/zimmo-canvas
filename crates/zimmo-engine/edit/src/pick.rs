//! What is under a point: the item a press means, the items a marquee takes, the frame a dropped
//! item goes into and the place it takes there.
//!
//! The scene answers the bare question (the topmost drawn item at a point). This file adds what
//! the editor means by it: a press takes the top-level item, or the child of the frame or group
//! the person has gone into; a part of a copy of a component stands for the copy; a marquee takes
//! what it touches among the items a press could take.

use crate::View;
use crate::geometry::{Point, inverse};
use crate::items::{Found, find};
use engine_scene::Rect;
use engine_scene::hosts::{Host, host_of};

/// How far from a thin item a press still takes it, in screen pixels.
const PRESS_SLOP: f64 = 3.0;

/// The ids from the top-level item down to the deepest item of the document under a point.
pub(crate) fn path_at(view: &View, point: Point) -> Option<Vec<String>> {
	let hit = view.scene.pick(point.0, point.1, PRESS_SLOP * view.camera.pixel())?;
	let root = view.scene.root(hit.root)?;
	let mut chain = Vec::new();
	let mut above = Some(hit.item);
	while let Some(index) = above {
		let item = &root.tree.items[index as usize];
		chain.push(item);
		above = item.parent;
	}
	// from the top down, as far as the document's own items go: a part of a copy stands for the copy
	let path: Vec<String> = chain.iter().rev().take_while(|item| item.handle.is_some()).map(|item| item.id.clone()).collect();
	(!path.is_empty()).then_some(path)
}

/// The item a press at a point means. With `deep` it is the deepest one there; otherwise the child
/// of `scope` (the frame or group the person has gone into) on the way to what was hit, and the
/// top-level item when the press is outside the scope.
pub(crate) fn pick(view: &View, scope: Option<&str>, point: Point, deep: bool) -> Option<String> {
	let mut path = path_at(view, point)?;
	if deep {
		return path.pop();
	}
	let inside = scope.and_then(|scope| path.iter().position(|id| id == scope));
	let at = inside.map_or(0, |at| (at + 1).min(path.len() - 1));
	Some(path.swap_remove(at))
}

/// The card, app or portal under a point, with its item's id.
pub(crate) fn host_at(view: &View, point: Point) -> Option<(String, Host)> {
	let hit = view.scene.pick(point.0, point.1, 0.0)?;
	let item = view.scene.root(hit.root)?.tree.items.get(hit.item as usize)?;
	host_of(item).map(|host| (hit.id, host))
}

/// The items a marquee takes among the children of `scope` (the top level for None): whatever the
/// box touches, except that a frame with things in it has to lie wholly inside, so a marquee
/// drawn on a frame selects what is in reach and not the frame under it.
pub(crate) fn in_box(view: &View, area: &Rect, scope: Option<&str>) -> Vec<String> {
	let takes = |found: &Found| {
		if !found.visible() || !found.in_document() {
			return false;
		}
		let holds = found.kind() == "frame" && !found.item().children.is_empty();
		if holds { found.bounds().inside(area) } else { found.bounds().meets(area) }
	};
	match scope.and_then(|id| find(view.scene, id)) {
		Some(scope) => scope.children().filter(takes).map(|found| found.id().to_string()).collect(),
		None => view
			.scene
			.roots
			.iter()
			.filter(|root| !root.tree.items.is_empty())
			.map(|root| Found { scene: view.scene, root, index: 0 })
			.filter(takes)
			.map(|found| found.id().to_string())
			.collect(),
	}
}

/// The deepest frame under a point that could take a dropped item: a frame of the document, shown,
/// and neither one of `not` nor inside one of them.
pub(crate) fn frame_at(view: &View, point: Point, not: &[String]) -> Option<String> {
	for root in view.scene.roots.iter().rev() {
		if !root.extent.contains(point.0, point.1) {
			continue;
		}
		let barred: Vec<u32> = root.tree.items.iter().enumerate().filter(|(_, item)| not.contains(&item.id)).map(|(index, _)| index as u32).collect();
		for index in (0..root.tree.items.len() as u32).rev() {
			let found = Found { scene: view.scene, root, index };
			if !found.visible() || found.kind() != "frame" || !found.bounds().contains(point.0, point.1) {
				continue;
			}
			// a copy of a component is drawn as its frame, but it is one item, and nothing goes into it
			if !view.document.get(found.id()).is_some_and(|node| node.kind() == "frame") || !found.in_document() {
				continue;
			}
			let (local_x, local_y) = inverse(&found.world()).apply(point.0, point.1);
			let rect = found.rect();
			if !(Rect { x: 0.0, y: 0.0, w: rect.w, h: rect.h }).contains(local_x, local_y) {
				continue;
			}
			if barred.iter().any(|&moving| moving == index || found.is_under(moving)) {
				continue;
			}
			return Some(found.id().to_string());
		}
	}
	None
}

/// A place among a laid out frame's children, and the line to draw there.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Slot {
	/// The place counted among the children that are not being moved.
	pub index: usize,
	/// The line's two ends on the canvas.
	pub line: [Point; 2],
}

/// Where among the children of a frame that lays them out a point falls. None for a frame whose
/// children sit where they say. `not` are the items being moved: they are not counted.
pub(crate) fn slot_in(frame: &Found, point: Point, not: &[String]) -> Option<Slot> {
	if !frame.lays_out() {
		return None;
	}
	let row = frame.item().get("layout").and_then(serde_json::Value::as_str) != Some("vertical");
	let world = frame.world();
	let (local_x, local_y) = inverse(&world).apply(point.0, point.1);
	let along = if row { local_x } else { local_y };
	let staying: Vec<Found> = frame.children().filter(|child| !not.iter().any(|id| id == child.id())).collect();
	let mut index = staying.len();
	let (mut edge, mut after_last) = (None, None);
	for (at, child) in staying.iter().enumerate().filter(|(_, child)| child.visible() && child.in_flow()) {
		let (place, rect) = (child.place_in_parent(), child.rect());
		let (start, size) = if row { (place.0, rect.w) } else { (place.1, rect.h) };
		if along < start + size / 2.0 {
			index = at;
			edge = Some(start - 2.0);
			break;
		}
		after_last = Some(start + size + 2.0);
	}
	let edge = edge.or(after_last).unwrap_or(4.0);
	let rect = frame.rect();
	let (first, second) = if row { ((edge, 4.0), (edge, rect.h - 4.0)) } else { ((4.0, edge), (rect.w - 4.0, edge)) };
	Some(Slot { index, line: [world.apply(first.0, first.1), world.apply(second.0, second.1)] })
}

#[cfg(test)]
#[path = "pick_tests.rs"]
mod tests;
