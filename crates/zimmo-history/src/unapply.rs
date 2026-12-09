//! Taking one change back out of a state that has moved on since.
//!
//! Given the state `before` a change, the state `after` it, and the state as it is `now`, these
//! give the state with that change undone wherever it still stands. Where someone changed the same
//! thing later, their work is kept and the place is named in `clashes`.
//!
//! A pen document is undone item by item, by id, so an item that moved or whose neighbours changed
//! is still found. A card is undone file by file and key by key.

use serde_json::{Map, Value};
use std::collections::HashMap;

// ---- a pen document

/// One item as it sits in a document: its own fields, its parent and its place.
struct Placed {
	parent: Option<String>,
	index: usize,
	/// The item without its children.
	fields: Map<String, Value>,
}

/// Every item with an id, by id.
fn index(document: &Value) -> HashMap<String, Placed> {
	fn walk(children: &Value, parent: Option<&str>, out: &mut HashMap<String, Placed>) {
		for (index, child) in children.as_array().into_iter().flatten().enumerate() {
			let Some(fields) = child.as_object() else { continue };
			let Some(id) = fields.get("id").and_then(Value::as_str) else { continue };
			let mut own = fields.clone();
			own.shift_remove("children");
			out.insert(id.to_string(), Placed { parent: parent.map(str::to_string), index, fields: own });
			if let Some(inner) = fields.get("children") {
				walk(inner, Some(id), out);
			}
		}
	}
	let mut out = HashMap::new();
	if let Some(children) = document.get("children") {
		walk(children, None, &mut out);
	}
	out
}

/// The list of children of an item (None: the document itself), to change.
fn children_of<'a>(document: &'a mut Value, parent: Option<&str>) -> Option<&'a mut Vec<Value>> {
	fn find<'a>(children: &'a mut Vec<Value>, id: &str) -> Option<&'a mut Value> {
		for child in children.iter_mut() {
			if child.get("id").and_then(Value::as_str) == Some(id) {
				return Some(child);
			}
			if let Some(inner) = child.get_mut("children").and_then(Value::as_array_mut) {
				if let Some(found) = find(inner, id) {
					return Some(found);
				}
			}
		}
		None
	}
	let top = document.as_object_mut()?;
	match parent {
		None => top.entry("children").or_insert_with(|| Value::Array(vec![])).as_array_mut(),
		Some(id) => {
			let item = find(top.get_mut("children")?.as_array_mut()?, id)?;
			item.as_object_mut()?.entry("children").or_insert_with(|| Value::Array(vec![])).as_array_mut()
		}
	}
}

/// The item of that id, to change.
fn find_mut<'a>(document: &'a mut Value, id: &str) -> Option<&'a mut Value> {
	fn find<'a>(children: &'a mut Vec<Value>, id: &str) -> Option<&'a mut Value> {
		let at = children.iter().position(|c| c.get("id").and_then(Value::as_str) == Some(id));
		if let Some(at) = at {
			return children.get_mut(at);
		}
		children.iter_mut().find_map(|child| child.get_mut("children").and_then(Value::as_array_mut).and_then(|inner| find(inner, id)))
	}
	find(document.get_mut("children")?.as_array_mut()?, id)
}

/// Takes an item out of the document, with everything in it.
fn take(document: &mut Value, id: &str, parent: Option<&str>) -> Option<Value> {
	let list = children_of(document, parent)?;
	let at = list.iter().position(|c| c.get("id").and_then(Value::as_str) == Some(id))?;
	Some(list.remove(at))
}

/// The item of that id, whole, in a document.
fn whole<'a>(document: &'a Value, id: &str) -> Option<&'a Value> {
	fn find<'a>(children: &'a Value, id: &str) -> Option<&'a Value> {
		for child in children.as_array().into_iter().flatten() {
			if child.get("id").and_then(Value::as_str) == Some(id) {
				return Some(child);
			}
			if let Some(found) = child.get("children").and_then(|inner| find(inner, id)) {
				return Some(found);
			}
		}
		None
	}
	find(document.get("children")?, id)
}

fn named(fields: &Map<String, Value>, id: &str) -> String {
	fields.get("name").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| id.to_string())
}

/// A pen document with one change taken back.
pub fn from_pen(before: &Value, after: &Value, mut now: Value, clashes: &mut Vec<String>) -> Value {
	let (was, became) = (index(before), index(after));

	// what the change added goes, unless someone changed it since
	let mut added: Vec<&String> = became.keys().filter(|id| !was.contains_key(*id)).collect();
	added.sort();
	for id in added {
		let current = index(&now);
		let Some(here) = current.get(id) else { continue };
		// an item added inside another added item goes with it
		if here.parent.as_ref().is_some_and(|p| became.contains_key(p) && !was.contains_key(p)) {
			continue;
		}
		if here.fields != became[id].fields {
			clashes.push(format!("{} was changed since and is kept", named(&here.fields, id)));
			continue;
		}
		take(&mut now, id, here.parent.as_deref());
	}

	// what the change removed comes back where it was, if its parent is still there
	let mut removed: Vec<&String> = was.keys().filter(|id| !became.contains_key(*id)).collect();
	removed.sort_by_key(|id| was[*id].index);
	for id in removed {
		let current = index(&now);
		if current.contains_key(id) {
			continue;
		}
		let placed = &was[id];
		// an item removed with its parent comes back inside it
		if placed.parent.as_ref().is_some_and(|p| !became.contains_key(p)) {
			continue;
		}
		let Some(item) = whole(before, id).cloned() else { continue };
		if placed.parent.as_ref().is_some_and(|p| !current.contains_key(p)) {
			clashes.push(format!("{} could not be put back: what held it is gone", named(&placed.fields, id)));
			continue;
		}
		if let Some(list) = children_of(&mut now, placed.parent.as_deref()) {
			list.insert(placed.index.min(list.len()), item);
		}
	}

	// what the change changed goes back field by field, where the field still is as the change left it
	let mut kept: Vec<&String> = became.keys().filter(|id| was.contains_key(*id)).collect();
	kept.sort();
	for id in &kept {
		let (old, new) = (&was[*id], &became[*id]);
		if old.fields == new.fields {
			continue;
		}
		let current = index(&now);
		let Some(here) = current.get(*id) else {
			clashes.push(format!("{} was removed since", named(&new.fields, id)));
			continue;
		};
		let mut fields = here.fields.clone();
		let keys: Vec<&String> = old.fields.keys().chain(new.fields.keys().filter(|k| !old.fields.contains_key(*k))).collect();
		for key in keys {
			if old.fields.get(key) == new.fields.get(key) {
				continue;
			}
			if here.fields.get(key) != new.fields.get(key) {
				clashes.push(format!("{}: {key} was changed since and is kept", named(&here.fields, id)));
				continue;
			}
			match old.fields.get(key) {
				Some(value) => fields.insert(key.clone(), value.clone()),
				None => fields.shift_remove(key),
			};
		}
		if let Some(item) = find_mut(&mut now, id).and_then(Value::as_object_mut) {
			let inner = item.shift_remove("children");
			*item = fields;
			if let Some(inner) = inner {
				item.insert("children".to_string(), inner);
			}
		}
	}

	// what the change moved to another frame goes back, if it is still where the change put it
	for id in &kept {
		let (old, new) = (&was[*id], &became[*id]);
		if old.parent == new.parent {
			continue;
		}
		let current = index(&now);
		let Some(here) = current.get(*id) else { continue };
		if here.parent != new.parent {
			clashes.push(format!("{} was moved since and stays where it is", named(&here.fields, id)));
			continue;
		}
		if old.parent.as_ref().is_some_and(|p| !current.contains_key(p)) {
			clashes.push(format!("{} could not be moved back: what held it is gone", named(&here.fields, id)));
			continue;
		}
		if let Some(item) = take(&mut now, id, here.parent.as_deref()) {
			if let Some(list) = children_of(&mut now, old.parent.as_deref()) {
				list.insert(old.index.min(list.len()), item);
			}
		}
	}

	// where the change only reordered a frame's items, they take their earlier order again
	let mut parents: Vec<Option<String>> = was.values().map(|p| p.parent.clone()).collect();
	parents.sort();
	parents.dedup();
	for parent in parents {
		let in_order = |placed: &HashMap<String, Placed>, other: &HashMap<String, Placed>| -> Vec<String> {
			let mut ids: Vec<(&String, usize)> =
				placed.iter().filter(|(id, p)| p.parent == parent && other.get(*id).is_some_and(|o| o.parent == parent)).map(|(id, p)| (id, p.index)).collect();
			ids.sort_by_key(|(_, at)| *at);
			ids.into_iter().map(|(id, _)| id.clone()).collect()
		};
		let (earlier, later) = (in_order(&was, &became), in_order(&became, &was));
		if earlier == later {
			continue;
		}
		let Some(list) = children_of(&mut now, parent.as_deref()) else { continue };
		let id_of = |item: &Value| item.get("id").and_then(Value::as_str).map(str::to_string);
		let places: Vec<usize> = list.iter().enumerate().filter(|(_, item)| id_of(item).is_some_and(|id| earlier.contains(&id))).map(|(at, _)| at).collect();
		let mut items: Vec<Value> = places.iter().map(|at| list[*at].clone()).collect();
		items.sort_by_key(|item| earlier.iter().position(|id| Some(id) == id_of(item).as_ref()));
		for (at, item) in places.into_iter().zip(items) {
			list[at] = item;
		}
	}

	// the document's own fields (variables, themes)
	if let (Some(old), Some(new), Some(current)) = (before.as_object(), after.as_object(), now.as_object_mut()) {
		back_by_key(old, new, current, "", &["children"], clashes);
	}
	now
}

// ---- a card

/// A card with one change taken back: its files and its state, key by key.
pub fn from_card(before: &Value, after: &Value, mut now: Value, clashes: &mut Vec<String>) -> Value {
	let empty = Map::new();
	for part in ["files", "state"] {
		let old = before.get(part).and_then(Value::as_object).unwrap_or(&empty);
		let new = after.get(part).and_then(Value::as_object).unwrap_or(&empty);
		let Some(current) = now.get_mut(part).and_then(Value::as_object_mut) else { continue };
		back_by_key(old, new, current, if part == "files" { "" } else { "state " }, &[], clashes);
	}
	now
}

/// Sets each key the change touched back to what it was, where it still is as the change left it.
fn back_by_key(old: &Map<String, Value>, new: &Map<String, Value>, current: &mut Map<String, Value>, what: &str, skip: &[&str], clashes: &mut Vec<String>) {
	let keys: Vec<String> = old.keys().chain(new.keys().filter(|k| !old.contains_key(*k))).filter(|k| !skip.contains(&k.as_str())).cloned().collect();
	for key in keys {
		if old.get(&key) == new.get(&key) {
			continue;
		}
		if current.get(&key) != new.get(&key) {
			clashes.push(format!("{what}{key} was changed since and is kept"));
			continue;
		}
		match old.get(&key) {
			Some(value) => current.insert(key, value.clone()),
			None => current.shift_remove(&key),
		};
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	fn pen(children: Value) -> Value {
		json!({ "version": "2.26", "children": children })
	}

	#[test]
	fn an_added_item_goes_and_later_work_stays() {
		let before = pen(json!([{ "id": "a", "type": "text", "content": "A" }]));
		let after = pen(json!([{ "id": "a", "type": "text", "content": "A" }, { "id": "b", "type": "text", "content": "B" }]));
		let now = pen(
			json!([{ "id": "a", "type": "text", "content": "A" }, { "id": "b", "type": "text", "content": "B" }, { "id": "c", "type": "text", "content": "C" }]),
		);
		let mut clashes = vec![];
		let undone = from_pen(&before, &after, now, &mut clashes);
		assert_eq!(undone, pen(json!([{ "id": "a", "type": "text", "content": "A" }, { "id": "c", "type": "text", "content": "C" }])));
		assert!(clashes.is_empty());
	}

	#[test]
	fn an_added_item_changed_since_is_kept_and_named() {
		let before = pen(json!([]));
		let after = pen(json!([{ "id": "b", "type": "text", "name": "Price", "content": "B" }]));
		let now = pen(json!([{ "id": "b", "type": "text", "name": "Price", "content": "B, by hand" }]));
		let mut clashes = vec![];
		let undone = from_pen(&before, &after, now.clone(), &mut clashes);
		assert_eq!(undone, now);
		assert_eq!(clashes, vec!["Price was changed since and is kept"]);
	}

	#[test]
	fn a_removed_item_comes_back_with_what_was_in_it() {
		let frame = json!({ "id": "f", "type": "frame", "children": [{ "id": "t", "type": "text", "content": "in" }] });
		let before = pen(json!([{ "id": "a", "type": "text" }, frame, { "id": "z", "type": "text" }]));
		let after = pen(json!([{ "id": "a", "type": "text" }, { "id": "z", "type": "text" }]));
		let mut clashes = vec![];
		let undone = from_pen(&before, &after, after.clone(), &mut clashes);
		assert_eq!(undone, before);
		assert!(clashes.is_empty());
	}

	#[test]
	fn a_field_goes_back_unless_someone_set_it_since() {
		let before = pen(json!([{ "id": "a", "type": "rectangle", "x": 0, "fill": "red" }]));
		let after = pen(json!([{ "id": "a", "type": "rectangle", "x": 100, "fill": "blue" }]));
		let now = pen(json!([{ "id": "a", "type": "rectangle", "x": 100, "fill": "green" }]));
		let mut clashes = vec![];
		let undone = from_pen(&before, &after, now, &mut clashes);
		assert_eq!(undone, pen(json!([{ "id": "a", "type": "rectangle", "x": 0, "fill": "green" }])));
		assert_eq!(clashes.len(), 1);
		assert!(clashes[0].contains("fill"));
	}

	#[test]
	fn a_moved_item_goes_back_to_its_frame() {
		let before = pen(json!([{ "id": "f", "type": "frame", "children": [{ "id": "t", "type": "text" }] }]));
		let after = pen(json!([{ "id": "f", "type": "frame", "children": [] }, { "id": "t", "type": "text" }]));
		let mut clashes = vec![];
		let undone = from_pen(&before, &after, after.clone(), &mut clashes);
		assert_eq!(undone, before);
	}

	#[test]
	fn a_reorder_is_undone_among_the_items_that_were_there() {
		let item = |id: &str| json!({ "id": id, "type": "text" });
		let before = pen(json!([item("a"), item("b"), item("c")]));
		let after = pen(json!([item("c"), item("a"), item("b")]));
		let now = pen(json!([item("c"), item("a"), item("new"), item("b")]));
		let mut clashes = vec![];
		let undone = from_pen(&before, &after, now, &mut clashes);
		assert_eq!(undone, pen(json!([item("a"), item("b"), item("new"), item("c")])));
	}

	#[test]
	fn a_cards_file_and_key_go_back_where_they_still_stand() {
		let before = json!({ "files": { "index.html": "one" }, "state": { "plan": "Solo" } });
		let after = json!({ "files": { "index.html": "two", "chart.js": "draw()" }, "state": { "plan": "Team" } });
		let now = json!({ "files": { "index.html": "two", "chart.js": "draw()" }, "state": { "plan": "Business" } });
		let mut clashes = vec![];
		let undone = from_card(&before, &after, now, &mut clashes);
		assert_eq!(undone, json!({ "files": { "index.html": "one" }, "state": { "plan": "Business" } }));
		assert_eq!(clashes, vec!["state plan was changed since and is kept"]);
	}
}
