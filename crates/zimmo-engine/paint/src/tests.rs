use crate::painter::{Context, paint_area};
use crate::*;
use engine_doc::Document;
use engine_scene::layout::Estimate;
use engine_scene::{Rect, Scene};
use serde_json::json;
use std::collections::HashSet;

fn scene(v: serde_json::Value) -> (Document, Scene) {
	let d = Document::from_json(v).unwrap();
	let s = Scene::new(&d, false, &Estimate);
	(d, s)
}

fn no_images(_: &str) -> Option<(u32, u32, u32)> {
	None
}

fn paint(s: &Scene, area: Rect, scale: f64) -> DrawList {
	let skip = HashSet::new();
	let ctx = Context::new(s, &skip, &no_images);
	paint_area(&ctx, area, scale, Color::TRANSPARENT)
}

fn kinds(list: &DrawList) -> Vec<&'static str> {
	list.ops
		.iter()
		.map(|op| match op {
			Op::Shape { stroke: Some(_), .. } => "stroke",
			Op::Shape { .. } => "shape",
			Op::Shadow { .. } => "shadow",
			Op::InnerShadow { .. } => "inner",
			Op::Mesh { .. } => "mesh",
			Op::Glyphs { .. } => "glyphs",
			Op::Picture { .. } => "picture",
			Op::Erase { .. } => "erase",
			Op::PushClip(_) => "clip",
			Op::PopClip => "/clip",
			Op::PushLayer { .. } => "layer",
			Op::PopLayer => "/layer",
		})
		.collect()
}

#[test]
fn a_frame_clips_its_children_and_strokes_over_them() {
	let (_, s) = scene(json!({"children":[
		{"type":"frame","id":"f","x":10,"y":10,"width":100,"height":100,"clip":true,"layout":"none","fill":"#eee","stroke":"#000","strokeWidth":2,"children":[
			{"type":"rectangle","id":"r","x":50,"y":50,"width":100,"height":100,"fill":"#f00"}
		]}
	]}));
	let list = paint(&s, Rect { x: 0.0, y: 0.0, w: 512.0, h: 512.0 }, 1.0);
	assert_eq!(kinds(&list), vec!["shape", "clip", "shape", "/clip", "stroke"]);
	// The child is in target pixels: at (60, 60).
	let Op::Shape { transform, .. } = &list.ops[2] else { panic!() };
	assert_eq!(transform.apply(0.0, 0.0), (60.0, 60.0));
}

#[test]
fn opacity_is_a_layer_round_children_and_a_fade_on_a_leaf() {
	let (_, s) = scene(json!({"children":[
		{"type":"frame","id":"f","opacity":0.5,"layout":"none","width":50,"height":50,"children":[{"type":"rectangle","id":"a","width":10,"height":10,"fill":"#000"}]},
		{"type":"rectangle","id":"b","x":100,"opacity":0.5,"width":10,"height":10,"fill":"#000"}
	]}));
	let list = paint(&s, Rect { x: 0.0, y: 0.0, w: 512.0, h: 512.0 }, 1.0);
	assert_eq!(kinds(&list), vec!["layer", "shape", "/layer", "shape"]);
	let Op::Shape { paint: Paint::Solid(c), .. } = &list.ops[3] else { panic!() };
	assert_eq!(c.0[3], 0.5);
}

#[test]
fn an_area_draws_what_meets_it_and_opens_scopes_it_is_inside() {
	let (_, s) = scene(json!({"children":[
		{"type":"frame","id":"f","width":2000,"height":100,"clip":true,"layout":"none","children":[
			{"type":"rectangle","id":"left","x":0,"width":10,"height":10,"fill":"#000"},
			{"type":"rectangle","id":"right","x":1500,"width":10,"height":10,"fill":"#000"}
		]}
	]}));
	// A tile far right: the frame (no fill) and its clip, then only the right child.
	let list = paint(&s, Rect { x: 1024.0, y: 0.0, w: 512.0, h: 512.0 }, 1.0);
	assert_eq!(kinds(&list), vec!["clip", "shape", "/clip"]);
	let Op::Shape { transform, .. } = &list.ops[1] else { panic!() };
	assert_eq!(transform.apply(0.0, 0.0), (476.0, 0.0));
}

#[test]
fn paths_polygons_and_lifted_items() {
	let (_, s) = scene(json!({"children":[
		{"type":"path","id":"p","geometry":"M0 0 L100 0 L100 100 Z","fill":"#000","stroke":"#f00","strokeWidth":2},
		{"type":"polygon","id":"q","x":200,"polygonCount":6,"fill":"#000"},
		{"type":"rectangle","id":"lifted","x":300,"fill":"#000"}
	]}));
	let skip: HashSet<String> = ["lifted".to_owned()].into();
	let ctx = Context::new(&s, &skip, &no_images);
	let list = paint_area(&ctx, Rect { x: 0.0, y: 0.0, w: 512.0, h: 512.0 }, 2.0, Color::TRANSPARENT);
	assert_eq!(kinds(&list), vec!["mesh", "mesh", "mesh"]);
}

#[test]
fn pictures_wait_for_their_texture() {
	let (_, s) = scene(json!({"children":[{"type":"rectangle","id":"r","fill":{"type":"image","url":"a.png"}}]}));
	let skip = HashSet::new();
	let ctx = Context::new(&s, &skip, &no_images);
	let list = paint_area(&ctx, Rect { x: 0.0, y: 0.0, w: 512.0, h: 512.0 }, 1.0, Color::TRANSPARENT);
	assert!(list.ops.is_empty());
	assert_eq!(ctx.wanted.borrow().as_slice(), ["a.png"]);
	let loaded = |_: &str| Some((7, 200, 100));
	let ctx = Context::new(&s, &skip, &loaded);
	let list = paint_area(&ctx, Rect { x: 0.0, y: 0.0, w: 512.0, h: 512.0 }, 1.0, Color::TRANSPARENT);
	// A 200 × 100 picture filling a 100 × 100 box shows its middle half.
	let Op::Shape { paint: Paint::Image { texture, uv, .. }, .. } = &list.ops[0] else { panic!() };
	assert_eq!((*texture, *uv), (7, [0.25, 0.0, 0.75, 1.0]));
}

#[test]
fn the_recording_backend_takes_tiles() {
	let (_, s) = scene(json!({"children":[{"type":"rectangle","id":"r","fill":"#000"}]}));
	let mut grid = tiles::Grid::new(64, 1);
	let mut gpu = Recording::default();
	let view = Rect { x: -100.0, y: -100.0, w: 800.0, h: 600.0 };
	let wanted = tiles::Grid::covering(&view, 2.0, 0);
	for key in grid.to_paint(&wanted, 4) {
		let list = paint(&s, key.area(), key.scale());
		let texture = grid.painted(key, 1);
		gpu.texture(texture, TextureKind::Color, tiles::TILE, tiles::TILE, None);
		gpu.draw(Target::Texture(texture), &list);
	}
	assert_eq!(gpu.frames.len(), 4);
	assert!(gpu.frames.iter().any(|(_, l)| !l.ops.is_empty()));
}

/// Every canvas under a folder of this Mac's paints, whole, at one scale; and how long the painter takes.
#[test]
fn real_canvases_paint() {
	let Ok(root) = std::env::var("ENGINE_FIXTURES") else { return };
	let mut files = Vec::new();
	collect(std::path::Path::new(&root), &mut files);
	let (mut ops, mut total) = (0usize, 0.0f64);
	for path in files {
		let Ok(text) = std::fs::read_to_string(&path) else { continue };
		let Ok(d) = Document::parse(&text) else { continue };
		let s = Scene::new(&d, false, &Estimate);
		let extent = s.roots.iter().fold(None::<Rect>, |acc, r| Some(acc.map_or(r.extent, |a| a.union(&r.extent))));
		let Some(extent) = extent else { continue };
		let start = std::time::Instant::now();
		let list = paint(&s, extent, 1.0);
		total += start.elapsed().as_secs_f64() * 1000.0;
		ops += list.ops.len();
	}
	eprintln!("{ops} ops painted in {total:.1} ms");
}

fn collect(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
	if let Ok(read) = std::fs::read_dir(dir) {
		for e in read.flatten() {
			let p = e.path();
			if p.is_dir() {
				collect(&p, out);
			} else if p.extension().is_some_and(|x| x == "pen") {
				out.push(p);
			}
		}
	}
}

/// The recording backend allows what WebGPU promises; pictures are kept at most 4096 across.
#[test]
fn recording_allows_webgpus_defaults() {
	let r = Recording::default();
	assert_eq!(r.limits(), crate::DeviceLimits { max_texture: 8192, samples: 4 });
	assert_eq!(r.limits().max_picture(), 4096);
	assert_eq!(crate::DeviceLimits { max_texture: 2048, samples: 4 }.max_picture(), 2048);
}

#[test]
fn an_angular_gradient_is_a_conic_paint_turned_by_its_rotation() {
	let (_, s) = scene(json!({"children":[
		{"type":"rectangle","id":"r","x":0,"y":0,"width":200,"height":100,"fill":{"type":"gradient","gradientType":"angular","rotation":90,"center":{"x":0.25,"y":0.5},"colors":[{"color":"#ff0000","position":0},{"color":"#0000ff","position":1}]}}
	]}));
	let list = paint(&s, Rect { x: 0.0, y: 0.0, w: 512.0, h: 512.0 }, 1.0);
	let Some(Op::Shape { paint: Paint::Conic { center, radius, start, stops }, .. }) = list.ops.first() else { panic!("{:?}", list.ops) };
	assert_eq!((*center, *radius, stops.len()), ((50.0, 50.0), (100.0, 50.0), 2));
	assert!((start - std::f32::consts::FRAC_PI_2).abs() < 1e-6, "{start}");
}

#[test]
fn an_inner_shadow_is_drawn_over_the_fills_and_under_the_outline() {
	let (_, s) = scene(json!({"children":[
		{"type":"rectangle","id":"r","x":0,"y":0,"width":100,"height":50,"fill":"#fff","stroke":"#000","effect":[{"type":"shadow","shadowType":"inner","offset":{"x":1,"y":2},"blur":6,"spread":3},{"type":"shadow","blur":4}]},
		{"type":"path","id":"p","x":200,"y":0,"width":50,"height":50,"geometry":"M0 0 L50 0 L50 50 Z","fill":"#000","effect":{"type":"shadow","shadowType":"inner","blur":4}}
	]}));
	let list = paint(&s, Rect { x: 0.0, y: 0.0, w: 512.0, h: 512.0 }, 1.0);
	assert_eq!(kinds(&list), vec!["shadow", "shape", "inner", "stroke", "mesh"]);
	let Op::InnerShadow { offset, blur, spread, .. } = &list.ops[2] else { panic!() };
	assert_eq!((*offset, *blur, *spread), ((1.0, 2.0), 6.0, 3.0));
}

#[test]
fn a_blurred_item_is_a_blurred_layer_over_what_it_and_its_children_paint() {
	let (_, s) = scene(json!({"children":[
		{"type":"frame","id":"f","x":100,"y":100,"width":100,"height":50,"layout":"none","fill":"#fff","effect":{"type":"blur","radius":8},"children":[
			{"type":"rectangle","id":"r","x":80,"y":0,"width":60,"height":20,"fill":"#f00"}
		]},
		{"type":"rectangle","id":"s","x":0,"y":0,"width":10,"height":10,"fill":"#000","effect":[{"type":"blur","radius":2},{"type":"blur","radius":2,"enabled":false}]}
	]}));
	let list = paint(&s, Rect { x: 0.0, y: 0.0, w: 512.0, h: 512.0 }, 2.0);
	assert_eq!(kinds(&list), vec!["layer", "shape", "shape", "/layer", "layer", "shape", "/layer"]);
	let Op::PushLayer { opacity, blur: Some(blur) } = &list.ops[0] else { panic!("{:?}", list.ops[0]) };
	// A sigma of half the radius, in target pixels at 2×; the area holds the child past the frame's
	// right edge and the blur's reach (1.5 radii) round both.
	assert_eq!((*opacity, blur.sigma), (1.0, 8.0));
	assert_eq!(blur.area, [176.0, 176.0, 2.0 * (240.0 - 88.0 + 12.0), 148.0]);
	let Op::PushLayer { blur: Some(small), .. } = &list.ops[4] else { panic!() };
	assert_eq!(small.sigma, 2.0);
}

// ---- cards, apps and links (spec 7)

/// The fonts in the repository's `public/fonts`, for the tests that look at words.
fn fonts() -> engine_text::Text {
	let mut text = engine_text::Text::new();
	for file in crate::fixtures::FONTS {
		text.add_font_file(std::fs::read(format!("{}/../../../public/fonts/{file}", env!("CARGO_MANIFEST_DIR"))).expect("the fonts in public/fonts"));
	}
	text
}

const AROUND: Rect = Rect { x: -50.0, y: -50.0, w: 600.0, h: 400.0 };

#[test]
fn a_card_is_its_paper_in_a_twelve_pixel_corner_with_a_one_pixel_line() {
	let (_, s) = scene(json!({ "children": [{ "type": "card", "id": "c", "url": "#card/pricing", "x": 0, "y": 0, "width": 200, "height": 100 }] }));
	let list = paint(&s, AROUND, 1.0);
	assert_eq!(kinds(&list), vec!["shape", "stroke"]);
	let Op::Shape { shape, paint: Paint::Solid(paper), .. } = &list.ops[0] else { panic!() };
	assert_eq!((shape.w, shape.h, shape.radii), (200.0, 100.0, [12.0; 4]));
	assert_eq!(paper.0, [1.0, 1.0, 1.0, 1.0]);
	let Op::Shape { stroke, paint: Paint::Solid(line), .. } = &list.ops[1] else { panic!() };
	assert_eq!(*stroke, Some((1.0, Align::Outside)));
	assert_eq!(*line, Color::straight(crate::look::Look::of(false).edge, 1.0));
	// an app is framed the same way, and so is a browser item that names none
	for url in ["apps/notes/", "https://pen.dev"] {
		let (_, s) = scene(json!({ "children": [{ "type": "browser", "id": "b", "url": url, "x": 0, "y": 0, "width": 200, "height": 100 }] }));
		assert_eq!(kinds(&paint(&s, AROUND, 1.0)), vec!["shape", "stroke"], "{url}");
	}
}

#[test]
fn a_hosts_own_corner_stroke_and_shadow_are_its_frame() {
	let (_, s) = scene(json!({ "children": [{
		"type": "card", "id": "c", "url": "#card/pricing", "x": 0, "y": 0, "width": 200, "height": 100,
		"cornerRadius": 0, "stroke": "#ff0000", "strokeWidth": 4, "strokeAlignment": "outer",
		"effect": { "type": "shadow", "offset": { "x": 0, "y": 8 }, "blur": 24, "color": "#00000040" }
	}] }));
	let list = paint(&s, AROUND, 1.0);
	assert_eq!(kinds(&list), vec!["shadow", "shape", "stroke"]);
	let Op::Shape { shape, stroke, paint: Paint::Solid(red), .. } = &list.ops[2] else { panic!() };
	assert_eq!((shape.radii, *stroke), ([0.0; 4], Some((4.0, Align::Outside))));
	assert_eq!(red.0, [1.0, 0.0, 0.0, 1.0]);
	// a width alone is the canvas's line that wide; a width of 0 is no line at all
	let (_, wide) = scene(json!({ "children": [{ "type": "card", "id": "c", "x": 0, "y": 0, "width": 200, "height": 100, "strokeWidth": 2 }] }));
	let Op::Shape { stroke, .. } = &paint(&wide, AROUND, 1.0).ops[1] else { panic!() };
	assert_eq!(*stroke, Some((2.0, Align::Outside)));
	let (_, none) = scene(json!({ "children": [{ "type": "card", "id": "c", "x": 0, "y": 0, "width": 200, "height": 100, "strokeWidth": 0 }] }));
	assert_eq!(kinds(&paint(&none, AROUND, 1.0)), vec!["shape"]);
}

#[test]
fn a_host_shows_the_picture_it_was_given_and_its_title_until_then() {
	let (_, s) = scene(json!({ "children": [{ "type": "card", "id": "c", "url": "cards/pricing/index.html", "x": 0, "y": 0, "width": 200, "height": 100 }] }));
	let skip = HashSet::new();
	let text = fonts();
	let atlas = std::cell::RefCell::new(engine_text::atlas::Atlas::new());
	// no picture: its title, from its url, in the middle of its paper
	let ctx = Context::new(&s, &skip, &no_images).with_text(&text, &atlas);
	assert_eq!(kinds(&paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT)), vec!["shape", "glyphs", "stroke"]);
	// a picture as wide as the box and taller: cut at the box's foot
	let asked = std::cell::RefCell::new(Vec::new());
	let tall = |url: &str| {
		asked.borrow_mut().push(url.to_owned());
		Some((9, 400, 300))
	};
	let mut ctx = Context::new(&s, &skip, &no_images).with_text(&text, &atlas);
	ctx.host_picture = Some(&tall);
	let list = paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT);
	assert_eq!(kinds(&list), vec!["shape", "shape", "stroke"]);
	assert_eq!(asked.borrow().as_slice(), ["#card/pricing"], "asked for by the host's url, however the item wrote it");
	let Op::Shape { shape, paint: Paint::Image { texture, uv, .. }, .. } = &list.ops[1] else { panic!() };
	assert_eq!((*texture, shape.radii), (9, [12.0; 4]));
	assert!((uv[3] - 100.0 / 150.0).abs() < 1e-6, "two thirds of its height shows: {uv:?}");
	// a shorter one: its last row goes on down to the foot, inside the box's corners
	let short = |_: &str| Some((9, 400, 100));
	let mut ctx = Context::new(&s, &skip, &no_images);
	ctx.host_picture = Some(&short);
	assert_eq!(kinds(&paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT)), vec!["shape", "clip", "shape", "shape", "/clip", "stroke"]);
}

fn linked() -> serde_json::Value {
	json!({ "children": [
		{ "type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 100, "height": 60, "fill": "#eee", "links": [{ "href": "b", "label": "then" }, { "href": "#card/pricing" }] },
		{ "type": "rectangle", "id": "b", "x": 300, "y": 0, "width": 100, "height": 60, "fill": "#eee" },
		{ "type": "link", "id": "l", "x": 0, "y": 200, "href": "#canvas/plan" }
	] })
}

#[test]
fn links_are_chips_over_the_items() {
	let (_, s) = scene(linked());
	let list = paint(&s, AROUND, 1.0);
	// the two boxes and the link item (paper, line), then over them a chip for each link (paper,
	// line): a link to an item here is a chip too, since an arrow is an item of its own (B.8)
	assert_eq!(kinds(&list), vec!["shape", "shape", "shape", "stroke", "shape", "stroke", "shape", "stroke"]);
	// an area with no chip in it has none
	assert_eq!(kinds(&paint(&s, Rect { x: 0.0, y: 150.0, w: 200.0, h: 100.0 }, 1.0)), vec!["shape", "stroke"]);
}

#[test]
fn an_arrow_item_is_drawn_along_its_routed_line_with_its_head() {
	let (_, s) = scene(json!({ "children": [
		{ "type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 100, "height": 60, "fill": "#eee" },
		{ "type": "rectangle", "id": "b", "x": 300, "y": 0, "width": 100, "height": 60, "fill": "#eee" },
		{ "type": "path", "id": "x", "stroke": "#64748b", "strokeWidth": 1.5, "metadata": { "type": "arrow", "start": { "item": "a" }, "end": { "item": "b" } } }
	] }));
	let list = paint(&s, AROUND, 1.0);
	// the two boxes, then the arrow: one stroke for its line and its head, drawn where it was routed
	assert_eq!(kinds(&list), vec!["shape", "shape", "mesh"]);
	let Op::Mesh { vertices, transform, .. } = &list.ops[2] else { panic!() };
	let xs: Vec<f32> = vertices.iter().map(|v| v[0] + transform.0[4] + AROUND.x as f32).collect();
	let (least, most) = (xs.iter().cloned().fold(f32::MAX, f32::min), xs.iter().cloned().fold(f32::MIN, f32::max));
	assert!((least - 100.0).abs() < 2.0 && (most - 300.0).abs() < 2.0, "from a's right side to b's left: {least} to {most}");
}

#[test]
fn a_broken_link_is_dashed_and_red() {
	let (_, s) = scene(linked());
	let skip = HashSet::new();
	let whole = paint(&s, AROUND, 1.0);
	let broken: HashSet<String> = ["b".to_owned(), "#card/pricing".to_owned(), "#canvas/plan".to_owned()].into();
	let mut ctx = Context::new(&s, &skip, &no_images);
	ctx.broken = Some(&broken);
	let list = paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT);
	let red = Color::straight(crate::look::Look::of(false).red, 1.0);
	// the link item and the chips lose their line for a dashed red one
	assert_eq!(kinds(&list), vec!["shape", "shape", "shape", "mesh", "shape", "mesh", "shape", "mesh"]);
	for at in [3, 5, 7] {
		let Op::Mesh { paint: Paint::Solid(colour), .. } = &list.ops[at] else { panic!() };
		assert_eq!(*colour, red, "op {at}");
	}
	assert_eq!(kinds(&whole).len(), 8);
}

#[test]
fn what_is_joined_to_a_lifted_item_is_drawn_with_it_and_left_out_of_the_tiles() {
	let (_, s) = scene(linked());
	let lifted: HashSet<String> = ["b".to_owned()].into();
	// the tiles: everything but b; a's chips stay
	let ctx = Context::new(&s, &lifted, &no_images);
	assert_eq!(kinds(&paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT)), vec!["shape", "shape", "stroke", "shape", "stroke", "shape", "stroke"]);
	// the page: b alone
	let none = HashSet::new();
	let mut ctx = Context::new(&s, &none, &no_images);
	ctx.only = Some(&lifted);
	assert_eq!(kinds(&paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT)), vec!["shape"]);
}

#[test]
fn linked_words_are_in_the_accent_and_underlined_and_broken_ones_red_over_dashes() {
	let (_, s) = scene(
		json!({ "children": [{ "type": "text", "id": "t", "x": 0, "y": 0, "fill": "#000000", "content": "See [the plan](#card/plan) and [the old one](#card/gone)." }] }),
	);
	let skip = HashSet::new();
	let text = fonts();
	let atlas = std::cell::RefCell::new(engine_text::atlas::Atlas::new());
	let broken: HashSet<String> = ["#card/gone".to_owned()].into();
	let mut ctx = Context::new(&s, &skip, &no_images).with_text(&text, &atlas);
	ctx.broken = Some(&broken);
	let list = paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT);
	let look = crate::look::Look::of(false);
	let inks: Vec<Color> = list.ops.iter().filter_map(|op| if let Op::Glyphs { color, .. } = op { Some(*color) } else { None }).collect();
	assert_eq!(inks, vec![Color([0.0, 0.0, 0.0, 1.0]), Color::straight(look.accent, 1.0), Color::straight(look.red, 1.0)]);
	let lines: Vec<Color> = list.ops.iter().filter_map(|op| if let Op::Shape { paint: Paint::Solid(color), .. } = op { Some(*color) } else { None }).collect();
	assert_eq!(lines.iter().filter(|c| **c == Color::straight(look.accent, 1.0)).count(), 1, "one whole line under the link");
	assert!(lines.iter().filter(|c| **c == Color::straight(look.red, 1.0)).count() > 3, "dashes under the broken one");
}

#[test]
fn a_portal_is_its_canvass_ground_and_boxes_above_a_foot_for_its_title() {
	let (_, s) = scene(json!({ "children": [
		{ "type": "card", "id": "p", "url": "#canvas/launch-plan", "x": 0, "y": 0, "width": 300, "height": 200 },
		{ "type": "card", "id": "small", "url": "#canvas/roadmap", "x": 0, "y": 220, "width": 300, "height": 60 }
	] }));
	let skip = HashSet::new();
	let held = |_: &str| Some((9, 600, 400));
	let mut ctx = Context::new(&s, &skip, &no_images);
	ctx.host_picture = Some(&held);
	let list = paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT);
	// the tall one: paper, its canvas's ground, the line over its foot, its outline; the small one has no foot
	assert_eq!(kinds(&list), vec!["shape", "shape", "shape", "stroke", "shape", "shape", "stroke"]);
	assert!(!list.ops.iter().any(|op| matches!(op, Op::Shape { paint: Paint::Image { .. }, .. })), "a portal shows no picture, though one is held for it");
	let ground = Color::straight(crate::look::Look::of(false).desk, 1.0);
	let Op::Shape { shape, paint: Paint::Solid(colour), .. } = &list.ops[1] else { panic!() };
	assert_eq!((shape.h, shape.radii, *colour), (200.0 - crate::hosts::PORTAL_FOOT as f32, [12.0, 12.0, 0.0, 0.0], ground));
	let Op::Shape { shape: line, transform, .. } = &list.ops[2] else { panic!() };
	assert_eq!((line.w, line.h, transform.0[5]), (300.0, 1.0, 50.0 + 200.0 - crate::hosts::PORTAL_FOOT as f32));
	let Op::Shape { shape: whole, paint: Paint::Solid(colour), .. } = &list.ops[5] else { panic!() };
	assert_eq!((whole.h, whole.radii, *colour), (60.0, [12.0; 4], ground));
	// with its canvas's outline: the boxes over the ground, cut to it. The window is 16:10 and the
	// area above the foot is wider, 300 by 164: the window fills its height, a band left and right.
	let window = Rect { x: 100.0, y: -40.0, w: 1600.0, h: 1000.0 };
	let outline = crate::outline::Outline::from_json(
		&json!({ "window": { "x": 100, "y": -40, "width": 1600, "height": 1000 }, "boxes": [[0, 0, 32768, 32768, "note", 40]] }),
	);
	let outlines = std::collections::HashMap::from([("#canvas/launch-plan".to_owned(), outline.unwrap())]);
	ctx.outlines = Some(&outlines);
	let list = paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT);
	assert_eq!(kinds(&list), vec!["shape", "shape", "clip", "shape", "/clip", "shape", "stroke", "shape", "shape", "stroke"]);
	let place = crate::outline::place(&window, 300.0, 164.0).unwrap();
	assert!((place.x - 18.8).abs() < 1e-9 && place.y == 0.0 && (place.scale - 0.164).abs() < 1e-12, "{place:?}");
	let Op::Shape { shape: held, transform, paint: Paint::Solid(colour), .. } = &list.ops[3] else { panic!() };
	// a box at the window's corner is painted where the place says the window's corner is
	assert!((transform.0[4] - (50.0 + place.x as f32)).abs() < 1e-3 && transform.0[5] == 50.0, "{transform:?}");
	assert!((held.w - 800.0 * place.scale as f32).abs() < 0.01 && (held.h - 500.0 * place.scale as f32).abs() < 0.01, "{held:?}");
	assert_eq!(colour.0[..3], crate::outline::oklch_to_srgb(0.77, 0.12, 40.0));
	// with words: its title in the foot, and beside it what the page said of it
	let text = fonts();
	let atlas = std::cell::RefCell::new(engine_text::atlas::Atlas::new());
	let glyphs = |captions: &std::collections::HashMap<String, crate::hosts::Caption>| {
		let mut ctx = Context::new(&s, &skip, &no_images).with_text(&text, &atlas);
		ctx.captions = Some(captions);
		paint_area(&ctx, Rect { x: -50.0, y: -50.0, w: 600.0, h: 260.0 }, 1.0, Color::TRANSPARENT)
			.ops
			.iter()
			.filter(|op| matches!(op, Op::Glyphs { .. }))
			.count()
	};
	let mut captions = std::collections::HashMap::new();
	assert_eq!(glyphs(&captions), 1);
	captions.insert("#canvas/launch-plan".to_owned(), crate::hosts::Caption { title: Some("The plan".into()), detail: Some("Changed today".into()) });
	assert_eq!(glyphs(&captions), 2);
}

#[test]
fn an_icon_is_drawn_from_its_paths_in_its_items_colour_and_asked_for_until_it_has_them() {
	let (_, s) = scene(
		json!({ "children": [{ "type": "icon", "id": "i", "x": 0, "y": 0, "width": 48, "height": 48, "library": "lucide", "icon": "check", "fill": "#ff0000" }] }),
	);
	let skip = HashSet::new();
	let ctx = Context::new(&s, &skip, &no_images);
	assert!(paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT).ops.is_empty());
	assert_eq!(ctx.wanted.borrow().as_slice(), ["icon:lucide|check|400"]);
	let mut icons = std::collections::HashMap::new();
	icons.insert("lucide|check|400".to_owned(), crate::painter::IconShape::strokes(&["M20 6 9 17l-5-5".to_string()], 2.0));
	let mut ctx = Context::new(&s, &skip, &no_images);
	ctx.icons = Some(&icons);
	let list = paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT);
	assert!(ctx.wanted.borrow().is_empty());
	// one line, in the item's red, drawn twice the size of its 24 by 24 box
	let [Op::Mesh { paint: Paint::Solid(colour), transform, .. }] = list.ops.as_slice() else { panic!("{:?}", kinds(&list)) };
	assert_eq!((colour.0, transform.0[0], transform.0[4]), ([1.0, 0.0, 0.0, 1.0], 2.0, 50.0));
	// an icon given no paths draws nothing and is not asked for again
	icons.insert("lucide|check|400".to_owned(), crate::painter::IconShape::strokes(&[], 2.0));
	let mut ctx = Context::new(&s, &skip, &no_images);
	ctx.icons = Some(&icons);
	assert!(paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT).ops.is_empty() && ctx.wanted.borrow().is_empty());
}

#[test]
fn the_selections_size_is_a_small_tag_of_the_accent_under_it() {
	let (_, s) = scene(json!({ "children": [] }));
	let skip = HashSet::new();
	let text = fonts();
	let atlas = std::cell::RefCell::new(engine_text::atlas::Atlas::new());
	let ctx = Context::new(&s, &skip, &no_images).with_text(&text, &atlas);
	let o = crate::overlay::Overlay::parse(
		r#"{"labels":[{"x":235,"y":310,"text":"470 × 310","kind":"size"},{"x":0,"y":0,"text":"","kind":"size"},{"x":0,"y":0,"text":"else","kind":"other"}]}"#,
	)
	.unwrap();
	assert!(!o.is_empty());
	let mut ops = Vec::new();
	// a camera at (100, 100), zoom 2, on a screen of one device pixel a CSS pixel
	crate::overlay::paint_labels(&o, &ctx, 100.0, 100.0, 2.0, 1.0, &mut ops);
	let [Op::Shape { shape, transform, paint: Paint::Solid(tag), stroke: None }, Op::Glyphs { color, .. }] = ops.as_slice() else { panic!("{:?}", ops.len()) };
	// centred on the point's place on the screen (270), eight pixels under it (420 + 8), and square
	let (left, top) = (transform.0[4], transform.0[5]);
	assert!((left + shape.w / 2.0 - 270.0).abs() <= 1.0 && top == 428.0, "{left} {top} {shape:?}");
	assert!(shape.radii == [0.0; 4] && shape.w > 50.0 && shape.w < 90.0 && shape.h > 14.0 && shape.h < 22.0);
	assert_eq!((tag.0[3], color.0), (1.0, [1.0, 1.0, 1.0, 1.0]));
	// without fonts there are no words to draw, and so no tag
	let bare = Context::new(&s, &skip, &no_images);
	let mut none = Vec::new();
	crate::overlay::paint_labels(&o, &bare, 0.0, 0.0, 1.0, 1.0, &mut none);
	assert!(none.is_empty());
}

#[test]
fn what_must_show_above_a_card_is_left_to_the_overlays() {
	// a box linked to a card, and the card with a chip of its own
	let (_, s) = scene(json!({ "children": [
		{ "type": "rectangle", "id": "box", "x": 0, "y": 0, "width": 100, "height": 60, "fill": "#eee", "links": [{ "href": "card" }, { "href": "#canvas/plan" }] },
		{ "type": "card", "id": "card", "url": "#card/pricing", "x": 300, "y": 0, "width": 200, "height": 100, "links": [{ "href": "#card/other" }] }
	] }));
	let skip = HashSet::new();
	let layer = |links: crate::links::LinkLayer| {
		let mut ctx = Context::new(&s, &skip, &no_images);
		ctx.links = links;
		kinds(&paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT))
	};
	use crate::links::LinkLayer;
	// all of it: the box, the card (paper, line), the box's two chips and the card's (paper, line each)
	assert_eq!(layer(LinkLayer::All), vec!["shape", "shape", "stroke", "shape", "stroke", "shape", "stroke", "shape", "stroke"]);
	// under the cards: not the card's own chip
	assert_eq!(layer(LinkLayer::Under), vec!["shape", "shape", "stroke", "shape", "stroke", "shape", "stroke"]);
	// over them: that chip, and no item at all
	let mut ctx = Context::new(&s, &skip, &no_images);
	ctx.links = LinkLayer::Over;
	let mut over = Vec::new();
	crate::links::paint(&ctx, &AROUND, &engine_scene::geometry::Mat::IDENTITY, &mut over);
	assert_eq!(kinds(&DrawList { clear: Color::TRANSPARENT, ops: over }), vec!["shape", "stroke"]);
}

#[test]
fn an_arrow_s_label_is_drawn_on_the_middle_of_its_line_on_the_ground() {
	let (_, s) = scene(json!({ "children": [
		{ "type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 100, "height": 60, "fill": "#eee" },
		{ "type": "rectangle", "id": "b", "x": 300, "y": 0, "width": 100, "height": 60, "fill": "#eee" },
		{ "type": "path", "id": "x", "stroke": "#64748b", "metadata": { "type": "arrow", "start": { "item": "a" }, "end": { "item": "b" }, "label": "leads to" } }
	] }));
	let skip = HashSet::new();
	let text = fonts();
	let atlas = std::cell::RefCell::new(engine_text::atlas::Atlas::new());
	let ctx = Context::new(&s, &skip, &no_images).with_text(&text, &atlas);
	let list = paint_area(&ctx, AROUND, 1.0, Color::TRANSPARENT);
	// the two boxes, the line, then the patch of ground and the words on it
	let kinds = kinds(&list);
	let line = kinds.iter().position(|kind| *kind == "mesh").unwrap();
	assert_eq!(&kinds[line + 1..line + 3], ["shape", "glyphs"], "{kinds:?}");
	let Op::Shape { shape, transform, paint: Paint::Solid(ground), .. } = &list.ops[line + 1] else { panic!() };
	assert_eq!(*ground, Color::straight(crate::look::Look::of(false).desk, 1.0));
	let middle = transform.0[4] + shape.w / 2.0 + AROUND.x as f32;
	assert!((middle - 200.0).abs() < 1.0, "centred on the line's middle: {middle}");
}
