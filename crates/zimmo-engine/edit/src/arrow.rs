//! An arrow in hand (spec 7.3, B.8, C.8): drawn by the arrow tool or out of a side dot, an end
//! moved and joined or left free, the middle bent, the bend taken away, and what the arrow's bar
//! does. An arrow is a pen `path` whose metadata says what it joins; the scene routes it at every
//! layout (`engine_scene::connectors`), so these gestures only ever write its metadata, and the
//! engine's face writes the line it drew into the path when the gesture ends.

use crate::geometry::{Point, distance, number};
use crate::gesture::Gesture;
use crate::handles::{Which, spec_of};
use crate::items::{Found, find, is_region};
use crate::rules;
use crate::{Edit, Editor, Modifiers, Outcome, View};
use engine_scene::Rect;
use engine_scene::arrows::{Route, Side};
use engine_scene::connectors::{Joint, STROKE, Spec, route, side_name};
use serde_json::{Map, Value, json};

/// How far a drawn arrow has to be dragged to be one, in screen pixels; a press alone with the
/// arrow tool makes one this long, in canvas units.
const DRAWN: f64 = 4.0;
const USUAL_LENGTH: f64 = 100.0;
/// The ink of a new arrow (B.8's example).
const INK: &str = "#64748b";

/// Where an end would join if dropped here: the item, and the end as it would be written.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Join {
	pub item: String,
	pub joint: Joint,
}

/// A new arrow being drawn: from an end, to where the pointer is.
#[derive(Clone, Debug)]
pub(crate) struct ArrowDraft {
	pub start: Joint,
	pub now: Point,
	pub dragged: bool,
	pub join: Option<Join>,
	/// Drawn by the arrow tool, which makes one even for a press alone.
	pub by_tool: bool,
}

/// An end of an arrow being moved.
#[derive(Clone, Debug)]
pub(crate) struct EndDrag {
	pub id: String,
	pub which: Which,
	pub join: Option<Join>,
}

/// An arrow's middle being dragged: its bend follows the pointer.
#[derive(Clone, Debug)]
pub(crate) struct BendDrag {
	pub id: String,
}

/// The metadata of an arrow as a JSON object, from the document.
fn metadata(view: &View, id: &str) -> Option<Map<String, Value>> {
	view.document.get(id)?.get("metadata")?.as_object().cloned()
}

fn set_metadata(id: &str, meta: Map<String, Value>) -> Edit {
	Edit::Set { id: id.to_string(), key: "metadata".into(), value: Some(Value::Object(meta)) }
}

/// The upright box an end joins: a turned item is joined by the box round it (C.8).
fn box_of(found: &Found) -> Rect {
	found.bounds()
}

/// Where an end dropped at a canvas point joins (C.8). Within 12 px of an item's edge: that side,
/// at the place along it, snapped to its middle within 10 px. Deeper inside: the item, with no
/// side. A region is joined only by its edge, since its inside is ground. None: a free point.
pub(crate) fn join_at(view: &View, canvas: Point, not: Option<&str>) -> Option<Join> {
	let pixel = view.camera.pixel();
	let (reach, snap) = (rules::JOIN_EDGE * pixel, rules::JOIN_MIDDLE * pixel);
	for root in view.scene.roots.iter().rev() {
		for index in (0..root.tree.items.len() as u32).rev() {
			let found = Found { scene: view.scene, root, index };
			if !found.visible() || !found.in_document() || Some(found.id()) == not || crate::handles::is_arrow(&found) {
				continue;
			}
			let b = box_of(&found);
			let (x, y) = canvas;
			let out_x = (b.x - x).max(0.0).max(x - b.right());
			let out_y = (b.y - y).max(0.0).max(y - b.bottom());
			let outside = out_x > 0.0 || out_y > 0.0;
			if outside && out_x.hypot(out_y) > reach {
				continue;
			}
			let mut sides =
				vec![(Side::Top, (y - b.y).abs()), (Side::Bottom, (y - b.bottom()).abs()), (Side::Left, (x - b.x).abs()), (Side::Right, (x - b.right()).abs())];
			if outside {
				// beyond a corner it counts for the side it is further out from
				sides.retain(|(side, _)| if out_y >= out_x { matches!(side, Side::Top | Side::Bottom) } else { matches!(side, Side::Left | Side::Right) });
			}
			let (side, depth) = sides.into_iter().fold((Side::Top, f64::INFINITY), |best, next| if next.1 < best.1 { next } else { best });
			if !outside && depth > reach {
				if is_region(&found) {
					continue;
				}
				return Some(Join { item: found.id().to_string(), joint: Joint::Item { id: found.id().to_string(), side: None, along: None } });
			}
			let across = matches!(side, Side::Top | Side::Bottom);
			let length = if across { b.w } else { b.h };
			let along = if length > 0.0 { (if across { (x - b.x) / b.w } else { (y - b.y) / b.h }).clamp(0.0, 1.0) } else { 0.5 };
			let along = ((along - 0.5).abs() * length > snap).then_some((along * 1000.0).round() / 1000.0);
			return Some(Join { item: found.id().to_string(), joint: Joint::Item { id: found.id().to_string(), side: Some(side), along } });
		}
	}
	None
}

fn point_joint(canvas: Point) -> Joint {
	Joint::Point([(canvas.0 * 100.0).round() / 100.0, (canvas.1 * 100.0).round() / 100.0])
}

impl Editor {
	/// A drag from a side dot, or a press with the arrow tool: a new arrow from there.
	pub(crate) fn begin_arrow(&mut self, _view: &View, start: Joint, canvas: Point, by_tool: bool) -> Outcome {
		self.hover = None;
		self.gesture = Gesture::Arrow(ArrowDraft { start, now: canvas, dragged: false, join: None, by_tool });
		Outcome::redrawn()
	}

	/// A press with the arrow tool: the arrow starts where an end dropped there would join.
	pub(crate) fn arrow_down(&mut self, view: &View, canvas: Point) -> Outcome {
		let start = join_at(view, canvas, None).map_or_else(|| point_joint(canvas), |join| join.joint);
		self.begin_arrow(view, start, canvas, true)
	}

	pub(crate) fn arrow_to(&mut self, view: &View, mut draft: ArrowDraft, canvas: Point, modifiers: Modifiers) -> Outcome {
		draft.now = canvas;
		draft.dragged |= distance(view.camera.to_screen(canvas), view.camera.to_screen(self.draft_origin(view, &draft))) >= DRAWN;
		let from = draft.start.item().map(str::to_owned);
		draft.join =
			if modifiers.meta || modifiers.ctrl { None } else { join_at(view, canvas, None).filter(|join| Some(&join.item) != from.as_ref() || draft.by_tool) };
		self.gesture = Gesture::Arrow(draft);
		Outcome::redrawn()
	}

	/// Where a draft starts on the canvas.
	pub(crate) fn draft_origin(&self, view: &View, draft: &ArrowDraft) -> Point {
		let spec = Spec {
			start: draft.start.clone(),
			end: Joint::Point([draft.now.0, draft.now.1]),
			route: Route::Straight,
			bend: None,
			heads: engine_scene::arrows::Heads::End,
			label: None,
		};
		route(&spec, STROKE, &|id| find(view.scene, id).map(|found| found.bounds())).map_or(draft.now, |routed| (routed.first()[0], routed.first()[1]))
	}

	/// The release: the arrow is made with one insert, selected, and the tool is select again.
	pub(crate) fn end_arrow(&mut self, view: &View, draft: ArrowDraft) -> Outcome {
		let mut outcome = Outcome::redrawn();
		self.back_to_select(&mut outcome);
		if !draft.dragged && !draft.by_tool {
			return outcome;
		}
		// out of a side dot and let go on nothing: the shell asks what to link to, as the link handle did (C.8)
		if draft.dragged
			&& !draft.by_tool
			&& draft.join.is_none()
			&& let Some(source) = draft.start.item()
		{
			outcome.events.push(crate::Event::LinkTarget { item: source.to_string(), x: draft.now.0, y: draft.now.1 });
			return outcome;
		}
		let end = match (&draft.join, draft.dragged) {
			(Some(join), true) => join.joint.clone(),
			(None, true) => point_joint(draft.now),
			(_, false) => point_joint((draft.now.0 + USUAL_LENGTH, draft.now.1)),
		};
		let id = self.ids.next(view.document);
		let mut fields = Map::new();
		fields.insert("type".into(), json!("path"));
		fields.insert("id".into(), json!(id));
		fields.insert("stroke".into(), json!(INK));
		fields.insert("strokeWidth".into(), json!(STROKE));
		fields.insert("metadata".into(), json!({ "type": "arrow", "start": draft.start.to_json(), "end": end.to_json() }));
		// a first line, so it is drawn before the scene routes it; the face bakes the routed one
		let spec = Spec { start: draft.start.clone(), end, route: Route::Straight, bend: None, heads: engine_scene::arrows::Heads::End, label: None };
		if let Some(routed) = route(&spec, STROKE, &|id| find(view.scene, id).map(|found| found.bounds())) {
			for (key, value) in engine_scene::connectors::baked(&routed.shape, [0.0, 0.0]) {
				fields.insert(key.into(), value);
			}
		}
		let index = view.document.child_list(None).len();
		outcome.edits.push(Edit::Insert { id: id.clone(), parent: None, index, fields });
		outcome.commit = true;
		self.selection = vec![id];
		outcome
	}

	/// A press on an arrow's end handle.
	pub(crate) fn begin_end(&mut self, id: String, which: Which) -> Outcome {
		self.gesture = Gesture::End(EndDrag { id, which, join: None });
		Outcome::redrawn()
	}

	/// The end follows the pointer as a free point, and the item it would join is marked.
	pub(crate) fn end_to(&mut self, view: &View, mut drag: EndDrag, canvas: Point, modifiers: Modifiers) -> Outcome {
		let mut outcome = Outcome::redrawn();
		if let Some(mut meta) = metadata(view, &drag.id) {
			meta.insert(drag.which.key().into(), point_joint(canvas).to_json());
			outcome.edits.push(set_metadata(&drag.id, meta));
		}
		drag.join = if modifiers.meta || modifiers.ctrl { None } else { join_at(view, canvas, Some(&drag.id)) };
		self.gesture = Gesture::End(drag);
		outcome
	}

	/// The release: the end joins as the drop says, or stays a free point.
	pub(crate) fn end_end(&mut self, view: &View, drag: EndDrag, canvas: Point, modifiers: Modifiers) -> Outcome {
		let mut outcome = Outcome { commit: true, ..Outcome::redrawn() };
		let free = modifiers.meta || modifiers.ctrl;
		let joint = if free { None } else { join_at(view, canvas, Some(&drag.id)) }.map_or_else(|| point_joint(canvas), |join| join.joint);
		if let Some(mut meta) = metadata(view, &drag.id) {
			meta.insert(drag.which.key().into(), joint.to_json());
			outcome.edits.push(set_metadata(&drag.id, meta));
		}
		outcome
	}

	pub(crate) fn begin_bend(&mut self, id: String) -> Outcome {
		self.gesture = Gesture::Bend(BendDrag { id });
		Outcome::redrawn()
	}

	/// The middle follows the pointer: a curve's middle goes where the pointer is, an elbow's turn
	/// slides to it, and a straight arrow becomes a curve.
	pub(crate) fn bend_to(&mut self, view: &View, drag: BendDrag, canvas: Point) -> Outcome {
		let mut outcome = Outcome::redrawn();
		if let (Some(spec), Some(mut meta)) = (spec_of(view, &drag.id), metadata(view, &drag.id)) {
			let boxes = |id: &str| find(view.scene, id).map(|found| found.bounds());
			let route_now = if spec.route == Route::Straight { Route::Curved } else { spec.route };
			let plain = Spec { route: route_now, bend: None, ..spec.clone() };
			if let Some(unbent) = route(&plain, STROKE, &boxes) {
				let bend = match route_now {
					Route::Elbow => {
						let p = &unbent.points;
						(p.len() == 4).then(|| {
							let (first, last) = (p[0], p[3]);
							let along_x = p[1][1] == first[1];
							let t = if along_x { (canvas.0 - first[0]) / (last[0] - first[0]) } else { (canvas.1 - first[1]) / (last[1] - first[1]) };
							json!(((if t.is_finite() { t } else { 0.5 }).clamp(0.0, 1.0) * 1000.0).round() / 1000.0)
						})
					}
					_ => {
						// the middle of the curve unbent: the pull moves it by the same amount
						let middle = engine_scene::connectors::middle_of(&curved(&unbent.points), Route::Curved);
						Some(json!([number(canvas.0 - middle[0]), number(canvas.1 - middle[1])]))
					}
				};
				if let Some(bend) = bend {
					if route_now != spec.route {
						meta.insert("route".into(), json!("curved"));
					}
					meta.insert("bend".into(), bend);
					outcome.edits.push(set_metadata(&drag.id, meta));
				}
			}
		}
		self.gesture = Gesture::Bend(drag);
		outcome
	}

	/// A double press on the middle handle takes the bend away.
	pub(crate) fn straighten(&mut self, view: &View, id: &str) -> Outcome {
		let mut outcome = Outcome::redrawn();
		if let Some(mut meta) = metadata(view, id).filter(|meta| meta.contains_key("bend")) {
			meta.remove("bend");
			outcome.edits.push(set_metadata(id, meta));
			outcome.commit = true;
		}
		outcome
	}

	/// The arrow's bar (C.8): `route`, `heads`, `dashed`, `flip`, `label`, on the arrows selected
	/// or named. One change.
	pub(crate) fn arrow_command(&mut self, view: &View, args: &Value) -> Result<(Outcome, Value), String> {
		let ids: Vec<String> = match args.get("ids").and_then(Value::as_array) {
			Some(ids) => ids.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
			None => self.selection.clone(),
		};
		let arrows: Vec<String> = ids.into_iter().filter(|id| spec_of(view, id).is_some()).collect();
		if arrows.is_empty() {
			return Err("No arrow is selected or named.".into());
		}
		if args.get("label").is_some_and(|label| label == &Value::Bool(true)) {
			let outcome = self.begin_labelling(view, &arrows[0]);
			return Ok((outcome, json!({ "labelling": arrows[0] })));
		}
		let mut outcome = Outcome { commit: true, ..Outcome::redrawn() };
		for id in &arrows {
			let Some(mut meta) = metadata(view, id) else { continue };
			if let Some(route) = args.get("route").and_then(Value::as_str) {
				if !matches!(route, "straight" | "curved" | "elbow") {
					return Err(format!("A route is straight, curved or elbow, not {route}."));
				}
				if meta.get("route").and_then(Value::as_str).unwrap_or("straight") != route {
					// a curve's pull and an elbow's turn mean different things
					meta.remove("bend");
					if route == "straight" {
						meta.remove("route");
					} else {
						meta.insert("route".into(), json!(route));
					}
				}
			}
			if let Some(heads) = args.get("heads").and_then(Value::as_str) {
				if !matches!(heads, "end" | "both" | "none") {
					return Err(format!("Heads are end, both or none, not {heads}."));
				}
				if heads == "end" {
					meta.remove("heads");
				} else {
					meta.insert("heads".into(), json!(heads));
				}
			}
			if let Some(label) = args.get("label").and_then(Value::as_str) {
				if label.trim().is_empty() {
					meta.remove("label");
				} else {
					meta.insert("label".into(), json!(label.trim()));
				}
			}
			if args.get("flip").and_then(Value::as_bool) == Some(true) {
				let (start, end) = (meta.remove("start"), meta.remove("end"));
				if let (Some(start), Some(end)) = (start, end) {
					meta.insert("start".into(), end);
					meta.insert("end".into(), start);
				}
				if let Some(turn) = meta.get("bend").and_then(Value::as_f64).filter(|_| meta.get("bend").is_some_and(Value::is_number)) {
					meta.insert("bend".into(), json!(((1.0 - turn) * 1000.0).round() / 1000.0));
				}
			}
			if metadata(view, id).as_ref() != Some(&meta) {
				outcome.edits.push(set_metadata(id, meta));
			}
			if let Some(dashed) = args.get("dashed").and_then(Value::as_bool) {
				let has = view.document.get(id).and_then(|node| node.get("strokeDash")).is_some();
				if dashed != has {
					outcome.edits.push(Edit::Set { id: id.clone(), key: "strokeDash".into(), value: dashed.then(|| json!("dashed")) });
				}
			}
		}
		let changed = outcome.edits.len();
		Ok((outcome, json!({ "changed": changed })))
	}

	/// The end handles' join marks and draft for the overlay: the item an end would join, and the
	/// side it would keep to.
	pub(crate) fn joining(&self) -> Option<&Join> {
		match &self.gesture {
			Gesture::Arrow(draft) => draft.join.as_ref(),
			Gesture::End(drag) => drag.join.as_ref(),
			_ => None,
		}
	}
}

/// A two point line as the curve a pull bends: controls at its thirds, so its middle is the plain middle.
fn curved(points: &[[f64; 2]]) -> Vec<[f64; 2]> {
	if points.len() == 4 {
		return points.to_vec();
	}
	let (p, q) = (points[0], points[points.len() - 1]);
	vec![p, [p[0] + (q[0] - p[0]) / 3.0, p[1] + (q[1] - p[1]) / 3.0], [p[0] + (q[0] - p[0]) * 2.0 / 3.0, p[1] + (q[1] - p[1]) * 2.0 / 3.0], q]
}

/// What an end is written as, for the tests and the overlay.
#[allow(dead_code)]
pub(crate) fn side_of(joint: &Joint) -> Option<&'static str> {
	match joint {
		Joint::Item { side: Some(side), .. } => Some(side_name(*side)),
		_ => None,
	}
}
