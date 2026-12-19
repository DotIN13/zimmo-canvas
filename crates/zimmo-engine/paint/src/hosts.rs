//! A host as the engine draws it: the frame round a card, an app or a portal, and what shows
//! inside it while the page shows nothing there (spec 7.2, 7.4, 7.6, C.2).
//!
//! The frame is the item's own pen fields: its `effect` shadows under it, its `cornerRadius` (12
//! when it sets none), and its outline (`stroke`, `strokeWidth`, `strokeAlignment`, `strokeDash`;
//! the canvas's one-pixel line outside its edge when it sets no stroke). Inside is the host's
//! picture when the page has given one, else its paper with a title made from its url.
//!
//! A portal (a card item pointing at a canvas) is a tile on Home (spec C.7): that canvas's own
//! ground with its items on it as coloured boxes (`outline.rs`), and under it a foot with the
//! canvas's title and, when the page has said, when it changed. A portal never shows a picture.

use crate::list::{Affine, Align, Clip, Color, Op, Paint, Shape};
use crate::outline;
use crate::painter::{Context, draw_laid, shadows, shape_stroke, stroke_of};
use engine_scene::geometry::Mat;
use engine_scene::hosts::{HOST_LINE, HOST_RADIUS, HostKind, host_of};
use engine_scene::layout::TextStyle;
use engine_scene::links::title_of;
use engine_scene::tree::Item;
use engine_scene::values::Theme;
use engine_text::Span;
use serde_json::Value;

/// What the page says of a host beyond its picture: words the engine draws with it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Caption {
	/// Its title, in place of the one made from its url.
	pub title: Option<String>,
	/// A few more words, drawn quieter: for a portal, when its canvas changed.
	pub detail: Option<String>,
}

/// The height of a portal's foot, and the least a portal is tall for it to have one.
pub const PORTAL_FOOT: f64 = 36.0;
const PORTAL_LEAST: f64 = 90.0;

/// A host item whole: its shadows, its paper, its picture or its title (a portal's ground and
/// boxes), and its outline.
#[allow(clippy::too_many_arguments)]
pub fn paint(ctx: &Context, item: &Item, theme: &Theme, w: f64, h: f64, transform: Affine, m: &Mat, ops: &mut Vec<Op>) {
	let shape = shape_of(ctx, item, theme, w, h);
	let (under, over) = frame(ctx, item, theme, w, h, transform);
	ops.extend(under);
	ops.push(Op::Shape { shape, transform, paint: Paint::Solid(Color::straight(ctx.look.paper, 1.0)), stroke: None });
	let host = host_of(item);
	let caption = host.as_ref().and_then(|host| ctx.captions.and_then(|captions| captions.get(&host.url)));
	let url = item.get("url").and_then(Value::as_str).unwrap_or("");
	let title = caption
		.and_then(|caption| caption.title.clone())
		.or_else(|| host.as_ref().map(|host| host.title.clone()))
		.unwrap_or_else(|| if url.is_empty() { "Page".to_owned() } else { title_of(url) });
	let foot = foot_of(host.as_ref().map(|host| host.kind), h);
	if let Some(portal) = host.as_ref().filter(|host| host.kind == HostKind::Portal) {
		// The ground of the canvas itself, so nothing behind its items changes when it is gone into.
		let area = picture_shape(shape, foot);
		ops.push(Op::Shape { shape: area, transform, paint: Paint::Solid(Color::straight(ctx.look.desk, 1.0)), stroke: None });
		if let Some(outline) = ctx.outlines.and_then(|outlines| outlines.get(&portal.url)) {
			outline::paint(outline, ctx.dark, area, transform, ctx.pixel, None, ops);
		}
	} else {
		match host.as_ref().and_then(|host| ctx.host_picture.and_then(|find| find(&host.url))) {
			Some((texture, width, height)) => picture(shape, transform, texture, (width, height), 1.0, ops),
			None => placeholder(ctx, &title, w, h, m, ops),
		}
	}
	if foot > 0.0 {
		portal_foot(ctx, &title, caption.and_then(|caption| caption.detail.as_deref()), shape, foot, transform, m, ops);
	}
	ops.extend(over);
}

/// How tall the foot of a host of this kind and height is: a portal's, when it is tall enough to
/// have one; nothing for any other host.
pub fn foot_of(kind: Option<HostKind>, h: f64) -> f64 {
	if kind == Some(HostKind::Portal) && h >= PORTAL_LEAST { PORTAL_FOOT } else { 0.0 }
}

/// The part of a host's box its picture fills, or a portal's boxes: all of it, or what is above
/// its foot, with the box's own corners where the two meet.
pub fn picture_shape(shape: Shape, foot: f64) -> Shape {
	if foot <= 0.0 {
		return shape;
	}
	Shape { h: (shape.h - foot as f32).max(0.0), radii: [shape.radii[0], shape.radii[1], 0.0, 0.0], ..shape }
}

/// A portal's foot: a line over it, the canvas's title at its left, and what else the page said
/// of it at its right, quieter. Words too long for the foot are cut at its edge.
#[allow(clippy::too_many_arguments)]
fn portal_foot(ctx: &Context, title: &str, detail: Option<&str>, shape: Shape, foot: f64, transform: Affine, m: &Mat, ops: &mut Vec<Op>) {
	let (w, top) = (shape.w as f64, shape.h as f64 - foot);
	let line = Shape { w: shape.w, h: 1.0, radii: [0.0; 4], ellipse: false };
	ops.push(Op::Shape {
		shape: line,
		transform: transform.then(&Affine::translate(0.0, top as f32)),
		paint: Paint::Solid(Color::straight(ctx.look.edge, 1.0)),
		stroke: None,
	});
	let Some(text) = ctx.text else { return };
	let pad = 12.0;
	let words = |size: f64, weight: f64| TextStyle { family: "Inter".into(), size, weight, italic: false, letter_spacing: 0.0, line_height: None };
	let middle = |height: f32| top + (foot - height as f64) / 2.0;
	// the detail keeps its place at the right; the title has what is left
	let mut room = w - pad * 2.0;
	if let Some(detail) = detail.map(str::trim).filter(|detail| !detail.is_empty()) {
		let laid = text.lay(&[Span::plain(detail, &words(11.0, 400.0))], None, engine_text::Align::Left);
		if (laid.width as f64) < room * 0.6 {
			draw_laid(ctx, &laid, (w - pad - laid.width as f64, middle(laid.height)), &[Color::straight(ctx.look.muted, 1.0)], m, ops);
			room -= laid.width as f64 + pad;
		}
	}
	if room < 16.0 {
		return;
	}
	let laid = text.lay(&[Span::plain(title, &words(13.0, 600.0))], None, engine_text::Align::Left);
	let cut = Shape { w: room as f32, h: foot as f32, radii: [0.0; 4], ellipse: false };
	ops.push(Op::PushClip(Clip { shape: cut, transform: transform.then(&Affine::translate(pad as f32, top as f32)) }));
	draw_laid(ctx, &laid, (pad, middle(laid.height)), &[Color::straight(ctx.look.ink, 1.0)], m, ops);
	ops.push(Op::PopClip);
}

/// A host's box with its corners: its own `cornerRadius`, 12 when it sets none, never rounder than
/// half its shorter side.
pub fn shape_of(ctx: &Context, item: &Item, theme: &Theme, w: f64, h: f64) -> Shape {
	let radii = if item.get("cornerRadius").is_some_and(|radius| !radius.is_null()) { ctx.scene.vars.radii(&item.props, theme) } else { [HOST_RADIUS; 4] };
	let limit = (w.min(h) / 2.0).max(0.0);
	Shape { w: w as f32, h: h as f32, radii: radii.map(|radius| radius.clamp(0.0, limit) as f32), ellipse: false }
}

/// A host's frame in two halves: what goes under what it holds (its shadows) and what goes over
/// it (its outline).
pub fn frame(ctx: &Context, item: &Item, theme: &Theme, w: f64, h: f64, transform: Affine) -> (Vec<Op>, Vec<Op>) {
	let vars = &ctx.scene.vars;
	let shape = shape_of(ctx, item, theme, w, h);
	let mut under = Vec::new();
	let mut over = Vec::new();
	for (dx, dy, blur, spread, color) in shadows(vars, item, theme, false) {
		under.push(Op::Shadow { shape, transform: transform.then(&Affine::translate(dx, dy)), color, blur, spread });
	}
	if stroke_of(vars, item, theme).is_some() {
		// its own stroke, drawn as any shape's, on the host's corners
		shape_stroke(ctx, item, theme, shape, transform, &mut over);
		return (under, over);
	}
	let width = vars.num(item.get("strokeWidth").filter(|v| !v.is_object()), theme, HOST_LINE) as f32;
	if width > 0.0 {
		let align = match item.get("strokeAlignment").and_then(Value::as_str) {
			Some("inner") => Align::Inside,
			Some("center") => Align::Center,
			_ => Align::Outside,
		};
		over.push(Op::Shape { shape, transform, paint: Paint::Solid(Color::straight(ctx.look.edge, 1.0)), stroke: Some((width, align)) });
	}
	(under, over)
}

/// A host's picture inside its box: at the box's width, from its top. A picture taller than the
/// box is cut at its foot, as the page itself is. Under a shorter one the box is filled, down to its
/// foot, with the one colour at the picture's lower left corner, which is the page's own ground:
/// never stretched, never bare paper under a dark page, and never its last row drawn on down, which
/// smears whatever that row cuts through.
pub fn picture(shape: Shape, transform: Affine, texture: u32, size: (u32, u32), opacity: f32, ops: &mut Vec<Op>) {
	let (w, h) = (shape.w, shape.h);
	let (picture_w, picture_h) = (size.0.max(1) as f32, size.1.max(1) as f32);
	let tall = picture_h / picture_w * w;
	let image = |uv: [f32; 4]| Paint::Image { texture, opacity, uv };
	if tall >= h - 0.5 {
		ops.push(Op::Shape { shape, transform, paint: image([0.0, 0.0, 1.0, (h / tall).min(1.0)]), stroke: None });
		return;
	}
	// Both parts cut to the box's corners, not each rounded: a last strip shorter than a corner would lose its curve.
	let (first, last) = (0.5 / picture_w, (picture_h - 0.5) / picture_h);
	let part = |h: f32| Shape { w, h, radii: [0.0; 4], ellipse: false };
	ops.push(Op::PushClip(Clip { shape, transform }));
	ops.push(Op::Shape { shape: part(tall), transform, paint: image([0.0, 0.0, 1.0, 1.0]), stroke: None });
	ops.push(Op::Shape {
		shape: part(h - tall),
		transform: transform.then(&Affine::translate(0.0, tall)),
		paint: image([first, last, first, last]),
		stroke: None,
	});
	ops.push(Op::PopClip);
}

/// The title in the middle of a host with no picture: quiet, and left out of a box too small for it.
fn placeholder(ctx: &Context, title: &str, w: f64, h: f64, m: &Mat, ops: &mut Vec<Op>) {
	let Some(text) = ctx.text else { return };
	let style = TextStyle { family: "Inter".into(), size: 13.0, weight: 500.0, italic: false, letter_spacing: 0.0, line_height: None };
	let room = w - 24.0;
	if room < 24.0 || h < 28.0 {
		return;
	}
	let laid = text.lay(&[Span::plain(title, &style)], Some(room as f32), engine_text::Align::Center);
	if laid.height as f64 > h - 8.0 {
		return;
	}
	draw_laid(ctx, &laid, (12.0, (h - laid.height as f64) / 2.0), &[Color::straight(ctx.look.muted, 1.0)], m, ops);
}
