//! Text on demand (spec C.6): the page holds no copy of the drawn text. It asks for the text
//! item under a point, for that item's lines as the engine laid them (to make real, see-through
//! text over them, which the browser selects and copies), for the words a selection covers, for
//! every place a search's words are, and, with screen reader support on, for a reading copy of
//! what is in view.
//!
//! Offsets and lengths count UTF-16 units of an item's words as drawn (a linked `[words](href)`
//! is its words), which is how the browser counts within the elements made from these lines.

use crate::camera::Camera;
use engine_scene::geometry::Mat;
use engine_scene::hosts::host_of;
use engine_scene::layout::{self, Measure, Setting};
use engine_scene::links::{self, link_item_label};
use engine_scene::tree::Item;
use engine_scene::{Rect, Root, Scene};
use engine_text::Text;
use serde_json::Value;
use std::sync::OnceLock;

/// The rules' limits for text made in the page (`rules/devices.json`, under "text").
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Limits {
	/// Text smaller than this many pixels on screen is not made.
	pub min_pixels: f64,
	/// The most lines made for one item.
	pub max_lines: usize,
}

impl Limits {
	pub fn rules() -> Limits {
		static RULES: OnceLock<Limits> = OnceLock::new();
		*RULES.get_or_init(|| {
			let rules: Value = serde_json::from_str(include_str!("../../../../rules/devices.json")).unwrap_or(Value::Null);
			let number = |key: &str, fallback: f64| rules.get("text").and_then(|text| text.get(key)).and_then(Value::as_f64).unwrap_or(fallback);
			Limits { min_pixels: number("minPixels", 6.0), max_lines: number("maxLines", 400.0) as usize }
		})
	}
}

/// One drawn text as lines.
#[derive(Clone, Debug, PartialEq)]
pub struct TextLines {
	/// The CSS matrix that takes the lines from the item's own space to canvas units: its place and
	/// its turn. The camera is not in it, so the lines stay right as the camera moves.
	pub matrix: [f64; 6],
	/// A CSS font shorthand that draws these lines as the engine does.
	pub font: String,
	pub lines: Vec<TextLine>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TextLine {
	pub text: String,
	/// Where the line's words start in the item's words.
	pub offset: usize,
	pub x: f64,
	pub y: f64,
	pub width: f64,
	pub height: f64,
}

/// One place a search's words were found.
#[derive(Clone, Debug, PartialEq)]
pub struct Match {
	pub item: String,
	pub offset: usize,
	pub length: usize,
	/// The box round it on the canvas.
	pub rect: Rect,
	/// The words themselves, a box a line, each in its item's own space with the map to the canvas:
	/// what the highlight is drawn from, so it turns with a turned text.
	pub marks: Vec<(Mat, Rect)>,
}

/// One node of the reading copy.
#[derive(Clone, Debug, PartialEq)]
pub struct ReadingNode {
	pub role: &'static str,
	pub text: String,
	pub href: Option<String>,
	pub rect: Rect,
}

/// A text item with its place in the scene and how its words are set.
struct Found<'a> {
	root: &'a Root,
	index: usize,
	item: &'a Item,
	setting: Setting,
}

fn found<'a>(scene: &'a Scene, id: &str) -> Option<Found<'a>> {
	let (root, index) = scene.find(id)?;
	let root = &scene.roots[root];
	set(scene, root, index as usize)
}

fn set<'a>(scene: &Scene, root: &'a Root, index: usize) -> Option<Found<'a>> {
	let (item, placed) = (&root.tree.items[index], &root.placed[index]);
	if !placed.visible {
		return None;
	}
	let setting = layout::setting(item, &scene.vars, &placed.theme, placed.rect.w)?;
	Some(Found { root, index, item, setting })
}

impl Found<'_> {
	/// Where the words' top-left corner is in the item's own space.
	fn origin(&self, text: &Text) -> (f64, f64) {
		let laid_height = text.measure(&self.setting.text, &self.setting.style, Some(self.setting.max_width), self.item).1;
		self.setting.origin(self.root.placed[self.index].rect.h, laid_height)
	}
}

fn utf16(words: &str) -> usize {
	words.encode_utf16().count()
}

/// The byte a UTF-16 offset falls on; the end of the words for one past it.
fn byte_at(words: &str, offset: usize) -> usize {
	let mut units = 0;
	for (byte, letter) in words.char_indices() {
		if units >= offset {
			return byte;
		}
		units += letter.len_utf16();
	}
	words.len()
}

/// The text item under a screen point, if its words are big enough on screen to be worth making.
pub fn text_at(scene: &Scene, camera: Camera, x: f64, y: f64) -> Option<String> {
	let hit = scene.pick(camera.x + x / camera.zoom, camera.y + y / camera.zoom, 0.0)?;
	let on = found(scene, &hit.id)?;
	(on.setting.style.size * camera.zoom >= Limits::rules().min_pixels).then_some(hit.id)
}

/// An item's lines, from the engine's own layout. None for an item with no words.
pub fn text_lines(scene: &Scene, text: &Text, id: &str) -> Option<TextLines> {
	let on = found(scene, id)?;
	let setting = &on.setting;
	let laid = text.lay_words(&setting.text, &setting.style, Some(setting.max_width as f32), setting.align, false, false);
	let (left, top) = setting.origin(on.root.placed[on.index].rect.h, laid.height as f64);
	let lines = laid
		.lines
		.iter()
		.take(Limits::rules().max_lines)
		.filter_map(|line| {
			let words = setting.text.get(line.start..line.end)?.trim_end_matches(['\n', '\r']);
			Some(TextLine {
				text: words.to_owned(),
				offset: utf16(&setting.text[..line.start]),
				x: left + line.x as f64,
				y: top + line.top as f64,
				width: line.width as f64,
				height: line.height as f64,
			})
		})
		.collect();
	let matrix = on.root.world[on.index].0;
	let style = &setting.style;
	let line_height = style.line_height.map_or("normal".to_owned(), |multiple| format!("{}px", multiple * style.size));
	let font = format!(
		"{}{} {}px/{} \"{}\", \"Inter\", sans-serif",
		if style.italic { "italic " } else { "" },
		style.weight.round(),
		style.size,
		line_height,
		style.family.replace('"', "")
	);
	Some(TextLines { matrix, font, lines })
}

/// The text items a drag from one screen point to another sweeps, in reading order: down the
/// canvas, then across it.
pub fn text_between(scene: &Scene, camera: Camera, start: (f64, f64), end: (f64, f64)) -> Vec<String> {
	let to_canvas = |(x, y): (f64, f64)| (camera.x + x / camera.zoom, camera.y + y / camera.zoom);
	let (a, b) = (to_canvas(start), to_canvas(end));
	let swept = Rect { x: a.0.min(b.0), y: a.1.min(b.1), w: (a.0 - b.0).abs(), h: (a.1 - b.1).abs() };
	let mut items: Vec<(Rect, String)> = scene
		.query(&swept)
		.into_iter()
		.filter_map(|(root, index)| {
			let root = &scene.roots[root as usize];
			let on = set(scene, root, index as usize)?;
			Some((root.bounds[index as usize], on.item.id.clone()))
		})
		.collect();
	items.sort_by(|a, b| a.0.y.total_cmp(&b.0.y).then(a.0.x.total_cmp(&b.0.x)));
	items.into_iter().map(|(_, id)| id).collect()
}

/// The words Copy takes, from the document: a wrapped line is not a line break.
pub fn text_range(scene: &Scene, id: &str, offset: usize, length: usize) -> String {
	let Some(on) = found(scene, id) else { return String::new() };
	let words = &on.setting.text;
	let (start, end) = (byte_at(words, offset), byte_at(words, offset.saturating_add(length)));
	words.get(start..end).unwrap_or("").to_owned()
}

/// Every drawn text holding the words, whatever their case, in paint order.
pub fn find(scene: &Scene, text: &Text, query: &str) -> Vec<Match> {
	let mut matches = Vec::new();
	if query.trim().is_empty() {
		return matches;
	}
	let wanted = query.to_lowercase();
	for root in &scene.roots {
		for index in 0..root.tree.items.len() {
			let Some(on) = set(scene, root, index) else { continue };
			let ranges = occurrences(&on.setting.text, query, &wanted);
			if ranges.is_empty() {
				continue;
			}
			let setting = &on.setting;
			let boxes = text.boxes(&setting.text, &setting.style, Some(setting.max_width), setting.align, &ranges);
			let (left, top) = on.origin(text);
			let world = root.world[index];
			for (range, lines) in ranges.iter().zip(boxes) {
				let marks: Vec<(Mat, Rect)> = lines.iter().map(|line| (world, Rect { x: left + line.x, y: top + line.y, w: line.w, h: line.h })).collect();
				let rect = marks
					.iter()
					.map(|(world, mark)| world.then(&Mat::translate(mark.x, mark.y)).bounds(mark.w, mark.h))
					.reduce(|all, next| all.union(&next))
					.unwrap_or(root.bounds[index]);
				matches.push(Match {
					item: on.item.id.clone(),
					offset: utf16(&setting.text[..range.start]),
					length: utf16(&setting.text[range.clone()]),
					rect,
					marks,
				});
			}
		}
	}
	matches
}

/// Where the query is in the words, as byte ranges, one after another. Letters are compared
/// without their case where lowering a letter keeps its length in bytes, exactly otherwise.
fn occurrences(words: &str, query: &str, lowered_query: &str) -> Vec<std::ops::Range<usize>> {
	let lowered = words.to_lowercase();
	let (hay, needle) = if lowered.len() == words.len() && lowered_query.len() == query.len() { (lowered.as_str(), lowered_query) } else { (words, query) };
	let mut out = Vec::new();
	let mut from = 0;
	while let Some(at) = hay[from..].find(needle) {
		let start = from + at;
		let end = start + needle.len();
		if words.is_char_boundary(start) && words.is_char_boundary(end) {
			out.push(start..end);
		}
		from = end;
	}
	out
}

/// What is in view as an outline for a screen reader: frames with a name, texts, links, cards
/// and apps, in paint order.
pub fn reading_copy(scene: &Scene, view: &Rect) -> Vec<ReadingNode> {
	let mut nodes = Vec::new();
	for (root, index) in scene.query(view) {
		let root = &scene.roots[root as usize];
		let (item, placed, rect) = (&root.tree.items[index as usize], &root.placed[index as usize], root.bounds[index as usize]);
		if let Some(host) = host_of(item) {
			nodes.push(ReadingNode { role: "figure", text: host.title, href: Some(host.url), rect });
			continue;
		}
		match item.kind() {
			"frame" | "group" => {
				if let Some(name) = item.get("name").and_then(Value::as_str).map(str::trim).filter(|name| !name.is_empty()) {
					nodes.push(ReadingNode { role: "group", text: name.to_owned(), href: None, rect });
				}
			}
			"link" => {
				nodes.push(ReadingNode { role: "link", text: link_item_label(item), href: item.get("href").and_then(Value::as_str).map(str::to_owned), rect })
			}
			_ => {
				let Some(setting) = layout::setting(item, &scene.vars, &placed.theme, placed.rect.w) else { continue };
				let heading = item.kind() == "text" && (setting.style.size >= 20.0 || (setting.style.weight >= 600.0 && setting.style.size >= 16.0));
				for link in &setting.links {
					nodes.push(ReadingNode { role: "link", text: setting.text[link.start..link.end].to_owned(), href: Some(link.href.clone()), rect });
				}
				nodes.push(ReadingNode { role: if heading { "heading" } else { "text" }, text: setting.text, href: None, rect });
			}
		}
	}
	for arrow in scene.links.arrows.iter().filter(|arrow| arrow.ink.meets(view)) {
		let words = arrow.label.clone().unwrap_or_else(|| links::title_of(&arrow.href));
		nodes.push(ReadingNode { role: "link", text: words, href: Some(arrow.href.clone()), rect: arrow.ink });
	}
	for chip in scene.links.chips.iter().filter(|chip| chip.rect.meets(view)) {
		nodes.push(ReadingNode { role: "link", text: chip.label.clone(), href: Some(chip.href.clone()), rect: chip.rect });
	}
	nodes
}

#[cfg(test)]
mod tests {
	use super::*;
	use engine_doc::Document;
	use serde_json::json;

	const HOME: Camera = Camera { x: 0.0, y: 0.0, zoom: 1.0 };

	pub fn fonts() -> Text {
		let mut text = Text::new();
		for file in engine_paint::fixtures::FONTS {
			text.add_font_file(std::fs::read(format!("{}/../../../public/fonts/{file}", env!("CARGO_MANIFEST_DIR"))).expect("the fonts in public/fonts"));
		}
		text
	}

	fn scene(text: &Text) -> Scene {
		let document = Document::from_json(json!({ "children": [
			{ "type": "text", "id": "title", "x": 40, "y": 20, "fontSize": 28, "fontWeight": 700, "content": "Launch plan" },
			{ "type": "text", "id": "body", "x": 40, "y": 80, "width": 180, "textGrowth": "fixed-width", "content": "The plan is to ship on Friday. See [the Plan](#card/plan) for what is left to do, naïve as it is." },
			{ "type": "note", "id": "note", "x": 300, "y": 80, "content": "Ask about the plan" },
			{ "type": "text", "id": "turned", "x": 600, "y": 300, "rotation": 90, "content": "A plan on its side" },
			{ "type": "rectangle", "id": "box", "x": 40, "y": 400, "width": 100, "height": 50, "links": [{ "href": "#canvas/roadmap" }] },
			{ "type": "frame", "id": "frame", "name": "Budget", "x": 300, "y": 400, "width": 300, "height": 200, "layout": "none", "children": [
				{ "type": "card", "id": "card", "url": "#card/pricing", "x": 10, "y": 10, "width": 200, "height": 100 },
				{ "type": "link", "id": "link", "x": 10, "y": 150, "href": "apps/notes/" }
			] }
		] }))
		.unwrap();
		Scene::named("plan", &document, false, text)
	}

	#[test]
	fn the_text_item_under_a_point() {
		let text = fonts();
		let s = scene(&text);
		assert_eq!(text_at(&s, HOME, 60.0, 35.0).as_deref(), Some("title"));
		assert_eq!(text_at(&s, HOME, 320.0, 100.0).as_deref(), Some("note"), "a note's words are text too");
		assert_eq!(text_at(&s, HOME, 60.0, 420.0), None, "a rectangle is not");
		assert_eq!(text_at(&s, HOME, 5.0, 5.0), None);
		// the point is a screen point: the camera decides what is under it
		assert_eq!(text_at(&s, Camera { x: 40.0, y: 20.0, zoom: 2.0 }, 30.0, 20.0).as_deref(), Some("title"));
		// words under six pixels on screen are not made: 14 px words at a third of their size
		assert_eq!(text_at(&s, Camera { x: 0.0, y: 0.0, zoom: 0.3 }, 60.0 * 0.3, 100.0 * 0.3), None);
		assert_eq!(text_at(&s, Camera { x: 0.0, y: 0.0, zoom: 0.3 }, 60.0 * 0.3, 35.0 * 0.3).as_deref(), Some("title"), "28 px words still are");
	}

	#[test]
	fn an_items_lines_are_the_engines_own() {
		let text = fonts();
		let s = scene(&text);
		let lines = text_lines(&s, &text, "body").unwrap();
		assert!(lines.lines.len() >= 4, "{}", lines.lines.len());
		// the lines' words, joined, are the item's words as drawn: the link is its words
		let joined: String = lines.lines.iter().map(|line| format!("{} ", line.text.trim_end())).collect();
		assert_eq!(joined.trim_end(), "The plan is to ship on Friday. See the Plan for what is left to do, naïve as it is.");
		// each starts where the one before stopped, counted as the browser counts
		let whole = "The plan is to ship on Friday. See the Plan for what is left to do, naïve as it is.";
		for line in &lines.lines {
			let from: String =
				whole.encode_utf16().skip(line.offset).take(line.text.encode_utf16().count()).map(|unit| char::from_u32(unit as u32).unwrap()).collect();
			assert_eq!(from, line.text);
			assert!(line.width > 0.0 && line.width <= 181.0 && line.height > 14.0, "{line:?}");
		}
		assert!(lines.lines.windows(2).all(|pair| pair[1].y > pair[0].y && pair[1].offset > pair[0].offset));
		// the matrix puts the item's own space on the canvas, at its corner (40, 80): no camera in it
		assert_eq!(lines.matrix, [1.0, 0.0, 0.0, 1.0, 40.0, 80.0]);
		assert_eq!(lines.font, "400 14px/normal \"Inter\", \"Inter\", sans-serif");
		// a note's words sit inside its padding; a heading says its weight and size
		assert_eq!(text_lines(&s, &text, "note").unwrap().lines[0].x, layout::NOTE_PAD);
		assert!(text_lines(&s, &text, "title").unwrap().font.starts_with("700 28px/"));
		// a turned text's turn is in its matrix
		let turned = text_lines(&s, &text, "turned").unwrap().matrix;
		assert!(turned[0].abs() < 1e-9 && (turned[1].abs() - 1.0).abs() < 1e-9, "{turned:?}");
		assert!(text_lines(&s, &text, "box").is_none());
		assert!(text_lines(&s, &text, "nobody").is_none());
	}

	#[test]
	fn a_drag_sweeps_items_in_reading_order() {
		let text = fonts();
		let s = scene(&text);
		assert_eq!(text_between(&s, HOME, (350.0, 150.0), (30.0, 10.0)), ["title", "body", "note"]);
		assert_eq!(text_between(&s, HOME, (30.0, 10.0), (100.0, 60.0)), ["title"]);
		assert!(text_between(&s, HOME, (0.0, 380.0), (200.0, 500.0)).is_empty());
	}

	#[test]
	fn copy_takes_words_from_the_document() {
		let text = fonts();
		let s = scene(&text);
		assert_eq!(text_range(&s, "title", 7, 4), "plan");
		// a wrapped line is not a line break, and a link is its words
		assert_eq!(text_range(&s, "body", 31, 16), "See the Plan for");
		// offsets count as the browser does: "naïve" is five units though six bytes
		let whole = text_range(&s, "body", 0, 9999);
		let at = whole.encode_utf16().count() - "naïve as it is.".encode_utf16().count();
		assert_eq!(text_range(&s, "body", at, 5), "naïve");
		assert_eq!(text_range(&s, "title", 99, 5), "");
		assert_eq!(text_range(&s, "box", 0, 5), "");
	}

	#[test]
	fn find_answers_every_place_the_words_are() {
		let text = fonts();
		let s = scene(&text);
		let matches = find(&s, &text, "plan");
		let places: Vec<(&str, usize, usize)> = matches.iter().map(|m| (m.item.as_str(), m.offset, m.length)).collect();
		assert_eq!(places, [("title", 7, 4), ("body", 4, 4), ("body", 39, 4), ("note", 14, 4), ("turned", 2, 4)], "whatever their case, in paint order");
		// each match's box is on its words: inside its item, and no bigger than a few letters
		for found in &matches {
			let (root, index) = s.find(&found.item).unwrap();
			let bounds = s.roots[root].bounds[index as usize];
			assert!(
				found.rect.x >= bounds.x - 1.0
					&& found.rect.right() <= bounds.right() + 1.0
					&& found.rect.y >= bounds.y - 1.0
					&& found.rect.bottom() <= bounds.bottom() + 1.0,
				"{found:?} in {bounds:?}"
			);
			assert_eq!(found.marks.len(), 1);
		}
		assert!(matches[0].rect.w > 40.0 && matches[0].rect.w < 80.0, "four letters at 28 px: {:?}", matches[0].rect);
		// the second in the body is further down than the first: it wrapped
		assert!(matches[2].rect.y > matches[1].rect.y);
		// a turned text's match is tall, not wide
		assert!(matches[4].rect.h > matches[4].rect.w * 1.5, "{:?}", matches[4].rect);
		assert!(find(&s, &text, "").is_empty() && find(&s, &text, "  ").is_empty());
		assert!(find(&s, &text, "nowhere").is_empty());
		assert_eq!(find(&s, &text, "NAÏVE").len(), 1);
	}

	#[test]
	fn the_reading_copy_is_what_is_in_view_as_an_outline() {
		let text = fonts();
		let s = scene(&text);
		let all = reading_copy(&s, &Rect { x: 0.0, y: 0.0, w: 1000.0, h: 800.0 });
		let said: Vec<(&str, &str, Option<&str>)> = all.iter().map(|node| (node.role, node.text.as_str(), node.href.as_deref())).collect();
		assert_eq!(said[0], ("heading", "Launch plan", None));
		assert_eq!(said[1], ("link", "the Plan", Some("#card/plan")));
		assert_eq!(said[2].0, "text");
		assert!(said.contains(&("text", "Ask about the plan", None)));
		assert!(said.contains(&("group", "Budget", None)));
		assert!(said.contains(&("figure", "Pricing", Some("#card/pricing"))));
		assert!(said.contains(&("link", "Notes", Some("apps/notes/"))));
		assert!(said.contains(&("link", "Roadmap", Some("#canvas/roadmap"))), "a chip is a link");
		// only what is in view
		let top = reading_copy(&s, &Rect { x: 0.0, y: 0.0, w: 250.0, h: 60.0 });
		assert_eq!(top.len(), 1);
		assert_eq!(top[0].rect, s.roots[0].bounds[0]);
	}
}
