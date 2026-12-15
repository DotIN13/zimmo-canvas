//! Canvases and their tiles on Home (spec B.3, C.9): the rules a machine's core and the cloud keep
//! alike when a canvas is named, made, renamed or put in the trash. Each is handed a pen document
//! and answers the edits to make, or the document to start from: nothing here reads a disk, keeps a
//! history or says an event, so whoever holds the deck applies them its own way.
//!
//! ```text
//! Home          a canvas whose top-level frames are groups, each holding tiles
//! a tile        a card item whose url is #canvas/<name>, with the id p-<name>
//! a new canvas  { version, name: <title>, children: [] }, by a name made from its title
//! ```

use crate::deck::find;
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use zimmo_history::Edit;

/// The pen version a new canvas is written in.
pub const PEN_VERSION: &str = "2.26";

/// The group a canvas's tile goes in when none is named.
pub const NEW_GROUP: &str = "New";

/// Home's first layout (B.3 gives the shape and no sizes): a tile, the space between tiles, how
/// many stand in a row, the room round them in their group, and the space between groups.
const TILE: (f64, f64) = (300.0, 190.0);
const TILE_GAP: f64 = 40.0;
const TILES_ACROSS: usize = 4;
const TILE_PAD: f64 = 40.0;
const TILE_TOP: f64 = 60.0;
const GROUP_GAP: f64 = 80.0;
/// A row of groups ends past this many units across: the next group starts a new row.
const ROW_WIDTH: f64 = 2600.0;

/// The size of a group that holds a number of tiles, with room for one more: the place a new
/// canvas is made from, and empty space to press.
fn group_size(tiles: usize) -> (f64, f64) {
	let places = tiles + 1;
	let across = places.min(TILES_ACROSS) as f64;
	let down = places.div_ceil(TILES_ACROSS) as f64;
	(TILE_PAD * 2.0 + across * TILE.0 + (across - 1.0) * TILE_GAP, TILE_TOP + down * TILE.1 + (down - 1.0) * TILE_GAP + TILE_PAD)
}

// ---- names

/// Words as a name that is safe as a folder and in a URL: lower case, digits and single dashes.
pub fn slug(words: &str) -> String {
	let mut out = String::new();
	for c in words.chars() {
		if c.is_alphanumeric() {
			out.extend(c.to_lowercase());
		} else if !out.is_empty() && !out.ends_with('-') {
			out.push('-');
		}
	}
	let out: String = out.trim_end_matches('-').chars().take(48).collect();
	out.trim_end_matches('-').to_string()
}

/// A name made from words that nothing has yet: the slug, then the slug with a number. `taken`
/// says whether a name is in use.
pub fn free_name(words: &str, fallback: &str, taken: impl Fn(&str) -> bool) -> String {
	let base = match slug(words) {
		empty if empty.is_empty() => fallback.to_string(),
		made => made,
	};
	let mut name = base.clone();
	let mut n = 2;
	while taken(&name) {
		name = format!("{base}-{n}");
		n += 1;
	}
	name
}

/// The next free name beside one that is taken: `<name>-2`, then `-3`.
pub fn beside_name(name: &str, taken: impl Fn(&str) -> bool) -> String {
	let base: String = name.chars().take(58).collect();
	let base = base.trim_end_matches('-');
	let mut n = 2;
	loop {
		let next = format!("{base}-{n}");
		if !taken(&next) {
			return next;
		}
		n += 1;
	}
}

// ---- a canvas

/// The title a canvas is made or renamed with, as it is kept; None when it says nothing.
pub fn title(written: &str) -> Option<&str> {
	Some(written.trim()).filter(|title| !title.is_empty())
}

/// The document a new canvas starts as.
pub fn new_canvas(title: &str) -> Value {
	json!({ "version": PEN_VERSION, "name": title, "children": [] })
}

/// The edit that gives a canvas another title. Its name, and every URL to it, stay.
pub fn renamed(title: &str) -> Vec<Edit> {
	vec![Edit::SetMeta { key: "name".into(), value: Some(json!(title)) }]
}

// ---- items in and out

/// Every id a document uses.
pub fn ids_in(document: &Value, into: &mut HashSet<String>) {
	for child in document.get("children").and_then(Value::as_array).into_iter().flatten() {
		if let Some(id) = child.get("id").and_then(Value::as_str) {
			into.insert(id.to_string());
		}
		ids_in(child, into);
	}
}

/// Gives an item and everything in it ids no item of the canvas has: its own when free, else one
/// made from its name or its type.
pub fn fresh_ids(item: &mut Value, taken: &mut HashSet<String>) {
	let Some(fields) = item.as_object_mut() else { return };
	let own = fields.get("id").and_then(Value::as_str).map(str::to_string).filter(|id| !taken.contains(id));
	let id = own.unwrap_or_else(|| {
		let named = fields.get("name").and_then(Value::as_str).map(slug).filter(|s| !s.is_empty());
		let base = named.unwrap_or_else(|| fields.get("type").and_then(Value::as_str).unwrap_or("item").to_string());
		let mut id = base.clone();
		let mut n = 2;
		while taken.contains(&id) {
			id = format!("{base}-{n}");
			n += 1;
		}
		id
	});
	taken.insert(id.clone());
	fields.insert("id".to_string(), Value::String(id));
	for child in fields.get_mut("children").and_then(Value::as_array_mut).into_iter().flatten() {
		fresh_ids(child, taken);
	}
}

/// An item with everything in it, as the edits that put it on a canvas: itself first, then its children.
pub fn inserts(item: &Value, parent: Option<&str>, index: usize, into: &mut Vec<Edit>) {
	let Some(fields) = item.as_object() else { return };
	let id = fields.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
	let mut own: Map<String, Value> = fields.clone();
	own.shift_remove("children");
	own.shift_remove("id");
	into.push(Edit::Insert { id: id.clone(), parent: parent.map(str::to_string), index, fields: own });
	for (at, child) in fields.get("children").and_then(Value::as_array).into_iter().flatten().enumerate() {
		inserts(child, Some(&id), at, into);
	}
}

// ---- tiles on Home

/// The URL a canvas's tile points at.
fn portal(name: &str) -> String {
	format!("#canvas/{name}")
}

fn groups(home: &Value) -> impl Iterator<Item = &Value> {
	home.get("children").and_then(Value::as_array).into_iter().flatten()
}

fn tiles(group: &Value) -> impl Iterator<Item = &Value> {
	group.get("children").and_then(Value::as_array).into_iter().flatten()
}

/// The group a canvas's tile stands in, by its name; `New` when it has no tile.
pub fn group_of<'a>(home: &'a Value, name: &str) -> &'a str {
	let portal = portal(name);
	groups(home)
		.find(|group| tiles(group).any(|tile| tile.get("url").and_then(Value::as_str) == Some(portal.as_str())))
		.and_then(|group| group.get("name").and_then(Value::as_str))
		.unwrap_or(NEW_GROUP)
}

/// Puts a canvas's tile on Home (B.3): in the group named, made when there is none, after the
/// tiles already there; the group grows to hold it and the groups to its right make room.
pub fn place_tile(home: &Value, name: &str, group_name: &str) -> Vec<Edit> {
	let all: Vec<&Value> = groups(home).collect();
	let found =
		all.iter().find(|g| g.get("name").and_then(Value::as_str) == Some(group_name)).and_then(|g| g.get("id").and_then(Value::as_str)).map(str::to_string);
	let mut edits = vec![];
	let number = |item: &Value, key: &str| item.get(key).and_then(Value::as_f64).unwrap_or(0.0);
	let group = match found {
		Some(id) => id,
		None => {
			// a new group stands after the last one in its row, and starts a new row past the row's width
			let mut taken = HashSet::new();
			ids_in(home, &mut taken);
			let lowest = all.iter().map(|g| number(g, "y")).fold(0.0, f64::max);
			let row_end = all.iter().filter(|g| number(g, "y") == lowest).map(|g| number(g, "x") + number(g, "width")).fold(0.0, f64::max);
			let row_foot = all.iter().map(|g| number(g, "y") + number(g, "height")).fold(0.0, f64::max);
			let (x, y) = if all.is_empty() {
				(0.0, 0.0)
			} else if row_end + GROUP_GAP + group_size(0).0 > ROW_WIDTH {
				(0.0, row_foot + GROUP_GAP)
			} else {
				(row_end + GROUP_GAP, lowest)
			};
			let mut frame = json!({ "type": "frame", "name": group_name, "layout": "none", "x": x, "y": y, "width": group_size(0).0, "height": group_size(0).1, "children": [] });
			fresh_ids(&mut frame, &mut taken);
			inserts(&frame, None, all.len(), &mut edits);
			frame["id"].as_str().unwrap_or_default().to_string()
		}
	};
	let held = find(home, &group).map(|g| tiles(g).count()).unwrap_or(0);
	let tile = json!({
		"type": "card",
		"id": format!("p-{name}"),
		"url": portal(name),
		"x": TILE_PAD + (held % TILES_ACROSS) as f64 * (TILE.0 + TILE_GAP),
		"y": TILE_TOP + (held / TILES_ACROSS) as f64 * (TILE.1 + TILE_GAP),
		"width": TILE.0,
		"height": TILE.1,
	});
	// the group grows to hold its tiles, and the groups to its right in the same row make room
	if let Some(now) = find(home, &group) {
		let (width, height) = group_size(held + 1);
		let grows = (width - number(now, "width")).max(0.0);
		if grows > 0.0 {
			edits.push(Edit::Set { id: group.clone(), key: "width".into(), value: Some(json!(width)) });
			for other in all.iter().filter(|g| number(g, "y") == number(now, "y") && number(g, "x") > number(now, "x")) {
				edits.push(Edit::Set {
					id: other["id"].as_str().unwrap_or_default().to_string(),
					key: "x".into(),
					value: Some(json!(number(other, "x") + grows)),
				});
			}
		}
		if height > number(now, "height") {
			edits.push(Edit::Set { id: group.clone(), key: "height".into(), value: Some(json!(height)) });
		}
	}
	inserts(&tile, Some(&group), held, &mut edits);
	edits
}

/// Where a canvas's tile stands on Home: its group's id and name, and the tile itself. Kept with
/// a canvas in the trash, so it is put back where it stood.
pub fn tile_stood(home: &Value, name: &str) -> Option<Value> {
	let portal = portal(name);
	groups(home).find_map(|group| {
		let tile = tiles(group).find(|tile| tile.get("url").and_then(Value::as_str) == Some(portal.as_str()))?;
		Some(json!({ "group": group.get("id"), "groupName": group.get("name"), "tile": tile }))
	})
}

/// The edits that take a canvas's tile off Home: every one that points at it.
pub fn remove_tile(home: &Value, name: &str) -> Vec<Edit> {
	let portal = portal(name);
	groups(home)
		.flat_map(tiles)
		.filter(|tile| tile.get("url").and_then(Value::as_str) == Some(portal.as_str()))
		.map(|tile| Edit::Remove { id: tile["id"].as_str().unwrap_or_default().to_string() })
		.collect()
}

/// The edits that put a tile back where it stood (`tile_stood`), when its group is still there;
/// None when it is not, and the tile is placed as a new one is.
pub fn put_back(home: &Value, name: &str, stood: &Value) -> Option<Vec<Edit>> {
	let group = stood.get("group").and_then(Value::as_str)?;
	let there = find(home, group)?;
	let mut tile = stood["tile"].clone();
	let mut taken = HashSet::new();
	ids_in(home, &mut taken);
	if tile.get("id").and_then(Value::as_str).is_none_or(|id| taken.contains(id)) {
		tile["id"] = json!(format!("p-{name}"));
	}
	let mut edits = vec![];
	inserts(&tile, Some(group), tiles(there).count(), &mut edits);
	Some(edits)
}

#[cfg(test)]
mod tests {
	use super::*;
	use zimmo_history::{CanvasHistory, Meta};

	fn home() -> CanvasHistory {
		CanvasHistory::create(&json!({ "version": PEN_VERSION, "name": "Home", "children": [] }), &Meta { time: 1, kind: "canvas".into(), ..Meta::default() })
			.unwrap()
	}

	fn place(home: &mut CanvasHistory, name: &str, group: &str) {
		let edits = place_tile(home.pen(), name, group);
		home.edit(&edits, &Meta { time: 2, kind: "canvas".into(), ..Meta::default() }).unwrap();
	}

	#[test]
	fn a_name_is_made_from_a_title_and_is_free() {
		assert_eq!(slug("Launch plan!"), "launch-plan");
		assert_eq!(slug("  Q3 — Numbers  "), "q3-numbers");
		assert_eq!(slug("!!!"), "");
		assert_eq!(free_name("Launch plan", "canvas", |_| false), "launch-plan");
		assert_eq!(free_name("Launch plan", "canvas", |name| name == "launch-plan" || name == "launch-plan-2"), "launch-plan-3");
		assert_eq!(free_name("???", "canvas", |_| false), "canvas");
		assert_eq!(beside_name("plan", |name| name == "plan-2"), "plan-3");
		assert_eq!((title("  Plan "), title("   ")), (Some("Plan"), None));
		assert_eq!(new_canvas("Plan"), json!({ "version": "2.26", "name": "Plan", "children": [] }));
	}

	#[test]
	fn a_tile_goes_in_its_group_and_the_group_grows() {
		let mut home = home();
		place(&mut home, "plan", NEW_GROUP);
		let pen = home.pen().clone();
		let group = &pen["children"][0];
		assert_eq!((group["name"].as_str(), group["type"].as_str(), group["layout"].as_str()), (Some("New"), Some("frame"), Some("none")));
		let tile = &group["children"][0];
		assert_eq!((tile["id"].as_str(), tile["url"].as_str(), tile["type"].as_str()), (Some("p-plan"), Some("#canvas/plan"), Some("card")));
		assert_eq!(
			(tile["x"].as_f64(), tile["y"].as_f64(), tile["width"].as_f64(), tile["height"].as_f64()),
			(Some(40.0), Some(60.0), Some(300.0), Some(190.0))
		);
		assert_eq!(group_of(&pen, "plan"), "New");
		assert_eq!(group_of(&pen, "nowhere"), "New");

		// a second tile stands beside the first, and the group has room for one more
		place(&mut home, "notes", NEW_GROUP);
		let pen = home.pen().clone();
		let group = &pen["children"][0];
		assert_eq!(group["children"][1]["x"].as_f64(), Some(380.0));
		assert_eq!(group["width"].as_f64(), Some(group_size(2).0));

		// another group stands to the right of the first, and moves along when the first grows
		place(&mut home, "work", "Work");
		let before = home.pen()["children"][1]["x"].as_f64().unwrap();
		assert_eq!(before, group_size(2).0 + GROUP_GAP);
		assert_eq!(group_of(home.pen(), "work"), "Work");
		place(&mut home, "third", NEW_GROUP);
		assert_eq!(home.pen()["children"][1]["x"].as_f64(), Some(before + TILE.0 + TILE_GAP));

		// the fifth tile starts a second row
		place(&mut home, "fourth", NEW_GROUP);
		place(&mut home, "fifth", NEW_GROUP);
		let fifth = home.pen()["children"][0]["children"][4].clone();
		assert_eq!((fifth["x"].as_f64(), fifth["y"].as_f64()), (Some(40.0), Some(60.0 + 190.0 + 40.0)));
	}

	#[test]
	fn a_tile_is_taken_off_and_put_back_where_it_stood() {
		let mut home = home();
		place(&mut home, "plan", "Work");
		place(&mut home, "notes", "Work");
		let stood = tile_stood(home.pen(), "plan").unwrap();
		assert_eq!((stood["groupName"].as_str(), stood["tile"]["id"].as_str()), (Some("Work"), Some("p-plan")));
		let edits = remove_tile(home.pen(), "plan");
		assert_eq!(edits.len(), 1);
		home.edit(&edits, &Meta::default()).unwrap();
		assert!(tile_stood(home.pen(), "plan").is_none());
		assert!(remove_tile(home.pen(), "plan").is_empty());

		let edits = put_back(home.pen(), "plan", &stood).unwrap();
		home.edit(&edits, &Meta::default()).unwrap();
		assert_eq!(group_of(home.pen(), "plan"), "Work");
		assert_eq!(home.pen()["children"][0]["children"][1]["x"], stood["tile"]["x"]);
		// its group gone: there is nowhere to put it back, and it is placed as a new one
		assert!(put_back(&json!({ "children": [] }), "plan", &stood).is_none());
	}

	#[test]
	fn an_item_put_in_gets_ids_of_its_own() {
		let mut taken = HashSet::from(["title".to_string(), "frame".to_string()]);
		let mut item = json!({ "type": "frame", "children": [{ "type": "text", "id": "title" }, { "type": "text", "name": "Sub title" }] });
		fresh_ids(&mut item, &mut taken);
		assert_eq!(
			(item["id"].as_str(), item["children"][0]["id"].as_str(), item["children"][1]["id"].as_str()),
			(Some("frame-2"), Some("text"), Some("sub-title"))
		);
		let mut edits = vec![];
		inserts(&item, None, 3, &mut edits);
		assert_eq!(edits.len(), 3);
		assert!(
			matches!(&edits[0], Edit::Insert { id, parent: None, index: 3, fields } if id == "frame-2" && !fields.contains_key("children") && !fields.contains_key("id"))
		);
		assert!(matches!(&edits[2], Edit::Insert { id, parent: Some(parent), index: 1, .. } if id == "sub-title" && parent == "frame-2"));
		assert_eq!(renamed("Plan"), vec![Edit::SetMeta { key: "name".into(), value: Some(json!("Plan")) }]);
	}
}
