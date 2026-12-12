//! The deck's files through the API: reading and writing text files, listing folders, and saving
//! a picture or another file into assets/.
//!
//! A file is named the way anything is (spec A.1): a path inside the deck, an `#asset/…` URL, or
//! the address a card's bridge gave it (`/cards/pricing/cache.json`). A card's part written this
//! way goes into the card's history under the caller, at once.

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, maybe, text};
use crate::canvas::canvases::HOME;
use crate::urls::{Url, decode};
use crate::{Core, deck};
use base64::Engine;
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

/// The largest text file read or written through the API.
const LARGEST_TEXT: u64 = 8 * 1024 * 1024;

/// The largest file saved into assets/ in one call.
const LARGEST_ASSET: usize = 64 * 1024 * 1024;

pub fn bind(table: &mut Table) {
	table.now("file.read", read);
	table.now("file.write", write);
	table.now("file.list", list);
	table.now("file.move", rename);
	table.now("file.remove", remove);
	table.now("asset.put", put);
}

/// The path inside the deck a file's name means, as the deck writes paths: "cards/pricing/a.json".
pub fn deck_path(written: &str) -> ApiResult<String> {
	// an address the core serves, with or without its origin
	let address = match written.find("://") {
		Some(at) if written.starts_with("http") => written[at + 3..].find('/').map(|slash| &written[at + 3 + slash..]).unwrap_or("/"),
		_ => written,
	};
	let address = address.split(['?']).next().unwrap_or(address);
	let path = match Url::parse(address) {
		Url::Asset(path) => format!("assets/{path}"),
		Url::Card { name, part: None } => format!("cards/{name}/index.html"),
		Url::Canvas(name) if name == HOME => "home.pen".to_string(),
		Url::Canvas(name) => format!("canvases/{name}/canvas.pen"),
		Url::Relative(path) => {
			let path = path.split('/').map(decode).collect::<Vec<_>>().join("/");
			match path.trim_start_matches('/') {
				inside if path.starts_with("/app/") => format!("apps/{}", &inside[4..]),
				inside => inside.to_string(),
			}
		}
		_ => return Err(ApiError::bad_args(format!("{written} does not name a file of the deck"))),
	};
	Ok(path)
}

/// A file:/// URL's place on this device (D.10): anywhere, with no sandbox (principle 2).
pub fn outside_path(written: &str) -> Option<PathBuf> {
	let path = written.strip_prefix("file://")?;
	path.starts_with('/').then(|| PathBuf::from(decode(path)))
}

/// Where a file named by a deck URL, a deck path or a file:/// URL is on disk, and its name as said.
pub fn located(core: &Core, written: &str) -> ApiResult<(PathBuf, String)> {
	match outside_path(written) {
		Some(path) => Ok((path, written.to_string())),
		None => open_file(core, written),
	}
}

/// The file on disk, for what may be read or written by hand: not the histories, not `.zc/`.
fn open_file(core: &Core, written: &str) -> ApiResult<(PathBuf, String)> {
	let path = deck_path(written)?;
	if path.split('/').any(|part| part == ".zc" || part == ".git") || path.ends_with(".loro") {
		return Err(ApiError::refused(format!("{path} is kept by ZimmoCanvas and is not read or written by hand")));
	}
	Ok((core.deck.within(&path)?, path))
}

fn read(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let (file, path) = located(core, text(args, "url"))?;
	let size = fs::metadata(&file).map_err(|_| ApiError::not_found(format!("the file {path}")))?.len();
	if size > LARGEST_TEXT {
		return Err(ApiError::refused(format!("{path} is {} MB: too large to read as text", size / 1024 / 1024)));
	}
	let bytes = fs::read(&file)?;
	let content = String::from_utf8(bytes).map_err(|_| ApiError::refused(format!("{path} is not a text file")))?;
	Ok(json!({ "content": content, "hash": deck::hash(content.as_bytes()) }))
}

fn write(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let (file, path) = located(core, text(args, "url"))?;
	let content = text(args, "content");
	if content.len() as u64 > LARGEST_TEXT {
		return Err(ApiError::refused("that is more than 8 MB of text: save it with asset.put"));
	}
	if let Some(parent) = file.parent() {
		fs::create_dir_all(parent)?;
	}
	fs::write(&file, content)?;
	if outside_path(&path).is_none() {
		took_in(core, &path, caller)?;
	}
	Ok(json!({ "hash": deck::hash(content.as_bytes()) }))
}

/// A file of the deck was written by `caller`: when it is a card's part or a canvas's pen file, the
/// change goes into that history now, under the caller, before the watcher sees it as nobody's.
pub fn took_in(core: &Core, path: &str, caller: &Caller) -> ApiResult<()> {
	let parts: Vec<&str> = path.split('/').collect();
	match parts.as_slice() {
		["cards", name, ..] if core.cards.exists(core, name) => {
			core.cards.files_changed(core, name, caller)?;
		}
		["canvases", name, "canvas.pen"] => core.canvases.file_changed(core, name, caller)?,
		["home.pen"] => core.canvases.file_changed(core, HOME, caller)?,
		_ => {}
	}
	Ok(())
}

fn list(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let (path, folder) = match outside_path(text(args, "path")) {
		Some(folder) => (text(args, "path").to_string(), folder),
		None => {
			let path = deck_path(text(args, "path")).unwrap_or_default();
			let folder = if path.is_empty() || path == "." { core.deck.root.clone() } else { core.deck.within(&path)? };
			(path, folder)
		}
	};
	let entries = fs::read_dir(&folder).map_err(|_| ApiError::not_found(format!("the folder {path}")))?;
	let mut out: Vec<Value> = entries
		.flatten()
		.filter_map(|entry| {
			let name = entry.file_name().to_str()?.to_string();
			let meta = entry.metadata().ok()?;
			let changed =
				meta.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map(|since| since.as_millis() as u64).unwrap_or(0);
			(name != ".zc" && name != ".git" && name != ".DS_Store")
				.then(|| json!({ "name": name, "folder": meta.is_dir(), "size": if meta.is_dir() { 0 } else { meta.len() }, "changed": changed }))
		})
		.collect();
	out.sort_by(|a, b| (b["folder"].as_bool(), a["name"].as_str()).cmp(&(a["folder"].as_bool(), b["name"].as_str())));
	Ok(Value::Array(out))
}

/// A deck path as the URL that names it, when it is in assets/.
fn asset_url(path: &str) -> Option<String> {
	path.strip_prefix("assets/").map(|inside| Url::Asset(inside.to_string()).to_string())
}

fn rename(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let (from, from_path) = open_file(core, text(args, "url"))?;
	let (to, to_path) = open_file(core, text(args, "to"))?;
	if !from.is_file() {
		return Err(ApiError::not_found(format!("the file {from_path}")));
	}
	if to.exists() {
		return Err(ApiError::taken(format!("a file at {to_path}")));
	}
	if let Some(parent) = to.parent() {
		fs::create_dir_all(parent)?;
	}
	fs::rename(&from, &to)?;
	// a URL written before the move still resolves (A.1)
	if let (Some(old), Some(new)) = (asset_url(&from_path), asset_url(&to_path)) {
		crate::canvas::links::record_move(core, &old, &new);
	}
	took_in(core, &from_path, caller)?;
	took_in(core, &to_path, caller)?;
	Ok(json!({ "url": asset_url(&to_path).unwrap_or(to_path) }))
}

fn remove(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let (file, path) = open_file(core, text(args, "url"))?;
	if !file.is_file() {
		return Err(ApiError::not_found(format!("the file {path}")));
	}
	core.deck.trash(&file)?;
	took_in(core, &path, caller)?;
	if let Some(url) = asset_url(&path) {
		crate::canvas::links::target_gone(core, &url, path.rsplit('/').next().unwrap_or(&path));
	}
	Ok(Value::Null)
}

/// Saves a file into assets/, under a project (spec B.6); what every project uses goes in shared.
fn put(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let project = maybe(args, "project").map(deck::slug).filter(|p| !p.is_empty()).unwrap_or_else(|| "shared".to_string());
	let name = text(args, "name").rsplit(['/', '\\']).next().unwrap_or_default().trim();
	if name.is_empty() || name.starts_with('.') {
		return Err(ApiError::bad_args("a file needs a name"));
	}
	let bytes = base64::engine::general_purpose::STANDARD
		.decode(text(args, "base64").trim())
		.map_err(|_| ApiError::bad_args("base64 holds the file's bytes as base64"))?;
	if bytes.len() > LARGEST_ASSET {
		return Err(ApiError::refused("that file is more than 64 MB: keep it where it is and name it by a file:/// URL"));
	}
	let folder = core.deck.assets().join(&project);
	fs::create_dir_all(&folder)?;
	// a name already taken by other content gets a number; the same content is the same file
	let (stem, ending) = match name.rsplit_once('.') {
		Some((stem, ending)) if !stem.is_empty() => (stem.to_string(), format!(".{ending}")),
		_ => (name.to_string(), String::new()),
	};
	let mut saved = name.to_string();
	let mut n = 2;
	while folder.join(&saved).exists() && fs::read(folder.join(&saved)).ok().as_deref() != Some(bytes.as_slice()) {
		saved = format!("{stem}-{n}{ending}");
		n += 1;
	}
	fs::write(folder.join(&saved), &bytes)?;
	Ok(json!({ "url": Url::Asset(format!("{project}/{saved}")).to_string() }))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_file_is_named_like_anything_else() {
		assert_eq!(deck_path("cards/pricing/cache.json").unwrap(), "cards/pricing/cache.json");
		assert_eq!(deck_path("/cards/pricing/cache.json?version=3").unwrap(), "cards/pricing/cache.json");
		assert_eq!(deck_path("http://127.0.0.1:4747/cards/pricing/a%20b.json").unwrap(), "cards/pricing/a b.json");
		assert_eq!(deck_path("#asset/launch/logo.png").unwrap(), "assets/launch/logo.png");
		assert_eq!(deck_path("/app/notes/data.json").unwrap(), "apps/notes/data.json");
		assert_eq!(deck_path("#canvas/plan").unwrap(), "canvases/plan/canvas.pen");
		assert!(deck_path("#agent/ada").is_err());
	}

	#[test]
	fn a_file_anywhere_on_this_device_is_named_by_its_file_url() {
		assert_eq!(outside_path("file:///Users/me/a%20b.pdf"), Some(PathBuf::from("/Users/me/a b.pdf")));
		assert_eq!(outside_path("#asset/a.pdf"), None);
		assert_eq!(outside_path("file://host/a.pdf"), None);
	}
}
