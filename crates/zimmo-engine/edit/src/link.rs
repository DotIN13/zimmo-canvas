//! Links: drawing one by dragging from an item, and the edits that add and remove them.
//!
//! A link lives in its source item's `links` (spec 7.1). Dragged from one item to another with the
//! link tool, or from the link handle of a selected item, it is added with `show: "arrow"`: the
//! canvas's arrow, which follows both items. Released anywhere else, the editor adds nothing and
//! tells the shell where (`Event::LinkTarget`), so the shell can ask for a target with the
//! launcher and then run the `link` command.

use crate::geometry::Point;
use crate::gesture::Gesture;
use crate::pick::pick;
use crate::{Edit, Editor, Event, Modifiers, Outcome, Pointer, View};
use engine_scene::links::item_named;
use serde_json::{Map, Value};

/// A link being dragged out of an item.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct LinkDrag {
	pub source: String,
	/// Where the pointer is, on the canvas.
	pub now: Point,
	/// The item a release would link to.
	pub target: Option<String>,
}

/// The URL that names an item of the canvas being edited: `#item/<canvas>/<id>`, or the id alone
/// when the scene was not told its canvas's name.
pub(crate) fn href_to(view: &View, id: &str) -> String {
	if view.scene.canvas.is_empty() { id.to_string() } else { format!("#item/{}/{id}", view.scene.canvas) }
}

/// Whether two hrefs go to the same place: the same words, or the same item of this canvas named
/// two ways.
fn same_target(view: &View, first: &str, second: &str) -> bool {
	let canvas = view.scene.canvas.as_str();
	first == second || matches!((item_named(first, canvas), item_named(second, canvas)), (Some(first), Some(second)) if first == second)
}

fn links_of(view: &View, source: &str) -> Option<Vec<Value>> {
	let node = view.document.get(source)?;
	Some(node.get("links").and_then(Value::as_array).cloned().unwrap_or_default())
}

/// The edit that adds a link to an item. None when the item is not there or already links there.
pub(crate) fn link_edit(view: &View, source: &str, href: &str, label: Option<&str>, show: Option<&str>) -> Option<Edit> {
	let mut links = links_of(view, source)?;
	if links.iter().any(|link| link.get("href").and_then(Value::as_str).is_some_and(|had| same_target(view, had, href))) {
		return None;
	}
	let mut link = Map::new();
	link.insert("href".into(), Value::String(href.to_string()));
	if let Some(label) = label.map(str::trim).filter(|label| !label.is_empty()) {
		link.insert("label".into(), Value::String(label.to_string()));
	}
	if let Some(show) = show {
		link.insert("show".into(), Value::String(show.to_string()));
	}
	links.push(Value::Object(link));
	Some(Edit::Set { id: source.to_string(), key: "links".into(), value: Some(Value::Array(links)) })
}

/// The edit that takes an item's links to `href` away. None when it has none.
pub(crate) fn unlink_edit(view: &View, source: &str, href: &str) -> Option<Edit> {
	let links = links_of(view, source)?;
	let kept: Vec<Value> =
		links.iter().filter(|link| !link.get("href").and_then(Value::as_str).is_some_and(|had| same_target(view, had, href))).cloned().collect();
	if kept.len() == links.len() {
		return None;
	}
	Some(Edit::Set { id: source.to_string(), key: "links".into(), value: (!kept.is_empty()).then_some(Value::Array(kept)) })
}

impl Editor {
	/// A press with the link tool: a link is drawn out of the item under it.
	pub(crate) fn link_down(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let canvas = view.camera.to_canvas((pointer.x, pointer.y));
		match pick(view, self.scope.as_deref(), canvas, pointer.modifiers.meta || pointer.modifiers.ctrl) {
			Some(source) => self.begin_link(source, canvas),
			None => Outcome::took(),
		}
	}

	pub(crate) fn begin_link(&mut self, source: String, canvas: Point) -> Outcome {
		self.hover = None;
		self.gesture = Gesture::Link(LinkDrag { source, now: canvas, target: None });
		Outcome::redrawn()
	}

	/// The link followed the pointer: the item under it, other than the source, is the target.
	pub(crate) fn link_to(&mut self, view: &View, mut drag: LinkDrag, canvas: Point, modifiers: Modifiers) -> Outcome {
		drag.now = canvas;
		drag.target = pick(view, self.scope.as_deref(), canvas, modifiers.meta || modifiers.ctrl).filter(|target| *target != drag.source);
		self.gesture = Gesture::Link(drag);
		Outcome::redrawn()
	}

	/// The release: on another item the link is made; anywhere else the shell is asked for a target.
	pub(crate) fn end_link(&mut self, view: &View, drag: LinkDrag) -> Outcome {
		let mut outcome = Outcome::redrawn();
		match &drag.target {
			Some(target) => {
				// dragged to another item, the link tool draws an arrow between them (7.1)
				let joint = |id: &str| engine_scene::connectors::Joint::Item { id: id.to_string(), side: None, along: None };
				let draft = crate::arrow::ArrowDraft {
					start: joint(&drag.source),
					now: drag.now,
					dragged: true,
					join: Some(crate::arrow::Join { item: target.clone(), joint: joint(target) }),
					by_tool: true,
				};
				return self.end_arrow(view, draft);
			}
			None => outcome.events.push(Event::LinkTarget { item: drag.source.clone(), x: drag.now.0, y: drag.now.1 }),
		}
		self.select(view, vec![drag.source]);
		self.back_to_select(&mut outcome);
		outcome
	}
}

#[cfg(test)]
#[path = "link_tests.rs"]
mod tests;
