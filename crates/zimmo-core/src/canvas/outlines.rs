//! Outlines (spec C.7): each canvas as its window and a coloured box per item, which Home draws
//! the canvas's tile from.
//!
//! ```text
//! Outline    = { canvas, version, window: Box, boxes: OutlineBox[] }
//! OutlineBox = [x, y, width, height, kind, hue]
//!   x, y, width, height   0 to 65,535 across the window
//!   kind                  card | app | note | text | image | shape | frame | line
//!   hue                   an OKLCH hue, 0 to 359, or -1 for none
//! window     = everything drawn plus 5% each way, at least 1,600 by 1,000, shaped 16:10
//! ```
//!
//! The boxes come from the engine's own layout, run natively (`engine-scene`, as a picture's are),
//! so a box sits where its item is drawn. An outline is kept in `.zc/core.sqlite` beside the
//! version of the canvas it was made from, remade when the canvas changes (at most every 500 ms
//! for one canvas, and `outline.changed` says so), and made on the spot for whoever asks while
//! it is missing or behind.

use crate::api::ApiResult;
use crate::calls::Table;
use crate::canvas::canvases::HOME;
use crate::canvas::cards;
use crate::urls::Url;
use crate::{Core, deck, now};
use engine_paint::outline_of::{Hues, draw, named_hue};
pub use engine_paint::outline_of::{hue, window};
use engine_text::Text;
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;

/// A canvas's outline is remade and sent at most this often, in milliseconds.
const REMADE_EVERY: u64 = 500;

/// The rules an outline is made by, as a number: outlines kept by other rules are made again.
const RULES: &str = "1";

/// The words measured for this many outlines are remembered, then forgotten, so the engine's memory
/// of them does not grow for as long as the core runs.
const WORDS_KEPT_FOR: u32 = 64;

/// What the core remembers between outlines.
#[derive(Default)]
pub struct Outlines {
	turns: Mutex<Turns>,
	/// The engine's words with the fonts it measures them by, read with the first outline, and how
	/// many outlines it has measured for since it last forgot.
	words: Mutex<Option<(Text, u32)>>,
}

/// Which canvases wait for a new outline, and what was last sent of each.
#[derive(Default)]
struct Turns {
	/// The canvases that changed since their outline was made.
	waiting: HashSet<String>,
	/// When each canvas's outline was last remade, and the hash of what was sent then.
	sent: HashMap<String, (u64, String)>,
}

pub fn bind(table: &mut Table) {
	table.now("home.outlines", |core, _, _| Ok(Value::Array(core.canvases.names(core).iter().filter_map(|name| current(core, name).ok()).collect())));
}

/// A canvas changed: its outline is remade when its turn comes. Home has none: it is not a tile.
pub fn canvas_changed(core: &Core, canvas: &str) {
	if canvas != HOME {
		core.outlines.turns.lock().waiting.insert(canvas.to_string());
	}
}

/// A card's colour may have changed, with its manifest or the picture kept of it: the canvases that
/// place it are remade.
pub fn card_changed(core: &Core, name: &str) {
	for placed in core.db.links_to(&cards::card_url(name)).iter().filter(|link| link.show == "placed") {
		if let Url::Item { canvas, .. } = Url::parse(&placed.source) {
			canvas_changed(core, &canvas);
		}
	}
}

/// Forgets every outline when they were made by other rules than this core's: each is made again
/// when it is next asked for.
pub fn forget_if_behind(core: &Core) {
	if core.db.kept("outline-rules").as_deref() != Some(RULES) {
		core.db.forget_outlines(None);
		core.db.keep("outline-rules", RULES);
	}
}

impl Outlines {
	/// Remakes the outline of each canvas that waits for one and was not remade in the last 500 ms,
	/// and tells every page. Called a few times a second.
	pub fn remake_waiting(&self, core: &Core) {
		let due: Vec<String> = {
			let mut turns = self.turns.lock();
			let time = now();
			let due: Vec<String> =
				turns.waiting.iter().filter(|name| turns.sent.get(*name).is_none_or(|(sent, _)| time.saturating_sub(*sent) >= REMADE_EVERY)).cloned().collect();
			for name in &due {
				turns.waiting.remove(name);
			}
			due
		};
		for name in due {
			// one that was removed while it waited has no outline to make
			if !core.canvases.exists(core, &name) {
				self.turns.lock().sent.remove(&name);
				continue;
			}
			match remake(core, &name) {
				Ok(outline) => {
					// the same outline again (a card's new picture with the hue it had) is not sent twice
					let hash = deck::hash(outline.to_string().as_bytes());
					let was = self.turns.lock().sent.insert(name.clone(), (now(), hash.clone()));
					if was.is_none_or(|(_, sent)| sent != hash) {
						core.emit("outline.changed", outline, Some(&format!("#canvas/{name}")));
					}
				}
				Err(error) => eprintln!("zimmod: no outline of {name}: {}", error.message),
			}
		}
	}

	/// Runs something with the engine's words, reading the fonts first when this is the first time.
	fn with_words<T>(&self, core: &Core, run: impl FnOnce(&Text) -> T) -> T {
		let mut words = self.words.lock();
		let (text, outlines) = words.get_or_insert_with(|| {
			let mut text = Text::new();
			for file in crate::pictures::fonts(core) {
				text.add_font_file(file);
			}
			(text, 0)
		});
		*outlines += 1;
		if *outlines > WORDS_KEPT_FOR {
			text.forget();
			*outlines = 0;
		}
		run(text)
	}
}

/// The version a canvas is at.
fn version_of(core: &Core, canvas: &str) -> ApiResult<String> {
	Ok(core.canvases.revisions(core, canvas, 1)?.pop().map(|newest| newest.version).unwrap_or_default())
}

/// A canvas's outline as kept, made again first when there is none or the canvas changed since.
fn current(core: &Core, canvas: &str) -> ApiResult<Value> {
	let version = version_of(core, canvas)?;
	let kept = core.db.outline(canvas).filter(|(made_from, _)| *made_from == version).and_then(|(_, outline)| serde_json::from_str(&outline).ok());
	match kept {
		Some(outline) => Ok(outline),
		None => remake(core, canvas),
	}
}

/// Makes a canvas's outline from the canvas as it now is, and keeps it.
fn remake(core: &Core, canvas: &str) -> ApiResult<Value> {
	// the version is read first: a change that lands between the two leaves the outline marked
	// behind, never ahead, so it is made again
	let version = version_of(core, canvas)?;
	let pen = core.canvases.pen(core, canvas)?;
	let (window, boxes) = core.outlines.with_words(core, |words| draw(canvas, &pen, words, &CoreHues(core)));
	let outline = json!({
		"canvas": canvas,
		"version": version,
		"window": { "x": window.x, "y": window.y, "width": window.w, "height": window.h },
		"boxes": boxes,
	});
	core.db.set_outline(canvas, &version, &outline.to_string());
	Ok(outline)
}

/// What the core knows of an item's colour: a card's own, an app's from its manifest, a picture's
/// main one. The outline's rule itself is the engine's (`engine_paint::outline_of`).
struct CoreHues<'a>(&'a Core);

impl Hues for CoreHues<'_> {
	/// A card item or a browser item: a card or an app, by what its url names, in that one's colour.
	fn held(&self, url: &str, browser: bool) -> (&'static str, i32) {
		match Url::parse(url) {
			Url::App { name, .. } => {
				let named = crate::apps::manifest(self.0, &name).and_then(|manifest| manifest.get("color").and_then(Value::as_str).map(named_hue));
				("app", named.unwrap_or(-1))
			}
			Url::Card { name, .. } => ("card", card_hue(self.0, &name)),
			_ if browser => ("app", -1),
			_ => ("card", -1),
		}
	}

	fn picture(&self, address: &str) -> i32 {
		asset_hue(self.0, address)
	}
}

// ---- hues

/// The hue of the main colour of a picture, from its file's bytes: the average of its vivid pixels
/// (an HSV saturation over 0.28, the brightest channel from 50 to 248), each weighted by its
/// saturation. -1 when under 1.2% of what it shows is vivid, or it is not a picture this reads.
pub fn main_hue(bytes: &[u8]) -> i32 {
	let Ok(decoded) = image::load_from_memory(bytes) else { return -1 };
	// a small copy says as much about its colour as the whole picture
	let small = decoded.thumbnail(64, 64).to_rgba8();
	let (mut sum, mut weight, mut shown, mut vivid) = ([0.0_f64; 3], 0.0_f64, 0_u32, 0_u32);
	for pixel in small.pixels() {
		let [red, green, blue, alpha] = pixel.0;
		if alpha < 128 {
			continue;
		}
		shown += 1;
		let (brightest, dullest) = (red.max(green).max(blue), red.min(green).min(blue));
		let saturation = if brightest == 0 { 0.0 } else { f64::from(brightest - dullest) / f64::from(brightest) };
		if saturation > 0.28 && (50..=248).contains(&brightest) {
			vivid += 1;
			weight += saturation;
			for (total, channel) in sum.iter_mut().zip([red, green, blue]) {
				*total += f64::from(channel) * saturation;
			}
		}
	}
	if vivid == 0 || f64::from(vivid) < f64::from(shown) * 0.012 {
		return -1;
	}
	hue(&[(sum[0] / weight / 255.0) as f32, (sum[1] / weight / 255.0) as f32, (sum[2] / weight / 255.0) as f32, 1.0])
}

/// A hue that takes a while to work out, remembered in the database under `key` for as long as
/// `stamp` (what it was worked out from) stays the same.
fn remembered(core: &Core, key: &str, stamp: &str, work_out: impl FnOnce() -> i32) -> i32 {
	let kept = core.db.kept(key);
	if let Some(hue) = kept.as_deref().and_then(|kept| kept.strip_prefix(stamp)).and_then(|rest| rest.strip_prefix(' ')).and_then(|hue| hue.parse().ok()) {
		return hue;
	}
	let hue = work_out();
	core.db.keep(key, &format!("{stamp} {hue}"));
	hue
}

/// The hue of an image fill's picture, one in the deck's assets: worked out once for the file as
/// it is (its size and when it was written).
fn asset_hue(core: &Core, address: &str) -> i32 {
	let Url::Asset(path) = Url::parse(address) else { return -1 };
	let Ok(file) = core.deck.within(&format!("assets/{path}")) else { return -1 };
	let Ok(about) = fs::metadata(&file) else { return -1 };
	let written = about.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |since| since.as_millis());
	remembered(core, &format!("hue:{address}"), &format!("{}:{written}", about.len()), || fs::read(&file).map_or(-1, |bytes| main_hue(&bytes)))
}

/// A card's hue: the colour its manifest names, else the main colour of a picture already kept of
/// it (none is drawn for this), else none.
fn card_hue(core: &Core, name: &str) -> i32 {
	if !core.cards.exists(core, name) {
		return -1;
	}
	if let Some(named) = cards::color(core, name) {
		return named_hue(&named);
	}
	let url = cards::card_url(name);
	match crate::pictures::kept(core, &url) {
		Some((key, file)) => remembered(core, &format!("hue:{url}"), &key, || fs::read(&file).map_or(-1, |bytes| main_hue(&bytes))),
		None => -1,
	}
}

#[cfg(test)]
#[path = "outlines_tests.rs"]
mod tests;
