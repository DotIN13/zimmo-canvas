//! Making a canvas's outline (spec C.7): its window and a coloured box per item, which Home draws
//! the canvas's tile from ([`crate::outline`] draws one).
//!
//! ```text
//! Outline    = { window: Box, boxes: OutlineBox[] }
//! OutlineBox = [x, y, width, height, kind, hue]
//!   x, y, width, height   0 to 65,535 across the window
//!   kind                  card | app | note | text | image | shape | frame | line
//!   hue                   an OKLCH hue, 0 to 359, or -1 for none
//! window     = everything drawn plus 5% each way, at least 1,600 by 1,000, shaped 16:10
//! ```
//!
//! The boxes come from the engine's own layout, so a box sits where its item is drawn. The rule is
//! here once, for whoever holds the canvas: a machine's core runs it natively, and a page runs it
//! in the engine it draws with (the cloud's viewer, which has no core to ask). What only the
//! deck's holder knows of an item, the colour of a card or of a picture, is asked of [`Hues`].

use crate::look::Look;
use engine_doc::Document;
use engine_scene::hosts::host_of;
use engine_scene::tree::Item;
use engine_scene::values::{Rgba, Theme, Vars, parse_color};
use engine_scene::{Rect, Root, Scene};
use engine_text::Text;
use serde_json::{Value, json};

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
pub const MOST_BOXES: usize = 2000;

/// A colour weaker than this (OKLCH chroma) has no hue to name: a grey.
const LEAST_CHROMA: f64 = 0.03;

/// What only whoever holds the deck knows of an item's colour.
pub trait Hues {
	/// A card item or a browser item, by the url it holds: a card or an app, in that one's hue.
	fn held(&self, url: &str, browser: bool) -> (&'static str, i32);
	/// The hue of the main colour of the picture at an address.
	fn picture(&self, address: &str) -> i32;
}

/// Nothing known of cards and pictures: each is its kind, with no hue of its own.
pub struct NoHues;

impl Hues for NoHues {
	fn held(&self, url: &str, browser: bool) -> (&'static str, i32) {
		if browser || url.starts_with("#app/") { ("app", -1) } else { ("card", -1) }
	}

	fn picture(&self, _: &str) -> i32 {
		-1
	}
}

/// A canvas's outline as JSON: its window and its boxes.
pub fn outline(canvas: &str, pen: &Value, words: &Text, hues: &dyn Hues) -> Value {
	let (window, boxes) = draw(canvas, pen, words, hues);
	json!({ "window": { "x": window.x, "y": window.y, "width": window.w, "height": window.h }, "boxes": boxes })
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
pub fn draw(canvas: &str, pen: &Value, words: &Text, hues: &dyn Hues) -> (Rect, Vec<Value>) {
	let Ok(document) = Document::from_json(pen.clone()) else { return (window(None), vec![]) };
	let scene = Scene::named(canvas, &document, false, words);
	let mut found = Vec::new();
	for root in &scene.roots {
		take(hues, &scene.vars, root, 0, 1, &mut found);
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
fn take(hues: &dyn Hues, vars: &Vars, root: &Root, index: u32, level: u8, into: &mut Vec<Found>) {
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
		let (kind, hue) = kind_and_hue(hues, item, fill.as_ref());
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
			take(hues, vars, root, child, inside, into);
		}
	}
}

/// What an item is, of the eight kinds a box has, and its own hue.
fn kind_and_hue(hues: &dyn Hues, item: &Item, fill: Option<&Fill>) -> (&'static str, i32) {
	let filled = || match fill {
		Some(Fill::Colour(colour)) => hue(colour),
		Some(Fill::Image(address)) => hues.picture(address),
		None => -1,
	};
	match item.kind() {
		"card" | "browser" => held(hues, item),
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

/// A card item or a browser item: a card or an app, by what its url names.
fn held(hues: &dyn Hues, item: &Item) -> (&'static str, i32) {
	let url = host_of(item).map(|host| host.url).unwrap_or_default();
	hues.held(&url, item.kind() == "browser")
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
pub fn named_hue(written: &str) -> i32 {
	parse_color(written).map_or(-1, |colour| hue(&colour))
}

#[cfg(test)]
mod tests {
	use super::*;

	fn boxes(items: Value) -> Vec<Value> {
		let pen = json!({ "version": "2.26", "children": items });
		outline("plan", &pen, &Text::new(), &NoHues)["boxes"].as_array().cloned().unwrap_or_default()
	}

	#[test]
	fn an_outline_is_a_window_and_a_box_for_each_item() {
		let pen = json!({ "version": "2.26", "children": [
			{ "type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 800, "height": 500, "fill": "#2563eb" },
			{ "type": "card", "id": "c", "url": "#card/pricing", "x": 900, "y": 0, "width": 300, "height": 200 },
			{ "type": "browser", "id": "b", "url": "#app/files", "x": 900, "y": 300, "width": 300, "height": 200 },
		] });
		let made = outline("plan", &pen, &Text::new(), &NoHues);
		// what is drawn is about 1,200 by 500: with its margin it is under the least window, which is 16 by 10
		let window = &made["window"];
		assert_eq!((window["width"].as_f64(), window["height"].as_f64(), window["y"].as_f64()), (Some(1600.0), Some(1000.0), Some(-250.0)));
		let left = window["x"].as_f64().unwrap();
		assert!((left + 200.0).abs() < 2.0, "the window is about the middle of what is drawn: {left}");
		let kinds: Vec<(&str, i64)> = made["boxes"].as_array().unwrap().iter().map(|one| (one[4].as_str().unwrap(), one[5].as_i64().unwrap())).collect();
		assert_eq!(kinds.len(), 3);
		assert_eq!(kinds[0].0, "shape");
		assert!(kinds[0].1 >= 0, "a blue has a hue");
		// with nobody to ask, a card and an app are their kinds with no hue of their own
		assert_eq!((kinds[1], kinds[2]), (("card", -1), ("app", -1)));
		// a box's edges are whole numbers across the window: the first starts where 0 lies in it, and is half of it wide
		let first = &made["boxes"][0];
		assert_eq!(first[0].as_f64(), Some((-left / 1600.0 * 65535.0).round()));
		assert_eq!((first[1].as_u64(), first[2].as_u64(), first[3].as_u64()), (Some(16384), Some(32768), Some(32767)));
	}

	#[test]
	fn an_empty_canvas_has_the_least_window_and_no_boxes() {
		assert!(boxes(json!([])).is_empty());
		assert_eq!(window(None), Rect { x: -800.0, y: -500.0, w: 1600.0, h: 1000.0 });
		assert_eq!(hue(&[0.5, 0.5, 0.5, 1.0]), -1, "a grey has no hue");
		assert_eq!(named_hue("not a colour"), -1);
	}
}
