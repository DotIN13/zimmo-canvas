//! Sharing a canvas with other people (spec B.10): the owner's machine writes a copy that holds
//! no code and nothing of the canvas's past, and the copy is all that ever leaves.
//!
//! - `copy`: the copy itself, built from an allowlist of what the engine draws.
//! - `still`: a card as a still page, every script, handler and outward link left out.
//! - `strip`: a picture without what its file says about where it was taken.
//! - `cloud`: a share kept by the cloud: sent, sent again, set, taken away, listed.
//! - `fetch`: someone's copy fetched, every file checked against its name.
//! - `intake`: a fetched copy made fit for this deck, by the same allowlist applied again.
//! - `fork`: a canvas made from a share, and the owner's later versions merged into it.
//! - `trust`: a fork's cards allowed to run as cards of this deck, and that taken back.
//! - here: the calls. `share.preview` makes the copy and says what is in it and what was left
//!   out, which an agent may ask for; `share.export` writes it as a folder, which is the
//!   person's own act, as every way of sharing is.

mod allowed;
pub mod cloud;
pub mod copy;
pub mod fetch;
pub mod fork;
pub mod intake;
pub mod still;
pub mod strip;
pub mod trust;

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, maybe, text};
use crate::urls::Url;
use crate::{Core, deck};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

static RULES: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../../../../rules/share.json")).expect("rules/share.json is JSON"));

pub(crate) fn rule(path: &str) -> u64 {
	RULES.pointer(path).and_then(Value::as_u64).unwrap_or_else(|| panic!("rules/share.json has no {path}"))
}

pub fn bind(table: &mut Table) {
	table.waits("share.preview", preview);
	table.waits("share.export", export);
	cloud::bind(table);
	fork::bind(table);
	trust::bind(table);
}

/// What a call says of the copy it wants.
fn wanted(args: &Value) -> copy::Wanted {
	copy::Wanted {
		frame: maybe(args, "frame").map(str::to_string),
		live: args["live"] == true,
		fork: args["fork"] != false,
		follows: maybe(args, "follows").unwrap_or("published").to_string(),
		licence: maybe(args, "licence").map(str::to_string),
	}
}

fn canvas_of(core: &Core, args: &Value) -> ApiResult<String> {
	let written = text(args, "canvas");
	let name = match Url::parse(written) {
		Url::Canvas(name) | Url::Relative(name) => name,
		_ => return Err(ApiError::bad_args(format!("{written} is not a canvas"))),
	};
	if !core.canvases.exists(core, &name) {
		return Err(ApiError::not_found(format!("the canvas {name}")));
	}
	Ok(name)
}

/// The cards placed on a canvas, or under one frame of it, by their URLs.
fn cards_on(pen: &Value, frame: Option<&str>, inside: bool, into: &mut Vec<String>) {
	let inside = inside || frame.is_none() || pen["id"].as_str() == frame;
	if inside && pen["type"] == "card" {
		into.extend(pen["url"].as_str().map(str::to_string));
	}
	for child in pen["children"].as_array().into_iter().flatten() {
		cards_on(child, frame, inside, into);
	}
}

/// Has the cards that have no picture yet drawn, so the copy can show them: for up to half a
/// minute, and only where the core's own page is there to draw them.
async fn pictures_first(core: &Arc<Core>, canvas: &str, frame: Option<&str>) {
	if core.port() == 0 {
		return;
	}
	let Ok(pen) = core.canvases.pen(core, canvas) else { return };
	let mut urls = vec![];
	cards_on(&pen, frame, false, &mut urls);
	urls.sort();
	urls.dedup();
	let until = Instant::now() + Duration::from_secs(30);
	for url in urls {
		if crate::pictures::kept(core, &url).is_some() {
			continue;
		}
		if Instant::now() >= until {
			break;
		}
		let _ = core.call("picture.get", json!({ "url": url, "width": 1024, "wait": true }), Caller::core()).await;
	}
}

/// Makes the copy and says what is in it: the very files that would go, each with its size,
/// and what was left out and how much of it. The files are kept in the deck's own folder for
/// the page to draw from.
async fn preview(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let canvas = canvas_of(&core, &args)?;
	let wanted = wanted(&args);
	pictures_first(&core, &canvas, wanted.frame.as_deref()).await;
	let made = copy::make(&core, &canvas, &wanted)?;
	let inside = match &wanted.frame {
		Some(frame) => format!("{canvas}.{}", deck::slug(frame)),
		None => canvas.clone(),
	};
	let folder = core.deck.own().join("share").join("preview").join(inside);
	let written = write(&made, &folder)?;
	let relative = core.deck.relative(&folder).unwrap_or_default();
	Ok(json!({
		"title": made.share["title"],
		"folder": relative,
		"items": made.share["items"],
		"cards": made.share["cards"].as_object().map(serde_json::Map::len).unwrap_or(0),
		"files": written.iter().map(|(path, size)| json!({ "path": path, "size": size })).collect::<Vec<_>>(),
		"bytes": written.iter().map(|(_, size)| size).sum::<u64>(),
		"left": made.share["left"],
	}))
}

/// Writes a copy as a folder, taking the place of a copy that was there. Answers every file
/// and its size.
pub(crate) fn write(made: &copy::Copy, folder: &Path) -> ApiResult<Vec<(String, u64)>> {
	if folder.exists() {
		// only a folder that is a copy, or empty, is written over
		let is_copy = folder.join("share.json").is_file() && folder.join("canvas.pen").is_file();
		let empty = fs::read_dir(folder).map(|mut entries| entries.next().is_none()).unwrap_or(false);
		if !is_copy && !empty {
			return Err(ApiError::refused(format!("{} holds other things: give an empty folder, or one that is not there yet", folder.display())));
		}
		if is_copy {
			fs::remove_dir_all(folder)?;
		}
	}
	let mut written = vec![];
	for (path, bytes) in made.all() {
		let file = path.split('/').fold(folder.to_path_buf(), |file, part| file.join(part));
		if let Some(parent) = file.parent() {
			fs::create_dir_all(parent)?;
		}
		fs::write(&file, &bytes)?;
		written.push((path, bytes.len() as u64));
	}
	Ok(written)
}

/// The same copy as a folder anywhere on the machine: to hand over, or to put on a web server.
async fn export(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let canvas = canvas_of(&core, &args)?;
	let wanted = wanted(&args);
	let folder = text(&args, "folder").trim();
	if folder.is_empty() {
		return Err(ApiError::bad_args("folder is where the copy is written: a whole path, or one inside the deck"));
	}
	let folder = if Path::new(folder).is_absolute() { PathBuf::from(folder) } else { core.deck.within(folder)? };
	// never over the deck's own things
	if folder == core.deck.root || folder.starts_with(core.deck.own()) || core.deck.root.starts_with(&folder) {
		return Err(ApiError::refused("a copy is written to a folder of its own, not over the deck"));
	}
	pictures_first(&core, &canvas, wanted.frame.as_deref()).await;
	let made = copy::make(&core, &canvas, &wanted)?;
	let written = write(&made, &folder)?;
	Ok(json!({
		"folder": folder.display().to_string(),
		"files": written.len(),
		"bytes": written.iter().map(|(_, size)| size).sum::<u64>(),
		"left": made.share["left"],
	}))
}

#[cfg(test)]
#[path = "fork_tests.rs"]
mod fork_tests;
#[cfg(test)]
#[path = "share_tests.rs"]
mod tests;
