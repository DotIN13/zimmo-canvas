//! Trusting a forked canvas (spec B.10): the person says its cards may run here as cards of
//! their own deck, with everything a card may do.
//!
//! ```text
//! canvas.trust     the cards of the fork become cards of this deck, running their own code
//! canvas.untrust   they go back to pictures, and their code is put in the trash
//! ```
//!
//! Until then a forked card is a picture and a still page, and its code lies where nothing
//! serves or runs it (`.zc/shared/<canvas>/copy/live/`). Trust is the person's alone to give,
//! and it is given to one version: when the owner's newer version is taken, the cards keep
//! running the code that was trusted, until the person trusts the newer one.

use super::fetch;
use super::intake;
use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table};
use crate::{Core, deck, now};
use serde_json::{Map, Value, json};
use std::fs;
use std::sync::Arc;
use zimmo_logic::share::is_path;

pub fn bind(table: &mut Table) {
	table.waits("canvas.trust", |core, args, caller| async move {
		let canvas = super::fork::canvas_named(&core, &args)?;
		trust(&core, &canvas, &caller).await
	});
	table.waits("canvas.untrust", |core, args, caller| async move {
		let canvas = super::fork::canvas_named(&core, &args)?;
		untrust(&core, &canvas, &caller).await
	});
}

/// The item of a pen file by its id, to change.
fn item_mut<'a>(node: &'a mut Value, id: &str) -> Option<&'a mut Value> {
	let children = node.get_mut("children")?.as_array_mut()?;
	let here = children.iter().position(|child| child["id"] == id);
	match here {
		Some(index) => children.get_mut(index),
		None => children.iter_mut().find_map(|child| item_mut(child, id)),
	}
}

fn item<'a>(node: &'a Value, id: &str) -> Option<&'a Value> {
	node["children"].as_array().into_iter().flatten().find_map(|child| if child["id"] == id { Some(child) } else { item(child, id) })
}

/// What every trust given on this machine was given to, for the person to look over.
fn note(core: &Core, canvas: &str, origin: &Value, trusted: Option<u64>) -> ApiResult<()> {
	let file = core.deck.own().join("shared").join("trust.json");
	let mut all =
		fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).and_then(|all| all.as_object().cloned()).unwrap_or_default();
	match trusted {
		Some(version) => all.insert(canvas.to_string(), json!({ "address": origin["address"], "owner": origin["owner"], "version": version, "at": now() })),
		None => all.remove(canvas),
	};
	if let Some(folder) = file.parent() {
		fs::create_dir_all(folder)?;
	}
	Ok(fs::write(file, deck::pretty(&Value::Object(all)))?)
}

pub(super) async fn trust(core: &Arc<Core>, canvas: &str, caller: &Caller) -> Answer {
	let Some(mut origin) = fetch::origin(core, canvas) else {
		return Err(ApiError::refused(format!("{canvas} was not forked from a share on this machine")));
	};
	let copy = fetch::kept_copy(core, canvas)?;
	let version = copy.version();
	let cards: Vec<(String, Value)> = copy.share["cards"]
		.as_object()
		.into_iter()
		.flatten()
		.filter(|(_, card)| card["live"].is_string())
		.map(|(id, card)| (id.clone(), card.clone()))
		.collect();
	if cards.is_empty() {
		return Err(ApiError::refused("that share came without its cards' own files, so there is nothing to run: its owner chooses whether they go along"));
	}
	let mut running = origin["trusted"]["cards"].as_object().cloned().unwrap_or_default();
	let mut pen = core.canvases.pen(core, canvas)?;
	let mut made = vec![];
	for (id, card) in cards {
		let base = card["live"].as_str().unwrap_or_default();
		// only where its item still stands on the canvas
		let Some(placed) = item(&pen, &id).cloned() else { continue };
		if !is_path(base) || !base.starts_with("live/") {
			continue;
		}
		let prefix = format!("{base}/");
		let files: Vec<(&str, &Vec<u8>)> = copy.files.iter().filter_map(|(path, bytes)| Some((path.strip_prefix(&prefix)?, bytes))).collect();
		if !files.iter().any(|(path, _)| *path == "index.html") {
			continue;
		}
		let title = card["title"].as_str().unwrap_or("A card").chars().take(120).collect::<String>();
		// the card it already runs as, when it was trusted before; else a card of its own
		let name = match running.get(&id).and_then(Value::as_str).filter(|name| core.cards.exists(core, name)) {
			Some(name) => name.to_string(),
			None => {
				let made = core.call("card.create", json!({ "title": title }), caller.clone()).await?;
				crate::canvas::cards::holder(made["url"].as_str().unwrap_or_default())
					.ok()
					.and_then(|url| match url {
						crate::urls::Url::Card { name, .. } => Some(name),
						_ => None,
					})
					.ok_or_else(|| ApiError::failed("the card was not made"))?
			}
		};
		let folder = crate::canvas::cards::folder(core, &name);
		let mut listed = vec![];
		for (path, bytes) in &files {
			if *path == "card.json" {
				continue;
			}
			let file = path.split('/').fold(folder.clone(), |file, part| file.join(part));
			if let Some(parent) = file.parent() {
				fs::create_dir_all(parent)?;
			}
			fs::write(file, bytes)?;
			listed.push((*path).to_string());
		}
		// its manifest as it came, naming only the files that came with it
		let mut manifest = files
			.iter()
			.find(|(path, _)| *path == "card.json")
			.and_then(|(_, bytes)| serde_json::from_slice::<Value>(bytes).ok())
			.and_then(|manifest| manifest.as_object().cloned())
			.unwrap_or_default();
		manifest.insert("version".into(), json!(1));
		manifest.insert("title".into(), json!(title));
		manifest.insert("files".into(), json!(listed));
		fs::write(folder.join("card.json"), deck::pretty(&Value::Object(manifest)))?;
		core.cards.files_changed(core, &name, caller)?;
		// the picture gives way to the card, where it stands
		let mut card = Map::new();
		for key in ["id", "name", "x", "y", "width", "height", "rotation", "opacity", "layoutPosition"] {
			if let Some(value) = placed.get(key) {
				card.insert(key.into(), value.clone());
			}
		}
		card.insert("type".into(), json!("card"));
		card.insert("url".into(), json!(crate::canvas::cards::card_url(&name)));
		if let Some(there) = item_mut(&mut pen, &id) {
			*there = Value::Object(card);
		}
		running.insert(id.clone(), json!(name));
		made.push(json!({ "item": id, "card": crate::canvas::cards::card_url(&name), "title": title }));
	}
	if made.is_empty() {
		return Err(ApiError::refused("none of that share's cards stand on the canvas any more"));
	}
	core.canvases.write_file(core, canvas, &deck::pretty(&pen), caller)?;
	origin["trusted"] = json!({ "version": version, "at": now(), "cards": running });
	fetch::keep_origin(core, canvas, &origin)?;
	note(core, canvas, &origin, Some(version))?;
	core.emit("deck.changed", json!({ "what": "cards" }), None);
	Ok(json!({ "canvas": canvas, "version": version, "cards": made }))
}

pub(super) async fn untrust(core: &Arc<Core>, canvas: &str, caller: &Caller) -> Answer {
	let Some(mut origin) = fetch::origin(core, canvas) else {
		return Err(ApiError::refused(format!("{canvas} was not forked from a share on this machine")));
	};
	let running = origin["trusted"]["cards"].as_object().cloned().unwrap_or_default();
	if running.is_empty() {
		return Ok(json!({ "canvas": canvas, "cards": 0 }));
	}
	// each card goes back to the picture the copy shows of it, where it stands now
	let shown = intake::take(canvas, &fetch::kept_copy(core, canvas)?);
	let mut pen = core.canvases.pen(core, canvas)?;
	for (id, name) in &running {
		let url = crate::canvas::cards::card_url(name.as_str().unwrap_or_default());
		let Some(there) = item_mut(&mut pen, id).filter(|there| there["type"] == "card" && there["url"] == url.as_str()) else { continue };
		let mut picture = item(&shown.pen, id).cloned().unwrap_or_else(|| json!({ "type": "rectangle", "id": id, "fill": "#8a8a8a26", "cornerRadius": 12 }));
		for key in ["x", "y", "width", "height", "rotation", "opacity", "layoutPosition", "name"] {
			if let Some(value) = there.get(key) {
				picture[key] = value.clone();
			}
		}
		*there = picture;
	}
	core.canvases.write_file(core, canvas, &deck::pretty(&pen), caller)?;
	let mut removed = 0;
	for name in running.values().filter_map(Value::as_str) {
		if core.cards.exists(core, name) && core.call("card.remove", json!({ "url": crate::canvas::cards::card_url(name) }), caller.clone()).await.is_ok() {
			removed += 1;
		}
	}
	origin["trusted"] = Value::Null;
	fetch::keep_origin(core, canvas, &origin)?;
	note(core, canvas, &origin, None)?;
	core.emit("deck.changed", json!({ "what": "cards" }), None);
	Ok(json!({ "canvas": canvas, "cards": removed }))
}
