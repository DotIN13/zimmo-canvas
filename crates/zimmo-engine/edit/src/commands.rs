//! Every command by name, with its arguments as JSON: what a key, a menu or an agent asks of the
//! canvas. One door, so whatever a person can do with a key an action can do too.
//!
//! ```text
//! delete  duplicate  group  ungroup
//! bring-forward  send-backward  bring-to-front  send-to-back
//! align-left  align-center  align-right  align-top  align-middle  align-bottom
//! distribute-horizontal  distribute-vertical
//! nudge { x?, y? }
//! select-all  select { ids }
//! copy  cut  paste { items, box?, parent?, canvas?, x?, y? }
//! insert { item, x?, y?, parent?, select? }
//! set { fields: { key: value | null }, ids? }
//! link { href, item?, label?, show? }  unlink { href, item? }
//! zoom-fit  zoom-selection  zoom-100  zoom-in  zoom-out
//! undo  redo  enter  escape  open
//! ```
//!
//! docs/EDITOR.md says what each takes and answers.

use crate::arrange::{Align, Order};
use crate::camera::Zoom;
use crate::items::find;
use crate::link::{link_edit, unlink_edit};
use crate::pick::in_box;
use crate::{Edit, Editor, Event, Mode, Outcome, Step, View};
use engine_scene::Rect;
use engine_scene::hosts::host_of;
use serde_json::{Value, json};

/// What a command comes to: what the editor wants done, and the command's own answer.
pub(crate) type Done = Result<(Outcome, Value), String>;

/// How much closer one zoom-in brings the canvas.
const ZOOM_STEP: f64 = 1.25;

/// What a call that asks for a link shown as an arrow is told (B.8).
pub(crate) const ARROW_IS_AN_ITEM: &str = "A link is not shown as an arrow any more: an arrow is an item of its own. Insert { \"type\": \"path\", \"metadata\": { \"type\": \"arrow\", \"start\": { \"item\": \"<id>\" }, \"end\": { \"item\": \"<id>\" } } }.";

fn text<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
	args.get(key).and_then(Value::as_str)
}

fn ids_in(args: &Value, key: &str) -> Option<Vec<String>> {
	Some(args.get(key)?.as_array()?.iter().filter_map(|id| id.as_str().map(str::to_string)).collect())
}

impl Editor {
	pub(crate) fn run(&mut self, view: &View, name: &str, args: &Value) -> Done {
		// what moves the view or reads the canvas can run at any time
		match name {
			"zoom-fit" => return self.zoom_command(view, Zoom::Fit),
			"zoom-selection" => return self.zoom_command(view, Zoom::Selection),
			"zoom-100" => return self.zoom_command(view, Zoom::Whole),
			"zoom-in" => return self.zoom_command(view, Zoom::By(ZOOM_STEP)),
			"zoom-out" => return self.zoom_command(view, Zoom::By(1.0 / ZOOM_STEP)),
			"copy" => return Ok((Outcome::took(), self.copy(view))),
			"escape" => return Ok((self.escape(view), Value::Null)),
			_ => {}
		}
		if self.gesture.is_active() {
			return Err("A gesture is in progress".into());
		}
		match name {
			"delete" => self.delete(view),
			"duplicate" => self.duplicate(view),
			"group" => self.group(view),
			"ungroup" => self.ungroup(view),
			"bring-forward" => self.reorder(view, Order::Forward),
			"send-backward" => self.reorder(view, Order::Backward),
			"bring-to-front" => self.reorder(view, Order::Front),
			"send-to-back" => self.reorder(view, Order::Back),
			"align-left" => self.align(view, Align::Left),
			"align-center" => self.align(view, Align::Center),
			"align-right" => self.align(view, Align::Right),
			"align-top" => self.align(view, Align::Top),
			"align-middle" => self.align(view, Align::Middle),
			"align-bottom" => self.align(view, Align::Bottom),
			"distribute-horizontal" => self.distribute(view, true),
			"distribute-vertical" => self.distribute(view, false),
			"nudge" => {
				let step = |key: &str| args.get(key).and_then(Value::as_f64).unwrap_or(0.0);
				self.nudge(view, (step("x"), step("y")))
			}
			"select-all" => {
				// every top-level item, as a marquee over the whole canvas takes them
				let everything = Rect { x: -1e12, y: -1e12, w: 2e12, h: 2e12 };
				let ids = in_box(view, &everything);
				self.select(view, ids);
				Ok((Outcome::redrawn(), json!({ "ids": self.selection })))
			}
			"select" => {
				let Some(ids) = ids_in(args, "ids") else { return Err("select needs the ids to select".into()) };
				self.select(view, ids);
				Ok((Outcome::redrawn(), json!({ "ids": self.selection })))
			}
			"cut" => self.cut(view),
			"paste" => self.paste(view, args),
			"insert" => self.insert(view, args),
			"set" => self.set_fields(view, args),
			"arrow" => self.arrow_command(view, args),
			"link" => {
				let Some(href) = text(args, "href").filter(|href| !href.is_empty()) else { return Err("link needs an href".into()) };
				let Some(source) = text(args, "item").map(str::to_string).or_else(|| self.selection.first().cloned()) else {
					return Err("link needs an item, or one selected".into());
				};
				if view.document.get(&source).is_none() {
					return Err(format!("There is no item {source}"));
				}
				if text(args, "show") == Some("arrow") {
					return Err(ARROW_IS_AN_ITEM.into());
				}
				// an item of this canvas named with no `show` is joined by an arrow, not a link (C.8: what a
				// side dot let go on nothing asks for); with a `show` it is a link, a chip or hidden
				let target = engine_scene::links::item_named(href, &view.scene.canvas)
					.filter(|id| text(args, "show").is_none() && view.document.get(id).is_some() && *id != source)
					.map(str::to_owned);
				if let Some(target) = target {
					let joint = |id: &str| engine_scene::connectors::Joint::Item { id: id.to_string(), side: None, along: None };
					let draft = crate::arrow::ArrowDraft {
						start: joint(&source),
						now: (0.0, 0.0),
						dragged: true,
						join: Some(crate::arrow::Join { item: target.clone(), joint: joint(&target) }),
						by_tool: true,
					};
					let mut outcome = self.end_arrow(view, draft);
					let arrow = self.selection.first().cloned().unwrap_or_default();
					if let Some(label) = text(args, "label").filter(|label| !label.trim().is_empty())
						&& let Some(Edit::Insert { fields, .. }) = outcome.edits.iter_mut().find(|edit| matches!(edit, Edit::Insert { .. }))
						&& let Some(meta) = fields.get_mut("metadata")
					{
						meta["label"] = json!(label.trim());
					}
					return Ok((outcome, json!({ "added": true, "arrow": arrow })));
				}
				let show = text(args, "show").filter(|show| matches!(*show, "chip" | "none"));
				let edits: Vec<Edit> = link_edit(view, &source, href, text(args, "label"), show).into_iter().collect();
				let added = !edits.is_empty();
				Ok((Outcome { edits, commit: true, ..Outcome::redrawn() }, json!({ "added": added })))
			}
			"unlink" => {
				let Some(href) = text(args, "href") else { return Err("unlink needs an href".into()) };
				let Some(source) = text(args, "item").map(str::to_string).or_else(|| self.selection.first().cloned()) else {
					return Err("unlink needs an item, or one selected".into());
				};
				let edits: Vec<Edit> = unlink_edit(view, &source, href).into_iter().collect();
				let removed = !edits.is_empty();
				Ok((Outcome { edits, commit: true, ..Outcome::redrawn() }, json!({ "removed": removed })))
			}
			"undo" => Ok((Outcome { taken: true, step: Some(Step::Undo), ..Outcome::default() }, Value::Null)),
			"redo" => Ok((Outcome { taken: true, step: Some(Step::Redo), ..Outcome::default() }, Value::Null)),
			"enter" => {
				if self.mode != Mode::Edit {
					return Err("enter is for edit mode".into());
				}
				Ok((self.enter_selected(view), Value::Null))
			}
			"open" => {
				// the card or app named, or the one selected, in a window
				let id = text(args, "item").map(str::to_string).or_else(|| self.selection.first().cloned());
				let host = id.as_deref().and_then(|id| find(view.scene, id)).and_then(|found| host_of(found.item()));
				let Some(host) = host else { return Err("Select a card or an app to open".into()) };
				Ok((Outcome { taken: true, events: vec![Event::Open(host.url.clone())], ..Outcome::default() }, json!({ "url": host.url })))
			}
			other => Err(format!("There is no command named {other}")),
		}
	}

	fn zoom_command(&mut self, view: &View, zoom: Zoom) -> Done {
		let outcome = self.zoomed(view, zoom);
		let answer = outcome.camera.map_or(Value::Null, |camera| json!({ "x": camera.x, "y": camera.y, "zoom": camera.zoom }));
		Ok((outcome, answer))
	}

	/// Set: fields on the selection, or on the items named. A null takes a field away.
	fn set_fields(&mut self, view: &View, args: &Value) -> Done {
		let Some(fields) = args.get("fields").and_then(Value::as_object) else { return Err("set needs the fields to set".into()) };
		if let Some(key) = fields.keys().find(|key| matches!(key.as_str(), "id" | "children")) {
			return Err(format!("{key} is not a field that can be set"));
		}
		if fields.get("type").is_some_and(|kind| !kind.as_str().is_some_and(|kind| !kind.is_empty())) {
			return Err("An item's type is a word".into());
		}
		let ids = ids_in(args, "ids").unwrap_or_else(|| self.selection.clone());
		let mut edits = Vec::new();
		for id in ids.iter().filter(|id| view.document.get(id).is_some()) {
			for (key, value) in fields {
				edits.push(Edit::Set { id: id.clone(), key: key.clone(), value: (!value.is_null()).then(|| value.clone()) });
			}
		}
		let changed = edits.len();
		Ok((Outcome { edits, commit: true, ..Outcome::redrawn() }, json!({ "changed": changed })))
	}
}

#[cfg(test)]
#[path = "commands_tests.rs"]
mod tests;
