//! Links as they are drawn (spec 7.1, 7.3, B.2): an arrow between two items of the canvas with its
//! label on the middle of its line, a chip at an item's top-right corner, a `link` item (a chip
//! standing on its own), and the dashed red a link is drawn in when where it goes is known to be
//! gone. Where each arrow and chip is comes from the scene (`engine_scene::links`).

use crate::list::{Affine, Color, Op, Paint, Shape};
use crate::mesh;
use crate::painter::{Context, draw_laid, to_affine, within};
use engine_scene::Rect;
use engine_scene::arrows;
use engine_scene::geometry::Mat;
use engine_scene::layout::TextStyle;
use engine_scene::links::{self, ARROW_STROKE, Arrow, Chip};
use engine_scene::tree::Item;
use engine_text::{Laid, Rule, Span};
use lyon_tessellation::{LineCap, LineJoin};
use serde_json::Value;

/// How long a dash and the gap after it are, as multiples of the line's width.
const DASH: [f64; 2] = [4.0, 3.0];

/// Which of the canvas's links a painter draws. The page's cards and apps lie over the drawing
/// canvas, so a chip on a host's corner, and the head of an arrow that ends on a host, would be
/// half hidden there: the tiles leave those out and the overlays canvas, over the cards, draws them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum LinkLayer {
	/// Everything, in one picture: a picture of the canvas, a fixture.
	#[default]
	All,
	/// What lies under the cards: every arrow's line and label, the heads of arrows that end on no
	/// host, and the chips of items that are not hosts.
	Under,
	/// What must show above the cards: the chips of hosts, and the heads of arrows that end on one.
	Over,
}

/// The arrows and chips that meet `area`, over the items. `target` takes canvas units to target
/// pixels. While items are lifted, the tiles leave out what is joined to them and the page draws
/// that alone, so an arrow follows the item a drag is carrying.
pub fn paint(ctx: &Context, area: &Rect, target: &Mat, ops: &mut Vec<Op>) {
	let drawn = &ctx.scene.links;
	let on_host = |place: (u32, u32)| ctx.scene.roots.get(place.0 as usize).is_some_and(|root| root.hosts.contains(&place.1));
	if ctx.links == LinkLayer::Over {
		for arrow in drawn.arrows.iter().filter(|arrow| arrow.ink.meets(area) && on_host(arrow.to_at)) {
			paint_head(ctx, arrow, target, ops);
		}
		for chip in drawn.chips.iter().filter(|chip| chip.rect.meets(area) && on_host(chip.at)) {
			paint_chip(ctx, chip, target, ops);
		}
		return;
	}
	let under = ctx.links == LinkLayer::Under;
	let wanted = |places: &[(u32, u32)]| match ctx.only {
		Some(only) => places.iter().any(|&place| within(ctx.scene, place, only)),
		None => !places.iter().any(|&place| within(ctx.scene, place, ctx.skip)),
	};
	for arrow in drawn.arrows.iter().filter(|arrow| arrow.ink.meets(area) && wanted(&[arrow.from_at, arrow.to_at])) {
		paint_arrow(ctx, arrow, target, !(under && on_host(arrow.to_at)), ops);
	}
	for chip in drawn.chips.iter().filter(|chip| chip.rect.meets(area) && wanted(&[chip.at]) && !(under && on_host(chip.at))) {
		paint_chip(ctx, chip, target, ops);
	}
}

fn is_broken(ctx: &Context, href: &str) -> bool {
	ctx.broken.is_some_and(|broken| broken.contains(href))
}

fn paint_arrow(ctx: &Context, arrow: &Arrow, target: &Mat, with_head: bool, ops: &mut Vec<Op>) {
	let broken = is_broken(ctx, &arrow.href);
	let colour = Paint::Solid(Color::straight(if broken { ctx.look.red } else { ctx.look.muted }, 1.0));
	let transform = to_affine(target);
	let pixels = transform.scale_factor().max(1e-3);
	let mut line = kurbo::BezPath::new();
	for (index, point) in arrow.points.iter().enumerate() {
		if index == 0 { line.move_to((point[0], point[1])) } else { line.line_to((point[0], point[1])) }
	}
	let dash = DASH.map(|part| part * ARROW_STROKE);
	if let Some((vertices, indices)) = mesh::stroke(&line, ARROW_STROKE as f32, LineCap::Round, LineJoin::Round, broken.then_some(&dash[..]), pixels) {
		ops.push(Op::Mesh { vertices, indices, transform, paint: colour.clone() });
	}
	if with_head {
		paint_head(ctx, arrow, target, ops);
	}
	// its words on a patch of the canvas's ground, so the line does not run through them
	let (Some(label), Some(patch), Some(text)) = (&arrow.label, arrow.label_box, ctx.text) else { return };
	let shape = Shape { w: patch.w as f32, h: patch.h as f32, radii: [4.0; 4], ellipse: false };
	ops.push(Op::Shape {
		shape,
		transform: transform.then(&Affine::translate(patch.x as f32, patch.y as f32)),
		paint: Paint::Solid(Color::straight(ctx.look.desk, 1.0)),
		stroke: None,
	});
	let style = links::chip_style();
	let laid = text.lay(&[Span::plain(label, &style)], None, engine_text::Align::Left);
	let origin = (patch.x + (patch.w - laid.width as f64) / 2.0, patch.y + (patch.h - laid.height as f64) / 2.0);
	draw_laid(ctx, &laid, origin, &[Color::straight(if broken { ctx.look.red } else { ctx.look.muted }, 1.0)], target, ops);
}

/// An arrow's head: whole even on a dashed line.
fn paint_head(ctx: &Context, arrow: &Arrow, target: &Mat, ops: &mut Vec<Op>) {
	if arrow.points.len() < 2 {
		return;
	}
	let colour = Paint::Solid(Color::straight(if is_broken(ctx, &arrow.href) { ctx.look.red } else { ctx.look.muted }, 1.0));
	let transform = to_affine(target);
	let [one, tip, other] = arrows::head_points(&arrow.points, arrows::head_size(ARROW_STROKE));
	let mut head = kurbo::BezPath::new();
	head.move_to((one[0], one[1]));
	head.line_to((tip[0], tip[1]));
	head.line_to((other[0], other[1]));
	if let Some((vertices, indices)) = mesh::stroke(&head, ARROW_STROKE as f32, LineCap::Round, LineJoin::Round, None, transform.scale_factor().max(1e-3)) {
		ops.push(Op::Mesh { vertices, indices, transform, paint: colour });
	}
}

fn paint_chip(ctx: &Context, chip: &Chip, target: &Mat, ops: &mut Vec<Op>) {
	let broken = chip.missing || is_broken(ctx, &chip.href);
	let place = target.then(&Mat::translate(chip.rect.x, chip.rect.y));
	pill(ctx, &chip.label, &links::chip_style(), chip.rect.w, chip.rect.h, broken, &place, ops);
}

/// A `link` item: a chip a little larger, in the item's own place and turn.
pub fn paint_link_item(ctx: &Context, item: &Item, w: f64, h: f64, _transform: Affine, m: &Mat, ops: &mut Vec<Op>) {
	let href = item.get("href").and_then(Value::as_str).unwrap_or("");
	pill(ctx, &links::link_item_label(item), &links::link_item_style(), w, h, is_broken(ctx, href), m, ops);
}

/// A chip `w` by `h` at the origin of `place`: paper with a line round it and its words in the
/// accent, or, broken, a dashed red line and red words.
#[allow(clippy::too_many_arguments)]
fn pill(ctx: &Context, label: &str, style: &TextStyle, w: f64, h: f64, broken: bool, place: &Mat, ops: &mut Vec<Op>) {
	let transform = to_affine(place);
	let radius = (h / 2.0).min(w / 2.0);
	let shape = Shape { w: w as f32, h: h as f32, radii: [radius as f32; 4], ellipse: false };
	ops.push(Op::Shape { shape, transform, paint: Paint::Solid(Color::straight(ctx.look.paper, 1.0)), stroke: None });
	if broken {
		let outline = mesh::rounded_rect_path(w, h, radius);
		if let Some((vertices, indices)) = mesh::stroke(&outline, 1.0, LineCap::Butt, LineJoin::Round, Some(&DASH), transform.scale_factor().max(1e-3)) {
			ops.push(Op::Mesh { vertices, indices, transform, paint: Paint::Solid(Color::straight(ctx.look.red, 1.0)) });
		}
	} else {
		ops.push(Op::Shape { shape, transform, paint: Paint::Solid(Color::straight(ctx.look.edge, 1.0)), stroke: Some((1.0, crate::list::Align::Inside)) });
	}
	let Some(text) = ctx.text else { return };
	let laid = text.lay(&[Span::plain(label, style)], None, engine_text::Align::Left);
	let origin = ((w - laid.width as f64) / 2.0, (h - laid.height as f64) / 2.0);
	draw_laid(ctx, &laid, origin, &[Color::straight(if broken { ctx.look.red } else { ctx.look.accent }, 1.0)], place, ops);
}

/// Turns the lines under the words set in `brush` into dashes: a broken link in a text is red
/// words over a dashed line.
pub fn dash_rules(laid: &mut Laid, brush: u32) {
	if !laid.rules.iter().any(|rule| rule.brush == brush) {
		return;
	}
	let mut rules = Vec::with_capacity(laid.rules.len() * 4);
	for rule in laid.rules.drain(..) {
		if rule.brush != brush {
			rules.push(rule);
			continue;
		}
		let (on, off) = ((DASH[0] as f32 * rule.h).max(2.0), (DASH[1] as f32 * rule.h).max(1.5));
		let mut x = rule.x;
		while x < rule.x + rule.w {
			rules.push(Rule { x, w: on.min(rule.x + rule.w - x), ..rule });
			x += on + off;
		}
	}
	laid.rules = rules;
}
