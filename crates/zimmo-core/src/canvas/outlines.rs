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
use engine_doc::Document;
use engine_paint::look::Look;
use engine_scene::hosts::host_of;
use engine_scene::tree::Item;
use engine_scene::values::{Rgba, Theme, Vars, parse_color};
use engine_scene::{Rect, Root, Scene};
use engine_text::Text;
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;

/// A canvas's outline is remade and sent at most this often, in milliseconds.
const REMADE_EVERY: u64 = 500;

/// The least a window is: a screen at 100%, so a canvas holding one note is not entered at several
/// hundred percent.
const LEAST_WINDOW: (f64, f64) = (1600.0, 1000.0);

/// Every window's shape: 16 across to 10 down.
const SHAPE: (f64, f64) = (16.0, 10.0);

/// How far the window stands off what is drawn, each way: this part of what is drawn, 5%.
const MARGIN_PART: f64 = 20.0;

/// A box's place and size are whole numbers from 0 to this, across the window.
const ACROSS: f64 = 65535.0;

/// How many levels of items an outline holds: the top-level ones and what is in them.
const LEVELS: u8 = 2;

/// The most boxes an outline holds. Past it the smallest are left out: a tile could not show them.
const MOST_BOXES: usize = 2000;

/// A colour weaker than this (OKLCH chroma) has no hue to name: a grey.
const LEAST_CHROMA: f64 = 0.03;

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
	let (window, boxes) = core.outlines.with_words(core, |words| draw(core, canvas, &pen, words));
	let outline = json!({
		"canvas": canvas,
		"version": version,
		"window": { "x": window.x, "y": window.y, "width": window.w, "height": window.h },
		"boxes": boxes,
	});
	core.db.set_outline(canvas, &version, &outline.to_string());
	Ok(outline)
}

// ---- the window

/// The window of a canvas, from the extent of everything drawn on it: grown 5% each way, then
/// about its middle to at least 1,600 by 1,000, then to 16:10. An empty canvas's is 1,600 by 1,000
/// about 0,0.
pub fn window(extent: Option<Rect>) -> Rect {
	let drawn = extent.filter(|extent| extent.w > 0.0 || extent.h > 0.0).unwrap_or_default();
	let width = (drawn.w + drawn.w / MARGIN_PART * 2.0).max(LEAST_WINDOW.0);
	let height = (drawn.h + drawn.h / MARGIN_PART * 2.0).max(LEAST_WINDOW.1);
	let (width, height) = if width * SHAPE.1 > height * SHAPE.0 { (width, width * SHAPE.1 / SHAPE.0) } else { (height * SHAPE.0 / SHAPE.1, height) };
	Rect { x: drawn.cx() - width / 2.0, y: drawn.cy() - height / 2.0, w: width, h: height }
}

// ---- the boxes

/// One item as a box, in canvas units, before it is fitted to the window.
struct Found {
	at: Rect,
	kind: &'static str,
	hue: i32,
}

/// A canvas's window and its boxes, from its pen document laid out by the engine, light.
fn draw(core: &Core, canvas: &str, pen: &Value, words: &Text) -> (Rect, Vec<Value>) {
	let Ok(document) = Document::from_json(pen.clone()) else { return (window(None), vec![]) };
	let scene = Scene::named(canvas, &document, false, words);
	let mut found = Vec::new();
	for root in &scene.roots {
		take(core, &scene.vars, root, 0, 1, &mut found);
	}
	// an arrow is a path item, a line like any other: there are no arrows of links to add
	let extent = scene.extent();
	if found.len() > MOST_BOXES {
		let area = |index: &usize| found[*index].at.w * found[*index].at.h;
		let mut by_size: Vec<usize> = (0..found.len()).collect();
		by_size.sort_by(|a, b| area(b).total_cmp(&area(a)));
		let mut stays = vec![false; found.len()];
		for index in &by_size[..MOST_BOXES] {
			stays[*index] = true;
		}
		let mut stays = stays.into_iter();
		found.retain(|_| stays.next().unwrap_or(false));
	}
	let window = window(extent);
	(window, found.iter().map(|one| fitted(one, &window)).collect())
}

/// A box as the outline holds it: its edges as whole numbers across the window, its kind, its hue.
fn fitted(found: &Found, window: &Rect) -> Value {
	let across = |at: f64, from: f64, span: f64| ((at - from) / span * ACROSS).round().clamp(0.0, ACROSS) as u32;
	let (left, right) = (across(found.at.x, window.x, window.w), across(found.at.right(), window.x, window.w));
	let (top, bottom) = (across(found.at.y, window.y, window.h), across(found.at.bottom(), window.y, window.h));
	json!([left, top, right - left, bottom - top, found.kind, found.hue])
}

/// Takes one item of a laid-out root as a box, and what is in it while there are levels left.
fn take(core: &Core, vars: &Vars, root: &Root, index: u32, level: u8, into: &mut Vec<Found>) {
	let (item, placed) = (&root.tree.items[index as usize], &root.placed[index as usize]);
	if !placed.visible {
		return;
	}
	let fill = first_fill(vars, &placed.theme, item.get("fill"));
	// a group, or a frame with neither fill nor stroke, draws nothing of its own: it is no box and
	// takes up no level, and what is in it stands in its place
	let drawn = match item.kind() {
		"group" => false,
		"frame" => fill.is_some() || item.get("stroke").is_some_and(|stroke| !stroke.is_null()),
		_ => true,
	};
	if drawn {
		let (kind, hue) = kind_and_hue(core, item, fill.as_ref());
		let at = root.bounds[index as usize];
		// a line may be flat; anything else under one unit either way is too small to stand for
		let seen = if kind == "line" { at.w.max(at.h) >= 1.0 } else { at.w.min(at.h) >= 1.0 };
		if seen {
			into.push(Found { at, kind, hue });
		}
	}
	let inside = if drawn { level + 1 } else { level };
	if inside <= LEVELS {
		for &child in &item.children {
			take(core, vars, root, child, inside, into);
		}
	}
}

/// What an item is, of the eight kinds a box has, and its own hue.
fn kind_and_hue(core: &Core, item: &Item, fill: Option<&Fill>) -> (&'static str, i32) {
	let filled = || match fill {
		Some(Fill::Colour(colour)) => hue(colour),
		Some(Fill::Image(address)) => asset_hue(core, address),
		None => -1,
	};
	match item.kind() {
		"card" | "browser" => held(core, item),
		// a note with no fill of its own is the paper the engine draws it on (its painter's colours)
		"note" => ("note", if fill.is_some() { filled() } else { hue(&Look::of(false).note) }),
		"prompt" => ("note", if fill.is_some() { filled() } else { named_hue("#ddd6fe") }),
		"context" => ("note", if fill.is_some() { filled() } else { named_hue("#bfdbfe") }),
		// words have ink, not a colour of their own; a link item is its words in a chip
		"text" | "link" => ("text", -1),
		"frame" => ("frame", filled()),
		"line" => ("line", -1),
		// a path that is only stroked is a line; a filled one is a shape
		"path" if fill.is_none() => ("line", -1),
		_ if matches!(fill, Some(Fill::Image(_))) => ("image", filled()),
		_ => ("shape", filled()),
	}
}

/// A card item or a browser item: a card or an app, by what its url names, in that one's colour.
fn held(core: &Core, item: &Item) -> (&'static str, i32) {
	let url = host_of(item).map(|host| host.url).unwrap_or_default();
	match Url::parse(&url) {
		Url::App { name, .. } => {
			let named = crate::apps::manifest(core, &name).and_then(|manifest| manifest.get("color").and_then(Value::as_str).map(named_hue));
			("app", named.unwrap_or(-1))
		}
		Url::Card { name, .. } => ("card", card_hue(core, &name)),
		_ if item.kind() == "browser" => ("app", -1),
		_ => ("card", -1),
	}
}

// ---- hues

/// What an item is filled with first: a colour, or a picture by its address.
enum Fill {
	Colour(Rgba),
	Image(String),
}

/// The first of an item's fills that draws: a colour written out or behind a `$variable`, the
/// first stop of a gradient, a picture. None for no fill, one switched off, or one that is clear.
fn first_fill(vars: &Vars, theme: &Theme, fill: Option<&Value>) -> Option<Fill> {
	let fills: Vec<&Value> = match fill {
		None | Some(Value::Null) => vec![],
		Some(Value::Array(list)) => list.iter().collect(),
		Some(one) => vec![one],
	};
	let colour = |written: Option<&Value>| vars.color(written, theme).filter(|colour| colour[3] > 0.0).map(Fill::Colour);
	fills.into_iter().find_map(|one| {
		if one.is_string() {
			return colour(Some(one));
		}
		let fields = one.as_object()?;
		if !vars.bool(fields.get("enabled"), theme, true) {
			return None;
		}
		match fields.get("type").and_then(Value::as_str)? {
			"color" | "solid" => colour(fields.get("color")),
			"gradient" => {
				let stops = fields.get("colors").and_then(Value::as_array)?;
				let first = stops.iter().min_by(|a, b| vars.num(a.get("position"), theme, 0.0).total_cmp(&vars.num(b.get("position"), theme, 0.0)))?;
				colour(first.get("color"))
			}
			"image" => fields.get("url").and_then(Value::as_str).map(|address| Fill::Image(address.to_string())),
			_ => None,
		}
	})
}

/// The OKLCH hue of an sRGB colour, in whole degrees from 0 to 359, or -1 for one too grey to have
/// one (a chroma under 0.03).
pub fn hue(colour: &Rgba) -> i32 {
	let linear = |channel: f32| {
		let channel = f64::from(channel);
		if channel <= 0.04045 { channel / 12.92 } else { ((channel + 0.055) / 1.055).powf(2.4) }
	};
	let (red, green, blue) = (linear(colour[0]), linear(colour[1]), linear(colour[2]));
	let long = (0.412_221_470_8 * red + 0.536_332_536_3 * green + 0.051_445_992_9 * blue).cbrt();
	let medium = (0.211_903_498_2 * red + 0.680_699_545_1 * green + 0.107_396_956_6 * blue).cbrt();
	let short = (0.088_302_461_9 * red + 0.281_718_837_6 * green + 0.629_978_700_5 * blue).cbrt();
	let green_to_red = 1.977_998_495_1 * long - 2.428_592_205 * medium + 0.450_593_709_9 * short;
	let blue_to_yellow = 0.025_904_037_1 * long + 0.782_771_766_2 * medium - 0.808_675_766 * short;
	if green_to_red.hypot(blue_to_yellow) < LEAST_CHROMA {
		return -1;
	}
	blue_to_yellow.atan2(green_to_red).to_degrees().rem_euclid(360.0).round() as i32 % 360
}

/// The hue of a colour as it is written (a hex, a name), or -1 when it is none.
fn named_hue(written: &str) -> i32 {
	parse_color(written).map_or(-1, |colour| hue(&colour))
}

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
