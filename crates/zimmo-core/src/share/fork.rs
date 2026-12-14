//! Forking a shared canvas, and taking what its owner changed since (spec B.10).
//!
//! ```text
//! canvas.fork     makes a canvas of this deck from a share: its items, its pictures, its cards as pictures
//! canvas.origin   where a canvas came from, at which version, and whether its owner has a newer one
//! canvas.take     brings the owner's newer version into the fork
//! ```
//!
//! A fork is the forker's own canvas from the moment it is made: it has its own history, and
//! nothing the owner does reaches it until the forker takes it. Taking is a merge of three: the
//! version the fork was made from, the owner's newer one, and the fork as it is. Item by item
//! and field by field, what the owner changed is taken where the forker left it alone, and
//! what the forker changed stays.

use super::fetch;
use super::intake::{self, Taken};
use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, maybe, text};
use crate::{Core, deck, now};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::sync::Arc;

pub fn bind(table: &mut Table) {
	table.waits("canvas.fork", fork);
	table.waits("canvas.origin", origin);
	table.waits("canvas.take", take);
}

/// The canvas a call names, which must be here.
pub(super) fn canvas_named(core: &Core, args: &Value) -> ApiResult<String> {
	super::canvas_of(core, args)
}

/// Writes what a copy shows among the canvas's assets.
pub(super) fn write_assets(core: &Core, canvas: &str, taken: &Taken) -> ApiResult<()> {
	for (path, bytes) in &taken.assets {
		let file = core.deck.within(&format!("assets/{canvas}/{path}"))?;
		if fs::read(&file).is_ok_and(|there| there == *bytes) {
			continue;
		}
		if let Some(parent) = file.parent() {
			fs::create_dir_all(parent)?;
		}
		fs::write(file, bytes)?;
	}
	if !taken.assets.is_empty() {
		core.sync.files.touched(canvas);
	}
	Ok(())
}

/// What is told of where a canvas came from.
fn origin_told(origin: &Value) -> Value {
	json!({
		"address": origin["address"], "owner": origin["owner"], "title": origin["title"], "version": origin["version"], "licence": origin["licence"],
		"forked": origin["forked"], "taken": origin["taken"], "live": origin["live"], "trusted": origin["trusted"]["version"],
	})
}

async fn fork(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let place = fetch::place(&core, text(&args, "address")).await?;
	let received = fetch::fetch(&core, &place, None).await?;
	if received.share["fork"] == false {
		return Err(ApiError::refused("its owner shared that canvas to be looked at, not forked"));
	}
	let title = maybe(&args, "title").or(received.share["title"].as_str()).unwrap_or("A shared canvas").trim().chars().take(120).collect::<String>();
	let mut asked = json!({ "title": if title.is_empty() { "A shared canvas" } else { title.as_str() } });
	if let Some(group) = maybe(&args, "group") {
		asked["group"] = json!(group);
	}
	let made = core.call("canvas.create", asked, caller.clone()).await?;
	let canvas = made["name"].as_str().ok_or_else(|| ApiError::failed("the canvas was not made"))?.to_string();
	let mut taken = intake::take(&canvas, &received);
	taken.pen["name"] = made["title"].clone();
	write_assets(&core, &canvas, &taken)?;
	core.canvases.write_file(&core, &canvas, &deck::pretty(&taken.pen), &caller)?;
	fetch::keep_copy(&core, &canvas, &received)?;
	let live = received.share["cards"].as_object().is_some_and(|cards| cards.values().any(|card| card["live"].is_string()));
	let origin = json!({
		"address": received.address, "id": received.share["id"], "owner": received.share["owner"], "title": received.share["title"],
		"licence": received.share["licence"], "version": received.version(), "forked": now(), "taken": null, "live": live, "trusted": null,
	});
	fetch::keep_origin(&core, &canvas, &origin)?;
	let mut trusted = false;
	if args["trust"] == true {
		super::trust::trust(&core, &canvas, &caller).await?;
		trusted = true;
	}
	core.emit("deck.changed", json!({ "what": "canvases" }), None);
	Ok(
		json!({ "canvas": canvas, "title": made["title"], "owner": origin["owner"], "version": origin["version"], "items": taken.items, "cards": taken.cards.len(), "live": live, "trusted": trusted }),
	)
}

async fn origin(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let canvas = canvas_named(&core, &args)?;
	let Some(origin) = fetch::origin(&core, &canvas) else { return Ok(Value::Null) };
	let mut told = origin_told(&origin);
	if args["check"] == true {
		// asks only what the share says of itself: nothing is fetched
		let place = fetch::place(&core, origin["address"].as_str().unwrap_or_default()).await?;
		let latest = fetch::latest(&core, &place).await;
		told["latest"] = latest.as_ref().map(|share| share["version"].clone()).unwrap_or(Value::Null);
		told["gone"] = json!(latest.is_err());
	}
	Ok(told)
}

async fn take(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let canvas = canvas_named(&core, &args)?;
	let Some(mut origin) = fetch::origin(&core, &canvas) else {
		return Err(ApiError::refused(format!("{canvas} was not forked from a share on this machine")));
	};
	let place = fetch::place(&core, origin["address"].as_str().unwrap_or_default()).await?;
	let latest = fetch::latest(&core, &place).await?;
	if latest["version"] == origin["version"] {
		return Ok(json!({ "canvas": canvas, "version": origin["version"], "changed": false }));
	}
	if latest["fork"] == false {
		return Err(ApiError::refused("its owner no longer shares that canvas to be forked: the fork stays as it is"));
	}
	let received = fetch::fetch(&core, &place, latest["version"].as_u64()).await?;
	let before = fetch::kept_copy(&core, &canvas)?;
	let base = intake::take(&canvas, &before);
	let theirs = intake::take(&canvas, &received);
	let ours = core.canvases.pen(&core, &canvas)?;
	// a card the forker trusted runs as a card: it is theirs to keep, and not counted as a change of theirs
	let trusted: HashSet<String> = origin["trusted"]["cards"].as_object().into_iter().flatten().map(|(item, _)| item.clone()).collect();
	let (merged, counts) = merge(&base.pen, &theirs.pen, &ours, &trusted);
	write_assets(&core, &canvas, &theirs)?;
	core.canvases.write_file(&core, &canvas, &deck::pretty(&merged), &caller)?;
	fetch::keep_copy(&core, &canvas, &received)?;
	origin["version"] = json!(received.version());
	origin["taken"] = json!(now());
	origin["owner"] = received.share["owner"].clone();
	origin["licence"] = received.share["licence"].clone();
	origin["live"] = json!(received.share["cards"].as_object().is_some_and(|cards| cards.values().any(|card| card["live"].is_string())));
	fetch::keep_origin(&core, &canvas, &origin)?;
	Ok(json!({
		"canvas": canvas, "version": origin["version"], "changed": true, "added": counts.added, "updated": counts.updated, "removed": counts.removed, "kept": counts.kept,
		"trusted": origin["trusted"]["version"],
	}))
}

// ---- the merge of three

#[derive(Default, Debug, PartialEq)]
pub struct Counts {
	/// Items the owner added.
	pub added: usize,
	/// Items the owner changed, taken.
	pub updated: usize,
	/// Items the owner took off, taken off here.
	pub removed: usize,
	/// Items the forker had changed, left as the forker has them.
	pub kept: usize,
}

/// A pen file laid flat: each item's own fields by its id, where it sits, and the order they
/// come in, parents before what is inside them.
#[derive(Default)]
struct Flat {
	fields: HashMap<String, Map<String, Value>>,
	parent: HashMap<String, String>,
	order: Vec<String>,
}

fn flatten(node: &Value, parent: &str, into: &mut Flat) {
	for child in node["children"].as_array().into_iter().flatten() {
		let Some(id) = child["id"].as_str() else { continue };
		let mut fields = child.as_object().cloned().unwrap_or_default();
		fields.remove("children");
		into.fields.insert(id.to_string(), fields);
		into.parent.insert(id.to_string(), parent.to_string());
		into.order.push(id.to_string());
		flatten(child, id, into);
	}
}

/// The same value, a whole number and the same number written with a point being one.
fn same(a: Option<&Value>, b: Option<&Value>) -> bool {
	match (a, b) {
		(None, None) => true,
		(Some(Value::Number(a)), Some(Value::Number(b))) => a.as_f64() == b.as_f64(),
		(Some(Value::Array(a)), Some(Value::Array(b))) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(Some(a), Some(b))),
		(Some(Value::Object(a)), Some(Value::Object(b))) => a.len() == b.len() && a.iter().all(|(key, a)| same(Some(a), b.get(key))),
		(Some(a), Some(b)) => a == b,
		_ => false,
	}
}

/// Where an item sits in a pen file: the place of each item on the way down to it.
fn path_to(node: &Value, id: &str) -> Option<Vec<usize>> {
	for (index, child) in node["children"].as_array().into_iter().flatten().enumerate() {
		if child["id"] == id {
			return Some(vec![index]);
		}
		if let Some(mut rest) = path_to(child, id) {
			rest.insert(0, index);
			return Some(rest);
		}
	}
	None
}

fn at<'a>(node: &'a mut Value, path: &[usize]) -> Option<&'a mut Value> {
	path.iter().try_fold(node, |node, index| node.get_mut("children")?.get_mut(*index))
}

/// Merges the owner's newer version into a fork: `base` is what the fork was made from,
/// `theirs` the owner's newer version, `ours` the fork now.
pub fn merge(base: &Value, theirs: &Value, ours: &Value, own: &HashSet<String>) -> (Value, Counts) {
	let (mut b, mut t, mut o) = (Flat::default(), Flat::default(), Flat::default());
	flatten(base, "", &mut b);
	flatten(theirs, "", &mut t);
	flatten(ours, "", &mut o);
	let mut merged = ours.clone();
	let mut counts = Counts::default();
	for id in &t.order {
		let their = &t.fields[id];
		match (b.fields.get(id), o.fields.get(id)) {
			// the owner added it; an item of the forker's own by that id stays as it is
			(None, Some(_)) => counts.kept += 1,
			(None, None) => {
				let mut item = their.clone();
				if theirs_has_children(theirs, id) {
					// what is inside it follows, each as an item of its own
					item.insert("children".into(), json!([]));
				}
				let parent = t.parent.get(id).filter(|parent| !parent.is_empty()).and_then(|parent| path_to(&merged, parent));
				let into = match parent {
					Some(path) => at(&mut merged, &path),
					None => Some(&mut merged),
				};
				if let Some(into) = into.and_then(Value::as_object_mut) {
					if let Some(children) = into.entry("children").or_insert_with(|| json!([])).as_array_mut() {
						children.push(Value::Object(item));
						counts.added += 1;
					}
				}
			}
			(Some(was), Some(mine)) => {
				let keys: HashSet<&String> = was.keys().chain(their.keys()).collect();
				let (mut took, mut stayed) = (false, false);
				let Some(path) = path_to(&merged, id) else { continue };
				let Some(item) = at(&mut merged, &path).and_then(Value::as_object_mut) else { continue };
				for key in keys {
					if key == "id" || same(was.get(key), their.get(key)) {
						continue;
					}
					if same(mine.get(key), was.get(key)) {
						match their.get(key) {
							Some(value) => item.insert(key.clone(), value.clone()),
							None => item.remove(key),
						};
						took = true;
					} else if !same(mine.get(key), their.get(key)) {
						stayed = true;
					}
				}
				counts.updated += usize::from(took);
				counts.kept += usize::from(stayed && !own.contains(id));
			}
			// the forker took it off: it stays off
			(Some(_), None) => {}
		}
	}
	// what the owner took off goes, where the forker left it as it was and put nothing in it;
	// what is inside is looked at before what holds it
	for id in b.order.iter().rev() {
		if t.fields.contains_key(id) || !o.fields.contains_key(id) {
			continue;
		}
		let Some(path) = path_to(&merged, id) else { continue };
		let untouched = b.fields[id].iter().all(|(key, was)| same(o.fields[id].get(key), Some(was)));
		let empty = at(&mut merged, &path).is_some_and(|item| item["children"].as_array().is_none_or(Vec::is_empty));
		if untouched && empty {
			let (last, parents) = path.split_last().unwrap_or((&0, &[]));
			if let Some(children) = at(&mut merged, parents).and_then(|parent| parent.get_mut("children")).and_then(Value::as_array_mut) {
				children.remove(*last);
				counts.removed += 1;
			}
		} else if !own.contains(id) {
			counts.kept += 1;
		}
	}
	(merged, counts)
}

fn theirs_has_children(theirs: &Value, id: &str) -> bool {
	fn find<'a>(node: &'a Value, id: &str) -> Option<&'a Value> {
		node["children"].as_array().into_iter().flatten().find_map(|child| if child["id"] == id { Some(child) } else { find(child, id) })
	}
	find(theirs, id).is_some_and(|item| item.get("children").is_some())
}
