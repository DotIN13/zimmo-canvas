//! What is under a point: the item a press means, the items a marquee takes, the frame a dropped
//! item goes into and the place it takes there.
//!
//! The scene answers the bare question (the topmost drawn item at a point). This file adds what
//! the editor means by it: a press takes the top-level item, or the child of the frame or group
//! the person has gone into; a part of a copy of a component stands for the copy; a marquee takes
//! what it touches among the items a press could take.

use crate::View;
use crate::geometry::{Point, inverse};
use crate::items::{Found, find, is_region};
use crate::rules;
use engine_scene::Rect;
use engine_scene::hosts::{Host, host_of};

/// How far from a thin item a press still takes it, in screen pixels.
const PRESS_SLOP: f64 = 3.0;

/// The ids from the top-level item down to the deepest item of the document under a point, for
/// each item hit there, topmost first. An arrow is hit within 6 px of its line (C.8).
fn paths_at(view: &View, point: Point) -> Vec<Vec<String>> {
	let pixel = view.camera.pixel();
	let mut paths = Vec::new();
	for (r, index) in view.scene.pick_all_reaching(point.0, point.1, PRESS_SLOP * pixel, rules::REACH_LINE * pixel) {
		let root = &view.scene.roots[r as usize];
		let mut chain = Vec::new();
		let mut above = Some(index);
		while let Some(at) = above {
			let item = &root.tree.items[at as usize];
			chain.push(item);
			above = item.parent;
		}
		// from the top down, as far as the document's own items go: a part of a copy stands for the copy
		let path: Vec<String> = chain.iter().rev().take_while(|item| item.handle.is_some()).map(|item| item.id.clone()).collect();
		if !path.is_empty() {
			paths.push(path);
		}
	}
	paths
}

/// The ids from the top-level item down to the deepest item under a point: the topmost hit.
pub(crate) fn path_at(view: &View, point: Point) -> Option<Vec<String>> {
	paths_at(view, point).into_iter().next()
}

fn region(view: &View, id: &str) -> bool {
	find(view.scene, id).is_some_and(|found| is_region(&found))
}

/// The item a press at a point means. Solid things are taken whole: the child of `scope` (the
/// frame or group the person has gone into) on the way to what was hit, and the top-level item
/// when the press is outside the scope. A region is seen through: what is on it is taken
/// directly, and its own ground is no item at all (C.8). With `deep` it is the deepest item there.
pub(crate) fn pick(view: &View, scope: Option<&str>, point: Point, deep: bool) -> Option<String> {
	for mut path in paths_at(view, point) {
		if deep {
			if path.last().is_some_and(|id| region(view, id)) {
				continue;
			}
			return path.pop();
		}
		let inside = scope.and_then(|scope| path.iter().position(|id| id == scope));
		let mut at = inside.map_or(0, |at| (at + 1).min(path.len() - 1));
		while at + 1 < path.len() && region(view, &path[at]) {
			at += 1;
		}
		// the region's own ground, or the ground of the frame gone into: look through it
		if region(view, &path[at]) || scope == Some(path[at].as_str()) {
			continue;
		}
		return Some(path.swap_remove(at));
	}
	None
}

/// Whether an item is inside a solid thing that has not been gone into: it is taken with that
/// thing, never on its own.
pub(crate) fn hidden_in_solid(view: &View, found: &Found, scope: Option<&str>) -> bool {
	let mut above = found.parent();
	while let Some(parent) = above {
		let open = scope.is_some_and(|scope| scope == parent.id() || find(view.scene, scope).is_some_and(|s| s.is_under(parent.index)));
		if !is_region(&parent) && !open {
			return true;
		}
		above = parent.parent();
	}
	false
}

/// The card, app or portal under a point, with its item's id.
pub(crate) fn host_at(view: &View, point: Point) -> Option<(String, Host)> {
	let hit = view.scene.pick(point.0, point.1, 0.0)?;
	let item = view.scene.root(hit.root)?.tree.items.get(hit.item as usize)?;
	host_of(item).map(|host| (hit.id, host))
}

/// The items a marquee takes among the children of `scope` (the top level for None): whatever the
/// box touches, an arrow when the box crosses its line, and a region, or a frame with things in
/// it, only when it lies wholly inside. What is on a region is taken directly (C.8).
pub(crate) fn in_box(view: &View, area: &Rect, scope: Option<&str>) -> Vec<String> {
	let mut taken = Vec::new();
	let mut look = |found: Found| {
		let mut stack = vec![found];
		while let Some(found) = stack.pop() {
			if !found.visible() || !found.in_document() {
				continue;
			}
			let region = is_region(&found);
			let takes = if let Some(routed) = view.scene.arrows.get(found.id()) {
				crosses(&routed.samples(), area)
			} else if region || (found.kind() == "frame" && !found.item().children.is_empty()) {
				found.bounds().inside(area)
			} else {
				found.bounds().meets(area)
			};
			if takes {
				taken.push(found.id().to_string());
			} else if region {
				// a region not wholly inside: what is on it is taken on its own
				let mut children: Vec<Found> = found.children().collect();
				children.reverse();
				stack.extend(children);
			}
		}
	};
	match scope.and_then(|id| find(view.scene, id)) {
		Some(scope) => scope.children().for_each(&mut look),
		None => view.scene.roots.iter().filter(|root| !root.tree.items.is_empty()).map(|root| Found { scene: view.scene, root, index: 0 }).for_each(&mut look),
	}
	taken
}

/// Whether a line crosses a box or lies in it.
fn crosses(line: &[[f64; 2]], area: &Rect) -> bool {
	if line.iter().any(|p| area.contains(p[0], p[1])) {
		return true;
	}
	let corners = [[area.x, area.y], [area.right(), area.y], [area.right(), area.bottom()], [area.x, area.bottom()]];
	let side = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])).signum();
	line.windows(2).any(|seg| {
		(0..4).any(|k| {
			let (c, d) = (corners[k], corners[(k + 1) % 4]);
			side(seg[0], seg[1], c) != side(seg[0], seg[1], d) && side(c, d, seg[0]) != side(c, d, seg[1])
		})
	})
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
