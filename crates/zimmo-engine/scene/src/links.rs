//! Links: what an item points at, and where each link is drawn (spec 7.1, B.2).
//!
//! Any item may carry `links: [{ href, label?, show? }]`. A link to another item on this canvas is
//! an arrow between the two, routed again at every layout so it follows both; a link to anything
//! else is a small chip at the item's top-right corner. A `link` item is a chip standing on its
//! own, and a text may hold linked words as markdown, `[words](href)`. This file reads all four
//! and works out where the arrows and chips go; `paint` draws them and `Scene::href_at` picks them.

use crate::arrows::{self, End, Pt, Route};
use crate::layout::{Measure, TextStyle};
use crate::tree::Item;
use crate::values::Props;
use crate::{Rect, Root};
use serde_json::Value;
use std::borrow::Cow;
use std::collections::HashMap;

/// How a link asks to be shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Show {
	Arrow,
	Chip,
	None,
}

/// One entry of an item's `links`.
#[derive(Clone, Debug, PartialEq)]
pub struct Link {
	pub href: String,
	pub label: Option<String>,
	/// None when the link does not say: an arrow to an item on this canvas, a chip to anything else.
	pub show: Option<Show>,
}

/// The links an item carries. Entries with no href are left out.
pub fn links_of(props: &Props) -> Vec<Link> {
	let Some(Value::Array(list)) = props.get("links") else { return Vec::new() };
	list.iter()
		.filter_map(|entry| {
			let href = entry.get("href").and_then(Value::as_str).filter(|href| !href.is_empty())?;
			let show = match entry.get("show").and_then(Value::as_str) {
				Some("arrow") => Some(Show::Arrow),
				Some("chip") => Some(Show::Chip),
				Some("none") => Some(Show::None),
				_ => None,
			};
			let label = entry.get("label").and_then(Value::as_str).map(str::trim).filter(|label| !label.is_empty()).map(str::to_owned);
			Some(Link { href: href.to_owned(), label, show })
		})
		.collect()
}

/// The id an href gives when it names an item of this canvas: `#item/<canvas>/<id>`, or the id
/// alone. An id alone is only a guess until the caller finds the item.
pub fn item_named<'a>(href: &'a str, canvas: &str) -> Option<&'a str> {
	if let Some(rest) = href.strip_prefix("#item/") {
		let (named, id) = rest.split_once('/')?;
		return (named == canvas && !id.is_empty()).then_some(id);
	}
	(!href.is_empty() && !href.starts_with('#') && !href.contains(['/', ':', '?'])).then_some(href)
}

/// A few words to show for a URL when nothing better is known: the name it ends in.
/// `#card/launch-plan` is "Launch plan", `apps/notes/` is "Notes", `https://pen.dev/docs` is "pen.dev".
pub fn title_of(url: &str) -> String {
	if let Some((_, rest)) = url.split_once("://") {
		return rest.split(['/', '?', '#']).next().unwrap_or(rest).to_owned();
	}
	let parts: Vec<&str> = url.trim_start_matches('#').split('/').filter(|part| !part.is_empty()).collect();
	let name = match parts.as_slice() {
		[] => return url.to_owned(),
		// the folders the deck keeps cards, apps and canvases in name the thing by its folder
		["cards" | "apps" | "canvases", name, ..] => name,
		["card" | "app" | "canvas", name] => name,
		["card" | "app", name, _, key @ ..] if !key.is_empty() => return format!("{} {}", words(name), key.join(" ")),
		[.., last] => last,
	};
	words(name)
}

/// A name as words: its dashes as spaces and its first letter a capital. A file name is left as it is.
fn words(name: &str) -> String {
	if name.contains('.') {
		return name.to_owned();
	}
	let spaced = name.replace(['-', '_'], " ");
	let mut letters = spaced.chars();
	match letters.next() {
		Some(first) => first.to_uppercase().chain(letters).collect(),
		None => spaced,
	}
}

// ---- linked words in a text

/// A text's content as the words drawn, with where the linked ones are.
#[derive(Clone, Debug, PartialEq)]
pub struct Inline<'a> {
	/// The words as drawn: `[words](href)` is its words.
	pub text: Cow<'a, str>,
	pub links: Vec<InlineLink>,
}

/// Linked words: their bytes in the drawn text, and where they go.
#[derive(Clone, Debug, PartialEq)]
pub struct InlineLink {
	pub start: usize,
	pub end: usize,
	pub href: String,
}

/// Reads the markdown links out of a text's content. Everything else is kept as written; an
/// image (`![alt](src)`) and an escaped bracket (`\[`) are not links.
pub fn inline(content: &str) -> Inline<'_> {
	if !content.contains("](") {
		return Inline { text: Cow::Borrowed(content), links: Vec::new() };
	}
	let bytes = content.as_bytes();
	let mut text = String::with_capacity(content.len());
	let mut links = Vec::new();
	let mut copied = 0;
	let mut at = 0;
	while at < bytes.len() {
		if bytes[at] != b'[' || (at > 0 && matches!(bytes[at - 1], b'!' | b'\\')) {
			at += 1;
			continue;
		}
		let Some((words_end, href_end)) = link_ends(bytes, at) else {
			at += 1;
			continue;
		};
		let (shown, href) = (&content[at + 1..words_end], content[words_end + 2..href_end].trim());
		if shown.is_empty() || href.is_empty() {
			at += 1;
			continue;
		}
		text.push_str(&content[copied..at]);
		let start = text.len();
		text.push_str(shown);
		links.push(InlineLink { start, end: text.len(), href: href.to_owned() });
		at = href_end + 1;
		copied = at;
	}
	if links.is_empty() {
		return Inline { text: Cow::Borrowed(content), links };
	}
	text.push_str(&content[copied..]);
	Inline { text: Cow::Owned(text), links }
}

/// For a `[` at `open`: where its `]` is and where the `)` after `](` is, when it opens a link on one line.
fn link_ends(bytes: &[u8], open: usize) -> Option<(usize, usize)> {
	let words_end = (open + 1..bytes.len()).take_while(|&i| bytes[i] != b'\n' && bytes[i] != b'[').find(|&i| bytes[i] == b']')?;
	if bytes.get(words_end + 1) != Some(&b'(') {
		return None;
	}
	let href_end = (words_end + 2..bytes.len()).take_while(|&i| !bytes[i].is_ascii_whitespace() || bytes[i] == b' ').find(|&i| bytes[i] == b')')?;
	Some((words_end, href_end))
}

// ---- where arrows and chips are drawn

/// The width of an arrow's line, in canvas units.
pub const ARROW_STROKE: f64 = 1.5;
/// A chip on an item's corner: its height, its padding either side of its words, the gap to the
/// next chip, and how far in from the item's right edge the first one sits.
pub const CHIP_HEIGHT: f64 = 20.0;
pub const CHIP_PAD: f64 = 8.0;
pub const CHIP_GAP: f64 = 4.0;
pub const CHIP_INSET: f64 = 8.0;
/// A `link` item: a chip a little larger, standing on its own.
pub const LINK_ITEM_HEIGHT: f64 = 28.0;
pub const LINK_ITEM_PAD: f64 = 12.0;
/// The most letters a chip shows before it ends in an ellipsis.
const CHIP_LETTERS: usize = 28;

/// The style a chip's words and an arrow's label are set in.
pub fn chip_style() -> TextStyle {
	TextStyle { family: crate::layout::DEFAULT_FONT.into(), size: 11.0, weight: 500.0, italic: false, letter_spacing: 0.0, line_height: None }
}

/// The style a `link` item's words are set in.
pub fn link_item_style() -> TextStyle {
	TextStyle { size: 13.0, ..chip_style() }
}

/// The words a `link` item shows: its label, or a title made from where it goes.
pub fn link_item_label(item: &Item) -> String {
	let label = item.get("label").and_then(Value::as_str).map(str::trim).filter(|label| !label.is_empty());
	let href = item.get("href").and_then(Value::as_str).unwrap_or("");
	clipped(label.map(str::to_owned).unwrap_or_else(|| if href.is_empty() { "Link".to_owned() } else { title_of(href) }))
}

fn clipped(words: String) -> String {
	if words.chars().count() <= CHIP_LETTERS {
		return words;
	}
	let mut short: String = words.chars().take(CHIP_LETTERS - 1).collect();
	short.push('…');
	short
}

/// A link drawn as an arrow from one item of this canvas to another.
#[derive(Clone, Debug, PartialEq)]
pub struct Arrow {
	pub from: String,
	pub to: String,
	/// Where the two items are in the scene, as `(root index, item index)`, as of this layout.
	pub from_at: (u32, u32),
	pub to_at: (u32, u32),
	pub href: String,
	pub label: Option<String>,
	pub points: Vec<Pt>,
	/// Where the label's box sits, when there is a label: centred on the middle of the line.
	pub label_box: Option<Rect>,
	/// Everything the arrow paints on: its line, its head, its label.
	pub ink: Rect,
}

/// A link drawn as a chip at its item's top-right corner.
#[derive(Clone, Debug, PartialEq)]
pub struct Chip {
	pub item: String,
	/// Where the item is in the scene, as `(root index, item index)`, as of this layout.
	pub at: (u32, u32),
	pub href: String,
	pub label: String,
	pub rect: Rect,
	/// The link names an item of this canvas that is not on it.
	pub missing: bool,
}

/// Every arrow and chip the canvas's links are drawn as.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Drawn {
	pub arrows: Vec<Arrow>,
	pub chips: Vec<Chip>,
}

impl Drawn {
	/// Works out the arrows and chips from the roots as they are laid out now.
	pub fn build(roots: &[Root], canvas: &str, measure: &dyn Measure) -> Drawn {
		let mut drawn = Drawn::default();
		if roots.iter().all(|root| root.linked.is_empty()) {
			return drawn;
		}
		// every item's box by id, visible ones only: an arrow joins what can be seen
		let mut boxes: HashMap<&str, (Rect, (u32, u32))> = HashMap::new();
		for (at, root) in roots.iter().enumerate() {
			for (index, item) in root.tree.items.iter().enumerate() {
				if root.placed[index].visible {
					boxes.insert(item.id.as_str(), (root.bounds[index], (at as u32, index as u32)));
				}
			}
		}
		let style = chip_style();
		for (at, root) in roots.iter().enumerate() {
			for &index in &root.linked {
				let own_at = (at as u32, index);
				let item = &root.tree.items[index as usize];
				if !root.placed[index as usize].visible {
					continue;
				}
				let own = root.bounds[index as usize];
				let mut chip_right = own.right() - CHIP_INSET;
				for link in links_of(&item.props) {
					if link.show == Some(Show::None) {
						continue;
					}
					let target = item_named(&link.href, canvas);
					let found = target.and_then(|id| boxes.get(id).map(|place| (id, *place))).filter(|(id, _)| *id != item.id);
					if let (Some((to, (rect, to_at))), true) = (found, link.show != Some(Show::Chip)) {
						drawn.arrows.push(arrow(item, own, own_at, to, rect, to_at, &link, &style, measure));
						continue;
					}
					// an href written as `#item/<this canvas>/<id>` whose item is gone is known to be broken
					let missing = found.is_none() && link.href.starts_with("#item/") && target.is_some();
					let label = clipped(link.label.clone().unwrap_or_else(|| title_of(&link.href)));
					let width = measure.measure(&label, &style, None, item).0 + CHIP_PAD * 2.0;
					let rect = Rect { x: chip_right - width, y: own.y - CHIP_HEIGHT / 2.0, w: width, h: CHIP_HEIGHT };
					chip_right = rect.x - CHIP_GAP;
					drawn.chips.push(Chip { item: item.id.clone(), at: own_at, href: link.href, label, rect, missing });
				}
			}
		}
		drawn
	}

	/// Where the links paint differently from `was`: what each changed arrow or chip covered and
	/// covers, with the items it is joined to.
	pub fn changed_ink(&self, was: &Drawn) -> Vec<LinkInk> {
		fn differing<T: PartialEq>(now: &[T], was: &[T], ink: impl Fn(&T) -> LinkInk, out: &mut Vec<LinkInk>) {
			if now.len() == was.len() {
				for (a, b) in now.iter().zip(was).filter(|(a, b)| a != b) {
					out.push(ink(a));
					out.push(ink(b));
				}
			} else {
				out.extend(now.iter().chain(was).map(ink));
			}
		}
		let mut out = Vec::new();
		differing(&self.arrows, &was.arrows, |arrow| LinkInk { from: arrow.from.clone(), to: Some(arrow.to.clone()), area: arrow.ink }, &mut out);
		differing(&self.chips, &was.chips, |chip| LinkInk { from: chip.item.clone(), to: None, area: chip.rect }, &mut out);
		out
	}
}

/// An area a link's arrow or chip paints on, and the items the link joins.
#[derive(Clone, Debug, PartialEq)]
pub struct LinkInk {
	pub from: String,
	pub to: Option<String>,
	pub area: Rect,
}

#[allow(clippy::too_many_arguments)]
fn arrow(item: &Item, own: Rect, from_at: (u32, u32), to: &str, rect: Rect, to_at: (u32, u32), link: &Link, style: &TextStyle, measure: &dyn Measure) -> Arrow {
	let points = arrows::points(End::facing(own), End::facing(rect), Route::Straight, None);
	let head = arrows::head_size(ARROW_STROKE);
	let mut ink = points.iter().fold(None::<Rect>, |all, point| {
		let dot = Rect { x: point[0] - head, y: point[1] - head, w: head * 2.0, h: head * 2.0 };
		Some(all.map_or(dot, |all| all.union(&dot)))
	});
	let label_box = link.label.as_ref().map(|label| {
		let (width, height) = measure.measure(label, style, None, item);
		let (first, last) = (points[0], points[points.len() - 1]);
		let (middle_x, middle_y) = ((first[0] + last[0]) / 2.0, (first[1] + last[1]) / 2.0);
		Rect { x: middle_x - width / 2.0 - 6.0, y: middle_y - height / 2.0 - 2.0, w: width + 12.0, h: height + 4.0 }
	});
	if let Some(label_box) = &label_box {
		ink = ink.map(|all| all.union(label_box));
	}
	Arrow {
		from: item.id.clone(),
		to: to.to_owned(),
		from_at,
		to_at,
		href: link.href.clone(),
		label: link.label.clone(),
		points,
		label_box,
		ink: ink.unwrap_or(own),
	}
}

/// How near a point is to a line through `points`, in the points' own units.
pub fn distance_to_line(points: &[Pt], x: f64, y: f64) -> f64 {
	points
		.windows(2)
		.map(|pair| {
			let (ax, ay, bx, by) = (pair[0][0], pair[0][1], pair[1][0], pair[1][1]);
			let (dx, dy) = (bx - ax, by - ay);
			let length = dx * dx + dy * dy;
			let along = if length == 0.0 { 0.0 } else { (((x - ax) * dx + (y - ay) * dy) / length).clamp(0.0, 1.0) };
			(x - (ax + dx * along)).hypot(y - (ay + dy * along))
		})
		.fold(f64::INFINITY, f64::min)
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	#[test]
	fn links_are_read_with_what_they_say() {
		let props = json!({ "links": [{ "href": "b", "label": " depends on ", "show": "arrow" }, { "href": "#card/pricing" }, { "label": "no href" }, { "href": "x", "show": "none" }] });
		let links = links_of(props.as_object().unwrap());
		assert_eq!(links.len(), 3);
		assert_eq!(links[0], Link { href: "b".into(), label: Some("depends on".into()), show: Some(Show::Arrow) });
		assert_eq!(links[1].show, None);
		assert_eq!(links[2].show, Some(Show::None));
	}

	#[test]
	fn an_href_names_an_item_of_this_canvas_two_ways() {
		assert_eq!(item_named("pricing", "plan"), Some("pricing"));
		assert_eq!(item_named("#item/plan/pricing", "plan"), Some("pricing"));
		assert_eq!(item_named("#item/other/pricing", "plan"), None);
		assert_eq!(item_named("#card/pricing", "plan"), None);
		assert_eq!(item_named("apps/notes/", "plan"), None);
		assert_eq!(item_named("https://pen.dev", "plan"), None);
	}

	#[test]
	fn a_url_has_a_title() {
		assert_eq!(title_of("#card/launch-plan"), "Launch plan");
		assert_eq!(title_of("#canvas/launch-plan"), "Launch plan");
		assert_eq!(title_of("apps/notes/"), "Notes");
		assert_eq!(title_of("#app/notes/state/selected"), "Notes selected");
		assert_eq!(title_of("#asset/launch/brief.pdf"), "brief.pdf");
		assert_eq!(title_of("#item/plan/pricing_card"), "Pricing card");
		assert_eq!(title_of("https://pen.dev/docs?x=1"), "pen.dev");
	}

	#[test]
	fn linked_words_are_read_out_of_a_text() {
		let read = inline("See [the plan](#item/plan/pricing) and [notes](apps/notes/).");
		assert_eq!(read.text, "See the plan and notes.");
		assert_eq!(
			read.links,
			vec![InlineLink { start: 4, end: 12, href: "#item/plan/pricing".into() }, InlineLink { start: 17, end: 22, href: "apps/notes/".into() }]
		);
		assert_eq!(&read.text[4..12], "the plan");
	}

	#[test]
	fn what_is_not_a_link_is_kept_as_written() {
		for plain in ["no links here", "an image ![alt](pic.png)", "escaped \\[words](x)", "[empty]()", "[](x)", "[a]\n(b)", "list[0](1"] {
			let read = inline(plain);
			assert_eq!(read.text, plain);
			assert!(read.links.is_empty(), "{plain}");
		}
		// words in other scripts keep their bytes right
		let read = inline("见 [计划](#card/计划) 吧");
		assert_eq!(read.text, "见 计划 吧");
		assert_eq!(&read.text[read.links[0].start..read.links[0].end], "计划");
	}

	#[test]
	fn a_point_is_near_a_line_or_not() {
		let line = [[0.0, 0.0], [100.0, 0.0]];
		assert_eq!(distance_to_line(&line, 50.0, 3.0), 3.0);
		assert_eq!(distance_to_line(&line, 104.0, 3.0), 5.0);
	}
}
