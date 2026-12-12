//! Arranging the selection: removing, nudging, grouping and ungrouping, order among siblings,
//! aligning and distributing. Each is one change in the history.
//!
//! All of them act on the selection without anything that lies inside another selected item, and
//! all of them keep every item where it is drawn unless moving it is the point.

use crate::commands::Done;
use crate::geometry::{Point, normal_angle, number, rect_around, turn_of};
use crate::items::{Found, child_ids, find, index_of, is_inside, parent_id, place_under, places, step_in_parent, tops};
use crate::{Edit, Editor, Outcome, View};
use engine_scene::Rect;
use serde_json::{Value, json};

/// Where an item goes among its siblings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Order {
	Forward,
	Backward,
	Front,
	Back,
}

/// The line the selection is aligned to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Align {
	Left,
	Center,
	Right,
	Top,
	Middle,
	Bottom,
}

/// The edits that leave each arrow joined to one of `gone` (or to anything inside them) with a
/// free end where the line met it. Arrows that go too are left alone.
pub(crate) fn let_go(view: &View, gone: &[String]) -> Vec<Edit> {
	let going = |id: &str| gone.iter().any(|g| g == id || is_inside(view.document, id, g));
	let mut edits = Vec::new();
	for (id, routed) in &view.scene.arrows {
		if going(id) {
			continue;
		}
		let Some(mut meta) = view.document.get(id).and_then(|node| node.get("metadata")).and_then(Value::as_object).cloned() else { continue };
		let mut any = false;
		for (key, p) in [("start", routed.first()), ("end", routed.last())] {
			if meta.get(key).and_then(|end| end.get("item")).and_then(Value::as_str).is_some_and(going) {
				meta.insert(key.into(), json!({ "x": crate::geometry::number(p[0]), "y": crate::geometry::number(p[1]) }));
				any = true;
			}
		}
		if any {
			edits.push(Edit::Set { id: id.clone(), key: "metadata".into(), value: Some(Value::Object(meta)) });
		}
	}
	edits.sort_by(|a, b| format!("{a:?}").cmp(&format!("{b:?}")));
	edits
}

fn set(id: &str, key: &str, value: f64) -> Edit {
	Edit::Set { id: id.to_string(), key: key.to_string(), value: Some(number(value)) }
}

/// One change made of these edits.
fn changed(edits: Vec<Edit>) -> Outcome {
	Outcome { edits, commit: true, ..Outcome::redrawn() }
}

/// The edits that move items by a step on the canvas each, in each one's own parent. An item its
/// parent places is left where it is.
fn shift_edits(view: &View, ids: &[String], step_for: impl Fn(&Found) -> Point) -> Vec<Edit> {
	let mut edits = Vec::new();
	for found in ids.iter().filter_map(|id| find(view.scene, id)).filter(|found| !found.in_flow()) {
		let (across, down) = step_in_parent(&found, step_for(&found));
		if across != 0.0 {
			edits.push(set(found.id(), "x", found.number("x") + across));
		}
		if down != 0.0 {
			edits.push(set(found.id(), "y", found.number("y") + down));
		}
	}
	edits
}

/// The edits that give an item the x, y and turn that keep it where it is drawn once it is a
/// child of `parent` (None: the top level).
fn kept_in_place(found: &Found, parent: Option<&Found>, edits: &mut Vec<Edit>) {
	if !parent.is_some_and(|parent| parent.lays_out()) {
		let corner = found.world().apply(0.0, 0.0);
		let (x, y) = place_under(parent, corner);
		edits.push(set(found.id(), "x", x));
		edits.push(set(found.id(), "y", y));
	}
	let turn = normal_angle(turn_of(&found.world()) - parent.map_or(0.0, |parent| turn_of(&parent.world())));
	if (turn - found.turn()).abs() > 0.01 {
		edits.push(set(found.id(), "rotation", turn));
	}
}

impl Editor {
	/// The selected items a command acts on: in the document, none inside another, in drawing order.
	pub(crate) fn selected_tops(&self, view: &View) -> Vec<String> {
		tops(view.document, &self.selection)
	}

	pub(crate) fn delete(&mut self, view: &View) -> Done {
		let ids = self.selected_tops(view);
		// the frame or group gone into may be going too
		if self.scope.as_ref().is_some_and(|scope| ids.iter().any(|id| id == scope || is_inside(view.document, scope, id))) {
			self.scope = None;
		}
		self.selection.clear();
		self.host = None;
		let removed = ids.len();
		// an item removed leaves each arrow it joined a free end where it was (B.8)
		let mut edits = let_go(view, &ids);
		edits.extend(ids.into_iter().map(|id| Edit::Remove { id }));
		Ok((changed(edits), json!({ "removed": removed })))
	}

	pub(crate) fn nudge(&mut self, view: &View, step: Point) -> Done {
		let edits = shift_edits(view, &self.selected_tops(view), |_| step);
		Ok((changed(edits), Value::Null))
	}

	/// Group: the selection goes into a new group, which takes the place of the frontmost of them.
	pub(crate) fn group(&mut self, view: &View) -> Done {
		let ids = self.selected_tops(view);
		let found: Vec<Found> = ids.iter().filter_map(|id| find(view.scene, id)).collect();
		let (Some(first), Some(last)) = (ids.first(), ids.last()) else { return Err("Select something to group".into()) };
		let parent_id_of_all = parent_id(view.document, first);
		if ids.iter().any(|id| parent_id(view.document, id) != parent_id_of_all) {
			return Err("Select items that are in the same frame".into());
		}
		let parent = parent_id_of_all.as_deref().and_then(|id| find(view.scene, id));
		// the box round them, in the space their x and y are in
		let corners: Vec<Point> = found.iter().flat_map(|found| found.corners()).map(|corner| place_under(parent.as_ref(), corner)).collect();
		if corners.is_empty() {
			return Err("Select something to group".into());
		}
		let area = rect_around(&corners);
		let group = self.ids.next(view.document);
		let fields = json!({ "type": "group", "name": "Group", "x": number(area.x), "y": number(area.y) }).as_object().cloned().unwrap_or_default();
		let mut edits =
			vec![Edit::Insert { id: group.clone(), parent: parent_id_of_all.clone(), index: index_of(view.document, last).unwrap_or(0) + 1, fields }];
		for (at, id) in ids.iter().enumerate() {
			edits.push(Edit::Place { id: id.clone(), parent: Some(group.clone()), index: at });
		}
		for found in &found {
			let (x, y) = place_under(parent.as_ref(), found.world().apply(0.0, 0.0));
			edits.push(set(found.id(), "x", x - area.x));
			edits.push(set(found.id(), "y", y - area.y));
		}
		// the group is in the document once these edits are applied; it is the selection from now on
		self.selection = vec![group.clone()];
		self.scope = parent_id_of_all;
		Ok((changed(edits), json!({ "id": group })))
	}

	/// Ungroup: what is in each selected group or frame takes its place in its parent, where it is.
	pub(crate) fn ungroup(&mut self, view: &View) -> Done {
		let mut edits = Vec::new();
		let mut freed: Vec<String> = Vec::new();
		// from the front backwards, so the places worked out for one group are not shifted by another's
		for id in self.selected_tops(view).iter().rev() {
			let holds = view.document.get(id).is_some_and(|node| matches!(node.kind(), "group" | "frame"));
			let kids = child_ids(view.document, Some(id));
			let (Some(index), true, false) = (index_of(view.document, id), holds, kids.is_empty()) else { continue };
			let home_id = parent_id(view.document, id);
			let home = home_id.as_deref().and_then(|home| find(view.scene, home));
			edits.extend(places(view.document, &kids, home_id.as_deref(), index));
			for kid in kids.iter().filter_map(|kid| find(view.scene, kid)) {
				kept_in_place(&kid, home.as_ref(), &mut edits);
			}
			edits.push(Edit::Remove { id: id.clone() });
			// presses pick among what was freed: the siblings of what the group was among
			self.scope = home_id;
			freed.splice(0..0, kids);
		}
		if edits.is_empty() {
			return Err("Select a group or a frame with things in it".into());
		}
		self.selection = freed.clone();
		Ok((changed(edits), json!({ "ids": freed })))
	}

	/// Order: one step forward or backward among the siblings, or all the way to the front or back.
	pub(crate) fn reorder(&mut self, view: &View, order: Order) -> Done {
		let ids = self.selected_tops(view);
		// each parent's children that are selected, in their order
		let mut families: Vec<(Option<String>, Vec<String>)> = Vec::new();
		for id in &ids {
			let parent = parent_id(view.document, id);
			match families.iter_mut().find(|family| family.0 == parent) {
				Some(family) => family.1.push(id.clone()),
				None => families.push((parent, vec![id.clone()])),
			}
		}
		let mut edits = Vec::new();
		for (parent, moving) in &families {
			match order {
				Order::Front => edits.extend(places(view.document, moving, parent.as_deref(), usize::MAX)),
				Order::Back => edits.extend(places(view.document, moving, parent.as_deref(), 0)),
				Order::Forward | Order::Backward => {
					// one step at a time in a copy of the list, so neighbours in the selection keep their order
					let forward = order == Order::Forward;
					let mut list = child_ids(view.document, parent.as_deref());
					let in_turn: Vec<&String> = if forward { moving.iter().rev().collect() } else { moving.iter().collect() };
					for id in in_turn {
						let Some(at) = list.iter().position(|child| child == id) else { continue };
						let next = if forward { at + 1 } else { at.wrapping_sub(1) };
						if next < list.len() && !moving.contains(&list[next]) {
							list.swap(at, next);
							edits.push(Edit::Place { id: id.clone(), parent: parent.clone(), index: next });
						}
					}
				}
			}
		}
		Ok((changed(edits), Value::Null))
	}

	/// Align: several items to the box round them; one item to the item it is in.
	pub(crate) fn align(&mut self, view: &View, align: Align) -> Done {
		let ids = self.selected_tops(view);
		let boxes: Vec<Rect> = ids.iter().filter_map(|id| find(view.scene, id)).map(|found| found.bounds()).collect();
		let target = match boxes.as_slice() {
			[] => None,
			[_] => ids.first().and_then(|id| find(view.scene, id)).and_then(|found| found.parent()).map(|parent| parent.bounds()),
			several => several.iter().copied().reduce(|all, bounds| all.union(&bounds)),
		};
		let Some(target) = target else { return Err("Select two items or more, or one inside a frame".into()) };
		let edits = shift_edits(view, &ids, |found| {
			let bounds = found.bounds();
			match align {
				Align::Left => (target.x - bounds.x, 0.0),
				Align::Center => (target.cx() - bounds.cx(), 0.0),
				Align::Right => (target.right() - bounds.right(), 0.0),
				Align::Top => (0.0, target.y - bounds.y),
				Align::Middle => (0.0, target.cy() - bounds.cy()),
				Align::Bottom => (0.0, target.bottom() - bounds.bottom()),
			}
		});
		Ok((changed(edits), Value::Null))
	}

	/// Distribute: the gaps between three items or more are made the same, the outer two staying.
	pub(crate) fn distribute(&mut self, view: &View, across: bool) -> Done {
		let ids = self.selected_tops(view);
		let mut boxes: Vec<(String, Rect)> = ids.iter().filter_map(|id| find(view.scene, id)).map(|found| (found.id().to_string(), found.bounds())).collect();
		if boxes.len() < 3 {
			return Err("Select three items or more".into());
		}
		let start = |rect: &Rect| if across { rect.x } else { rect.y };
		let size = |rect: &Rect| if across { rect.w } else { rect.h };
		boxes.sort_by(|first, second| (start(&first.1) + size(&first.1) / 2.0).total_cmp(&(start(&second.1) + size(&second.1) / 2.0)));
		let (first, last) = (boxes[0].1, boxes[boxes.len() - 1].1);
		let filled: f64 = boxes.iter().map(|(_, rect)| size(rect)).sum();
		let gap = (start(&last) + size(&last) - start(&first) - filled) / (boxes.len() - 1) as f64;
		let mut next = start(&first);
		let mut steps: Vec<(String, f64)> = Vec::new();
		for (id, rect) in &boxes {
			steps.push((id.clone(), next - start(rect)));
			next += size(rect) + gap;
		}
		let edits = shift_edits(view, &ids, |found| {
			let step = steps.iter().find(|(id, _)| id == found.id()).map_or(0.0, |(_, step)| *step);
			if across { (step, 0.0) } else { (0.0, step) }
		});
		Ok((changed(edits), Value::Null))
	}
}

#[cfg(test)]
#[path = "arrange_tests.rs"]
mod tests;
