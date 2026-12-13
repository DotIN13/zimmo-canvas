//! Arrows on the core's side (spec 7.3, B.8). An arrow is a pen `path` whose metadata says what it
//! joins; the line it is drawn with is baked into its own `geometry`, `x`, `y`, `width` and
//! `height` by the engine's one function (`engine_scene::connectors`), here for an agent's insert or
//! move and for a file edited by hand, as the page's editor does it for the person.
//!
//! Also here: the upgrade of the links that files before version 0.10 drew as arrows (each becomes
//! an arrow item just above its source, in one change named "arrows become items"), and the answer
//! that refuses a link written with `show: "arrow"`.

use engine_doc::Document;
use engine_scene::Scene;
use engine_scene::layout::Estimate;
use engine_scene::links::item_named;
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use zimmo_history::{Edit, pen};

/// What a call that writes a link with `show: "arrow"` is told (B.8).
pub const ARROW_IS_AN_ITEM: &str = "A link is not shown as an arrow any more: an arrow is an item of its own. Insert { \"type\": \"path\", \"metadata\": { \"type\": \"arrow\", \"start\": { \"item\": \"<id>\" }, \"end\": { \"item\": \"<id>\" } } }; the core draws its line.";

/// The ink of an arrow that names none (B.8's example).
pub const INK: &str = "#64748b";

/// The summary of the change that upgrades old arrow links.
pub const UPGRADE: &str = "arrows become items";

/// Whether a document holds any arrow item.
pub fn any_arrow(pen: &Value) -> bool {
	fn walk(item: &Value) -> bool {
		engine_scene::connectors::is_arrow(item) || item.get("children").and_then(Value::as_array).is_some_and(|list| list.iter().any(walk))
	}
	walk(pen)
}

/// The edits that write into each arrow the line it is drawn with, where the document does not say
/// it yet. The boxes are laid out as the engine lays them out; words are measured roughly, so an
/// arrow joined to a text may be baked again, to the letter, by the page that next draws it.
pub fn bake(pen: &Value) -> Vec<Edit> {
	if !any_arrow(pen) {
		return Vec::new();
	}
	let Ok(document) = Document::from_json(pen.clone()) else { return Vec::new() };
	let scene = Scene::new(&document, false, &Estimate);
	scene
		.unbaked
		.iter()
		.flat_map(|(id, fields)| fields.iter().map(move |(key, value)| Edit::Set { id: id.clone(), key: (*key).to_owned(), value: Some(value.clone()) }))
		.map(Edit::normalized)
		.collect()
}

/// The edits made with `edits`, followed by the bake of the arrows they move: one change.
pub fn with_baked(pen: &Value, mut edits: Vec<Edit>) -> Vec<Edit> {
	if edits.is_empty() {
		return edits;
	}
	// an arrow inserted with its ends alone is drawn in B.8's ink unless it says otherwise
	for edit in edits.iter_mut() {
		if let Edit::Insert { fields, .. } = edit
			&& engine_scene::connectors::is_arrow(&*fields)
			&& !fields.contains_key("stroke")
		{
			fields.insert("stroke".into(), json!(INK));
			fields.entry("strokeWidth").or_insert(json!(engine_scene::connectors::STROKE));
		}
	}
	let mut after = pen.clone();
	if pen::apply(&mut after, &edits).is_ok() {
		edits.extend(bake(&after));
	}
	edits
}

/// The links an old file drew as arrows: a link with `show: "arrow"`, or with no `show`, to an item
/// of this canvas. Each becomes an arrow item just above its source, from the source to the item
/// it named, with the link's label; the link itself goes.
pub fn upgrade(pen: &Value, canvas: &str) -> Vec<Edit> {
	let mut ids = HashSet::new();
	collect_ids(pen, &mut ids);
	let mut edits = Vec::new();
	upgrade_in(pen, None, canvas, &mut ids, &mut edits);
	edits
}

fn collect_ids(item: &Value, ids: &mut HashSet<String>) {
	if let Some(id) = item.get("id").and_then(Value::as_str) {
		ids.insert(id.to_owned());
	}
	for child in item.get("children").and_then(Value::as_array).into_iter().flatten() {
		collect_ids(child, ids);
	}
}

fn upgrade_in(parent: &Value, parent_id: Option<&str>, canvas: &str, ids: &mut HashSet<String>, edits: &mut Vec<Edit>) {
	let Some(children) = parent.get("children").and_then(Value::as_array) else { return };
	// the places shift as arrows are put in: count those already put before each source
	let mut put = 0;
	for (index, child) in children.iter().enumerate() {
		let Some(source) = child.get("id").and_then(Value::as_str) else { continue };
		if let Some(links) = child.get("links").and_then(Value::as_array) {
			let mut kept = Vec::new();
			let mut made = Vec::new();
			for link in links {
				let href = link.get("href").and_then(Value::as_str).unwrap_or_default();
				let show = link.get("show").and_then(Value::as_str);
				let target = item_named(href, canvas).filter(|id| ids.contains(*id) && *id != source);
				match (show, target) {
					(Some("arrow") | None, Some(target)) => made.push((target.to_owned(), link.get("label").cloned())),
					// an arrow to nothing here is a chip: it cannot be drawn as an arrow
					(Some("arrow"), None) => {
						let mut chip = link.clone();
						chip.as_object_mut().map(|fields| fields.insert("show".into(), json!("chip")));
						kept.push(chip);
					}
					_ => kept.push(link.clone()),
				}
			}
			if made.is_empty() && kept.len() == links.len() && kept.iter().zip(links).all(|(a, b)| a == b) {
				upgrade_in(child, Some(source), canvas, ids, edits);
				continue;
			}
			edits.push(Edit::Set { id: source.to_owned(), key: "links".into(), value: (!kept.is_empty()).then(|| Value::Array(kept)) });
			for (target, label) in made {
				let mut id = format!("{source}-to-{target}");
				let mut n = 2;
				while ids.contains(&id) {
					id = format!("{source}-to-{target}-{n}");
					n += 1;
				}
				ids.insert(id.clone());
				let mut meta = Map::new();
				meta.insert("type".into(), json!("arrow"));
				meta.insert("start".into(), json!({ "item": source }));
				meta.insert("end".into(), json!({ "item": target }));
				if let Some(label) = label.filter(|label| label.as_str().is_some_and(|words| !words.trim().is_empty())) {
					meta.insert("label".into(), label);
				}
				let mut fields = Map::new();
				fields.insert("type".into(), json!("path"));
				fields.insert("stroke".into(), json!(INK));
				fields.insert("strokeWidth".into(), json!(engine_scene::connectors::STROKE));
				fields.insert("metadata".into(), Value::Object(meta));
				put += 1;
				edits.push(Edit::Insert { id, parent: parent_id.map(str::to_owned), index: index + put, fields });
			}
		}
		upgrade_in(child, Some(source), canvas, ids, edits);
	}
}

/// The arrows of a document that join an item at each end, as (from, to, label): links for the index.
pub fn joins(pen: &Value) -> Vec<(String, String, String)> {
	let mut out = Vec::new();
	fn walk(item: &Value, out: &mut Vec<(String, String, String)>) {
		if engine_scene::connectors::is_arrow(item)
			&& let Some(spec) = engine_scene::connectors::Spec::read(item)
			&& let (Some(from), Some(to)) = (spec.start.item(), spec.end.item())
		{
			out.push((from.to_owned(), to.to_owned(), spec.label.unwrap_or_default()));
		}
		for child in item.get("children").and_then(Value::as_array).into_iter().flatten() {
			walk(child, out);
		}
	}
	walk(pen, &mut out);
	out
}

#[cfg(test)]
mod tests {
	use super::*;

	fn canvas() -> Value {
		json!({ "version": "2.26", "children": [
			{ "type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 100, "height": 60, "links": [
				{ "href": "b", "label": "feeds" },
				{ "href": "#item/plan/c", "show": "arrow" },
				{ "href": "#card/pricing" },
				{ "href": "#item/plan/gone", "show": "arrow" }
			] },
			{ "type": "rectangle", "id": "b", "x": 300, "y": 0, "width": 100, "height": 60 },
			{ "type": "rectangle", "id": "c", "x": 0, "y": 300, "width": 100, "height": 60, "links": [{ "href": "a", "show": "chip" }] }
		] })
	}

	#[test]
	fn old_arrow_links_become_arrow_items_just_above_their_source() {
		let pen = canvas();
		let edits = upgrade(&pen, "plan");
		let mut after = pen.clone();
		pen::apply(&mut after, &edits).unwrap();
		let ids: Vec<&str> = after["children"].as_array().unwrap().iter().map(|item| item["id"].as_str().unwrap()).collect();
		assert_eq!(ids, ["a", "a-to-b", "a-to-c", "b", "c"]);
		assert_eq!(after["children"][1]["metadata"], json!({ "type": "arrow", "start": { "item": "a" }, "end": { "item": "b" }, "label": "feeds" }));
		// a link to anything else stays; an arrow to nothing here becomes a chip; a chip stays a chip
		assert_eq!(after["children"][0]["links"], json!([{ "href": "#card/pricing" }, { "href": "#item/plan/gone", "show": "chip" }]));
		assert_eq!(after["children"][4]["links"], json!([{ "href": "a", "show": "chip" }]));
		assert!(upgrade(&after, "plan").is_empty(), "once is enough");
	}

	#[test]
	fn an_arrow_written_with_its_ends_alone_is_given_its_line() {
		let mut pen = json!({ "children": [
			{ "type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 100, "height": 60 },
			{ "type": "rectangle", "id": "b", "x": 300, "y": 0, "width": 100, "height": 60 }
		] });
		let insert = Edit::Insert {
			id: "x".into(),
			parent: None,
			index: 2,
			fields: json!({ "type": "path", "metadata": { "type": "arrow", "start": { "item": "a" }, "end": { "item": "b" } } }).as_object().unwrap().clone(),
		};
		let edits = with_baked(&pen, vec![insert]);
		pen::apply(&mut pen, &edits).unwrap();
		let arrow = pen::find(&pen, "x").unwrap();
		assert_eq!((arrow["x"].clone(), arrow["width"].clone()), (json!(98.5), json!(203)));
		assert!(arrow["geometry"].as_str().unwrap().starts_with("M1.5 "));
		assert!(bake(&pen).is_empty(), "baked once, it says its line");
		// a move of what it joins bakes it again, with the move
		let moved = with_baked(&pen, vec![Edit::Set { id: "b".into(), key: "y".into(), value: Some(json!(300)) }]);
		assert!(moved.len() > 1 && moved.iter().any(|edit| matches!(edit, Edit::Set { id, key, .. } if id == "x" && key == "geometry")));
		assert_eq!(joins(&pen), vec![("a".to_string(), "b".to_string(), String::new())]);
	}
}
