//! Copies: duplicate, copy, cut and paste.
//!
//! The shell owns the clipboard. `copy` answers the selected items as JSON, as they are in the
//! file, with the box round them and where they came from; the shell puts that on the clipboard
//! and hands it back to `paste`, with a point when the person pasted at one. Every copy gets ids
//! of its own, all the way down.

use crate::commands::Done;
use crate::geometry::{Point, number};
use crate::items::{Found, find, index_of, parent_id, place_under};
use crate::{Edit, Editor, Outcome, View};
use engine_doc::{Document, Ids};
use engine_scene::Rect;
use serde_json::{Map, Value, json};

/// How far a duplicate sits from its original, and a paste from what was copied in the same
/// place, in canvas units.
const COPY_STEP: f64 = 20.0;
/// Where something pasted into a frame from elsewhere starts, from the frame's corner.
const PASTE_INSET: f64 = 16.0;

/// Gives an item and everything in it new ids.
fn renamed(item: &mut Value, ids: &mut Ids, document: &Document) {
	let Some(fields) = item.as_object_mut() else { return };
	fields.insert("id".into(), Value::String(ids.next(document)));
	for child in fields.get_mut("children").and_then(Value::as_array_mut).into_iter().flatten() {
		renamed(child, ids, document);
	}
}

/// The ids of an item and of its copy, pairwise, all the way down.
fn pair_ids(original: &Value, copy: &Value, out: &mut Vec<(String, String)>) {
	if let (Some(was), Some(now)) = (original.get("id").and_then(Value::as_str), copy.get("id").and_then(Value::as_str)) {
		out.push((was.to_string(), now.to_string()));
	}
	let kids = |item: &Value| item.get("children").and_then(Value::as_array).cloned().unwrap_or_default();
	for (a, b) in kids(original).iter().zip(kids(copy).iter()) {
		pair_ids(a, b, out);
	}
}

/// An arrow among copies joins the copies of what it joined; an end whose item was not copied
/// becomes a point where the line met it. Free points move with the copy.
fn rejoin(item: &mut Value, renames: &[(String, String)], view: &View, step: Point) {
	let original = renames.iter().find(|(_, now)| item.get("id").and_then(Value::as_str) == Some(now.as_str())).map(|(was, _)| was.clone());
	if let (Some(meta), Some(original)) = (item.get_mut("metadata").filter(|meta| meta.get("type").and_then(Value::as_str) == Some("arrow")), original) {
		let routed = view.scene.arrows.get(&original);
		for (key, at) in [("start", 0usize), ("end", 1usize)] {
			let Some(end) = meta.get_mut(key) else { continue };
			match end.get("item").and_then(Value::as_str).map(str::to_owned) {
				Some(joined) => match renames.iter().find(|(was, _)| *was == joined) {
					Some((_, now)) => end["item"] = Value::String(now.clone()),
					None => {
						if let Some(routed) = routed {
							let p = if at == 0 { routed.first() } else { routed.last() };
							*end = json!({ "x": number(p[0] + step.0), "y": number(p[1] + step.1) });
						}
					}
				},
				None => {
					let (x, y) = (field_number(end, "x"), field_number(end, "y"));
					*end = json!({ "x": number(x + step.0), "y": number(y + step.1) });
				}
			}
		}
	}
	if let Some(children) = item.get_mut("children").and_then(Value::as_array_mut) {
		for child in children {
			rejoin(child, renames, view, step);
		}
	}
}

/// An item with everything in it, as the edits that put it on the canvas: itself, then its children.
fn inserts(item: &Value, parent: Option<&str>, index: usize, edits: &mut Vec<Edit>) -> Option<String> {
	let fields = item.as_object()?;
	let id = fields.get("id").and_then(Value::as_str)?.to_string();
	let mut own: Map<String, Value> = fields.clone();
	own.shift_remove("children");
	own.shift_remove("id");
	edits.push(Edit::Insert { id: id.clone(), parent: parent.map(str::to_string), index, fields: own });
	for (at, child) in fields.get("children").and_then(Value::as_array).into_iter().flatten().enumerate() {
		inserts(child, Some(&id), at, edits);
	}
	Some(id)
}

fn field_number(item: &Value, key: &str) -> f64 {
	item.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

/// Whether every id in an item and what it holds is one the document could take as it is.
fn ids_are_free(item: &Value, document: &Document, seen: &mut Vec<String>) -> bool {
	let id = item.get("id").and_then(Value::as_str).unwrap_or("");
	if id.is_empty() || id.contains('/') || document.get(id).is_some() || seen.iter().any(|known| known == id) {
		return false;
	}
	seen.push(id.to_string());
	item.get("children").and_then(Value::as_array).into_iter().flatten().all(|child| ids_are_free(child, document, seen))
}

impl Editor {
	/// Copies of items, each just in front of its original and moved by `step` when it has a
	/// place of its own. A component's copy is an instance of it. Answers the edits and the
	/// copies' ids, in the order of `ids`.
	pub(crate) fn copies(&mut self, view: &View, ids: &[String], step: Point) -> (Vec<Edit>, Vec<String>) {
		let (mut edits, mut made) = (Vec::new(), Vec::new());
		let mut planned: Vec<(String, Value, Option<String>, usize)> = Vec::new();
		// how many copies each parent has been given so far: each pushes later originals one place on
		let mut given: Vec<(Option<String>, usize)> = Vec::new();
		for id in ids {
			let (Some(handle), Some(index)) = (view.document.handle(id), index_of(view.document, id)) else { continue };
			let mut copy = view.document.subtree_json(handle);
			let in_flow = find(view.scene, id).is_some_and(|found| found.in_flow());
			let (x, y) = (field_number(&copy, "x"), field_number(&copy, "y"));
			if copy.get("reusable").and_then(Value::as_bool) == Some(true) {
				copy = json!({ "type": "ref", "id": self.ids.next(view.document), "ref": id, "x": x, "y": y });
			} else {
				renamed(&mut copy, &mut self.ids, view.document);
			}
			if !in_flow && step != (0.0, 0.0) {
				copy["x"] = number(x + step.0);
				copy["y"] = number(y + step.1);
			}
			let parent = parent_id(view.document, id);
			let before = match given.iter_mut().find(|(known, _)| *known == parent) {
				Some((_, count)) => {
					*count += 1;
					*count - 1
				}
				None => {
					given.push((parent.clone(), 1));
					0
				}
			};
			planned.push((id.clone(), copy, parent, index + 1 + before));
		}
		// arrows among the copies: copied with the items they join, they join the copies; copied
		// alone, their joined ends become points where they were (B.8)
		let mut renames: Vec<(String, String)> = Vec::new();
		for (id, copy, ..) in &planned {
			if let Some(handle) = view.document.handle(id) {
				pair_ids(&view.document.subtree_json(handle), copy, &mut renames);
			}
		}
		for (_, copy, ..) in planned.iter_mut() {
			rejoin(copy, &renames, view, step);
		}
		for (_, copy, parent, index) in &planned {
			made.extend(inserts(copy, parent.as_deref(), *index, &mut edits));
		}
		(edits, made)
	}

	pub(crate) fn duplicate(&mut self, view: &View) -> Done {
		let ids = self.selected_tops(view);
		if ids.is_empty() {
			return Err("Select something to duplicate".into());
		}
		let (edits, made) = self.copies(view, &ids, (COPY_STEP, COPY_STEP));
		// the copies are in the document once these edits are applied; they are the selection from now on
		self.selection = made.clone();
		Ok((Outcome { edits, commit: true, ..Outcome::redrawn() }, json!({ "ids": made })))
	}

	/// What Copy puts on the clipboard: the items as the file has them, the box round them in
	/// their parent, and the canvas and parent they came from.
	pub(crate) fn copy(&self, view: &View) -> Value {
		let ids = self.selected_tops(view);
		let mut items = Vec::new();
		let mut area: Option<Rect> = None;
		for id in &ids {
			let Some(handle) = view.document.handle(id) else { continue };
			let mut item = view.document.subtree_json(handle);
			if let Some(found) = find(view.scene, id) {
				let parent = found.parent();
				let bounds = found.bounds();
				let corner = place_under(parent.as_ref(), (bounds.x, bounds.y));
				// an item copied out of a row or a column takes the place it was drawn at with it
				if found.in_flow() {
					item["x"] = number(corner.0);
					item["y"] = number(corner.1);
				}
				let own = Rect { x: corner.0, y: corner.1, w: bounds.w, h: bounds.h };
				area = Some(area.map_or(own, |all| all.union(&own)));
			}
			items.push(item);
		}
		let mut copied = Map::new();
		copied.insert("canvas".into(), json!(view.scene.canvas));
		copied.insert("parent".into(), json!(ids.first().and_then(|id| parent_id(view.document, id))));
		if let Some(area) = area {
			copied.insert("box".into(), json!([area.x, area.y, area.w, area.h]));
		}
		copied.insert("items".into(), Value::Array(items));
		Value::Object(copied)
	}

	pub(crate) fn cut(&mut self, view: &View) -> Done {
		let copied = self.copy(view);
		let (outcome, _) = self.delete(view)?;
		Ok((outcome, copied))
	}

	/// Paste: `items` go in with new ids. With `x` and `y` (a canvas point) their middle lands
	/// there; pasted where they were copied they step aside; anywhere else they land in the middle
	/// of the view, or at the corner of the frame they go into.
	pub(crate) fn paste(&mut self, view: &View, args: &Value) -> Done {
		let items: Vec<Value> = match args.get("items").and_then(Value::as_array) {
			Some(items) => items.clone(),
			None if args.get("type").is_some_and(Value::is_string) => vec![args.clone()],
			None => return Err("paste needs the items to paste".into()),
		};
		if items.is_empty() || !items.iter().all(|item| item.get("type").is_some_and(Value::is_string)) {
			return Err("That is not something a canvas can paste".into());
		}
		// where they go: into the frame gone into, or the one frame selected, or the top level. A
		// frame pasted while it is itself still selected goes beside itself, not into itself.
		let is_frame = |id: &String| view.document.get(id).is_some_and(|node| node.kind() == "frame");
		let is_copied = |id: &String| items.iter().any(|item| item.get("id").and_then(Value::as_str) == Some(id.as_str()));
		let from = args.get("parent").and_then(Value::as_str).map(str::to_string);
		let parent_id_of_paste = self.scope.clone().filter(is_frame).or_else(|| match self.selection.as_slice() {
			[one] if is_frame(one) && !is_copied(one) => Some(one.clone()),
			[one] => parent_id(view.document, one).filter(is_frame),
			_ => None,
		});
		let parent: Option<Found> = parent_id_of_paste.as_deref().and_then(|id| find(view.scene, id));
		let boxed = args
			.get("box")
			.and_then(|area| Some(Rect { x: area.get(0)?.as_f64()?, y: area.get(1)?.as_f64()?, w: area.get(2)?.as_f64()?, h: area.get(3)?.as_f64()? }));
		let own_box =
			|item: &Value| Rect { x: field_number(item, "x"), y: field_number(item, "y"), w: field_number(item, "width"), h: field_number(item, "height") };
		let area = boxed.or_else(|| items.iter().map(own_box).reduce(|all, own| all.union(&own))).unwrap_or_default();
		let point = match (args.get("x").and_then(Value::as_f64), args.get("y").and_then(Value::as_f64)) {
			(Some(x), Some(y)) => Some((x, y)),
			_ => None,
		};
		let same_place =
			args.get("canvas").and_then(Value::as_str) == Some(view.scene.canvas.as_str()) && args.get("parent").is_some() && from == parent_id_of_paste;
		let step = match point {
			Some(point) => {
				let (x, y) = place_under(parent.as_ref(), point);
				((x - area.cx()).round(), (y - area.cy()).round())
			}
			None if same_place => (COPY_STEP, COPY_STEP),
			None if parent.is_some() => (PASTE_INSET - area.x, PASTE_INSET - area.y),
			None => {
				let in_view = view.camera.view_box(view.width, view.height);
				((in_view.cx() - area.cx()).round(), (in_view.cy() - area.cy()).round())
			}
		};
		let (mut edits, mut made) = (Vec::new(), Vec::new());
		for mut item in items {
			renamed(&mut item, &mut self.ids, view.document);
			if let Some(fields) = item.as_object_mut() {
				// a pasted component is a copy of its own, not a second component
				fields.shift_remove("reusable");
			}
			item["x"] = number(field_number(&item, "x") + step.0);
			item["y"] = number(field_number(&item, "y") + step.1);
			made.extend(inserts(&item, parent_id_of_paste.as_deref(), usize::MAX, &mut edits));
		}
		self.selection = made.clone();
		self.scope = parent_id_of_paste;
		self.host = None;
		Ok((Outcome { edits, commit: true, ..Outcome::redrawn() }, json!({ "ids": made })))
	}

	/// Insert: one item, with what is in it, put on the canvas. With `x` and `y` (a canvas point)
	/// its middle lands there, and it goes into the frame under that point unless `parent` says
	/// where. It keeps its id when the document can take it.
	pub(crate) fn insert(&mut self, view: &View, args: &Value) -> Done {
		let Some(mut item) = args.get("item").filter(|item| item.get("type").is_some_and(Value::is_string)).cloned() else {
			return Err("insert needs an item with a type".into());
		};
		if !ids_are_free(&item, view.document, &mut Vec::new()) {
			renamed(&mut item, &mut self.ids, view.document);
		}
		let point = match (args.get("x").and_then(Value::as_f64), args.get("y").and_then(Value::as_f64)) {
			(Some(x), Some(y)) => Some((x, y)),
			_ => None,
		};
		let parent_id_of_item = match args.get("parent") {
			Some(Value::String(parent)) if view.document.get(parent).is_some() => Some(parent.clone()),
			Some(Value::String(parent)) => return Err(format!("There is no item {parent} to put it in")),
			_ => point.and_then(|point| crate::pick::frame_at(view, point, &[])),
		};
		if let Some(point) = point {
			let parent = parent_id_of_item.as_deref().and_then(|id| find(view.scene, id));
			let (x, y) = place_under(parent.as_ref(), point);
			item["x"] = number((x - field_number(&item, "width") / 2.0).round());
			item["y"] = number((y - field_number(&item, "height") / 2.0).round());
		}
		let mut edits = Vec::new();
		let Some(id) = inserts(&item, parent_id_of_item.as_deref(), usize::MAX, &mut edits) else {
			return Err("That could not be added".into());
		};
		if args.get("select").and_then(Value::as_bool) != Some(false) {
			self.selection = vec![id.clone()];
			self.scope = parent_id_of_item;
			self.host = None;
		}
		Ok((Outcome { edits, commit: true, ..Outcome::redrawn() }, json!({ "id": id })))
	}
}

#[cfg(test)]
#[path = "clipboard_tests.rs"]
mod tests;
