//! A card's box as tall as its contents (spec D.3, `grow`), so that what an agent made is seen whole
//! and nothing in it scrolls.
//!
//! A card grows when its item says so (`grow`), else when its card.json does. How tall its contents
//! are is known in two ways:
//!
//! ```text
//! live   a page that shows the card says how tall it is in that one item, as it changes
//! kept   the headless browser that takes its picture says how tall it is at rest, at each width it
//!        is placed at; this is what a canvas nobody has open goes by
//! ```
//!
//! What a page says of an item stands over what is kept, for as long as the card's code is the same.
//! A box is only set by a change made on this machine: a change that came from another is already
//! fitted there, and two machines whose fonts differ would never agree.

use crate::api::{ApiError, Caller, Who};
use crate::calls::{Answer, Table, maybe, text};
use crate::canvas::cards;
use crate::urls::Url;
use crate::{Core, now};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use zimmo_history::{Edit, pen};

/// The figures in rules/devices.json, under `fit`.
struct Rules {
	shortest: f64,
	tallest: f64,
	narrowest: f64,
}

static RULES: LazyLock<Rules> = LazyLock::new(|| {
	let file: Value = serde_json::from_str(include_str!("../../../../rules/devices.json")).expect("rules/devices.json is JSON");
	let figure = |name: &str| file["fit"][name].as_f64().expect("a figure under fit in rules/devices.json");
	Rules { shortest: figure("shortest"), tallest: figure("tallest"), narrowest: figure("narrowest") }
});

/// How long after a card's code changed it is measured, in milliseconds: an agent saves several parts in a row.
const SETTLES_IN: u64 = 800;

/// How long after an agent placed an item its box is still fitted as part of that turn, in milliseconds.
const SAME_TURN: u64 = 5 * 60_000;

/// The most widths of one card measured at a time.
const MOST_WIDTHS: usize = 6;

/// What a page said of one item.
struct Live {
	width: f64,
	height: f64,
	code: String,
}

#[derive(Default)]
pub struct Fits {
	/// By canvas and item.
	live: Mutex<HashMap<(String, String), Live>>,
	/// The agent that last placed or sized an item, for its box to be fitted as part of the same
	/// turn: undoing the turn takes both back.
	by: Mutex<HashMap<(String, String), (Caller, u64)>>,
	/// Cards to be measured, and when.
	due: Mutex<HashMap<String, u64>>,
}

/// A card's contents at one width, as last measured.
pub struct Kept {
	/// How tall they are; None for contents that fill whatever box they are in, as a slide does.
	pub height: Option<f64>,
	/// How wide they would be on their own.
	pub across: f64,
	/// The version of the card, its state included, that was measured.
	version: String,
}

pub fn bind(table: &mut Table) {
	table.now("card.measured", measured);
}

// ---- what is known

fn code_of(core: &Core, name: &str) -> String {
	let holder = Url::Card { name: name.to_string(), part: None };
	core.cards.with(core, &holder, |open| Ok(open.history.code_version())).unwrap_or_default()
}

fn version_of(core: &Core, name: &str) -> String {
	let holder = Url::Card { name: name.to_string(), part: None };
	core.cards.with(core, &holder, |open| Ok(open.history.version())).unwrap_or_default()
}

fn kept_under(name: &str, width: f64) -> String {
	format!("contents:{}:{}", cards::card_url(name), width.round())
}

/// How large a card's contents are at a width, when the code it has now was measured there.
pub fn kept(core: &Core, name: &str, width: f64) -> Option<Kept> {
	let found: Value = serde_json::from_str(&core.db.kept(&kept_under(name, width))?).ok()?;
	(found["code"].as_str() == Some(code_of(core, name).as_str()))
		.then(|| Some(Kept { height: found["height"].as_f64(), across: found["across"].as_f64()?, version: found["version"].as_str()?.to_string() }))
		.flatten()
}

/// The height a box is given for contents this tall.
fn boxed(height: f64) -> f64 {
	height.clamp(RULES.shortest, RULES.tallest)
}

/// The card an item shows.
fn card_in(item: &Value) -> Option<String> {
	if item["type"] != "card" {
		return None;
	}
	match Url::parse(item["url"].as_str()?) {
		Url::Card { name, .. } => Some(name),
		_ => None,
	}
}

/// Whether an item's box follows its card's contents.
fn grows(core: &Core, item: &Value, name: &str) -> bool {
	item.get("grow").or(cards::manifest(core, name).get("grow")).and_then(Value::as_bool).unwrap_or(false)
}

/// The height the manifest's own width calls for: that of its contents for a card that grows, else
/// the one it names.
pub fn own_size(core: &Core, name: &str) -> (f64, f64) {
	let manifest = cards::manifest(core, name);
	let side = |key: &str, usual: f64| manifest["size"][key].as_f64().filter(|side| *side >= 40.0).unwrap_or(usual);
	let (width, height) = (side("width", 1000.0), side("height", 625.0));
	let found = manifest["grow"].as_bool().unwrap_or(false).then(|| kept(core, name, width)?.height).flatten();
	(width, found.map_or(height, boxed))
}

/// What an agent looking at a card is told of its contents: their size, and what to do when they do not fit.
pub fn told(core: &Core, name: &str) -> Option<(Value, Option<String>)> {
	let (width, height) = own_size(core, name);
	let found = kept(core, name, width)?;
	let tall = found.height.unwrap_or(height);
	let contents = json!({ "width": found.across, "height": tall });
	let wide = found.across - width;
	let note = if wide > 1.0 && width / found.across < RULES.narrowest {
		Some(format!(
			"Its contents are {} wide and the card {width}: what is past its right edge is cut off. Let them wrap or stack, or give the card a larger width.",
			found.across
		))
	} else if wide > 1.0 {
		Some(format!(
			"Its contents are {} wide and the card {width}, so they are drawn smaller to fit. Let them wrap or stack, or give the card a larger width.",
			found.across
		))
	} else if tall > height + 1.0 {
		Some(format!(
			"Its contents are {tall} tall and its box {height}, so it scrolls. Set \"grow\": true in card.json unless it is meant to, or put less in it."
		))
	} else {
		None
	};
	Some((contents, note))
}

// ---- setting boxes

/// Gives the cards among new items a size where they have none, and the height of their contents
/// where that is known already.
pub fn size_new(core: &Core, item: &mut Value) {
	if let Some(name) = card_in(item) {
		let (width, height) = own_size(core, &name);
		let grows = grows(core, item, &name);
		if let Some(fields) = item.as_object_mut() {
			let given = fields.entry("width").or_insert(json!(width)).as_f64();
			fields.entry("height").or_insert(json!(height));
			if let Some(tall) = given.filter(|_| grows && fields["height"].is_number()).and_then(|width| kept(core, &name, width)?.height) {
				fields.insert("height".into(), json!(boxed(tall)));
			}
			pen::normalize(item);
		}
	}
	for child in item.get_mut("children").and_then(Value::as_array_mut).into_iter().flatten() {
		size_new(core, child);
	}
}

/// Makes a box as tall as contents measured at its width, when it is another height.
fn set(core: &Core, canvas: &str, id: &str, height: f64) {
	let height = boxed(height).ceil();
	let by =
		core.fits.by.lock().get(&(canvas.to_string(), id.to_string())).filter(|(_, time)| now().saturating_sub(*time) < SAME_TURN).map(|(by, _)| by.clone());
	let caller = by.unwrap_or_else(Caller::core);
	let made = core.canvases.change(core, canvas, &caller, "Fitted to its contents", |pen| {
		let now = pen::find(pen, id).map(|item| &item["height"]).and_then(Value::as_f64);
		Ok(match now {
			Some(now) if (now - height).abs() > 1.0 => vec![Edit::Set { id: id.to_string(), key: "height".into(), value: Some(json!(height as i64)) }],
			_ => vec![],
		})
	});
	if let Err(e) = made {
		eprintln!("zimmod: {id} on {canvas} was not fitted to its contents: {}", e.message);
	}
}

/// A canvas was changed on this machine: cards placed or sized by it are fitted, with what is
/// known of their contents, or once they are measured.
pub fn canvas_changed(core: &Core, canvas: &str, caller: &Caller, edits: &[Edit], document: &Value) {
	let mut ids: Vec<&str> = edits
		.iter()
		.filter_map(|edit| match edit {
			Edit::Insert { id, .. } => Some(id.as_str()),
			Edit::Set { id, key, .. } if matches!(key.as_str(), "width" | "height" | "grow" | "url") => Some(id.as_str()),
			_ => None,
		})
		.collect();
	ids.sort_unstable();
	ids.dedup();
	for id in ids {
		let Some(item) = pen::find(document, id) else { continue };
		let Some(name) = card_in(item) else { continue };
		let key = (canvas.to_string(), id.to_string());
		match caller.kind {
			Who::Core => {}
			Who::Agent => {
				let mut by = core.fits.by.lock();
				// fitting it is a change by the same agent too, and does not make the turn last longer
				if by.get(&key).is_none_or(|(known, _)| known != caller) {
					by.insert(key.clone(), (caller.clone(), now()));
				}
			}
			_ => {
				core.fits.by.lock().remove(&key);
			}
		}
		if !grows(core, item, &name) || !item["height"].is_number() {
			continue;
		}
		let Some(width) = item["width"].as_f64() else { continue };
		let code = code_of(core, &name);
		let live = core.fits.live.lock().get(&key).filter(|live| (live.width - width).abs() < 1.0 && live.code == code).map(|live| live.height);
		match (live, kept(core, &name, width)) {
			(Some(height), _) | (None, Some(Kept { height: Some(height), .. })) => set(core, canvas, id, height),
			(None, Some(_)) => {}
			(None, None) => measure_soon(core, &name),
		}
	}
}

/// What a page, or the page a picture is taken of, says of a card's contents.
fn measured(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let size = |key: &str| args[key].as_f64().filter(|side| side.is_finite() && *side >= 1.0);
	let (Some(width), Some(height)) = (size("width"), size("height")) else { return Err(ApiError::bad_args("width and height are sizes")) };
	if let (Some(canvas), Some(id)) = (maybe(args, "canvas"), maybe(args, "item")) {
		let document = core.canvases.pen(core, canvas)?;
		let item = pen::find(&document, id).ok_or_else(|| ApiError::not_found(format!("the item {id}")))?;
		let Some(name) = card_in(item) else { return Err(ApiError::bad_args(format!("the item {id} is not a card"))) };
		// remembered for a card that does not grow too: it may be asked to
		core.fits.live.lock().insert((canvas.to_string(), id.to_string()), Live { width, height, code: code_of(core, &name) });
		if grows(core, item, &name) {
			set(core, canvas, id, height);
		}
		return Ok(Value::Null);
	}
	let Url::Card { name, .. } = Url::parse(text(args, "url")) else { return Err(ApiError::bad_args("name the card, or the canvas and the item")) };
	let code = code_of(core, &name);
	let across = size("across").unwrap_or(width);
	let follows = args["follows"] == true;
	core.db.keep(
		&kept_under(&name, width),
		&json!({ "code": code, "version": version_of(core, &name), "height": (!follows).then_some(height), "across": across }).to_string(),
	);
	if follows {
		return Ok(Value::Null);
	}
	for (canvas, id, item) in placements(core, &name) {
		let fits = item["width"].as_f64().is_some_and(|placed| (placed - width).abs() < 1.0);
		let seen = core.fits.live.lock().get(&(canvas.clone(), id.clone())).is_some_and(|live| live.code == code && (live.width - width).abs() < 1.0);
		if fits && !seen && grows(core, &item, &name) {
			set(core, &canvas, &id, height);
		}
	}
	Ok(Value::Null)
}

// ---- measuring

/// Every item that shows a card: its canvas, its id and the item.
fn placements(core: &Core, name: &str) -> Vec<(String, String, Value)> {
	let rows = core.db.links_to(&cards::card_url(name));
	rows.iter()
		.filter(|row| row.show == "placed")
		.filter_map(|row| match Url::parse(&row.source) {
			Url::Item { canvas, id } => {
				let item = pen::find(&core.canvases.pen(core, &canvas).ok()?, &id)?.clone();
				Some((canvas, id, item))
			}
			_ => None,
		})
		.collect()
}

/// The widths a card is still to be measured at: its own, and those it is placed at and grows. One
/// that grows is measured again after its state changed too, since that may make it taller.
pub fn to_measure(core: &Core, name: &str) -> Vec<f64> {
	let own = cards::manifest(core, name);
	let mut widths = vec![own["size"]["width"].as_f64().filter(|side| *side >= 40.0).unwrap_or(1000.0)];
	let placed = placements(core, name);
	let mut placed: Vec<f64> =
		placed.iter().filter(|(_, _, item)| grows(core, item, name)).filter_map(|(_, _, item)| item["width"].as_f64()).map(f64::round).collect();
	let any_grows = own["grow"] == true || !placed.is_empty();
	placed.sort_by(f64::total_cmp);
	placed.dedup();
	placed.truncate(MOST_WIDTHS);
	widths.extend(placed.into_iter().filter(|width| *width != widths[0]).collect::<Vec<f64>>());
	let version = any_grows.then(|| version_of(core, name));
	widths.retain(|width| kept(core, name, *width).is_none_or(|found| version.as_ref().is_some_and(|version| *version != found.version)));
	widths
}

/// A card was made, its code changed, or it was given a width it was never measured at: it is
/// measured once what is being done to it has settled.
pub fn measure_soon(core: &Core, name: &str) {
	core.fits.due.lock().insert(name.to_string(), now() + SETTLES_IN);
}

/// Sends the cards whose time has come to be measured, those that were not measured since.
/// Called a few times a second.
pub fn measure_waiting(core: &Arc<Core>) {
	let due: Vec<String> = {
		let mut waiting = core.fits.due.lock();
		let time = now();
		let due: Vec<String> = waiting.iter().filter(|(_, when)| **when <= time).map(|(name, _)| name.clone()).collect();
		waiting.retain(|_, when| *when > time);
		due
	};
	for name in due.iter().filter(|name| core.cards.exists(core, name)) {
		if !to_measure(core, name).is_empty() {
			core.pictures.measure(core, name);
		}
	}
}

#[cfg(test)]
#[path = "fit_tests.rs"]
mod tests;
