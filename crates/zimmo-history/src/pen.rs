//! A pen document as plain JSON: its items by id, and the edits that change it.
//!
//! An `Edit` names an item by its pen id, never by where it sits, so the same edit means the same
//! thing to the history (a Loro tree), to the engine's own copy of the document, and to a file on
//! disk. `diff` gives the edits that turn one document into another; it is how a file edited by
//! hand, a restored version and another machine's changes all reach whoever mirrors the canvas.

use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

/// One change to a canvas.
#[derive(Clone, Debug, PartialEq)]
pub enum Edit {
	/// A new item with its own fields (`type` and `id` among them, `children` never), under
	/// `parent` (None: the canvas itself) at a place among its children.
	Insert { id: String, parent: Option<String>, index: usize, fields: Map<String, Value> },
	/// An item and everything in it.
	Remove { id: String },
	/// One field of an item; None takes it away.
	Set { id: String, key: String, value: Option<Value> },
	/// A new parent, or a new place among the same parent's children.
	Place { id: String, parent: Option<String>, index: usize },
	/// One of the document's own fields: version, variables, themes.
	SetMeta { key: String, value: Option<Value> },
}

/// Makes every whole number an integer, all the way down, so 120.0 from one writer and 120 from
/// another are the same value and never read as a change.
pub fn normalize(value: &mut Value) {
	match value {
		Value::Number(n) => {
			if let Some(f) = n.as_f64().filter(|f| n.as_i64().is_none() && n.as_u64().is_none() && f.fract() == 0.0 && f.abs() < 9.0e15) {
				*value = Value::Number((f as i64).into());
			}
		}
		Value::Array(items) => items.iter_mut().for_each(normalize),
		Value::Object(fields) => fields.values_mut().for_each(normalize),
		_ => {}
	}
}

impl Edit {
	/// The edit with its numbers normalized.
	pub fn normalized(mut self) -> Edit {
		match &mut self {
			Edit::Insert { fields, .. } => fields.values_mut().for_each(normalize),
			Edit::Set { value: Some(value), .. } | Edit::SetMeta { value: Some(value), .. } => normalize(value),
			_ => {}
		}
		self
	}
}

/// The item types that hold children even when they hold none.
pub fn holds_children(item_type: &str) -> bool {
	matches!(item_type, "frame" | "group")
}

/// One item as it sits in a document.
struct Placed {
	parent: Option<String>,
	index: usize,
	/// The item without its children.
	fields: Map<String, Value>,
}

/// The id of an item, if it has one.
fn id_of(item: &Value) -> Option<&str> {
	item.get("id").and_then(Value::as_str)
}

/// Every item with an id, by id, and the ids in document order (parents before their children).
fn index(document: &Value) -> (HashMap<String, Placed>, Vec<String>) {
	fn walk(children: &Value, parent: Option<&str>, items: &mut HashMap<String, Placed>, order: &mut Vec<String>) {
		for (index, child) in children.as_array().into_iter().flatten().enumerate() {
			let (Some(fields), Some(id)) = (child.as_object(), id_of(child)) else { continue };
			let mut own = fields.clone();
			own.shift_remove("children");
			items.insert(id.to_string(), Placed { parent: parent.map(str::to_string), index, fields: own });
			order.push(id.to_string());
			if let Some(inner) = fields.get("children") {
				walk(inner, Some(id), items, order);
			}
		}
	}
	let (mut items, mut order) = (HashMap::new(), vec![]);
	if let Some(children) = document.get("children") {
		walk(children, None, &mut items, &mut order);
	}
	(items, order)
}

/// Gives every item an id: its own, else one made from its name or its type. An id already taken
/// gets a number. Answers true when it had to make any.
pub fn ensure_ids(document: &mut Value) -> bool {
	fn slug(words: &str) -> String {
		let mut out = String::new();
		for c in words.chars() {
			if c.is_alphanumeric() {
				out.extend(c.to_lowercase());
			} else if !out.ends_with('-') && !out.is_empty() {
				out.push('-');
			}
		}
		out.trim_end_matches('-').chars().take(48).collect()
	}
	fn collect(children: &Value, taken: &mut HashSet<String>) {
		for child in children.as_array().into_iter().flatten() {
			if let Some(id) = id_of(child) {
				taken.insert(id.to_string());
			}
			if let Some(inner) = child.get("children") {
				collect(inner, taken);
			}
		}
	}
	fn fill(children: &mut Value, taken: &mut HashSet<String>, seen: &mut HashSet<String>, made: &mut bool) {
		for child in children.as_array_mut().into_iter().flatten() {
			let Some(fields) = child.as_object_mut() else { continue };
			let own = fields.get("id").and_then(Value::as_str).filter(|id| !id.is_empty() && !id.contains('/')).map(str::to_string);
			// an id met twice in one document is given anew the second time
			let keep = own.as_ref().is_some_and(|id| seen.insert(id.clone()));
			if !keep {
				let base = fields
					.get("name")
					.and_then(Value::as_str)
					.map(slug)
					.filter(|s| !s.is_empty())
					.unwrap_or_else(|| fields.get("type").and_then(Value::as_str).unwrap_or("item").to_string());
				let mut id = base.clone();
				let mut n = 2;
				while taken.contains(&id) || seen.contains(&id) {
					id = format!("{base}-{n}");
					n += 1;
				}
				taken.insert(id.clone());
				seen.insert(id.clone());
				fields.insert("id".to_string(), Value::String(id));
				*made = true;
			}
			if let Some(inner) = fields.get_mut("children") {
				fill(inner, taken, seen, made);
			}
		}
	}
	let (mut taken, mut seen, mut made) = (HashSet::new(), HashSet::new(), false);
	if let Some(children) = document.get("children") {
		collect(children, &mut taken);
	}
	if let Some(children) = document.get_mut("children") {
		fill(children, &mut taken, &mut seen, &mut made);
	}
	made
}

// ---- changing a document held as JSON

/// The list of children of an item (None: the document itself).
fn children_of<'a>(document: &'a mut Value, parent: Option<&str>) -> Option<&'a mut Vec<Value>> {
	let top = document.as_object_mut()?;
	match parent {
		None => top.entry("children").or_insert_with(|| Value::Array(vec![])).as_array_mut(),
		Some(id) => {
			let item = find_mut(top.get_mut("children")?.as_array_mut()?, id)?;
			item.as_object_mut()?.entry("children").or_insert_with(|| Value::Array(vec![])).as_array_mut()
		}
	}
}

fn find_mut<'a>(children: &'a mut [Value], id: &str) -> Option<&'a mut Value> {
	if let Some(at) = children.iter().position(|c| id_of(c) == Some(id)) {
		return children.get_mut(at);
	}
	children.iter_mut().find_map(|child| child.get_mut("children").and_then(Value::as_array_mut).and_then(|inner| find_mut(inner, id)))
}

/// The item of that id, whole.
pub fn find<'a>(document: &'a Value, id: &str) -> Option<&'a Value> {
	fn walk<'a>(children: &'a Value, id: &str) -> Option<&'a Value> {
		for child in children.as_array().into_iter().flatten() {
			if id_of(child) == Some(id) {
				return Some(child);
			}
			if let Some(found) = child.get("children").and_then(|inner| walk(inner, id)) {
				return Some(found);
			}
		}
		None
	}
	walk(document.get("children")?, id)
}

/// The parent of an item (None: the document itself) and its place there. None when there is no such item.
pub fn place_of(document: &Value, id: &str) -> Option<(Option<String>, usize)> {
	let (items, _) = index(document);
	items.get(id).map(|p| (p.parent.clone(), p.index))
}

/// Takes an item out of wherever it is, with everything in it.
fn take(document: &mut Value, id: &str) -> Option<Value> {
	fn walk(children: &mut Vec<Value>, id: &str) -> Option<Value> {
		if let Some(at) = children.iter().position(|c| id_of(c) == Some(id)) {
			return Some(children.remove(at));
		}
		children.iter_mut().find_map(|child| child.get_mut("children").and_then(Value::as_array_mut).and_then(|inner| walk(inner, id)))
	}
	walk(document.get_mut("children")?.as_array_mut()?, id)
}

/// An item that is not a frame or a group keeps a list of children only while it holds some: once
/// its last child is gone, so is the list.
fn tidy(document: &mut Value, parent: Option<&str>) {
	let Some(item) =
		parent.and_then(|id| document.get_mut("children").and_then(Value::as_array_mut).and_then(|list| find_mut(list, id))).and_then(Value::as_object_mut)
	else {
		return;
	};
	let holds = item.get("type").and_then(Value::as_str).is_some_and(holds_children);
	if !holds && item.get("children").and_then(Value::as_array).is_some_and(Vec::is_empty) {
		item.shift_remove("children");
	}
}

/// Applies edits to a document held as JSON. The error names the edit that could not be applied.
pub fn apply(document: &mut Value, edits: &[Edit]) -> Result<(), String> {
	for edit in edits {
		match edit {
			Edit::Insert { id, parent, index, fields } => {
				if find(document, id).is_some() {
					return Err(format!("There is already an item {id}"));
				}
				let mut item = fields.clone();
				item.insert("id".to_string(), Value::String(id.clone()));
				if item.get("type").and_then(Value::as_str).is_some_and(holds_children) {
					item.insert("children".to_string(), Value::Array(vec![]));
				}
				let list = children_of(document, parent.as_deref())
					.ok_or_else(|| format!("There is no item {} to put {id} in", parent.clone().unwrap_or_default()))?;
				list.insert((*index).min(list.len()), Value::Object(item));
			}
			Edit::Remove { id } => {
				let held_by = place_of(document, id).and_then(|(parent, _)| parent);
				take(document, id).ok_or_else(|| format!("There is no item {id} to remove"))?;
				tidy(document, held_by.as_deref());
			}
			Edit::Set { id, key, value } => {
				if key == "children" || key == "id" {
					return Err(format!("{key} is not a field that can be set"));
				}
				let list = document.get_mut("children").and_then(Value::as_array_mut).ok_or("The document has no items")?;
				let item = find_mut(list, id).and_then(Value::as_object_mut).ok_or_else(|| format!("There is no item {id}"))?;
				match value {
					Some(value) => item.insert(key.clone(), value.clone()),
					None => item.shift_remove(key),
				};
				// a list of children comes and goes with the kind of item that keeps one
				if key == "type" {
					let holds = item.get("type").and_then(Value::as_str).is_some_and(holds_children);
					let empty = item.get("children").and_then(Value::as_array).is_none_or(Vec::is_empty);
					if holds && !item.contains_key("children") {
						item.insert("children".to_string(), Value::Array(vec![]));
					} else if !holds && empty {
						item.shift_remove("children");
					}
				}
			}
			Edit::Place { id, parent, index } => {
				if parent.as_deref() == Some(id.as_str()) || parent.as_deref().is_some_and(|p| find(document, id).is_some_and(|item| find(item, p).is_some())) {
					return Err(format!("{id} cannot be put inside itself"));
				}
				if parent.as_deref().is_some_and(|p| find(document, p).is_none()) {
					return Err(format!("There is no item {} to put {id} in", parent.clone().unwrap_or_default()));
				}
				let held_by = place_of(document, id).and_then(|(parent, _)| parent);
				let item = take(document, id).ok_or_else(|| format!("There is no item {id} to move"))?;
				let list = children_of(document, parent.as_deref()).ok_or("The parent is gone")?;
				list.insert((*index).min(list.len()), item);
				if held_by != *parent {
					tidy(document, held_by.as_deref());
				}
			}
			Edit::SetMeta { key, value } => {
				if key == "children" {
					return Err("children is not a field of the document that can be set".into());
				}
				let top = document.as_object_mut().ok_or("The document is not an object")?;
				match value {
					Some(value) => top.insert(key.clone(), value.clone()),
					None => top.shift_remove(key),
				};
			}
		}
	}
	Ok(())
}

// ---- what turns one document into another

/// The edits that still apply to a document, in order, each on what the ones before left: edits
/// worked out against another version of it lose those whose item, or the item they go into, is
/// gone here, or that would put an item in itself.
pub fn still_apply(document: &Value, edits: Vec<Edit>) -> Vec<Edit> {
	let mut work = document.clone();
	edits.into_iter().filter(|edit| apply(&mut work, std::slice::from_ref(edit)).is_ok()).collect()
}

/// The edits that turn `before` into `after`, item by item, by id. Applied in order they give
/// `after` exactly, as long as every item in both has an id (`ensure_ids`).
pub fn diff(before: &Value, after: &Value) -> Vec<Edit> {
	let (was, _) = index(before);
	let (becomes, order) = index(after);
	let mut edits = vec![];
	let mut work = before.clone();
	let push = |edit: Edit, work: &mut Value, edits: &mut Vec<Edit>| {
		if apply(work, std::slice::from_ref(&edit)).is_ok() {
			edits.push(edit);
		}
	};

	// the document's own fields
	let empty = Map::new();
	let (old_top, new_top) = (before.as_object().unwrap_or(&empty), after.as_object().unwrap_or(&empty));
	for key in old_top.keys().filter(|k| *k != "children" && !new_top.contains_key(*k)) {
		push(Edit::SetMeta { key: key.clone(), value: None }, &mut work, &mut edits);
	}
	for (key, value) in new_top.iter().filter(|(k, v)| *k != "children" && old_top.get(*k) != Some(v)) {
		push(Edit::SetMeta { key: key.clone(), value: Some(value.clone()) }, &mut work, &mut edits);
	}

	// new items go in and kept items take their new fields, parents before their children
	for id in &order {
		let new = &becomes[id];
		match was.get(id) {
			None => {
				let mut fields = new.fields.clone();
				fields.shift_remove("id");
				push(Edit::Insert { id: id.clone(), parent: new.parent.clone(), index: new.index, fields }, &mut work, &mut edits);
			}
			Some(old) => {
				for key in old.fields.keys().filter(|k| !new.fields.contains_key(*k)) {
					push(Edit::Set { id: id.clone(), key: key.clone(), value: None }, &mut work, &mut edits);
				}
				for (key, value) in new.fields.iter().filter(|(k, v)| *k != "id" && old.fields.get(*k) != Some(v)) {
					push(Edit::Set { id: id.clone(), key: key.clone(), value: Some(value.clone()) }, &mut work, &mut edits);
				}
			}
		}
	}

	// kept items that changed parent move out before anything is removed, so none is lost with what held it
	for id in &order {
		if let (Some(old), new) = (was.get(id), &becomes[id])
			&& old.parent != new.parent
		{
			push(Edit::Place { id: id.clone(), parent: new.parent.clone(), index: new.index }, &mut work, &mut edits);
		}
	}

	// what is gone goes, the outermost of each removed group once
	let mut gone: Vec<&String> = was.keys().filter(|id| !becomes.contains_key(*id)).collect();
	gone.sort_by_key(|id| was[*id].index);
	for id in gone {
		if was[id].parent.as_ref().is_some_and(|p| !becomes.contains_key(p)) {
			continue;
		}
		push(Edit::Remove { id: id.clone() }, &mut work, &mut edits);
	}

	// then every list of children takes the order it has in `after`
	let mut parents: Vec<Option<String>> = vec![None];
	parents.extend(order.iter().cloned().map(Some));
	for parent in parents {
		let wanted: Vec<String> = match &parent {
			None => after.get("children"),
			Some(id) => find(after, id).and_then(|item| item.get("children")),
		}
		.and_then(Value::as_array)
		.map(|list| list.iter().filter_map(id_of).map(str::to_string).collect())
		.unwrap_or_default();
		for (at, id) in wanted.iter().enumerate() {
			let here = children_of(&mut work, parent.as_deref()).and_then(|list| list.get(at).and_then(id_of).map(str::to_string));
			if here.as_deref() != Some(id.as_str()) {
				push(Edit::Place { id: id.clone(), parent: parent.clone(), index: at }, &mut work, &mut edits);
			}
		}
	}
	edits
}

/// What a list of edits did, in a few words.
pub fn summarize(edits: &[Edit]) -> String {
	let mut changed: HashSet<&str> = HashSet::new();
	let (mut added, mut removed, mut moved) = (0, 0, 0);
	let mut inserted: HashSet<&str> = HashSet::new();
	for edit in edits {
		match edit {
			Edit::Insert { id, .. } => {
				added += 1;
				inserted.insert(id);
			}
			Edit::Remove { .. } => removed += 1,
			Edit::Place { id, .. } if !inserted.contains(id.as_str()) => moved += 1,
			Edit::Set { id, .. } if !inserted.contains(id.as_str()) => {
				changed.insert(id);
			}
			Edit::SetMeta { .. } => {
				changed.insert("");
			}
			_ => {}
		}
	}
	let count = |n: usize| if n == 1 { "1 item".to_string() } else { format!("{n} items") };
	let mut parts = vec![];
	if added > 0 {
		parts.push(format!("{} added", count(added)));
	}
	if removed > 0 {
		parts.push(format!("{} removed", count(removed)));
	}
	if moved > 0 {
		parts.push(format!("{} moved", count(moved)));
	}
	if !changed.is_empty() {
		parts.push(format!("{} changed", count(changed.len())));
	}
	if parts.is_empty() { "No change".to_string() } else { parts.join(", ") }
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	fn pen(children: Value) -> Value {
		json!({ "version": "2.26", "children": children })
	}

	fn turns_into(before: Value, after: Value) -> Vec<Edit> {
		let edits = diff(&before, &after);
		let mut work = before;
		apply(&mut work, &edits).unwrap();
		assert_eq!(work, after, "the edits did not give the document asked for: {edits:#?}");
		edits
	}

	#[test]
	fn a_new_item_a_changed_field_and_a_removed_item() {
		let before = pen(json!([{ "id": "a", "type": "text", "content": "A", "x": 0 }, { "id": "b", "type": "text" }]));
		let after = pen(json!([{ "id": "a", "type": "text", "content": "A", "x": 40 }, { "id": "c", "type": "rectangle", "width": 10 }]));
		let edits = turns_into(before, after);
		assert_eq!(edits.len(), 3);
		assert_eq!(summarize(&edits), "1 item added, 1 item removed, 1 item changed");
	}

	#[test]
	fn a_frame_comes_with_what_is_in_it_and_keeps_an_empty_list() {
		let before = pen(json!([]));
		let after = pen(json!([{ "id": "f", "type": "frame", "children": [{ "id": "g", "type": "group", "children": [] }, { "id": "t", "type": "text" }] }]));
		turns_into(before, after);
	}

	#[test]
	fn an_item_moved_out_of_a_frame_that_is_then_removed_is_not_lost() {
		let before = pen(json!([{ "id": "f", "type": "frame", "children": [{ "id": "t", "type": "text", "content": "keep me" }] }]));
		let after = pen(json!([{ "id": "t", "type": "text", "content": "keep me" }]));
		let edits = turns_into(before, after);
		assert!(matches!(edits[0], Edit::Place { .. }), "{edits:?}");
	}

	#[test]
	fn a_reorder_is_places_only() {
		let item = |id: &str| json!({ "id": id, "type": "text" });
		let edits = turns_into(pen(json!([item("a"), item("b"), item("c")])), pen(json!([item("c"), item("a"), item("b")])));
		assert!(edits.iter().all(|e| matches!(e, Edit::Place { .. })));
	}

	#[test]
	fn the_documents_own_fields_are_edits_too() {
		let before = json!({ "version": "2.25", "themes": { "mode": ["light"] }, "children": [] });
		let after = json!({ "version": "2.26", "variables": { "ink": "#111" }, "children": [] });
		assert_eq!(turns_into(before, after).len(), 3);
	}

	#[test]
	fn many_shuffles_all_come_out_exact() {
		// a small generator with a fixed seed: the same documents every run
		let mut seed = 7u64;
		let mut next = move |n: u64| {
			seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
			(seed >> 33) % n
		};
		let ids: Vec<String> = (0..12).map(|i| format!("i{i}")).collect();
		let build = |next: &mut dyn FnMut(u64) -> u64| {
			let mut top: Vec<Value> = vec![];
			for id in &ids {
				if next(5) == 0 {
					continue; // this item is not in this document
				}
				let frame = next(3) == 0;
				let mut item = json!({ "id": id, "type": if frame { "frame" } else { "text" }, "x": next(4) });
				if frame {
					item["children"] = json!([]);
				}
				let frames: Vec<usize> = top.iter().enumerate().filter(|(_, t)| t["type"] == "frame").map(|(i, _)| i).collect();
				if !frames.is_empty() && next(2) == 0 {
					let into = frames[next(frames.len() as u64) as usize];
					top[into]["children"].as_array_mut().unwrap().push(item);
				} else {
					let place = next(top.len() as u64 + 1) as usize;
					top.insert(place, item);
				}
			}
			pen(Value::Array(top))
		};
		for _ in 0..200 {
			let (before, after) = (build(&mut next), build(&mut next));
			turns_into(before, after);
		}
	}

	#[test]
	fn every_item_gets_an_id_and_none_twice() {
		let mut document = pen(
			json!([{ "type": "text", "name": "Price label" }, { "type": "text", "name": "Price label" }, { "id": "kept", "type": "frame", "children": [{ "type": "rectangle" }, { "id": "kept", "type": "text" }] }]),
		);
		assert!(ensure_ids(&mut document));
		let ids: Vec<&str> = vec![
			&document["children"][0],
			&document["children"][1],
			&document["children"][2],
			&document["children"][2]["children"][0],
			&document["children"][2]["children"][1],
		]
		.into_iter()
		.map(|i| i["id"].as_str().unwrap())
		.collect();
		assert_eq!(ids, vec!["price-label", "price-label-2", "kept", "rectangle", "text"]);
		assert!(!ensure_ids(&mut document), "nothing more to give");
	}

	#[test]
	fn an_item_cannot_go_inside_itself() {
		let mut document = pen(json!([{ "id": "f", "type": "frame", "children": [{ "id": "g", "type": "frame", "children": [] }] }]));
		assert!(apply(&mut document, &[Edit::Place { id: "f".into(), parent: Some("g".into()), index: 0 }]).is_err());
	}
}
