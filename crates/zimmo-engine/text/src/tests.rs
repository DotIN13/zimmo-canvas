use super::*;
use engine_scene::layout::TextStyle;

/// The fonts the page is given, from the repository's `public/fonts`: the tests set words in the
/// same files the app draws with.
pub fn with_fonts() -> Option<Text> {
	let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../public/fonts");
	let mut t = Text::new();
	for file in [
		"inter/latin-400-normal.ttf",
		"inter/latin-700-normal.ttf",
		"inter/latin-600-normal.ttf",
		"inter/latin-500-normal.ttf",
		"inter/latin-400-italic.ttf",
		"jetbrains-mono/latin-400-normal.ttf",
	] {
		t.add_font_file(std::fs::read(format!("{dir}/{file}")).ok()?);
	}
	Some(t)
}

fn style(size: f64) -> TextStyle {
	TextStyle { family: "Inter".into(), size, weight: 400.0, italic: false, letter_spacing: 0.0, line_height: None }
}

#[test]
fn words_are_measured_and_wrapped() {
	let t = with_fonts().expect("the fonts in public/fonts");
	let item = engine_scene::tree::Item { id: "x".into(), props: Default::default(), parent: None, children: vec![], handle: None };
	let (w, h) = t.measure("Hello, world", &style(14.0), None, &item);
	assert!(w > 60.0 && w < 110.0, "{w}");
	assert!(h > 14.0 && h < 22.0, "{h}");
	let (w2, h2) = t.measure("Hello, world, this wraps onto more than one line", &style(14.0), Some(100.0), &item);
	assert!(w2 <= 100.0 && h2 > h * 2.5, "{w2} {h2}");
	let bold = TextStyle { weight: 700.0, ..style(14.0) };
	assert!(t.measure("Hello, world", &bold, None, &item).0 > w, "bold is wider");
	// A face the paragraph did not ask for, from the files that came after its own.
	let mono = TextStyle { family: "JetBrains Mono".into(), ..style(14.0) };
	assert!((t.measure("iiii", &mono, None, &item).0 - t.measure("mmmm", &mono, None, &item).0).abs() < 1.0, "every letter of a monospace face is as wide");
	assert!(t.measure("iiii", &style(14.0), None, &item).0 < t.measure("mmmm", &style(14.0), None, &item).0);
}

#[test]
fn glyphs_go_into_the_atlas_once() {
	let t = with_fonts().expect("the fonts in public/fonts");
	let laid = t.lay(&[Span { underline: true, ..Span::plain("Hallo", &style(20.0)) }], None, Align::Left);
	assert_eq!(laid.rules.len(), 1);
	let mut atlas = atlas::Atlas::new();
	let run = &laid.runs[0];
	let mut slots = Vec::new();
	for (g, _, _) in &run.glyphs {
		slots.push(atlas.glyph(run, *g, 20.0, 0.0));
	}
	let uploads = atlas.uploads.len();
	// "l" twice: one upload fewer than glyphs.
	assert_eq!(uploads, 4);
	let again = atlas.glyph(run, run.glyphs[0].0, 20.0, 0.0);
	assert_eq!(again, slots[0]);
	assert_eq!(atlas.uploads.len(), uploads);
	// A different quarter-pixel offset is a different glyph.
	atlas.glyph(run, run.glyphs[0].0, 20.0, 0.5);
	assert_eq!(atlas.uploads.len(), uploads + 1);
}

#[test]
fn line_spacing_is_a_multiple_of_the_texts_own_size() {
	let t = with_fonts().expect("the fonts in public/fonts");
	let words = "one two three four five six seven eight nine ten eleven twelve";
	let gap = |laid: &Laid| laid.lines[1].top - laid.lines[0].top;
	// lineHeight 1.45 on 14 px words: lines 20.3 px apart, not 1.45 of parley's own 16 px.
	let spaced = TextStyle { line_height: Some(1.45), ..style(14.0) };
	let laid = t.lay(&[Span::plain(words, &spaced)], Some(80.0), Align::Left);
	assert!(laid.lines.len() >= 3, "{}", laid.lines.len());
	assert!((gap(&laid) - 20.3).abs() < 0.01, "{}", gap(&laid));
	assert!((laid.height - 20.3 * laid.lines.len() as f32).abs() < 0.05, "{}", laid.height);
	// No lineHeight: 12 px words take their font's own line, smaller than 16 px words'.
	let small = t.lay(&[Span::plain(words, &style(12.0))], Some(80.0), Align::Left);
	let big = t.lay(&[Span::plain(words, &style(16.0))], Some(80.0), Align::Left);
	let (s, b) = (gap(&small), gap(&big));
	assert!((s / b - 0.75).abs() < 0.01, "{s} {b}");
	// Mixed sizes: the tallest span on a line still sets that line.
	let mixed = t.lay(&[Span::plain("small ", &spaced), Span::plain("big", &TextStyle { size: 28.0, ..spaced.clone() })], None, Align::Left);
	assert!((mixed.lines[0].height - 28.0 * 1.45).abs() < 0.05, "{}", mixed.lines[0].height);
}

#[test]
fn a_font_file_is_known_by_the_family_it_carries() {
	let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../public/fonts");
	let mut t = Text::new();
	assert!(!t.has_fonts());
	assert_eq!(t.add_font_file(std::fs::read(format!("{dir}/inter/latin-400-normal.ttf")).unwrap()), vec!["Inter".to_string()]);
	assert_eq!(t.add_font_file(std::fs::read(format!("{dir}/jetbrains-mono/latin-400-normal.ttf")).unwrap()), vec!["JetBrains Mono".to_string()]);
	assert!(t.add_font_file(b"not a font".to_vec()).is_empty());
	assert!(t.has_fonts());
}

#[test]
fn each_line_says_which_words_it_holds_and_where_they_are() {
	let t = with_fonts().expect("the fonts in public/fonts");
	let words = "one two three four five six seven eight nine ten";
	let laid = t.lay_words(words, &style(14.0), Some(80.0), Align::Left, false, false);
	assert!(laid.lines.len() >= 3);
	// the lines' bytes run on from each other and cover the words
	assert_eq!(laid.lines[0].start, 0);
	assert_eq!(laid.lines.last().unwrap().end, words.len());
	for pair in laid.lines.windows(2) {
		assert_eq!(pair[0].end, pair[1].start);
		assert!(pair[1].top > pair[0].top);
	}
	for line in &laid.lines {
		assert!(line.x == 0.0 && line.width > 0.0 && line.width <= 80.5, "{line:?}");
		assert!(!words[line.start..line.end].trim().is_empty());
	}
	// centred, a line starts in from the left by half of what it leaves free
	let centred = t.lay_words(words, &style(14.0), Some(80.0), Align::Center, false, false);
	let line = centred.lines[0];
	assert!((line.x - (80.0 - line.width) / 2.0).abs() < 0.6, "{line:?}");
}

#[test]
// a list of one range: the marked words, not the numbers in it
#[allow(clippy::single_range_in_vec_init)]
fn marked_words_have_their_boxes_a_line_each() {
	let t = with_fonts().expect("the fonts in public/fonts");
	let item = engine_scene::tree::Item { id: "x".into(), props: Default::default(), parent: None, children: vec![], handle: None };
	let words = "See the plan now";
	let boxes = t.boxes(words, &style(14.0), None, Align::Left, &[4..12, 13..16]);
	assert_eq!((boxes[0].len(), boxes[1].len()), (1, 1));
	let before = t.measure("See ", &style(14.0), None, &item).0;
	let width = t.measure("the plan", &style(14.0), None, &item).0;
	assert!((boxes[0][0].x - before).abs() < 4.0 && (boxes[0][0].w - width).abs() < 2.0, "{:?} against {before} and {width}", boxes[0][0]);
	assert!(boxes[1][0].x > boxes[0][0].right());
	// words that wrap are a box on each line they are on
	let wrapped = t.boxes(words, &style(14.0), Some(50.0), Align::Left, &[4..12]);
	assert_eq!(wrapped[0].len(), 2, "{wrapped:?}");
	assert!(wrapped[0][1].y > wrapped[0][0].y);
	// a mark set in its own brush is drawn in it, underlined when asked
	let laid = t.lay_marked(words, &style(14.0), None, Align::Left, &[Mark { range: 4..12, brush: 1, underline: true }], false, false);
	assert!(laid.runs.iter().any(|run| run.brush == 1) && laid.runs.iter().any(|run| run.brush == 0));
	assert_eq!(laid.rules.len(), 1);
	assert_eq!(laid.rules[0].brush, 1);
	// a mark across a character, or past the end, is left out
	assert_eq!(
		t.lay_marked(
			"né",
			&style(14.0),
			None,
			Align::Left,
			&[Mark { range: 1..2, brush: 1, underline: false }, Mark { range: 2..9, brush: 2, underline: false }],
			false,
			false
		)
		.runs
		.iter()
		.filter(|run| run.brush != 0)
		.count(),
		0
	);
}
