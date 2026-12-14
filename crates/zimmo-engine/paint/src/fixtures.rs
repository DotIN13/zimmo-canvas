//! The pictures every backend must draw alike: a few draw lists written by hand, words, hosts and
//! links laid out by the painter, and real canvases drawn as tiles the way the worker draws them.
//!
//! Each is drawn into texture [`OUT`] on whatever [`Backend`] is given. The native tests read it
//! back and hold it to `gpu/goldens/`. One source for every backend, so they cannot drift apart.

use crate::backend::{Backend, TextureKind, flush_glyphs};
use crate::list::{Affine, Align, Clip, Color, DrawList, Op, Paint, Shape};
use crate::painter::{Context, paint_area};
use crate::tiles::{Grid, TILE};

/// The texture each fixture's picture is left in.
pub const OUT: u32 = 1;

/// The fixtures drawn from draw lists and text alone, in order.
pub const NAMES: [&str; 8] = ["shapes", "effects", "words", "links", "home", "angular", "inner", "blur"];

/// The real canvases, each a `.pen` file under `gpu/fixtures/`.
pub const CANVASES: [&str; 2] = ["herobrine", "rotary"];

/// A canvas's picture is at most this many pixels across (or its own size, if smaller).
pub const CANVAS_SIDE: f64 = 1024.0;

/// The font files the fixtures are set in, under the repository's `public/fonts`.
pub const FONTS: [&str; 6] = [
	"inter/latin-400-normal.ttf",
	"inter/latin-700-normal.ttf",
	"inter/latin-600-normal.ttf",
	"inter/latin-500-normal.ttf",
	"inter/latin-400-italic.ttf",
	"jetbrains-mono/latin-400-normal.ttf",
];

fn solid(c: [f32; 4]) -> Paint {
	Paint::Solid(Color::straight(c, 1.0))
}

/// Draw fixture `name` (one of [`NAMES`]) into [`OUT`]: its width and height, or `None` for a name
/// it does not know or for words without fonts.
pub fn draw(g: &mut dyn Backend, name: &str, words: &engine_text::Text) -> Option<(u32, u32)> {
	match name {
		"shapes" => Some(shapes(g)),
		"effects" => Some(effects(g)),
		"words" => words_(g, words),
		"links" => links(g, words),
		"home" => home(g, words),
		"angular" => Some(angular(g, words)),
		"inner" => Some(inner(g, words)),
		"blur" => Some(blur(g, words)),
		_ => None,
	}
}

fn shapes(g: &mut dyn Backend) -> (u32, u32) {
	g.texture(OUT, TextureKind::Color, 200, 100, None);
	let mut list = DrawList::new(Color::TRANSPARENT);
	let rect = Shape { w: 100.0, h: 60.0, radii: [20.0; 4], ellipse: false };
	list.push(Op::Shape { shape: rect, transform: Affine::translate(10.5, 20.0), paint: solid([1.0, 0.0, 0.0, 1.0]), stroke: None });
	let circle = Shape { w: 60.0, h: 60.0, radii: [0.0; 4], ellipse: true };
	list.push(Op::Shape { shape: circle, transform: Affine::translate(130.0, 20.0), paint: solid([0.0, 0.0, 1.0, 1.0]), stroke: Some((4.0, Align::Inside)) });
	g.draw(crate::Target::Texture(OUT), &list);
	(200, 100)
}

fn effects(g: &mut dyn Backend) -> (u32, u32) {
	g.texture(OUT, TextureKind::Color, 200, 200, None);
	let mut list = DrawList::new(Color([1.0, 1.0, 1.0, 1.0]));
	let sq = |w: f32| Shape { w, h: w, radii: [0.0; 4], ellipse: false };
	// Two overlapping squares in a half-opaque layer: where they overlap is no darker.
	list.push(Op::PushLayer { opacity: 0.5, blur: None });
	list.push(Op::Shape { shape: sq(40.0), transform: Affine::translate(10.0, 10.0), paint: solid([0.0, 0.0, 0.0, 1.0]), stroke: None });
	list.push(Op::Shape { shape: sq(40.0), transform: Affine::translate(30.0, 10.0), paint: solid([0.0, 0.0, 0.0, 1.0]), stroke: None });
	list.push(Op::PopLayer);
	// A clip cuts a big square to a circle.
	list.push(Op::PushClip(Clip { shape: Shape { w: 40.0, h: 40.0, radii: [0.0; 4], ellipse: true }, transform: Affine::translate(110.0, 10.0) }));
	list.push(Op::Shape { shape: sq(80.0), transform: Affine::translate(100.0, 0.0), paint: solid([0.0, 0.6, 0.0, 1.0]), stroke: None });
	list.push(Op::PopClip);
	// A gradient from red at the left to blue at the right.
	let stops = vec![(0.0, Color::straight([1.0, 0.0, 0.0, 1.0], 1.0)), (1.0, Color::straight([0.0, 0.0, 1.0, 1.0], 1.0))];
	list.push(Op::Shape {
		shape: sq(80.0),
		transform: Affine::translate(10.0, 110.0),
		paint: Paint::Linear { from: (0.0, 40.0), to: (80.0, 40.0), stops },
		stroke: None,
	});
	// A soft shadow under a white card, and a triangle.
	list.push(Op::Shadow {
		shape: sq(50.0),
		transform: Affine::translate(120.0, 120.0),
		color: Color::straight([0.0, 0.0, 0.0, 0.5], 1.0),
		blur: 12.0,
		spread: 0.0,
	});
	list.push(Op::Shape { shape: sq(50.0), transform: Affine::translate(115.0, 115.0), paint: solid([1.0, 1.0, 1.0, 1.0]), stroke: None });
	list.push(Op::Mesh {
		vertices: vec![[0.0, 0.0], [20.0, 0.0], [0.0, 20.0]],
		indices: vec![0, 1, 2],
		transform: Affine::translate(170.0, 170.0),
		paint: solid([1.0, 0.5, 0.0, 1.0]),
	});
	g.draw(crate::Target::Texture(OUT), &list);
	(200, 200)
}

/// Draw `area` of a document at `scale` into [`OUT`], `w` × `h`, over `clear`.
fn document(g: &mut dyn Backend, doc: &engine_doc::Document, words: &engine_text::Text, area: engine_scene::Rect, scale: f64, size: (u32, u32), clear: Color) {
	document_with(g, doc, words, area, scale, size, clear, &Told::default());
}

/// What a fixture's painter is told besides its document: the hrefs drawn as broken, icons by
/// key, and the words given for hosts by url.
#[derive(Default)]
struct Told {
	broken: std::collections::HashSet<String>,
	icons: std::collections::HashMap<String, crate::painter::IconShape>,
	captions: std::collections::HashMap<String, crate::hosts::Caption>,
	outlines: std::collections::HashMap<String, crate::outline::Outline>,
}

#[allow(clippy::too_many_arguments)]
fn document_with(
	g: &mut dyn Backend,
	doc: &engine_doc::Document,
	words: &engine_text::Text,
	area: engine_scene::Rect,
	scale: f64,
	(w, h): (u32, u32),
	clear: Color,
	told: &Told,
) {
	let scene = engine_scene::Scene::named("fixture", doc, false, words);
	let atlas = std::cell::RefCell::new(engine_text::atlas::Atlas::new());
	let skip = std::collections::HashSet::new();
	let none = |_: &str| None;
	let mut ctx = Context::new(&scene, &skip, &none).with_text(words, &atlas);
	ctx.broken = Some(&told.broken);
	ctx.icons = Some(&told.icons);
	ctx.captions = Some(&told.captions);
	ctx.outlines = Some(&told.outlines);
	let list = paint_area(&ctx, area, scale, clear);
	g.texture(OUT, TextureKind::Color, w, h, None);
	flush_glyphs(&mut atlas.borrow_mut(), g);
	g.draw(crate::Target::Texture(OUT), &list);
}

/// Words, upright at three sizes and turned, and a note, at 2×.
fn words_(g: &mut dyn Backend, words: &engine_text::Text) -> Option<(u32, u32)> {
	if !words.has_fonts() {
		return None;
	}
	let doc = engine_doc::Document::from_json(serde_json::json!({"children":[
		{"type":"text","id":"a","x":10,"y":10,"content":"Crisp words at 14 px, with [a link](#card/pricing)","fontSize":14},
		{"type":"text","id":"b","x":10,"y":40,"content":"Bold and bigger","fontSize":28,"fontWeight":700,"fill":"#3b5cf6"},
		{"type":"text","id":"c","x":10,"y":90,"content":"Underlined, and struck","fontSize":16,"underline":true},
		{"type":"text","id":"d","x":300,"y":60,"content":"Turned","fontSize":20,"rotation":30},
		{"type":"note","id":"n","x":10,"y":130,"width":260,"content":"A note wraps its words inside its paper, as pen.dev draws it."}
	]}))
	.ok()?;
	let area = engine_scene::Rect { x: 0.0, y: 0.0, w: 400.0, h: 256.0 };
	document(g, &doc, words, area, 2.0, (800, 512), Color([1.0, 1.0, 1.0, 1.0]));
	Some((800, 512))
}

/// What the spec adds to pen, at 2×: a card and an app as their frames with their titles, a card
/// with its own corner, stroke and shadow, a portal, links as chips (with a label or the target's name; arrows are items of their own),
/// a `link` item, linked words, and each of them once more as broken.
fn links(g: &mut dyn Backend, words: &engine_text::Text) -> Option<(u32, u32)> {
	if !words.has_fonts() {
		return None;
	}
	let doc = engine_doc::Document::from_json(serde_json::json!({"children":[
		{"type":"card","id":"card","url":"#card/pricing","x":20,"y":30,"width":200,"height":120,"links":[{"href":"app","label":"feeds"},{"href":"#canvas/launch-plan"},{"href":"#asset/launch/brief.pdf"}]},
		{"type":"browser","id":"app","url":"apps/notes/","x":320,"y":30,"width":200,"height":120,"links":[{"href":"#card/gone"}]},
		{"type":"card","id":"own","url":"#card/release-notes","x":20,"y":200,"width":200,"height":110,"cornerRadius":4,"stroke":"#7c5cf5","strokeWidth":2,"effect":{"type":"shadow","offset":{"x":0,"y":6},"blur":16,"color":"#00000030"},"links":[{"href":"portal","label":"old"}]},
		{"type":"card","id":"portal","url":"#canvas/launch-plan","x":320,"y":200,"width":200,"height":110},
		{"type":"link","id":"l1","x":20,"y":340,"href":"#canvas/launch-plan"},
		{"type":"link","id":"l2","x":140,"y":340,"href":"#card/gone","label":"A card that is gone"},
		{"type":"text","id":"t","x":320,"y":345,"fontSize":13,"content":"Words with [a link](#card/pricing) and [a broken one](#card/gone)."}
	]}))
	.ok()?;
	let area = engine_scene::Rect { x: 0.0, y: 0.0, w: 600.0, h: 390.0 };
	let told = Told { broken: ["#card/gone", "portal"].into_iter().map(str::to_owned).collect(), ..Told::default() };
	document_with(g, &doc, words, area, 2.0, (1200, 780), Color([0.953, 0.957, 0.965, 1.0]), &told);
	Some((1200, 780))
}

/// Home at 2×: two portals, one with the words the page gave for it and its canvas's outline
/// drawn as boxes, and one with its title alone on its canvas's bare ground; icons from their paths, in their items' colours; and words in Chinese and emoji beside Latin.
/// The Chinese and the emoji are drawn only when their fonts were handed over; the fixture is
/// held to its golden with them.
fn home(g: &mut dyn Backend, words: &engine_text::Text) -> Option<(u32, u32)> {
	if !words.has_fonts() {
		return None;
	}
	let doc = engine_doc::Document::from_json(serde_json::json!({"children":[
		{"type":"text","id":"title","x":20,"y":16,"fontSize":22,"fontWeight":700,"content":"Launch 发布"},
		{"type":"card","id":"p1","url":"#canvas/launch-plan","x":20,"y":60,"width":260,"height":170},
		{"type":"card","id":"p2","url":"#canvas/roadmap","x":300,"y":60,"width":260,"height":170},
		{"type":"icon","id":"i1","x":20,"y":250,"width":32,"height":32,"library":"lucide","icon":"house"},
		{"type":"icon","id":"i2","x":64,"y":250,"width":32,"height":32,"library":"lucide","icon":"circle-check","fill":"#17a673"},
		{"type":"icon_font","id":"i3","x":108,"y":250,"width":32,"height":32,"iconFontFamily":"lucide","iconFontName":"search","fill":"#2563eb"},
		{"type":"icon","id":"i4","x":152,"y":250,"width":32,"height":32,"library":"lucide","icon":"not-vendored"},
		{"type":"text","id":"zh","x":200,"y":252,"fontSize":16,"content":"发布计划：完成 ✅ 下一步 🚀"},
		{"type":"note","id":"note","x":20,"y":300,"width":240,"content":"Ship it 🎉 然后休息"}
	]}))
	.ok()?;
	let icon = |paths: &[&str]| crate::painter::IconShape::strokes(&paths.iter().map(|d| d.to_string()).collect::<Vec<_>>(), 2.0);
	let mut told = Told::default();
	told.icons.insert(
		"lucide|house|400".into(),
		icon(&[
			"M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8",
			"M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
		]),
	);
	told.icons.insert("lucide|circle-check|400".into(), icon(&["M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z", "m9 12 2 2 4-4"]));
	told.icons.insert("lucide|search|400".into(), icon(&["m21 21-4.34-4.34", "M3 11a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z"]));
	told.icons.insert("lucide|not-vendored|400".into(), icon(&[]));
	told.captions.insert("#canvas/launch-plan".into(), crate::hosts::Caption { title: Some("Launch plan".into()), detail: Some("Changed 2 hours ago".into()) });
	// the first portal's canvas: a frame holding two cards and an app, a title, a note, a picture,
	// a shape and two lines; the second has no outline yet
	let outline = serde_json::json!({ "window": { "x": -120, "y": -80, "width": 2400, "height": 1500 }, "boxes": [
		[2731, 4369, 38229, 56797, "frame", 250], [5461, 8738, 21845, 2621, "text", -1],
		[5461, 15291, 15291, 19661, "card", 28], [23211, 15291, 15291, 19661, "card", -1], [5461, 38447, 15291, 19661, "app", 150],
		[23211, 38447, 6554, 8738, "note", 95], [31403, 38447, 7100, 8738, "image", 320], [23211, 49807, 15291, 8301, "shape", 200],
		[43691, 4369, 19115, 0, "line", -1], [43691, 8738, 19115, 30583, "line", -1], [43691, 43691, 19115, 17476, "frame", -1]
	] });
	told.outlines.insert("#canvas/launch-plan".into(), crate::outline::Outline::from_json(&outline)?);
	let area = engine_scene::Rect { x: 0.0, y: 0.0, w: 580.0, h: 380.0 };
	document_with(g, &doc, words, area, 2.0, (1160, 760), Color([0.953, 0.957, 0.965, 1.0]), &told);
	Some((1160, 760))
}

/// Angular gradients at 2×: round a square's centre from straight up; turned a quarter
/// counter-clockwise and off centre in a wide rounded rectangle; and in an ellipse, half its size.
fn angular(g: &mut dyn Backend, words: &engine_text::Text) -> (u32, u32) {
	let wheel = serde_json::json!([
		{"color":"#ff0000","position":0},{"color":"#ffff00","position":0.25},{"color":"#00c000","position":0.5},{"color":"#0040ff","position":0.75},{"color":"#ff0000","position":1}
	]);
	let doc = engine_doc::Document::from_json(serde_json::json!({"children":[
		{"type":"rectangle","id":"a","x":10,"y":10,"width":100,"height":100,"fill":{"type":"gradient","gradientType":"angular","colors":wheel}},
		{"type":"rectangle","id":"b","x":130,"y":10,"width":160,"height":100,"cornerRadius":20,"fill":{"type":"gradient","gradientType":"angular","rotation":90,"center":{"x":0.25,"y":0.5},"colors":wheel}},
		{"type":"ellipse","id":"c","x":310,"y":10,"width":100,"height":100,"fill":{"type":"gradient","gradientType":"angular","size":{"width":0.5,"height":0.5},"colors":[{"color":"#3b5cf6","position":0},{"color":"#3b5cf600","position":1}]}}
	]}))
	.expect("the fixture parses");
	let area = engine_scene::Rect { x: 0.0, y: 0.0, w: 420.0, h: 120.0 };
	document(g, &doc, words, area, 2.0, (840, 240), Color([1.0, 1.0, 1.0, 1.0]));
	(840, 240)
}

/// Inner shadows at 2×: a hard one moved down in a square; a soft one drawn in by its spread in a
/// rounded rectangle, under its child and its outline; a soft one in an ellipse, with an outer
/// shadow too.
fn inner(g: &mut dyn Backend, words: &engine_text::Text) -> (u32, u32) {
	let doc = engine_doc::Document::from_json(serde_json::json!({"children":[
		{"type":"rectangle","id":"a","x":10,"y":10,"width":100,"height":100,"fill":"#ffffff","stroke":"#999999","strokeWidth":1,"effect":{"type":"shadow","shadowType":"inner","offset":{"x":0,"y":10},"blur":0,"color":"#3b5cf6"}},
		{"type":"frame","id":"b","x":130,"y":10,"width":160,"height":100,"cornerRadius":20,"layout":"none","fill":"#f4f6fa","stroke":"#2e7d32","strokeWidth":2,"effect":[{"type":"shadow","shadowType":"inner","offset":{"x":4,"y":4},"blur":16,"spread":4,"color":"#00000099"}],"children":[
			{"type":"rectangle","id":"c","x":0,"y":60,"width":60,"height":40,"fill":"#ffcc00"}
		]},
		{"type":"ellipse","id":"e","x":310,"y":10,"width":100,"height":100,"fill":"#ffffff","effect":[{"type":"shadow","offset":{"x":0,"y":4},"blur":8,"color":"#00000040"},{"type":"shadow","shadowType":"inner","offset":{"x":0,"y":-6},"blur":12,"color":"#e5393599"}]}
	]}))
	.expect("the fixture parses");
	let area = engine_scene::Rect { x: 0.0, y: 0.0, w: 420.0, h: 130.0 };
	document(g, &doc, words, area, 2.0, (840, 260), Color([1.0, 1.0, 1.0, 1.0]));
	(840, 260)
}

/// Blurs at 2×: a frame and what is in it blurred a little, as one; a ring blurred a lot (drawn
/// on a texture halved four times) and half opaque; and a sharp square beside a blurred one that
/// overlaps it, which stays sharp.
fn blur(g: &mut dyn Backend, words: &engine_text::Text) -> (u32, u32) {
	let doc = engine_doc::Document::from_json(serde_json::json!({"children":[
		{"type":"frame","id":"f","x":20,"y":20,"width":100,"height":100,"layout":"none","fill":"#3b5cf6","cornerRadius":12,"effect":{"type":"blur","radius":6},"children":[
			{"type":"rectangle","id":"r","x":20,"y":20,"width":60,"height":60,"fill":"#ffcc00"}
		]},
		{"type":"ellipse","id":"e","x":150,"y":20,"width":100,"height":100,"innerRadius":0.5,"fill":"#e53935","opacity":0.5,"effect":[{"type":"blur","radius":30}]},
		{"type":"rectangle","id":"s","x":290,"y":30,"width":60,"height":60,"fill":"#2e7d32","effect":{"type":"blur","radius":10}},
		{"type":"rectangle","id":"t","x":320,"y":60,"width":60,"height":60,"fill":"#111111"}
	]}))
	.expect("the fixture parses");
	let area = engine_scene::Rect { x: 0.0, y: 0.0, w: 400.0, h: 140.0 };
	document(g, &doc, words, area, 2.0, (800, 280), Color([1.0, 1.0, 1.0, 1.0]));
	(800, 280)
}

/// A real canvas (a `.pen` file's text), as tiles the way the worker paints them, laid edge to
/// edge into [`OUT`] the way the page shows them, at most [`CANVAS_SIDE`] pixels across. Its width
/// and height, or `None` for a file that does not parse or has nothing drawn.
pub fn draw_canvas(g: &mut dyn Backend, pen: &str, words: &engine_text::Text) -> Option<(u32, u32)> {
	let doc = engine_doc::Document::parse(pen).ok()?;
	let scene = engine_scene::Scene::new(&doc, false, words);
	let atlas = std::cell::RefCell::new(engine_text::atlas::Atlas::new());
	let extent = scene.extent()?;
	let scale = (CANVAS_SIDE / extent.w.max(extent.h)).min(1.0);
	let (w, h) = ((extent.w * scale).ceil() as u32, (extent.h * scale).ceil() as u32);
	let keys = Grid::covering(&extent, scale as f32, 0);
	let mut grid = Grid::new(1024, 100);
	let skip = std::collections::HashSet::new();
	let none = |_: &str| None;
	let ctx = Context::new(&scene, &skip, &none).with_text(words, &atlas);
	let mut laid = DrawList::new(Color::TRANSPARENT);
	let mut made = Vec::new();
	for key in grid.to_paint(&keys, keys.len()) {
		let list = paint_area(&ctx, key.area(), key.scale(), Color([0.98, 0.98, 0.98, 1.0]));
		let texture = grid.painted(key, 1);
		g.texture(texture, TextureKind::Color, TILE, TILE, None);
		flush_glyphs(&mut atlas.borrow_mut(), g);
		g.draw(crate::Target::Texture(texture), &list);
		made.push(texture);
		let a = key.area();
		let x = ((a.x - extent.x) * scale).round() as f32;
		let y = ((a.y - extent.y) * scale).round() as f32;
		laid.push(Op::Picture { texture, x, y, w: TILE as f32, h: TILE as f32, uv: [0.0, 0.0, 1.0, 1.0], opacity: 1.0 });
	}
	g.texture(OUT, TextureKind::Color, w, h, None);
	g.draw(crate::Target::Texture(OUT), &laid);
	for texture in made {
		g.forget(texture);
	}
	Some((w, h))
}
