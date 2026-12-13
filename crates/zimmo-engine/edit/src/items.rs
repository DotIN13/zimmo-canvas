//! Finding an item: where it is in the laid out scene, and where it sits in the document.
//!
//! The scene says where an item is drawn (its box, its turn, the items it is inside); the document
//! says what it is and what it is a child of. A gesture reads both and writes neither: what it
//! wants changed goes out as edits by id.

use crate::Edit;
use crate::geometry::{Point, inverse};
use engine_doc::Document;
use engine_scene::geometry::Mat;
use engine_scene::tree::Item;
use engine_scene::{Rect, Root, Scene};
use serde_json::Value;
use std::collections::HashMap;

/// The item types whose words are typed into: a text, and the three kinds of note.
pub(crate) const WORDED: [&str; 4] = ["text", "note", "prompt", "context"];

/// Whether a fill paints anything: a colour that is not see-through, or a list or object of fills
/// with one enabled.
fn paints(fill: &Value) -> bool {
	match fill {
		Value::Null => false,
		Value::String(colour) => {
			let colour = colour.trim();
			!(colour.is_empty()
				|| colour.eq_ignore_ascii_case("transparent")
				|| colour.eq_ignore_ascii_case("none")
				|| (colour.starts_with('#') && colour.len() == 9 && colour.ends_with("00")))
		}
		Value::Array(list) => list.iter().any(paints),
		Value::Object(one) => one.get("enabled").and_then(Value::as_bool) != Some(false),
		_ => true,
	}
}

/// Whether a frame is a region (spec 3.2, C.8): no fill and layout none, an outline round things.
/// What is on it is pressed directly, and its ground is the canvas's own.
pub(crate) fn is_region(found: &Found) -> bool {
	let item = found.item();
	// a component, and a copy of one (whose parts are not the document's own), are solid
	let component = item.get("reusable").and_then(Value::as_bool) == Some(true) || found.children().any(|child| !child.in_document());
	item.kind() == "frame" && item.get("layout").and_then(Value::as_str) == Some("none") && !item.get("fill").is_some_and(paints) && !component
}

/// One item as the scene laid it out.
#[derive(Clone, Copy)]
pub(crate) struct Found<'a> {
	pub scene: &'a Scene,
	pub root: &'a Root,
	/// Its place in its root's tree.
	pub index: u32,
}

/// The item of that id, if the scene drew it.
pub(crate) fn find<'a>(scene: &'a Scene, id: &str) -> Option<Found<'a>> {
	let (root, index) = scene.find(id)?;
	Some(Found { scene, root: &scene.roots[root], index })
}

impl<'a> Found<'a> {
	pub fn item(&self) -> &'a Item {
		&self.root.tree.items[self.index as usize]
	}

	pub fn id(&self) -> &'a str {
		&self.item().id
	}

	pub fn kind(&self) -> &'a str {
		self.item().kind()
	}

	/// Its own box before its turn: where layout put it, and its size.
	pub fn rect(&self) -> Rect {
		self.root.placed[self.index as usize].rect
	}

	/// The upright box round it on the canvas, turned as it is.
	pub fn bounds(&self) -> Rect {
		self.root.bounds[self.index as usize]
	}

	/// Its own space to the canvas: (0, 0) is its corner.
	pub fn world(&self) -> Mat {
		self.root.world[self.index as usize]
	}

	pub fn visible(&self) -> bool {
		self.root.placed[self.index as usize].visible
	}

	/// Top-left, top-right, bottom-right, bottom-left, on the canvas.
	pub fn corners(&self) -> [Point; 4] {
		let (rect, world) = (self.rect(), self.world());
		[(0.0, 0.0), (rect.w, 0.0), (rect.w, rect.h), (0.0, rect.h)].map(|(x, y)| world.apply(x, y))
	}

	pub fn centre(&self) -> Point {
		let rect = self.rect();
		self.world().apply(rect.w / 2.0, rect.h / 2.0)
	}

	pub fn parent(&self) -> Option<Found<'a>> {
		self.item().parent.map(|index| Found { index, ..*self })
	}

	pub fn children(&self) -> impl Iterator<Item = Found<'a>> + 'a {
		let (scene, root) = (self.scene, self.root);
		self.item().children.iter().map(move |&index| Found { scene, root, index })
	}

	/// One of its fields as a number, variables resolved; 0 when it has none.
	pub fn number(&self, key: &str) -> f64 {
		self.scene.vars.num(self.item().get(key), &self.root.placed[self.index as usize].theme, 0.0)
	}

	/// Its own turn, in pen's degrees.
	pub fn turn(&self) -> f64 {
		self.number("rotation")
	}

	/// Whether it is an item of the document, and not a part of a copy of a component: only those
	/// can be named by an edit.
	pub fn in_document(&self) -> bool {
		self.item().handle.is_some()
	}

	/// Whether it places its children itself, in a row or a column.
	pub fn lays_out(&self) -> bool {
		match self.item().get("layout").and_then(Value::as_str) {
			Some("none") => false,
			Some("vertical" | "horizontal") => true,
			_ => self.kind() == "frame",
		}
	}

	/// Whether its parent places it: its own x and y then mean nothing.
	pub fn in_flow(&self) -> bool {
		self.parent().is_some_and(|parent| parent.lays_out()) && self.item().get("layoutPosition").and_then(Value::as_str) != Some("absolute")
	}

	/// Whether it is somewhere inside the item at `ancestor` of the same tree.
	pub fn is_under(&self, ancestor: u32) -> bool {
		let mut above = self.item().parent;
		while let Some(index) = above {
			if index == ancestor {
				return true;
			}
			above = self.root.tree.items[index as usize].parent;
		}
		false
	}

	/// Where it is among its parent's children, as layout placed it: its corner from its parent's.
	pub fn place_in_parent(&self) -> Point {
		let (own, parent) = (self.rect(), self.parent().map(|parent| parent.rect()).unwrap_or_default());
		(own.x - parent.x, own.y - parent.y)
	}

	/// The map from where layout places its children to the canvas.
	fn children_space(&self) -> Mat {
		let rect = self.rect();
		self.world().then(&Mat::translate(-rect.x, -rect.y))
	}

	/// The point its children's x and y are counted from. A frame's is its corner; a group's box
	/// is drawn round its children wherever they are, so its is read back from one of them.
	pub fn child_origin(&self) -> Point {
		let rect = self.rect();
		if self.kind() != "group" {
			return (rect.x, rect.y);
		}
		self.children().find(|child| child.visible()).map_or((rect.x, rect.y), |child| (child.rect().x - child.number("x"), child.rect().y - child.number("y")))
	}
}

/// The x and y an item needs for its corner to be at a point of the canvas, as a child of
/// `parent` (None: at the top level).
pub(crate) fn place_under(parent: Option<&Found>, corner: Point) -> Point {
	let Some(parent) = parent else { return corner };
	let (x, y) = inverse(&parent.children_space()).apply(corner.0, corner.1);
	let origin = parent.child_origin();
	(x - origin.0, y - origin.1)
}

/// A step on the canvas as a step of an item's own x and y: turned back through whatever the item
/// is inside.
pub(crate) fn step_in_parent(found: &Found, step: Point) -> Point {
	match found.parent() {
		Some(parent) => crate::geometry::step_through(&inverse(&parent.world()), step),
		None => step,
	}
}

// ---- the document

/// The id of the item an item is a child of; None at the top level, and for no such item.
pub(crate) fn parent_id(document: &Document, id: &str) -> Option<String> {
	let parent = document.get(id)?.parent?;
	document.node(parent).map(|node| node.id.clone())
}

/// An item's place among its parent's children.
pub(crate) fn index_of(document: &Document, id: &str) -> Option<usize> {
	let handle = document.handle(id)?;
	let parent = document.node(handle)?.parent;
	document.child_list(parent).iter().position(|&child| child == handle)
}

/// The ids of an item's children (None: the top level), in order.
pub(crate) fn child_ids(document: &Document, parent: Option<&str>) -> Vec<String> {
	let parent = match parent {
		Some(id) => match document.handle(id) {
			Some(handle) => Some(handle),
			None => return Vec::new(),
		},
		None => None,
	};
	document.child_list(parent).iter().filter_map(|&child| document.node(child)).map(|node| node.id.clone()).collect()
}

/// Whether an item is somewhere inside another.
pub(crate) fn is_inside(document: &Document, id: &str, ancestor: &str) -> bool {
	let Some(ancestor) = document.handle(ancestor) else { return false };
	let mut above = document.get(id).and_then(|node| node.parent);
	while let Some(handle) = above {
		if handle == ancestor {
			return true;
		}
		above = document.node(handle).and_then(|node| node.parent);
	}
	false
}

/// The ids that are in the document, without any that lies inside another of them, in drawing
/// order: what a move, a copy or a removal acts on.
pub(crate) fn tops(document: &Document, ids: &[String]) -> Vec<String> {
	let mut kept: Vec<&String> =
		ids.iter().filter(|id| document.get(id).is_some() && !ids.iter().any(|other| other != *id && is_inside(document, id, other))).collect();
	if kept.len() > 1 {
		let order: HashMap<&str, usize> =
			document.walk().into_iter().enumerate().filter_map(|(at, handle)| document.node(handle).map(|node| (node.id.as_str(), at))).collect();
		kept.sort_by_key(|id| order.get(id.as_str()).copied().unwrap_or(usize::MAX));
		kept.dedup();
	}
	kept.into_iter().cloned().collect()
}

/// The edits that put items, in the order given, among `parent`'s children, the first of them at
/// `index` counted among the children that stay where they are. Each edit is written against the
/// list as the ones before it leave it, which is how they are applied.
pub(crate) fn places(document: &Document, ids: &[String], parent: Option<&str>, index: usize) -> Vec<Edit> {
	let mut list = child_ids(document, parent);
	// the child that stays and that the first item lands just before
	let before = list.iter().filter(|child| !ids.contains(child)).nth(index).cloned();
	let mut edits = Vec::new();
	let mut previous: Option<&String> = None;
	for id in ids {
		list.retain(|child| child != id);
		let after_previous = previous.and_then(|previous| list.iter().position(|child| child == previous)).map(|at| at + 1);
		let at = after_previous.or_else(|| before.as_ref().and_then(|before| list.iter().position(|child| child == before))).unwrap_or(list.len());
		list.insert(at, id.clone());
		edits.push(Edit::Place { id: id.clone(), parent: parent.map(str::to_string), index: at });
		previous = Some(id);
	}
	edits
}

#[cfg(test)]
#[path = "items_tests.rs"]
mod tests;
