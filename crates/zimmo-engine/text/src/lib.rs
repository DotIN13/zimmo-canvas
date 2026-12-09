//! Words: set with parley in the font files the page was given, measured for layout, and drawn as
//! glyphs cut at the exact pixel size into a glyph texture, so text is crisp at every zoom at rest.
//!
//! The page hands over each font file as bytes ([`Text::add_font_file`]); a file is known by the
//! family name it carries. A paragraph asks for its family, then Inter, then every other family in
//! the order the files came, so a character its own face lacks is drawn from the first that has it.
//!
//! A text may be set with some of its words marked ([`Text::lay_marked`]): linked words, which are
//! drawn in their own colour, and the words a search found, whose boxes are wanted.

pub mod atlas;

use engine_scene::Rect;
use engine_scene::layout::{Estimate, Measure, TextStyle};
use engine_scene::tree::Item;
use parley::fontique::{Blob, FontInfoOverride};
use parley::{
	Alignment, AlignmentOptions, FontContext, FontFamily, FontFamilyName, FontStyle, FontWeight, Layout, LayoutContext, LineHeight, PositionedLayoutItem,
	StyleProperty,
};
use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

pub const FALLBACK: &str = "Inter";
const EXT: &str = " Ext";

/// A run of words in one style, the brush naming its colour in the caller's own table.
#[derive(Clone, Debug, PartialEq)]
pub struct Span<'a> {
	pub text: &'a str,
	pub style: &'a TextStyle,
	pub brush: u32,
	pub underline: bool,
	pub strike: bool,
	/// The colour of the line under or through it, when not its words' own.
	pub deco: Option<u32>,
}

impl<'a> Span<'a> {
	pub fn plain(text: &'a str, style: &'a TextStyle) -> Span<'a> {
		Span { text, style, brush: 0, underline: false, strike: false, deco: None }
	}
}

pub use engine_scene::layout::TextAlign as Align;

/// Words marked within a text: their bytes, and the brush they are set in (0 is the text's own).
#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
	pub range: std::ops::Range<usize>,
	pub brush: u32,
	pub underline: bool,
}

/// A font as glyphs need it: its file and its index in the file.
#[derive(Clone)]
pub struct Font {
	pub id: u64,
	pub data: Arc<dyn AsRef<[u8]> + Send + Sync>,
	pub index: u32,
}

impl std::fmt::Debug for Font {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		write!(f, "Font({}, {})", self.id, self.index)
	}
}

/// One run of glyphs in one font, size and colour; positions from the paragraph's top-left.
#[derive(Clone, Debug)]
pub struct GlyphRun {
	pub font: Font,
	pub size: f32,
	pub brush: u32,
	pub embolden: bool,
	pub skew: f32,
	pub coords: Vec<i16>,
	pub glyphs: Vec<(u32, f32, f32)>,
	/// Where the run starts and how far it goes, and its line's top and height: for a highlight
	/// behind its words.
	pub x: f32,
	pub w: f32,
	pub line_top: f32,
	pub line_height: f32,
}

/// A line drawn under or through words: `x, y, w, h` from the paragraph's top-left.
#[derive(Clone, Copy, Debug)]
pub struct Rule {
	pub x: f32,
	pub y: f32,
	pub w: f32,
	pub h: f32,
	pub brush: u32,
}

/// A paragraph set and ready to draw.
#[derive(Clone, Debug, Default)]
pub struct Laid {
	pub width: f32,
	pub height: f32,
	pub runs: Vec<GlyphRun>,
	pub rules: Vec<Rule>,
	pub lines: Vec<Line>,
}

/// One line of a set paragraph, from the paragraph's top-left.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Line {
	pub top: f32,
	pub height: f32,
	pub baseline: f32,
	/// Where its words start and how far they run, the space a line ends in left out.
	pub x: f32,
	pub width: f32,
	/// The bytes of the paragraph's text on this line, the break that ends it included.
	pub start: usize,
	pub end: usize,
}

impl Laid {
	/// The boxes the words set in `brush` cover, one a line: `x, y, w, h` from the paragraph's
	/// top-left. Runs that touch on a line (a change of font within the words) are one box.
	pub fn boxes(&self, brush: u32) -> Vec<Rect> {
		let mut out: Vec<Rect> = Vec::new();
		for run in self.runs.iter().filter(|run| run.brush == brush) {
			let next = Rect { x: run.x as f64, y: run.line_top as f64, w: run.w as f64, h: run.line_height as f64 };
			match out.last_mut() {
				Some(last) if last.y == next.y && (last.right() - next.x).abs() < 0.5 => last.w = next.right() - last.x,
				_ => out.push(next),
			}
		}
		out
	}
}

struct BlobData(Blob<u8>);

impl AsRef<[u8]> for BlobData {
	fn as_ref(&self) -> &[u8] {
		self.0.as_ref()
	}
}

pub struct Text {
	fcx: RefCell<FontContext>,
	lcx: RefCell<LayoutContext<u32>>,
	/// Fallback names, in the order they were registered.
	fallbacks: Vec<String>,
	families: Vec<String>,
	measured: RefCell<HashMap<(String, u64), (f64, f64)>>,
	/// Bumped when a font arrives: everything measured or drawn before it is stale.
	pub generation: u64,
}

impl Default for Text {
	fn default() -> Self {
		Text::new()
	}
}

impl Text {
	pub fn new() -> Text {
		let collection = parley::fontique::Collection::new(parley::fontique::CollectionOptions { shared: false, system_fonts: false });
		let fcx = FontContext { collection, source_cache: Default::default() };
		Text {
			fcx: RefCell::new(fcx),
			lcx: RefCell::new(LayoutContext::new()),
			fallbacks: Vec::new(),
			families: Vec::new(),
			measured: RefCell::new(HashMap::new()),
			generation: 0,
		}
	}

	/// Register a font file as the page gives it: under the family name the file itself carries.
	/// Every family is also tried, in the order the files came, for characters a paragraph's own
	/// face and Inter do not have. Answers the family names the file held; none for bytes that are
	/// not a font.
	pub fn add_font_file(&mut self, bytes: Vec<u8>) -> Vec<String> {
		let blob = Blob::new(Arc::new(bytes));
		let mut collection = self.fcx.borrow_mut();
		let registered = collection.collection.register_fonts(blob, None);
		let names: Vec<String> = registered.iter().filter_map(|(family, _)| collection.collection.family_name(*family).map(str::to_owned)).collect();
		drop(collection);
		for name in &names {
			if !self.families.contains(name) {
				self.families.push(name.clone());
			}
			if name != FALLBACK && !self.fallbacks.contains(name) {
				self.fallbacks.push(name.clone());
			}
		}
		self.forget();
		names
	}

	/// Register a font file under `name` rather than its own. `fallback` files are tried, in the
	/// order they arrive, for characters the family and Inter do not have.
	pub fn add_font(&mut self, name: &str, bytes: Vec<u8>, fallback: bool) -> bool {
		let blob = Blob::new(Arc::new(bytes));
		let registered = self.fcx.borrow_mut().collection.register_fonts(blob, Some(FontInfoOverride { family_name: Some(name), ..Default::default() }));
		if registered.is_empty() {
			return false;
		}
		let list = if fallback { &mut self.fallbacks } else { &mut self.families };
		if !list.iter().any(|n| n == name) {
			list.push(name.to_owned());
		}
		self.forget();
		true
	}

	/// Everything measured is stale: a font arrived.
	pub fn forget(&mut self) {
		self.measured.borrow_mut().clear();
		self.generation += 1;
	}

	/// A text's words in one style.
	pub fn lay_words(&self, words: &str, style: &TextStyle, max_width: Option<f32>, align: Align, underline: bool, strike: bool) -> Laid {
		self.lay(&[Span { underline, strike, ..Span::plain(words, style) }], max_width, align)
	}

	/// A text's words in one style, with some of them marked: each mark's words are set in its
	/// brush (and underlined when it says so), the rest in brush 0. Marks that overlap an earlier
	/// one, or fall outside the words or across a character, are left out.
	pub fn lay_marked(&self, words: &str, style: &TextStyle, max_width: Option<f32>, align: Align, marks: &[Mark], underline: bool, strike: bool) -> Laid {
		let mut ordered: Vec<&Mark> = marks.iter().filter(|mark| mark.range.start < mark.range.end && words.get(mark.range.clone()).is_some()).collect();
		ordered.sort_by_key(|mark| mark.range.start);
		let mut spans: Vec<Span> = Vec::with_capacity(ordered.len() * 2 + 1);
		let mut at = 0;
		for mark in ordered {
			if mark.range.start < at {
				continue;
			}
			if mark.range.start > at {
				spans.push(Span { underline, strike, ..Span::plain(&words[at..mark.range.start], style) });
			}
			spans.push(Span { brush: mark.brush, underline: underline || mark.underline, strike, ..Span::plain(&words[mark.range.clone()], style) });
			at = mark.range.end;
		}
		if at < words.len() || spans.is_empty() {
			spans.push(Span { underline, strike, ..Span::plain(&words[at..], style) });
		}
		self.lay(&spans, max_width, align)
	}

	pub fn has_fonts(&self) -> bool {
		!self.families.is_empty() || !self.fallbacks.is_empty()
	}

	/// The families a paragraph asks for, in order.
	fn chain(&self, family: &str) -> Vec<FontFamilyName<'static>> {
		let mut names: Vec<String> = vec![family.to_owned(), format!("{family}{EXT}"), FALLBACK.to_owned(), format!("{FALLBACK}{EXT}")];
		names.extend(self.fallbacks.iter().cloned());
		let mut seen = std::collections::HashSet::new();
		names.into_iter().filter(|n| seen.insert(n.clone())).map(|n| FontFamilyName::Named(Cow::Owned(n))).collect()
	}

	/// Set spans of words in a box `max_width` wide (`None`: one line per paragraph).
	pub fn lay(&self, spans: &[Span], max_width: Option<f32>, align: Align) -> Laid {
		let text: String = spans.iter().map(|s| s.text).collect();
		let mut fcx = self.fcx.borrow_mut();
		let mut lcx = self.lcx.borrow_mut();
		let mut builder = lcx.ranged_builder(&mut fcx, &text, 1.0, false);
		if let Some(style) = spans.first().map(|s| s.style) {
			// The paragraph's own size is the first span's, not parley's 16 px: a line is never
			// shorter than its paragraph's, and lineHeight is a multiple of the text's own size.
			builder.push_default(StyleProperty::FontSize(style.size as f32));
			builder.push_default(StyleProperty::FontFamily(FontFamily::List(Cow::Owned(self.chain(&style.family)))));
			builder.push_default(StyleProperty::LineHeight(match style.line_height {
				Some(m) => LineHeight::FontSizeRelative(m as f32),
				None => LineHeight::MetricsRelative(1.0),
			}));
		}
		let mut at = 0;
		for span in spans {
			let range = at..at + span.text.len();
			at = range.end;
			let s = span.style;
			builder.push(StyleProperty::FontFamily(FontFamily::List(Cow::Owned(self.chain(&s.family)))), range.clone());
			builder.push(StyleProperty::FontSize(s.size as f32), range.clone());
			builder.push(StyleProperty::FontWeight(FontWeight::new(s.weight as f32)), range.clone());
			builder.push(StyleProperty::FontStyle(if s.italic { FontStyle::Italic } else { FontStyle::Normal }), range.clone());
			builder.push(StyleProperty::LetterSpacing(s.letter_spacing as f32), range.clone());
			builder.push(StyleProperty::Brush(span.brush), range.clone());
			if span.underline {
				builder.push(StyleProperty::Underline(true), range.clone());
				if let Some(d) = span.deco {
					builder.push(StyleProperty::UnderlineBrush(Some(d)), range.clone());
				}
			}
			if span.strike {
				builder.push(StyleProperty::Strikethrough(true), range.clone());
				if let Some(d) = span.deco {
					builder.push(StyleProperty::StrikethroughBrush(Some(d)), range.clone());
				}
			}
		}
		let mut layout: Layout<u32> = builder.build(&text);
		drop(lcx);
		drop(fcx);
		layout.break_all_lines(max_width);
		let a = match align {
			Align::Left => Alignment::Left,
			Align::Center => Alignment::Center,
			Align::Right => Alignment::Right,
			Align::Justify => Alignment::Justify,
		};
		layout.align(a, AlignmentOptions::default());
		let mut laid = Laid { width: layout.width(), height: layout.height(), ..Default::default() };
		for line in layout.lines() {
			let m = line.metrics();
			let range = line.text_range();
			laid.lines.push(Line {
				top: m.block_min_coord,
				height: m.line_height,
				baseline: m.baseline,
				x: m.offset,
				width: (m.advance - m.hanging_advance).max(0.0),
				start: range.start,
				end: range.end,
			});
			for item in line.items() {
				let PositionedLayoutItem::GlyphRun(run) = item else { continue };
				let style = run.style();
				let r = run.run();
				let fd = r.font();
				let synth = r.synthesis();
				let glyphs: Vec<(u32, f32, f32)> = run.positioned_glyphs().map(|g| (g.id, g.x, g.y)).collect();
				let metrics = r.font_metrics();
				let x0 = run.offset();
				let w = run.advance();
				let baseline = run.baseline();
				if let Some(u) = &style.underline {
					let size = u.size.unwrap_or(metrics.underline_size).max(1.0);
					laid.rules.push(Rule { x: x0, y: baseline - u.offset.unwrap_or(metrics.underline_offset), w, h: size, brush: u.brush });
				}
				if let Some(s) = &style.strikethrough {
					let size = s.size.unwrap_or(metrics.strikethrough_size).max(1.0);
					laid.rules.push(Rule { x: x0, y: baseline - s.offset.unwrap_or(metrics.strikethrough_offset), w, h: size, brush: s.brush });
				}
				laid.runs.push(GlyphRun {
					font: Font { id: fd.data.id(), data: Arc::new(BlobData(fd.data.clone())), index: fd.index },
					size: r.font_size(),
					brush: style.brush,
					embolden: synth.embolden(),
					skew: synth.skew().unwrap_or(0.0),
					coords: r.normalized_coords().iter().map(|c| c.to_bits()).collect(),
					glyphs,
					x: x0,
					w,
					line_top: m.block_min_coord,
					line_height: m.line_height,
				});
			}
		}
		laid
	}
}

fn style_key(text: &str, style: &TextStyle) -> String {
	format!("{}|{}|{}|{}|{}|{:?}|{}", style.family, style.size, style.weight, style.italic, style.letter_spacing, style.line_height, text)
}

impl Measure for Text {
	fn measure(&self, text: &str, style: &TextStyle, max_width: Option<f64>, item: &Item) -> (f64, f64) {
		if !self.has_fonts() {
			return Estimate.measure(text, style, max_width, item);
		}
		let key = (style_key(text, style), max_width.map_or(u64::MAX, f64::to_bits));
		if let Some(hit) = self.measured.borrow().get(&key) {
			return *hit;
		}
		// Half a pixel more than measured, so words measured to fit do not wrap on rounding.
		let laid = self.lay_words(text, style, max_width.map(|w| w as f32 + 0.5), Align::Left, false, false);
		let mut h = laid.height as f64;
		if text.is_empty() || laid.lines.is_empty() {
			h = style.size * style.line_height.unwrap_or(1.2);
		}
		let w = laid.width as f64;
		let out = (max_width.map_or(w, |m| w.min(m)).ceil(), h);
		self.measured.borrow_mut().insert(key, out);
		out
	}

	fn boxes(&self, text: &str, style: &TextStyle, max_width: Option<f64>, align: Align, ranges: &[std::ops::Range<usize>]) -> Vec<Vec<Rect>> {
		if !self.has_fonts() {
			return Estimate.boxes(text, style, max_width, align, ranges);
		}
		let marks: Vec<Mark> =
			ranges.iter().enumerate().map(|(index, range)| Mark { range: range.clone(), brush: index as u32 + 1, underline: false }).collect();
		let laid = self.lay_marked(text, style, max_width.map(|w| w as f32), align, &marks, false, false);
		(0..ranges.len()).map(|index| laid.boxes(index as u32 + 1)).collect()
	}
}

#[cfg(test)]
mod tests;
