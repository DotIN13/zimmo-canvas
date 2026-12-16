//! The painter: what part of the canvas looks like, as a draw list.
//!
//! [`paint_area`] draws every item that meets an area of the canvas at a scale, into target pixels
//! whose origin is the area's corner: a tile, a lifted item drawn live, a picture. Items go in the
//! document's order. A frame that clips, or anything with an opacity under one and things inside
//! it, opens a scope (a clip or a layer) that closes after its last child; a frame's outline is
//! drawn when its scope closes, over its children, as pen.dev draws it. The arrows and chips of
//! the canvas's links go over the items (`links.rs`).
//!
//! A card or an app is drawn as its frame with its picture inside, and a portal as its frame with
//! its canvas's boxes inside (`hosts.rs`); the page places the live thing over the same box.

use engine_scene::hosts::is_framed;
use engine_scene::layout::{self, TextStyle};
use engine_scene::tree::{Item, MISSING};
use engine_scene::values::{Theme, Vars, parse_color};
use engine_scene::{Rect, Root, Scene, geometry::Mat};
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::collections::HashSet;

use crate::links::LinkLayer;
use crate::list::{Affine, Align, Clip, Color, DrawList, GlyphQuad, LayerBlur, Op, Paint, Shape};
use crate::look::Look;
use crate::mesh;
use crate::{hosts, links};
use engine_text::atlas::{Atlas, COLOR_TEXTURE, MASK_TEXTURE};
use engine_text::{Laid, Mark, Span, Text};

/// The corners of a prompt's or a context's slip.
pub const NOTE_RADIUS: f32 = 12.0;
/// The corners of a note: a square sticker's, all but sharp.
pub const STICKER_RADIUS: f32 = 3.0;

/// An icon's shapes: paths in the icon's own box, each filled, stroked or both.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IconShape {
	pub view_box: [f64; 4],
	pub parts: Vec<IconPart>,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IconPart {
	pub d: String,
	pub fill: bool,
	pub stroke: bool,
	pub stroke_width: f32,
	pub cap: String,
	pub join: String,
	pub even_odd: bool,
}

impl IconShape {
	/// An icon drawn as lines `width` wide with round ends and corners, in a 24 by 24 box: how
	/// lucide's icons are drawn. No paths is an icon that draws nothing.
	pub fn strokes(paths: &[String], width: f32) -> IconShape {
		let parts = paths
			.iter()
			.map(|d| IconPart { d: d.clone(), fill: false, stroke: true, stroke_width: width, cap: "round".into(), join: "round".into(), even_odd: false })
			.collect();
		IconShape { view_box: [0.0, 0.0, 24.0, 24.0], parts }
	}
}

/// An icon's key: what it is asked for by.
pub fn icon_key(library: &str, name: &str, weight: f64) -> String {
	format!("{library}|{name}|{}", weight.round())
}

/// A picture by its address: its texture and its size, once it has been loaded.
pub type Pictures<'a> = &'a dyn Fn(&str) -> Option<(u32, u32, u32)>;

/// What the painter is told besides the scene.
pub struct Context<'a> {
	pub scene: &'a Scene,
	pub dark: bool,
	/// Items drawn elsewhere for now (lifted while dragged): their ids, and everything under them.
	pub skip: &'a HashSet<String>,
	/// A picture's texture and size by its address, when it has been loaded.
	pub image: Pictures<'a>,
	/// Pictures asked for that have no texture yet, to load.
	pub wanted: RefCell<Vec<String>>,
	/// Each image fill painted or asked for, with how many target pixels its longer side takes: what
	/// size its picture is worth keeping at.
	pub drawn: RefCell<Vec<(String, f64)>>,
	/// Target pixels a canvas unit, set by `paint_area`.
	pub scale: Cell<f64>,
	/// Words: set by `text`, drawn from `atlas`. Without them words are not drawn.
	pub text: Option<&'a Text>,
	pub atlas: Option<&'a RefCell<Atlas>>,
	/// Draw only these top-level items (the lifted ones, on the page), whatever `skip` says.
	pub only: Option<&'a HashSet<String>>,
	/// Icons by key (`icon_key`), once they have arrived.
	pub icons: Option<&'a std::collections::HashMap<String, IconShape>>,
	/// Items whose words are not drawn: an editor is open over them.
	pub mute: Option<&'a HashSet<String>>,
	/// The hrefs known to go nowhere: their chips, arrows and linked words are drawn as broken.
	pub broken: Option<&'a HashSet<String>>,
	/// A host's picture by its url (`#card/<name>`, `#app/<name>`, `#canvas/<name>`): its texture and
	/// size. Drawn inside the host's frame; without one a host is its paper and its title.
	pub host_picture: Option<Pictures<'a>>,
	/// What the page has said of a host, by its url: a portal's title and when it changed.
	pub captions: Option<&'a std::collections::HashMap<String, crate::hosts::Caption>>,
	/// The outlines of the canvases portals point at, by the portal's url (`#canvas/<name>`): a
	/// portal with one is drawn as its boxes (`outline.rs`).
	pub outlines: Option<&'a std::collections::HashMap<String, crate::outline::Outline>>,
	/// How many target pixels a screen pixel takes, for marks a set number of screen pixels wide.
	pub pixel: f32,
	/// Which of the canvas's links this painter draws (`links.rs`).
	pub links: LinkLayer,
	/// The colours of the scheme the canvas is shown in.
	pub look: Look,
	/// The target pixels (left, top, right, bottom) words are drawn in, set by `paint_area` for each
	/// item: a glyph wholly outside them is not asked of the glyph texture. A tile at a large scale
	/// meets a few words of a long paragraph; asking for all of its glyphs could fill the texture
	/// with the tile's own, and the glyphs pushed out to make room would be drawn as others.
	pub glyph_area: Cell<Option<[f64; 4]>>,
}

impl<'a> Context<'a> {
	pub fn new(scene: &'a Scene, skip: &'a HashSet<String>, image: Pictures<'a>) -> Context<'a> {
		Context {
			scene,
			dark: scene.dark,
			skip,
			image,
			wanted: RefCell::new(Vec::new()),
			drawn: RefCell::new(Vec::new()),
			scale: Cell::new(1.0),
			text: None,
			atlas: None,
			only: None,
			icons: None,
			mute: None,
			broken: None,
			host_picture: None,
			captions: None,
			outlines: None,
			pixel: 1.0,
			links: LinkLayer::All,
			look: Look::of(scene.dark),
			glyph_area: Cell::new(None),
		}
	}

	pub fn with_text(mut self, text: &'a Text, atlas: &'a RefCell<Atlas>) -> Context<'a> {
		self.text = Some(text);
		self.atlas = Some(atlas);
		self
	}
}

struct Scope {
	root: u32,
	item: u32,
	layer: bool,
	clip: bool,
	closing: Vec<Op>,
}

/// Every item meeting `area` (canvas units), drawn at `scale` target pixels per canvas unit, with the
/// area's corner at the target's origin.
pub fn paint_area(ctx: &Context, area: Rect, scale: f64, clear: Color) -> DrawList {
	let target = Mat([scale, 0.0, 0.0, scale, -area.x * scale, -area.y * scale]);
	ctx.scale.set(scale);
	let mut list = DrawList::new(clear);
	let mut stack: Vec<Scope> = Vec::new();
	for (r, i) in ctx.scene.query(&area) {
		let root = &ctx.scene.roots[r as usize];
		let item = &root.tree.items[i as usize];
		let chain = ancestors(root, i);
		let id_of = |a: u32| root.tree.items[a as usize].id.as_str();
		// On the page, only lifted items (and what is in them) are drawn.
		if let Some(only) = ctx.only
			&& !chain.iter().chain([&i]).any(|&a| only.contains(id_of(a)))
		{
			continue;
		}
		let skipped = |a: u32| ctx.only.is_none() && ctx.skip.contains(id_of(a));
		if chain.iter().chain([&i]).any(|&a| skipped(a) || opacity(ctx, root, a) <= 0.0) {
			continue;
		}
		// Close what this item is not inside, then open what it is inside and is not open yet.
		while let Some(top) = stack.last() {
			if top.root == r && chain.contains(&top.item) {
				break;
			}
			close(stack.pop().expect("a scope is open"), &mut list);
		}
		for &a in &chain {
			if !stack.iter().any(|s| s.root == r && s.item == a) {
				open(ctx, root, r, a, &target, false, &mut stack, &mut list);
			}
		}
		// Words under a blur are all drawn: the blur's layer reaches past the area, and a blurred
		// glyph just outside it still shows inside.
		let blurred =
			chain.iter().chain([&i]).any(|&a| engine_scene::blur_radius(&ctx.scene.vars, &root.tree.items[a as usize], &root.placed[a as usize].theme) > 0.0);
		ctx.glyph_area.set(if blurred { None } else { Some([0.0, 0.0, area.w * scale, area.h * scale]) });
		if item.children.is_empty() {
			let mut ops = Vec::new();
			let mut closing = Vec::new();
			own_ops(ctx, root, i, &target, 1.0, &mut ops, &mut closing);
			ops.append(&mut closing);
			let alpha = opacity(ctx, root, i);
			let blur = layer_blur(ctx, root, i, &target);
			if (alpha < 1.0 && ops.len() > 1) || (blur.is_some() && !ops.is_empty()) {
				list.push(Op::PushLayer { opacity: alpha, blur });
				list.ops.extend(ops);
				list.push(Op::PopLayer);
			} else {
				list.ops.extend(ops.into_iter().map(|op| fade(op, alpha)));
			}
		} else {
			open(ctx, root, r, i, &target, true, &mut stack, &mut list);
		}
	}
	while let Some(scope) = stack.pop() {
		close(scope, &mut list);
	}
	ctx.glyph_area.set(Some([0.0, 0.0, area.w * scale, area.h * scale]));
	links::paint(ctx, &area, &target, &mut list.ops);
	ctx.glyph_area.set(None);
	list
}

/// Whether an item, or anything it is inside, is one of `ids`: `at` is its root and its place in it.
pub(crate) fn within(scene: &Scene, at: (u32, u32), ids: &HashSet<String>) -> bool {
	let Some(root) = scene.roots.get(at.0 as usize) else { return false };
	let mut next = Some(at.1);
	while let Some(index) = next {
		let Some(item) = root.tree.items.get(index as usize) else { return false };
		if ids.contains(&item.id) {
			return true;
		}
		next = item.parent;
	}
	false
}

fn ancestors(root: &Root, i: u32) -> Vec<u32> {
	let mut chain = Vec::new();
	let mut at = root.tree.items[i as usize].parent;
	while let Some(p) = at {
		chain.push(p);
		at = root.tree.items[p as usize].parent;
	}
	chain.reverse();
	chain
}

/// An item's blur (its `blur` effects', added up) as a layer's: its Gaussian in target pixels and
/// what the item and everything in it paint on, there. `None` for an item with no blur.
fn layer_blur(ctx: &Context, root: &Root, i: u32, target: &Mat) -> Option<LayerBlur> {
	let item = &root.tree.items[i as usize];
	let radius = engine_scene::blur_radius(&ctx.scene.vars, item, &root.placed[i as usize].theme);
	if radius <= 0.0 {
		return None;
	}
	// pen's radius, as a CSS blur radius, is two of the Gaussian's sigmas, as a shadow's blur is.
	let sigma = (radius / 2.0) as f32 * to_affine(&target.then(&root.world[i as usize])).scale_factor();
	let mut ink = root.ink[i as usize];
	let mut stack = item.children.clone();
	while let Some(c) = stack.pop() {
		ink = ink.union(&root.ink[c as usize]);
		stack.extend(root.tree.items[c as usize].children.iter().copied());
	}
	let r = target.then(&Mat::translate(ink.x, ink.y)).bounds(ink.w, ink.h);
	Some(LayerBlur { sigma, area: [r.x as f32, r.y as f32, r.w as f32, r.h as f32] })
}

fn opacity(ctx: &Context, root: &Root, i: u32) -> f32 {
	let item = &root.tree.items[i as usize];
	ctx.scene.vars.num(item.get("opacity"), &root.placed[i as usize].theme, 1.0).clamp(0.0, 1.0) as f32
}

#[allow(clippy::too_many_arguments)]
fn open(ctx: &Context, root: &Root, r: u32, i: u32, target: &Mat, draw: bool, stack: &mut Vec<Scope>, list: &mut DrawList) {
	let item = &root.tree.items[i as usize];
	let theme = &root.placed[i as usize].theme;
	let alpha = opacity(ctx, root, i);
	let blur = layer_blur(ctx, root, i, target);
	let layer = alpha < 1.0 || blur.is_some();
	if layer {
		list.push(Op::PushLayer { opacity: alpha, blur });
	}
	let mut closing = Vec::new();
	if draw {
		let mut ops = Vec::new();
		own_ops(ctx, root, i, target, 1.0, &mut ops, &mut closing);
		list.ops.extend(ops);
	}
	let clip = item.kind() == "frame" && ctx.scene.vars.bool(item.get("clip"), theme, false);
	if clip {
		let rect = root.placed[i as usize].rect;
		list.push(Op::PushClip(Clip {
			shape: rrect(&ctx.scene.vars, item, theme, rect.w, rect.h),
			transform: to_affine(&target.then(&root.world[i as usize])),
		}));
	}
	stack.push(Scope { root: r, item: i, layer, clip, closing });
}

fn close(scope: Scope, list: &mut DrawList) {
	if scope.clip {
		list.push(Op::PopClip);
	}
	list.ops.extend(scope.closing);
	if scope.layer {
		list.push(Op::PopLayer);
	}
}

pub(crate) fn to_affine(m: &Mat) -> Affine {
	Affine(m.0.map(|v| v as f32))
}

/// An op with an opacity multiplied into its colours.
fn fade(op: Op, alpha: f32) -> Op {
	if alpha >= 1.0 {
		return op;
	}
	let paint = |p: Paint| match p {
		Paint::Solid(c) => Paint::Solid(Color(c.0.map(|v| v * alpha))),
		Paint::Linear { from, to, stops } => Paint::Linear { from, to, stops: stops.into_iter().map(|(at, c)| (at, Color(c.0.map(|v| v * alpha)))).collect() },
		Paint::Radial { center, radius, stops } => {
			Paint::Radial { center, radius, stops: stops.into_iter().map(|(at, c)| (at, Color(c.0.map(|v| v * alpha)))).collect() }
		}
		Paint::Conic { center, radius, start, stops } => {
			Paint::Conic { center, radius, start, stops: stops.into_iter().map(|(at, c)| (at, Color(c.0.map(|v| v * alpha)))).collect() }
		}
		Paint::Image { texture, opacity, uv } => Paint::Image { texture, opacity: opacity * alpha, uv },
	};
	match op {
		Op::Shape { shape, transform, paint: p, stroke } => Op::Shape { shape, transform, paint: paint(p), stroke },
		Op::Mesh { vertices, indices, transform, paint: p } => Op::Mesh { vertices, indices, transform, paint: paint(p) },
		Op::Shadow { shape, transform, color, blur, spread } => Op::Shadow { shape, transform, color: Color(color.0.map(|v| v * alpha)), blur, spread },
		Op::InnerShadow { shape, transform, offset, color, blur, spread } => {
			Op::InnerShadow { shape, transform, offset, color: Color(color.0.map(|v| v * alpha)), blur, spread }
		}
		Op::Glyphs { texture, quads, color, transform, colored } => Op::Glyphs { texture, quads, color: Color(color.0.map(|v| v * alpha)), transform, colored },
		Op::Picture { texture, x, y, w, h, uv, opacity } => Op::Picture { texture, x, y, w, h, uv, opacity: opacity * alpha },
		other => other,
	}
}

pub(crate) fn rrect(vars: &Vars, item: &Item, theme: &Theme, w: f64, h: f64) -> Shape {
	let r = vars.radii(&item.props, theme);
	// No corner rounder than half the shorter side.
	let limit = (w.min(h) / 2.0).max(0.0);
	Shape { w: w as f32, h: h as f32, radii: r.map(|v| v.clamp(0.0, limit) as f32), ellipse: false }
}

fn color(vars: &Vars, value: Option<&Value>, theme: &Theme) -> Option<[f32; 4]> {
	vars.color(value, theme)
}

pub(crate) fn fills_of(value: Option<&Value>) -> Vec<&Value> {
	match value {
		None | Some(Value::Null) => Vec::new(),
		Some(Value::Array(list)) => list.iter().collect(),
		Some(one) => vec![one],
	}
}

/// The addresses of the pictures an item's fills and outline name.
pub fn image_urls(item: &Item) -> impl Iterator<Item = &str> {
	["fill", "stroke"].into_iter().flat_map(|key| fills_of(item.get(key))).filter_map(|fill| {
		let named = fill.get("type").and_then(Value::as_str) == Some("image");
		named.then(|| fill.get("url").and_then(Value::as_str)).flatten()
	})
}

/// A fill as a paint over a `w` × `h` box, or `None` when it draws nothing (yet).
pub(crate) fn paint_of(ctx: &Context, fill: &Value, theme: &Theme, w: f64, h: f64) -> Option<Paint> {
	let vars = &ctx.scene.vars;
	if let Some(s) = fill.as_str() {
		return color(vars, Some(fill), theme)
			.map(|c| Paint::Solid(Color::straight(c, 1.0)))
			.or_else(|| parse_color(s).map(|c| Paint::Solid(Color::straight(c, 1.0))));
	}
	let object = fill.as_object()?;
	if !vars.bool(object.get("enabled"), theme, true) {
		return None;
	}
	let kind = object.get("type").and_then(Value::as_str).unwrap_or("");
	let alpha = vars.num(object.get("opacity"), theme, 1.0) as f32;
	match kind {
		"color" | "solid" => color(vars, object.get("color"), theme).map(|c| Paint::Solid(Color::straight(c, 1.0))),
		"gradient" => {
			let mut stops: Vec<(f32, Color)> = object
				.get("colors")
				.and_then(Value::as_array)
				.map(|list| {
					list.iter()
						.filter_map(|s| Some((vars.num(s.get("position"), theme, 0.0) as f32, Color::straight(color(vars, s.get("color"), theme)?, alpha))))
						.collect()
				})
				.unwrap_or_default();
			stops.sort_by(|a, b| a.0.total_cmp(&b.0));
			if stops.is_empty() {
				return None;
			}
			if stops.len() == 1 {
				stops.push(stops[0]);
			}
			let center = object.get("center");
			let size = object.get("size");
			let cx = w * vars.num(center.and_then(|c| c.get("x")), theme, 0.5);
			let cy = h * vars.num(center.and_then(|c| c.get("y")), theme, 0.5);
			let sw = w * vars.num(size.and_then(|s| s.get("width")), theme, 1.0);
			let sh = h * vars.num(size.and_then(|s| s.get("height")), theme, 1.0);
			let radius = ((sw / 2.0).max(1.0) as f32, (sh / 2.0).max(1.0) as f32);
			match object.get("gradientType").and_then(Value::as_str).unwrap_or("linear") {
				"radial" => Some(Paint::Radial { center: (cx as f32, cy as f32), radius, stops }),
				// Clockwise round the centre from straight up, started turned counter-clockwise by the rotation.
				"angular" => Some(Paint::Conic {
					center: (cx as f32, cy as f32),
					radius,
					start: vars.num(object.get("rotation"), theme, 0.0).to_radians() as f32,
					stops,
				}),
				_ => {
					// 0° points up and angles run counter-clockwise; the length is the size's height.
					let rad = vars.num(object.get("rotation"), theme, 0.0).to_radians();
					let (dx, dy) = (-rad.sin(), -rad.cos());
					let half = sh / 2.0;
					Some(Paint::Linear {
						from: ((cx - dx * half) as f32, (cy - dy * half) as f32),
						to: ((cx + dx * half) as f32, (cy + dy * half) as f32),
						stops,
					})
				}
			}
		}
		"image" => {
			let url = object.get("url").and_then(Value::as_str)?;
			let Some((texture, iw, ih)) = (ctx.image)(url) else {
				ctx.wanted.borrow_mut().push(url.to_owned());
				ctx.drawn.borrow_mut().push((url.to_owned(), w.max(h) * ctx.scale.get()));
				return None;
			};
			let (iw, ih) = (iw.max(1) as f64, ih.max(1) as f64);
			let (sx, sy) = (w / iw, h / ih);
			let (sx, sy) = match object.get("mode").and_then(Value::as_str) {
				Some("stretch") => (sx, sy),
				Some("fit") => (sx.min(sy), sx.min(sy)),
				_ => (sx.max(sy), sx.max(sy)),
			};
			ctx.drawn.borrow_mut().push((url.to_owned(), (iw * sx).max(ih * sy) * ctx.scale.get()));
			// The part of the picture across the box, centred.
			let (pw, ph) = (w / sx / iw, h / sy / ih);
			let (u0, v0) = ((1.0 - pw) / 2.0, (1.0 - ph) / 2.0);
			Some(Paint::Image { texture, opacity: alpha, uv: [u0 as f32, v0 as f32, (u0 + pw) as f32, (v0 + ph) as f32] })
		}
		_ => None,
	}
}

/// Outer shadows, or with `inner` inner ones: `(dx, dy, blur, spread, color)` each.
pub(crate) fn shadows(vars: &Vars, item: &Item, theme: &Theme, inner: bool) -> Vec<(f32, f32, f32, f32, Color)> {
	let mut out = Vec::new();
	for effect in fills_of(item.get("effect")) {
		if effect.get("type").and_then(Value::as_str) != Some("shadow") || (effect.get("shadowType").and_then(Value::as_str) == Some("inner")) != inner {
			continue;
		}
		if !vars.bool(effect.get("enabled"), theme, true) {
			continue;
		}
		let Some(c) = color(vars, effect.get("color"), theme).or_else(|| parse_color("#00000040")) else { continue };
		let off = effect.get("offset");
		out.push((
			vars.num(off.and_then(|o| o.get("x")), theme, 0.0) as f32,
			vars.num(off.and_then(|o| o.get("y")), theme, 0.0) as f32,
			vars.num(effect.get("blur"), theme, 0.0) as f32,
			vars.num(effect.get("spread"), theme, 0.0) as f32,
			Color::straight(c, 1.0),
		));
	}
	out
}

/// A box's or an ellipse's inner shadows, over its fills and under its outline and children, as CSS
/// draws an inset box-shadow. Paths, polygons, arcs and rings have none drawn yet.
fn inner_shadows(vars: &Vars, item: &Item, theme: &Theme, shape: Shape, transform: Affine, ops: &mut Vec<Op>) {
	for (dx, dy, blur, spread, color) in shadows(vars, item, theme, true) {
		ops.push(Op::InnerShadow { shape, transform, offset: (dx, dy), color, blur, spread });
	}
}

pub(crate) struct Stroke<'v> {
	pub fills: Vec<&'v Value>,
	pub widths: [f32; 4],
	pub align: Align,
	pub cap: lyon_tessellation::LineCap,
	pub join: lyon_tessellation::LineJoin,
}

/// The stroke an item draws, from either spelling pen.dev has used.
pub(crate) fn stroke_of<'v>(vars: &Vars, item: &'v Item, theme: &Theme) -> Option<Stroke<'v>> {
	use lyon_tessellation::{LineCap, LineJoin};
	let raw = item.get("stroke");
	let legacy = raw
		.and_then(Value::as_object)
		.filter(|o| !o.contains_key("type") && (o.contains_key("thickness") || o.contains_key("align") || o.contains_key("fill")));
	let fills = match legacy {
		Some(l) => fills_of(l.get("fill")),
		None => fills_of(raw),
	};
	if fills.is_empty() {
		return None;
	}
	let width = if legacy.is_some() { legacy.and_then(|l| l.get("thickness")) } else { item.get("strokeWidth") };
	let widths = match width {
		Some(Value::Object(sides)) => ["top", "right", "bottom", "left"].map(|k| vars.num(sides.get(k), theme, 0.0) as f32),
		other => [vars.num(other, theme, 1.0) as f32; 4],
	};
	if widths.iter().all(|w| *w <= 0.0) {
		return None;
	}
	let legacy_align = legacy.and_then(|l| l.get("align")).and_then(Value::as_str).map(|a| match a {
		"inside" => "inner",
		"outside" => "outer",
		_ => "center",
	});
	let align = match item.get("strokeAlignment").and_then(Value::as_str).or(legacy_align).unwrap_or("center") {
		"inner" => Align::Inside,
		"outer" => Align::Outside,
		_ => Align::Center,
	};
	let text = |key: &str, old: &str| item.get(key).and_then(Value::as_str).or_else(|| legacy.and_then(|l| l.get(old)).and_then(Value::as_str));
	let cap = match text("strokeLinecap", "cap") {
		Some("round") => LineCap::Round,
		Some("square") => LineCap::Square,
		_ => LineCap::Butt,
	};
	let join = match text("strokeLinejoin", "join") {
		Some("round") => LineJoin::Round,
		Some("bevel") => LineJoin::Bevel,
		_ => LineJoin::Miter,
	};
	Some(Stroke { fills, widths, align, cap, join })
}

pub(crate) fn dash_of(item: &Item, width: f32) -> Option<Vec<f64>> {
	let w = width.max(1.0) as f64;
	match item.get("strokeDash").and_then(Value::as_str) {
		Some("dashed") => Some(vec![w * 4.0, w * 3.0]),
		Some("dotted") => Some(vec![0.01, w * 2.5]),
		_ => None,
	}
}

/// The ops an item draws of its own (its children are drawn after): `ops` now, `closing` after its
/// children, when it has any.
fn own_ops(ctx: &Context, root: &Root, i: u32, target: &Mat, _alpha: f32, ops: &mut Vec<Op>, closing: &mut Vec<Op>) {
	let vars = &ctx.scene.vars;
	let item = &root.tree.items[i as usize];
	let placed = &root.placed[i as usize];
	let theme = &placed.theme;
	let (w, h) = (placed.rect.w, placed.rect.h);
	let m = target.then(&root.world[i as usize]);
	let transform = to_affine(&m);
	// How many target pixels a unit of the item's own space is: what curves are flattened to.
	let pixels = transform.scale_factor().max(1e-3);
	match item.kind() {
		// an image is a box whose fill is its picture (an image Fill), drawn as a rectangle is
		"frame" | "rectangle" | "image" => {
			let shape = rrect(vars, item, theme, w, h);
			for (dx, dy, blur, spread, c) in shadows(vars, item, theme, false) {
				ops.push(Op::Shadow { shape, transform: transform.then(&Affine::translate(dx, dy)), color: c, blur, spread });
			}
			for fill in fills_of(item.get("fill")) {
				if let Some(paint) = paint_of(ctx, fill, theme, w, h) {
					ops.push(Op::Shape { shape, transform, paint, stroke: None });
				}
			}
			inner_shadows(vars, item, theme, shape, transform, ops);
			let after = if item.children.is_empty() { &mut *ops } else { &mut *closing };
			shape_stroke(ctx, item, theme, shape, transform, after);
		}
		"ellipse" => {
			let inner = vars.num(item.get("innerRadius"), theme, 0.0).clamp(0.0, 1.0);
			let sweep = vars.num(item.get("sweepAngle"), theme, 360.0).clamp(-360.0, 360.0);
			if inner > 0.0 || sweep.abs() < 360.0 {
				// An arc or a ring: a path.
				let start = vars.num(item.get("startAngle"), theme, 0.0);
				let path = mesh::arc_path(w, h, inner, start, sweep);
				path_ops(ctx, item, theme, &path, w, h, transform, pixels, true, ops);
				return;
			}
			let shape = Shape { w: w as f32, h: h as f32, radii: [0.0; 4], ellipse: true };
			for (dx, dy, blur, spread, c) in shadows(vars, item, theme, false) {
				ops.push(Op::Shadow { shape, transform: transform.then(&Affine::translate(dx, dy)), color: c, blur, spread });
			}
			for fill in fills_of(item.get("fill")) {
				if let Some(paint) = paint_of(ctx, fill, theme, w, h) {
					ops.push(Op::Shape { shape, transform, paint, stroke: None });
				}
			}
			inner_shadows(vars, item, theme, shape, transform, ops);
			shape_stroke(ctx, item, theme, shape, transform, ops);
		}
		"polygon" => {
			let sides = vars.num(item.get("polygonCount"), theme, 3.0).round().max(3.0) as usize;
			let radius = vars.radii(&item.props, theme)[0];
			let path = mesh::polygon_path(w, h, sides, radius);
			path_ops(ctx, item, theme, &path, w, h, transform, pixels, true, ops);
		}
		"path" => {
			let Some(path) = mesh::geometry_path(item, w, h) else { return };
			path_ops(ctx, item, theme, &path, w, h, transform, pixels, false, ops);
			arrow_label(ctx, item, transform, &m, ops);
		}
		"note" | "prompt" | "context" => {
			// pen's slips of paper: a note in the scheme's note colour, a prompt and a context in their own.
			let (paper, ink) = match item.kind() {
				"prompt" => (parse_color("#ddd6fe").unwrap_or([1.0; 4]), parse_color("#1f2328").unwrap_or([0.0, 0.0, 0.0, 1.0])),
				"context" => (parse_color("#bfdbfe").unwrap_or([1.0; 4]), parse_color("#1f2328").unwrap_or([0.0, 0.0, 0.0, 1.0])),
				_ => (ctx.look.note, ctx.look.note_ink),
			};
			if item.kind() == "note" {
				sticker(ctx.dark, w as f32, h as f32, transform, paper, ops);
			} else {
				let shape = Shape { w: w as f32, h: h as f32, radii: [NOTE_RADIUS; 4], ellipse: false };
				paper_slip(ctx.dark, shape, transform, paper, ops);
				hairline(&ctx.look, shape, transform, ops);
			}
			words(ctx, item, theme, w, h, ink, &m, ops);
			// A prompt names the model it is for: small, in the top padding's right corner.
			if item.kind() == "prompt"
				&& let Some(model) = item.get("model").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
			{
				let style = TextStyle { family: "Inter".into(), size: 11.0, weight: 500.0, italic: false, letter_spacing: 0.0, line_height: None };
				label(
					ctx,
					model,
					&style,
					(layout::NOTE_PAD, 2.0),
					(w - layout::NOTE_PAD * 2.0).max(20.0),
					engine_text::Align::Right,
					[0.25, 0.2, 0.45, 0.75],
					&m,
					ops,
				);
			}
		}
		"text" => {
			let ink = text_ink(ctx, item, theme);
			words(ctx, item, theme, w, h, ink, &m, ops);
		}
		// A card, an app, a portal, or any other page in a box: its frame, with its picture inside.
		_ if is_framed(item) => hosts::paint(ctx, item, theme, w, h, transform, &m, ops),
		"link" => links::paint_link_item(ctx, item, w, h, transform, &m, ops),
		"icon" | "icon_font" => icon(ctx, item, theme, w, h, transform, pixels, ops),
		kind => {
			// Anything this build cannot draw, and broken refs, as a dashed outline that says so.
			let missing = kind == MISSING;
			let c = if missing { [0.86, 0.2, 0.2, 0.9] } else { [0.5, 0.5, 0.55, 0.8] };
			let rect = mesh::rounded_rect_path(w, h, 6.0);
			if let Some(mesh) = mesh::stroke(&rect, 1.5, lyon_tessellation::LineCap::Butt, lyon_tessellation::LineJoin::Miter, Some(&[6.0, 4.0]), pixels) {
				ops.push(Op::Mesh { vertices: mesh.0, indices: mesh.1, transform, paint: Paint::Solid(Color::straight(c, 1.0)) });
			}
			let said = if missing { format!("Missing: {}", item.get("why").and_then(Value::as_str).unwrap_or(&item.id)) } else { kind.to_owned() };
			let style = TextStyle { family: "Inter".into(), size: 13.0, weight: 400.0, italic: false, letter_spacing: 0.0, line_height: None };
			label(ctx, &said, &style, (8.0, 8.0), (w - 16.0).max(20.0), engine_text::Align::Left, ctx.look.muted, &m, ops);
		}
	}
}

/// A shape's outline: uniform as one op, per side as bars cut to the shape.
pub(crate) fn shape_stroke(ctx: &Context, item: &Item, theme: &Theme, shape: Shape, transform: Affine, ops: &mut Vec<Op>) {
	let vars = &ctx.scene.vars;
	let Some(stroke) = stroke_of(vars, item, theme) else { return };
	let Some(paint) = stroke.fills.iter().find_map(|f| paint_of(ctx, f, theme, shape.w as f64, shape.h as f64)) else { return };
	let [top, right, bottom, left] = stroke.widths;
	if top == right && right == bottom && bottom == left {
		if let Some(dash) = dash_of(item, top) {
			let path = if shape.ellipse {
				mesh::ellipse_path(shape.w as f64, shape.h as f64)
			} else {
				mesh::rounded_rect_path(shape.w as f64, shape.h as f64, shape.radii[0] as f64)
			};
			if let Some(m) = mesh::stroke(&path, top, stroke.cap, stroke.join, Some(&dash), transform.scale_factor()) {
				ops.push(Op::Mesh { vertices: m.0, indices: m.1, transform, paint });
			}
			return;
		}
		ops.push(Op::Shape { shape, transform, paint, stroke: Some((top, stroke.align)) });
		return;
	}
	ops.push(Op::PushClip(Clip { shape, transform }));
	let (w, h) = (shape.w, shape.h);
	let bar = |x: f32, y: f32, bw: f32, bh: f32| Op::Shape {
		shape: Shape { w: bw, h: bh, radii: [0.0; 4], ellipse: false },
		transform: transform.then(&Affine::translate(x, y)),
		paint: paint.clone(),
		stroke: None,
	};
	if top > 0.0 {
		ops.push(bar(0.0, 0.0, w, top));
	}
	if bottom > 0.0 {
		ops.push(bar(0.0, h - bottom, w, bottom));
	}
	if left > 0.0 {
		ops.push(bar(0.0, 0.0, left, h));
	}
	if right > 0.0 {
		ops.push(bar(w - right, 0.0, right, h));
	}
	ops.push(Op::PopClip);
}

#[allow(clippy::too_many_arguments)]
fn path_ops(
	ctx: &Context,
	item: &Item,
	theme: &Theme,
	path: &kurbo::BezPath,
	w: f64,
	h: f64,
	transform: Affine,
	pixels: f32,
	closed_shape: bool,
	ops: &mut Vec<Op>,
) {
	let vars = &ctx.scene.vars;
	let even_odd =
		item.get("fillRule").and_then(Value::as_str) == Some("evenodd") || (item.kind() == "ellipse" && vars.num(item.get("innerRadius"), theme, 0.0) > 0.0);
	let fills: Vec<Paint> = fills_of(item.get("fill")).into_iter().filter_map(|f| paint_of(ctx, f, theme, w, h)).collect();
	if !fills.is_empty()
		&& let Some((vertices, indices)) = mesh::fill(path, even_odd, pixels)
	{
		for paint in fills {
			ops.push(Op::Mesh { vertices: vertices.clone(), indices: indices.clone(), transform, paint });
		}
	}
	let Some(stroke) = stroke_of(vars, item, theme) else { return };
	let Some(paint) = stroke.fills.iter().find_map(|f| paint_of(ctx, f, theme, w, h)) else { return };
	let width = stroke.widths[0];
	// Paths stroke on their line, whatever alignment they ask for.
	let _ = closed_shape;
	let dash = dash_of(item, width);
	if let Some((vertices, indices)) = mesh::stroke(path, width, stroke.cap, stroke.join, dash.as_deref(), pixels) {
		ops.push(Op::Mesh { vertices, indices, transform, paint });
	}
}

/// A slip of paper (a note): a soft two-layer shadow for the scheme, then the paper.
fn paper_slip(dark: bool, shape: Shape, transform: Affine, paper: [f32; 4], ops: &mut Vec<Op>) {
	let layers: [(f32, f32, f32); 2] = if dark { [(1.0, 2.0, 0.4), (6.0, 18.0, 0.3)] } else { [(1.0, 2.0, 0.06), (4.0, 12.0, 0.05)] };
	for (y, blur, a) in layers {
		ops.push(Op::Shadow {
			shape,
			transform: transform.then(&Affine::translate(0.0, y)),
			color: Color::straight([0.0, 0.0, 0.0, a], 1.0),
			blur,
			spread: 0.0,
		});
	}
	ops.push(Op::Shape { shape, transform, paint: Paint::Solid(Color::straight(paper, 1.0)), stroke: None });
}

/// A note as a square sticker stuck on the canvas: no outline, a close shadow where it touches and a
/// softer one below where its lower edge lifts, and one colour all over.
fn sticker(dark: bool, w: f32, h: f32, transform: Affine, paper: [f32; 4], ops: &mut Vec<Op>) {
	let shape = Shape { w, h, radii: [STICKER_RADIUS; 4], ellipse: false };
	let layers: [(f32, f32, f32); 2] = if dark { [(1.0, 2.0, 0.45), (8.0, 18.0, 0.35)] } else { [(1.0, 2.0, 0.10), (8.0, 16.0, 0.10)] };
	for (y, blur, a) in layers {
		ops.push(Op::Shadow {
			shape,
			transform: transform.then(&Affine::translate(0.0, y)),
			color: Color::straight([0.0, 0.0, 0.0, a], 1.0),
			blur,
			spread: -2.0,
		});
	}
	ops.push(Op::Shape { shape, transform, paint: Paint::Solid(Color::straight(paper, 1.0)), stroke: None });
}

/// The canvas's one-pixel line round a shape, outside its box.
pub(crate) fn hairline(look: &Look, shape: Shape, transform: Affine, ops: &mut Vec<Op>) {
	ops.push(Op::Shape { shape, transform, paint: Paint::Solid(Color::straight(look.edge, 1.0)), stroke: Some((1.0, Align::Outside)) });
}

/// A text item's colour: its fill, or the scheme's ink.
fn text_ink(ctx: &Context, item: &Item, theme: &Theme) -> [f32; 4] {
	let vars = &ctx.scene.vars;
	let own = fills_of(item.get("fill")).into_iter().find_map(|f| {
		if f.is_string() {
			color(vars, Some(f), theme)
		} else if f.get("type").and_then(Value::as_str) == Some("color") {
			color(vars, f.get("color"), theme)
		} else {
			None
		}
	});
	own.unwrap_or(ctx.look.ink)
}

/// An item's own words, set as `layout::setting` says, in `ink`; its linked words in the accent
/// and underlined, or in red over a dashed line when their href is broken.
#[allow(clippy::too_many_arguments)]
fn words(ctx: &Context, item: &Item, theme: &Theme, w: f64, h: f64, ink: [f32; 4], m: &Mat, ops: &mut Vec<Op>) {
	let Some(text) = ctx.text else { return };
	if ctx.mute.is_some_and(|m| m.contains(&item.id)) {
		return;
	}
	let Some(setting) = layout::setting(item, &ctx.scene.vars, theme, w) else { return };
	// brush 0 is the item's ink, 1 a link, 2 a broken link
	let broken = |href: &str| ctx.broken.is_some_and(|set| set.contains(href));
	let marks: Vec<Mark> =
		setting.links.iter().map(|link| Mark { range: link.start..link.end, brush: if broken(&link.href) { 2 } else { 1 }, underline: true }).collect();
	let mut laid = text.lay_marked(&setting.text, &setting.style, Some(setting.max_width as f32), setting.align, &marks, setting.underline, setting.strike);
	links::dash_rules(&mut laid, 2);
	let origin = setting.origin(h, laid.height as f64);
	let brushes = [Color::straight(ink, 1.0), Color::straight(ctx.look.accent, 1.0), Color::straight(ctx.look.red, 1.0)];
	draw_laid(ctx, &laid, origin, &brushes, m, ops);
}

/// A line of the engine's own words (a label), not an item's.
#[allow(clippy::too_many_arguments)]
pub(crate) fn label(
	ctx: &Context,
	words: &str,
	style: &TextStyle,
	at: (f64, f64),
	width: f64,
	align: engine_text::Align,
	ink: [f32; 4],
	m: &Mat,
	ops: &mut Vec<Op>,
) {
	let Some(text) = ctx.text else { return };
	let laid = text.lay(&[Span::plain(words, style)], Some(width as f32), align);
	draw_laid(ctx, &laid, at, &[Color::straight(ink, 1.0)], m, ops);
}

/// Glyphs bigger than this are drawn at this size and stretched: a glyph texture holds only so much.
const MAX_GLYPH_PX: f64 = 192.0;

/// A set paragraph's glyphs and rules, its top-left at `origin` in the item's own space. `brushes`
/// are the colours its spans name.
pub fn draw_laid(ctx: &Context, laid: &Laid, origin: (f64, f64), brushes: &[Color], m: &Mat, ops: &mut Vec<Op>) {
	let Some(atlas) = ctx.atlas else { return };
	let mut atlas = atlas.borrow_mut();
	let [a, b, c, d, e, f] = m.0;
	let upright = b == 0.0 && c == 0.0 && a > 0.0 && (a - d).abs() < 1e-9;
	let scale = if upright { a } else { (a * a + b * b).sqrt() };
	let biggest = laid.runs.iter().map(|r| r.size as f64).fold(0.0, f64::max);
	// The scale glyphs are cut at; when it is not the target's own, a transform takes them there.
	let raster = if biggest * scale > MAX_GLYPH_PX { MAX_GLYPH_PX / biggest.max(1.0) } else { scale };
	let direct = upright && raster == scale;
	let (ox, oy, transform) = if direct {
		(e + a * origin.0, f + d * origin.1, Affine::IDENTITY)
	} else {
		let back = Mat([1.0 / raster, 0.0, 0.0, 1.0 / raster, 0.0, 0.0]);
		(origin.0 * raster, origin.1 * raster, Affine(m.then(&back).0.map(|v| v as f32)))
	};
	let mut groups: Vec<((u32, u32), Vec<GlyphQuad>)> = Vec::new();
	let area = ctx.glyph_area.get();
	/*
	 * Whether a glyph whose pen is at (x, y), `px` big, can reach the area: its box is not known
	 * before it is drawn, so a generous one, an em left and above the pen and two right and below it
	 * (slanted, emboldened and overhanging glyphs included), is taken through to target pixels.
	 */
	let reaches = |x: f64, y: f64, px: f64| -> bool {
		let Some([l, t, r, b]) = area else { return true };
		let (x0, y0, x1, y1) = (x - px, y - px * 1.5, x + px * 2.0, y + px);
		let (mut minx, mut miny, mut maxx, mut maxy) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
		for (cx, cy) in [(x0, y0), (x1, y0), (x0, y1), (x1, y1)] {
			let (tx, ty) = transform.apply(cx as f32, cy as f32);
			(minx, miny, maxx, maxy) = (minx.min(tx as f64), miny.min(ty as f64), maxx.max(tx as f64), maxy.max(ty as f64));
		}
		maxx > l && minx < r && maxy > t && miny < b
	};
	for run in &laid.runs {
		let px = (run.size as f64 * raster) as f32;
		for &(g, gx, gy) in &run.glyphs {
			let x = ox + raster * gx as f64;
			let y = oy + raster * gy as f64;
			if !reaches(x, y, px as f64) {
				continue;
			}
			let fl = x.floor();
			let Some((slot, carry)) = atlas.glyph(run, g, px, (x - fl) as f32) else { continue };
			let quad = GlyphQuad {
				x: (fl + carry as f64) as f32 + slot.left as f32,
				y: y.round() as f32 - slot.top as f32,
				w: slot.w as f32,
				h: slot.h as f32,
				u: slot.u as f32,
				v: slot.v as f32,
			};
			let texture = if slot.color { COLOR_TEXTURE } else { MASK_TEXTURE };
			let key = (texture, run.brush);
			match groups.iter_mut().find(|(k, _)| *k == key) {
				Some((_, quads)) => quads.push(quad),
				None => groups.push((key, vec![quad])),
			}
		}
	}
	let brush = |i: u32| brushes.get(i as usize).or(brushes.first()).copied().unwrap_or(Color([0.0, 0.0, 0.0, 1.0]));
	for ((texture, b), quads) in groups {
		let colored = texture == COLOR_TEXTURE;
		ops.push(Op::Glyphs { texture, quads, color: brush(b), transform, colored });
	}
	let local = Affine(m.0.map(|v| v as f32));
	for rule in &laid.rules {
		let shape = Shape { w: rule.w, h: rule.h, radii: [0.0; 4], ellipse: false };
		ops.push(Op::Shape {
			shape,
			transform: local.then(&Affine::translate(origin.0 as f32 + rule.x, origin.1 as f32 + rule.y)),
			paint: Paint::Solid(brush(rule.brush)),
			stroke: None,
		});
	}
}

/// An icon from a named library, fitted and centred in its box, in its first colour fill.
#[allow(clippy::too_many_arguments)]
fn icon(ctx: &Context, item: &Item, theme: &Theme, w: f64, h: f64, transform: Affine, pixels: f32, ops: &mut Vec<Op>) {
	let vars = &ctx.scene.vars;
	let font = item.kind() == "icon_font";
	let library = vars.str(item.get(if font { "iconFontFamily" } else { "library" }), theme).unwrap_or("lucide");
	let Some(name) = vars.str(item.get(if font { "iconFontName" } else { "icon" }), theme).filter(|n| !n.is_empty()) else { return };
	let weight = vars.num(item.get("weight"), theme, 400.0);
	let key = icon_key(library, name, weight);
	let Some(shape) = ctx.icons.and_then(|icons| icons.get(&key)) else {
		ctx.wanted.borrow_mut().push(format!("icon:{key}"));
		return;
	};
	let ink = text_ink(ctx, item, theme);
	let [vx, vy, vw, vh] = shape.view_box;
	if vw <= 0.0 || vh <= 0.0 {
		return;
	}
	let scale = (w / vw).min(h / vh);
	let fit = transform
		.then(&Affine::translate(((w - vw * scale) / 2.0) as f32, ((h - vh * scale) / 2.0) as f32))
		.then(&Affine::scale(scale as f32))
		.then(&Affine::translate(-vx as f32, -vy as f32));
	let px = pixels * scale as f32;
	for part in &shape.parts {
		let Ok(path) = kurbo::BezPath::from_svg(&part.d) else { continue };
		let paint = Paint::Solid(Color::straight(ink, 1.0));
		if part.fill
			&& let Some((vertices, indices)) = mesh::fill(&path, part.even_odd, px)
		{
			ops.push(Op::Mesh { vertices, indices, transform: fit, paint: paint.clone() });
		}
		if part.stroke {
			let cap = match part.cap.as_str() {
				"round" => lyon_tessellation::LineCap::Round,
				"square" => lyon_tessellation::LineCap::Square,
				_ => lyon_tessellation::LineCap::Butt,
			};
			let join = match part.join.as_str() {
				"round" => lyon_tessellation::LineJoin::Round,
				"bevel" => lyon_tessellation::LineJoin::Bevel,
				_ => lyon_tessellation::LineJoin::Miter,
			};
			if let Some((vertices, indices)) = mesh::stroke(&path, part.stroke_width, cap, join, None, px) {
				ops.push(Op::Mesh { vertices, indices, transform: fit, paint });
			}
		}
	}
}

/// An arrow's label (B.8): its words on the middle of its line, on a patch of the canvas's ground,
/// so the line does not run through them.
fn arrow_label(ctx: &Context, item: &Item, transform: Affine, m: &Mat, ops: &mut Vec<Op>) {
	let Some(text) = ctx.text else { return };
	let Some(label) = engine_scene::connectors::Spec::read(item).and_then(|spec| spec.label) else { return };
	let Some(routed) = ctx.scene.arrows.get(&item.id) else { return };
	let middle = routed.middle();
	// the line's middle in the path's own space: its corner is where the routed shape starts
	let (x, y) = (middle[0] - routed.shape.x, middle[1] - routed.shape.y);
	let style = engine_scene::links::chip_style();
	let laid = text.lay(&[engine_text::Span::plain(&label, &style)], None, engine_text::Align::Left);
	let (pad_x, pad_y) = (6.0, 3.0);
	let (w, h) = (laid.width as f64 + pad_x * 2.0, laid.height as f64 + pad_y * 2.0);
	let (left, top) = (x - w / 2.0, y - h / 2.0);
	ops.push(Op::Shape {
		shape: Shape { w: w as f32, h: h as f32, radii: [4.0; 4], ellipse: false },
		transform: transform.then(&Affine::translate(left as f32, top as f32)),
		paint: Paint::Solid(Color::straight(ctx.look.desk, 1.0)),
		stroke: None,
	});
	draw_laid(ctx, &laid, (left + pad_x, top + pad_y), &[Color::straight(ctx.look.muted, 1.0)], m, ops);
}
