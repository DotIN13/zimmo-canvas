//! What the editor draws over the canvas: outlines, handles, guides, slots and drafts, painted by
//! the engine on its second canvas, over the cards, in the same frame as the drawing.
//!
//! The editor answers an [`Overlay`]: the geometry in canvas units, each piece with a `kind` that
//! says how it is drawn, and its sizes in screen pixels. The look is the spec's (3.2): thin square
//! lines in the accent colour, one pixel on hover and one and a half when selected, small square
//! handles; no rounded corners, no glow and no shadow, even round the round items.
use crate::list::{Affine, Align, Color, Op, Paint, Shape};
use crate::mesh;
use crate::painter::{Context, draw_laid};
use engine_scene::geometry::Mat;
use engine_scene::layout::TextStyle;
use engine_text::Span;
use kurbo::BezPath;
use lyon_tessellation::LineCap;
use serde::Deserialize;

/// The overlay as the editor gives it, in canvas units; `kind` says how each piece is drawn.
#[derive(Deserialize, Default, Clone, Debug, PartialEq)]
pub struct Overlay {
	/// The accent, the guides' red, and the panel colour handles are filled with: red, green, blue, 0 to 1.
	#[serde(default = "accent_default")]
	pub accent: [f32; 3],
	#[serde(default = "guide_default")]
	pub guide: [f32; 3],
	#[serde(default = "panel_default")]
	pub panel: [f32; 3],
	#[serde(default)]
	pub boxes: Vec<OverlayBox>,
	#[serde(default)]
	pub lines: Vec<OverlayLine>,
	#[serde(default)]
	pub paths: Vec<OverlayPath>,
	#[serde(default)]
	pub dots: Vec<OverlayDot>,
	#[serde(default)]
	pub labels: Vec<OverlayLabel>,
}

fn accent_default() -> [f32; 3] {
	[0.145, 0.388, 0.922]
}
fn guide_default() -> [f32; 3] {
	[0.898, 0.282, 0.302]
}
fn panel_default() -> [f32; 3] {
	[1.0, 1.0, 1.0]
}

/// A box: `kin`, `kin-child`, `selection`, `selection-thin`, `selection-box`, `hover`, `marquee`,
/// `join`, `slot-frame`, `draft`, `draft-ellipse`, `measure`. `r` is the item's own corner in canvas units;
/// outlines are square whatever it is, and only a draft, which is the shape being drawn, keeps it.
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct OverlayBox {
	pub x: f64,
	pub y: f64,
	pub w: f64,
	pub h: f64,
	#[serde(default)]
	pub r: f64,
	pub kind: String,
}

/// A line: `slot`, `insert`, `guide`, `measure`, `measure-dashed`, `draft`, and `selection` and
/// `hover`, a side of a turned item's outline.
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct OverlayLine {
	pub x1: f64,
	pub y1: f64,
	pub x2: f64,
	pub y2: f64,
	pub kind: String,
}

/// An SVG path in canvas units, from (`x`, `y`), turned `turn` degrees about that point: an
/// item's own outline (`hover`, `join`), an arrow's line (`selection-line`, `selection-thin-line`),
/// or `route`.
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct OverlayPath {
	pub x: f64,
	pub y: f64,
	pub d: String,
	pub kind: String,
	#[serde(default)]
	pub turn: f64,
}

/// A handle or a mark centred on a point, `px` screen pixels across, each a small square: `handle`,
/// `handle-round` (a turn handle), `radius`, `end` (a free arrow end), `diamond` (a joined one, the
/// square stood on its corner), `bend`, `bend-bent`, `anchor`, `side`, `side-on`.
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct OverlayDot {
	pub x: f64,
	pub y: f64,
	pub px: f32,
	pub kind: String,
}

/// A few words at a point of the canvas: `size`, the selection's width and height ("470 × 310"),
/// drawn on a small tag under the point.
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct OverlayLabel {
	pub x: f64,
	pub y: f64,
	pub text: String,
	pub kind: String,
}

impl Overlay {
	pub fn parse(json: &str) -> Option<Overlay> {
		serde_json::from_str(json).ok()
	}
	pub fn is_empty(&self) -> bool {
		self.boxes.is_empty() && self.lines.is_empty() && self.paths.is_empty() && self.dots.is_empty() && self.labels.is_empty()
	}
}

/// The overlay's few words, each on a small tag of the accent colour in the tag's own white, at
/// a place on the canvas: `size`, the selection's width and height, centred a little under the
/// point given (the middle of the selection's foot). Square, as everything the overlay draws.
pub fn paint_labels(o: &Overlay, ctx: &Context, cam_x: f64, cam_y: f64, s: f64, dpr: f64, ops: &mut Vec<Op>) {
	let Some(text) = ctx.text else { return };
	let k = dpr as f32;
	let style = TextStyle { family: "Inter".into(), size: 11.0 * dpr, weight: 500.0, italic: false, letter_spacing: 0.0, line_height: None };
	for label in o.labels.iter().filter(|label| label.kind == "size" && !label.text.is_empty()) {
		let laid = text.lay(&[Span::plain(&label.text, &style)], None, engine_text::Align::Left);
		let (pad_x, pad_y, gap) = (5.0 * k, 2.0 * k, 8.0 * k);
		let (w, h) = (laid.width + pad_x * 2.0, laid.height + pad_y * 2.0);
		let left = (((label.x - cam_x) * s) as f32 - w / 2.0).round();
		let top = (((label.y - cam_y) * s) as f32 + gap).round();
		let tag = Shape { w, h, radii: [0.0; 4], ellipse: false };
		ops.push(Op::Shape {
			shape: tag,
			transform: Affine::translate(left, top),
			paint: Paint::Solid(Color::straight([o.accent[0], o.accent[1], o.accent[2], 1.0], 1.0)),
			stroke: None,
		});
		draw_laid(ctx, &laid, ((left + pad_x) as f64, (top + pad_y) as f64), &[Color([1.0, 1.0, 1.0, 1.0])], &Mat::IDENTITY, ops);
	}
	// a card's or an app's tab: its name in 14 px type on a tab 24 px tall, 4 px above its top left
	// corner (C.8), the panel's colour with an accent line, or the accent itself when selected
	let tab_style = TextStyle { family: "Inter".into(), size: 14.0 * dpr, weight: 500.0, italic: false, letter_spacing: 0.0, line_height: None };
	for label in o.labels.iter().filter(|label| (label.kind == "tab" || label.kind == "tab-on") && !label.text.is_empty()) {
		let on = label.kind == "tab-on";
		let laid = text.lay(&[Span::plain(&label.text, &tab_style)], None, engine_text::Align::Left);
		let (pad, height, gap) = (9.0 * k, 24.0 * k, 4.0 * k);
		let w = laid.width + pad * 2.0;
		let left = (((label.x - cam_x) * s) as f32).round();
		let top = (((label.y - cam_y) * s) as f32 - gap - height).round();
		let tab = Shape { w, h: height, radii: [6.0 * k, 6.0 * k, 6.0 * k, 6.0 * k], ellipse: false };
		let accent = Color::straight([o.accent[0], o.accent[1], o.accent[2], 1.0], 1.0);
		let panel = Color::straight([o.panel[0], o.panel[1], o.panel[2], 1.0], 1.0);
		ops.push(Op::Shape { shape: tab, transform: Affine::translate(left, top), paint: Paint::Solid(if on { accent } else { panel }), stroke: None });
		if !on {
			ops.push(Op::Shape {
				shape: tab,
				transform: Affine::translate(left, top),
				paint: Paint::Solid(Color::straight([o.accent[0], o.accent[1], o.accent[2], 0.5], 1.0)),
				stroke: Some((1.0 * k, Align::Inside)),
			});
		}
		let ink = if on { Color([1.0, 1.0, 1.0, 1.0]) } else { accent };
		draw_laid(ctx, &laid, ((left + pad) as f64, (top + (height - laid.height) / 2.0) as f64), &[ink], &Mat::IDENTITY, ops);
	}
}

/// Paint the overlay for a camera at `(x, y)` and `s` target pixels per canvas unit, after everything else.
/// `s` is the camera's scale in device pixels (zoom × `dpr`); every screen size here (a handle's width, a
/// line's, a dash's) is in CSS pixels and is multiplied by `dpr`, so it is the same size on every screen.
pub fn paint_overlay(o: &Overlay, cam_x: f64, cam_y: f64, s: f64, dpr: f64, ops: &mut Vec<Op>) {
	let k = dpr as f32;
	let tx = |x: f64| ((x - cam_x) * s) as f32;
	let ty = |y: f64| ((y - cam_y) * s) as f32;
	let rgba = |c: [f32; 3], a: f32| Color::straight([c[0], c[1], c[2], a], 1.0);
	let accent = |a: f32| rgba(o.accent, a);
	let guide = |a: f32| rgba(o.guide, a);
	let panel = rgba(o.panel, 1.0);
	for b in &o.boxes {
		let (x, y) = (tx(b.x), ty(b.y));
		let (w, h) = ((b.w * s) as f32, (b.h * s) as f32);
		let r = (b.r * s) as f32;
		// every outline is square; only a draft keeps the corner of the shape being drawn
		let square = Shape { w, h, radii: [0.0; 4], ellipse: false };
		let outline = |width: f32, alpha: f32| Op::Shape {
			shape: square,
			transform: Affine::translate(x, y),
			paint: Paint::Solid(accent(alpha)),
			stroke: Some((width * k, Align::Outside)),
		};
		let at = Affine::translate(x, y);
		match b.kind.as_str() {
			// hover is 2 px at 60% of the accent; of several selected, 1 px each (C.8)
			"hover" => ops.push(outline(2.0, 0.6)),
			"selection-thin" => ops.push(outline(1.0, 1.0)),
			"marquee" => {
				ops.push(Op::Shape { shape: square, transform: at, paint: Paint::Solid(accent(0.08)), stroke: None });
				ops.push(outline(1.0, 1.0));
			}
			"selection" | "selection-box" => ops.push(outline(1.5, 1.0)),
			"kin" => ops.push(outline(1.0, 0.45)),
			"kin-child" => dashed_box(ops, w, h, 0.0, at, 1.0 * k, &[4.0 * dpr, 3.0 * dpr], accent(0.55)),
			"join" => {
				ops.push(Op::Shape { shape: square, transform: at, paint: Paint::Solid(accent(0.1)), stroke: None });
				ops.push(outline(1.5, 1.0));
			}
			"slot-frame" => dashed_box(ops, w, h, 0.0, at, 1.0 * k, &[4.0 * dpr, 3.0 * dpr], accent(0.6)),
			"draft" | "draft-ellipse" => {
				let ellipse = b.kind == "draft-ellipse";
				ops.push(Op::Shape { shape: Shape { w, h, radii: [r; 4], ellipse }, transform: at, paint: Paint::Solid(accent(0.08)), stroke: None });
				if ellipse {
					dashed_path(ops, &mesh::ellipse_path(w as f64, h as f64), at, 1.0 * k, &[4.0 * dpr, 3.0 * dpr], accent(1.0));
				} else {
					dashed_box(ops, w, h, r, at, 1.0 * k, &[4.0 * dpr, 3.0 * dpr], accent(1.0));
				}
			}
			"measure" => ops.push(Op::Shape { shape: square, transform: at, paint: Paint::Solid(guide(1.0)), stroke: Some((1.0 * k, Align::Center)) }),
			_ => {}
		}
	}
	for l in &o.lines {
		let mut path = BezPath::new();
		path.move_to((tx(l.x1) as f64, ty(l.y1) as f64));
		path.line_to((tx(l.x2) as f64, ty(l.y2) as f64));
		match l.kind.as_str() {
			"slot" => line(ops, &path, 1.0 * k, LineCap::Butt, Some(&[4.0 * dpr, 3.0 * dpr]), accent(0.7)),
			"insert" => line(ops, &path, 2.0 * k, LineCap::Butt, None, accent(1.0)),
			// the sides of a turned item's outline: as wide as the box they would be were it upright
			"selection" => line(ops, &path, 1.5 * k, LineCap::Butt, None, accent(1.0)),
			"hover" => line(ops, &path, 2.0 * k, LineCap::Butt, None, accent(0.6)),
			"selection-thin" => line(ops, &path, 1.0 * k, LineCap::Butt, None, accent(1.0)),
			"guide" => line(ops, &path, 1.0 * k, LineCap::Butt, None, guide(1.0)),
			"measure" => line(ops, &path, 1.0 * k, LineCap::Butt, None, guide(1.0)),
			"measure-dashed" => line(ops, &path, 1.0 * k, LineCap::Butt, Some(&[3.0 * dpr, 3.0 * dpr]), guide(1.0)),
			"draft" => line(ops, &path, 1.5 * k, LineCap::Butt, Some(&[6.0 * dpr, 6.0 * dpr]), accent(1.0)),
			_ => {}
		}
	}
	for p in &o.paths {
		let Ok(mut path) = BezPath::from_svg(&p.d) else { continue };
		// pen turns an item about its own corner, counter-clockwise on the screen as `Mat::turn` does
		let (sin, cos) = (-p.turn.to_radians()).sin_cos();
		path.apply_affine(kurbo::Affine::new([s * cos, s * sin, -s * sin, s * cos, tx(p.x) as f64, ty(p.y) as f64]));
		match p.kind.as_str() {
			"route" => line(ops, &path, 1.5 * k, LineCap::Butt, Some(&[6.0 * dpr, 6.0 * dpr]), accent(1.0)),
			"hover" => line(ops, &path, 2.0 * k, LineCap::Butt, None, accent(0.6)),
			"join" => line(ops, &path, 2.0 * k, LineCap::Butt, None, accent(1.0)),
			"selection-line" => line(ops, &path, 1.5 * k, LineCap::Butt, None, accent(1.0)),
			"selection-thin-line" => line(ops, &path, 1.0 * k, LineCap::Butt, None, accent(1.0)),
			_ => {}
		}
	}
	for d in &o.dots {
		let (cx, cy) = (tx(d.x), ty(d.y));
		let px = d.px * k;
		let square = Shape { w: px, h: px, radii: [0.0; 4], ellipse: false };
		let at = Affine::translate(cx - px / 2.0, cy - px / 2.0);
		// a small square of the panel's colour with a line of the accent just inside its edge
		let handle = |ops: &mut Vec<Op>, at: Affine, line: f32| {
			ops.push(Op::Shape { shape: square, transform: at, paint: Paint::Solid(panel), stroke: None });
			ops.push(Op::Shape { shape: square, transform: at, paint: Paint::Solid(accent(1.0)), stroke: Some((line * k, Align::Inside)) });
		};
		// square handles: the ground's colour inside a 1 px line of the accent, filled under the pointer (C.8)
		let filled = |ops: &mut Vec<Op>, at: Affine| ops.push(Op::Shape { shape: square, transform: at, paint: Paint::Solid(accent(1.0)), stroke: None });
		// the square stood on its corner, about its centre: a joined arrow end
		let (c, sn) = (std::f32::consts::FRAC_1_SQRT_2, std::f32::consts::FRAC_1_SQRT_2);
		let half = px / 2.0;
		let stood = Affine([c, sn, -sn, c, cx - c * half + sn * half, cy - sn * half - c * half]);
		match d.kind.as_str() {
			"handle" | "end" | "anchor" => handle(ops, at, 1.0),
			"handle-on" | "anchor-on" => filled(ops, at),
			// a link handle, as the link handle was: the accent at 55%, whole under the pointer
			"dot" => ops.push(Op::Shape { shape: square, transform: at, paint: Paint::Solid(accent(0.55)), stroke: None }),
			"dot-on" => filled(ops, at),
			"end-joined" => handle(ops, stood, 1.0),
			"handle-round" | "radius" | "bend" => handle(ops, at, 1.0),
			"bend-bent" => handle(ops, at, 2.0),
			"diamond" => {
				// The square stood on its corner, about its centre: the joined end, which slides along the side it joins.
				let (c, sn) = (std::f32::consts::FRAC_1_SQRT_2, std::f32::consts::FRAC_1_SQRT_2);
				let half = px / 2.0;
				handle(ops, Affine([c, sn, -sn, c, cx - c * half + sn * half, cy - sn * half - c * half]), 1.0);
			}
			"side" => ops.push(Op::Shape { shape: square, transform: at, paint: Paint::Solid(accent(0.55)), stroke: None }),
			"side-on" => ops.push(Op::Shape { shape: square, transform: at, paint: Paint::Solid(accent(1.0)), stroke: None }),
			_ => {}
		}
	}
}

/*
 * Lines and dashes are painted as small boxes, one a straight piece, never as triangles: a frame with any
 * triangle in it is drawn with four samples a pixel over the whole page canvas (`gpu`, `samples_for`), and
 * a dashed draft or a guide made every frame of a drag do that, which on a large screen held the frame to
 * about 48 ms. A box's soft edge is its own, at any angle.
 */
fn line(ops: &mut Vec<Op>, path: &BezPath, width: f32, cap: LineCap, dash: Option<&[f64]>, color: Color) {
	stroke_boxes(ops, path, Affine::IDENTITY, width, matches!(cap, LineCap::Round), dash, color);
}

fn dashed_path(ops: &mut Vec<Op>, path: &BezPath, at: Affine, width: f32, dash: &[f64], color: Color) {
	stroke_boxes(ops, path, at, width, false, Some(dash), color);
}

fn dashed_box(ops: &mut Vec<Op>, w: f32, h: f32, r: f32, at: Affine, width: f32, dash: &[f64], color: Color) {
	dashed_path(ops, &mesh::rounded_rect_path(w as f64, h as f64, r as f64), at, width, dash, color);
}

/// `path` stroked `width` wide as boxes along its flattened pieces, dashed by `dash` (on, off, …) when given,
/// each box's ends reaching half the width past the piece when `round` is asked for (the boxes
/// themselves stay square); `at` places it.
fn stroke_boxes(ops: &mut Vec<Op>, path: &BezPath, at: Affine, width: f32, round: bool, dash: Option<&[f64]>, color: Color) {
	let mut polylines: Vec<Vec<(f64, f64)>> = Vec::new();
	kurbo::flatten(path.iter(), 0.25, |el| match el {
		kurbo::PathEl::MoveTo(p) => polylines.push(vec![(p.x, p.y)]),
		kurbo::PathEl::LineTo(p) => {
			if let Some(last) = polylines.last_mut() {
				last.push((p.x, p.y));
			}
		}
		kurbo::PathEl::ClosePath => {
			if let Some(last) = polylines.last_mut()
				&& let Some(&first) = last.first()
			{
				last.push(first);
			}
		}
		_ => {}
	});
	let pattern: Vec<f64> = dash.map(|d| d.iter().copied().filter(|n| *n > 0.0).collect()).unwrap_or_default();
	let piece = |ops: &mut Vec<Op>, a: (f64, f64), b: (f64, f64)| {
		let (dx, dy) = (b.0 - a.0, b.1 - a.1);
		let len = (dx * dx + dy * dy).sqrt();
		if len < 1e-3 && !round {
			return;
		}
		let (c, s) = if len < 1e-3 { (1.0, 0.0) } else { (dx / len, dy / len) };
		let half = width / 2.0;
		let ext = if round { half } else { 0.0 };
		// The box in its own space runs along x from -ext to len + ext, and across y from -half to half.
		let local = Affine([c as f32, s as f32, -s as f32, c as f32, a.0 as f32, a.1 as f32]).then(&Affine::translate(-ext, -half));
		let shape = Shape { w: len as f32 + 2.0 * ext, h: width, radii: [0.0; 4], ellipse: false };
		ops.push(Op::Shape { shape, transform: at.then(&local), paint: Paint::Solid(color), stroke: None });
	};
	for points in &polylines {
		if points.len() < 2 {
			continue;
		}
		if pattern.len() < 2 {
			for pair in points.windows(2) {
				piece(ops, pair[0], pair[1]);
			}
			continue;
		}
		// Dashed: walk the polyline, painting the "on" lengths of the pattern, carried across its corners.
		let (mut index, mut left, mut on) = (0usize, pattern[0], true);
		for pair in points.windows(2) {
			let (a, b) = (pair[0], pair[1]);
			let len = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
			let mut at_len = 0.0;
			while at_len < len {
				let step = left.min(len - at_len);
				if on {
					let t0 = at_len / len;
					let t1 = (at_len + step) / len;
					piece(ops, (a.0 + (b.0 - a.0) * t0, a.1 + (b.1 - a.1) * t0), (a.0 + (b.0 - a.0) * t1, a.1 + (b.1 - a.1) * t1));
				}
				at_len += step;
				left -= step;
				if left <= 1e-6 {
					index = (index + 1) % pattern.len();
					left = pattern[index];
					on = !on;
				}
			}
		}
	}
}

#[cfg(test)]
mod overlay_tests {
	use super::*;

	#[test]
	fn a_selection_and_its_handles_are_painted_at_the_camera() {
		let o = Overlay::parse(r#"{"boxes":[{"x":10,"y":10,"w":100,"h":50,"r":4,"kind":"selection"}],"dots":[{"x":10,"y":10,"px":10,"kind":"handle-round"}],"lines":[{"x1":0,"y1":0,"x2":10,"y2":0,"kind":"guide"}],"paths":[{"x":0,"y":0,"d":"M0 0L10 10","kind":"route"}]}"#).unwrap();
		let mut ops = Vec::new();
		paint_overlay(&o, 0.0, 0.0, 2.0, 1.0, &mut ops);
		// The box, two ops for the dot, a box for the solid line, and three dashes for the path (28 long, 6 on, 6 off).
		assert_eq!(ops.len(), 7);
		assert!(ops.iter().all(|op| !matches!(op, Op::Mesh { .. })));
		match &ops[0] {
			Op::Shape { shape, transform, stroke, .. } => {
				assert_eq!((shape.w, shape.h), (200.0, 100.0));
				assert_eq!(transform.0[4], 20.0);
				assert_eq!(*stroke, Some((1.5, Align::Outside)));
			}
			other => panic!("{other:?}"),
		}
	}

	#[test]
	fn no_overlay_piece_is_painted_with_triangles() {
		// A triangle anywhere in a frame draws the whole page canvas with four samples a pixel (`gpu`, `samples_for`).
		let o = Overlay::parse(r#"{"boxes":[{"x":0,"y":0,"w":80,"h":40,"kind":"draft"},{"x":0,"y":0,"w":80,"h":40,"kind":"draft-ellipse"},{"x":0,"y":0,"w":80,"h":40,"kind":"kin-child"},{"x":0,"y":0,"w":80,"h":40,"kind":"slot-frame"}],"lines":[{"x1":0,"y1":0,"x2":90,"y2":30,"kind":"slot"},{"x1":0,"y1":0,"x2":90,"y2":0,"kind":"insert"},{"x1":0,"y1":0,"x2":0,"y2":90,"kind":"guide"},{"x1":0,"y1":0,"x2":90,"y2":0,"kind":"measure-dashed"},{"x1":0,"y1":0,"x2":90,"y2":90,"kind":"draft"}],"paths":[{"x":0,"y":0,"d":"M0 0C60 0 60 80 120 80","kind":"route"}]}"#).unwrap();
		let mut ops = Vec::new();
		paint_overlay(&o, 0.0, 0.0, 1.0, 2.0, &mut ops);
		assert!(ops.len() > 20);
		assert!(ops.iter().all(|op| !matches!(op, Op::Mesh { .. })));
	}

	#[test]
	fn a_dashed_line_paints_its_on_lengths_along_it() {
		// 120 long, 6 on and 6 off: ten dashes, each 6 long and 1.5 wide, laid along the line.
		let o = Overlay::parse(r#"{"lines":[{"x1":0,"y1":0,"x2":120,"y2":0,"kind":"draft"}]}"#).unwrap();
		let mut ops = Vec::new();
		paint_overlay(&o, 0.0, 0.0, 1.0, 1.0, &mut ops);
		assert_eq!(ops.len(), 10);
		let mut painted = 0.0;
		for op in &ops {
			match op {
				Op::Shape { shape, transform, .. } => {
					assert!((shape.h - 1.5).abs() < 1e-4);
					painted += shape.w;
					let (_, y) = transform.apply(0.0, 0.0);
					assert!((y + 0.75).abs() < 1e-3, "on the line, centred across it: {y}");
				}
				other => panic!("{other:?}"),
			}
		}
		assert!((painted - 60.0).abs() < 1e-3, "half of it painted: {painted}");
	}

	#[test]
	fn screen_sizes_are_css_pixels_on_any_screen() {
		let o = Overlay::parse(r#"{"boxes":[{"x":0,"y":0,"w":10,"h":10,"kind":"selection"}],"dots":[{"x":0,"y":0,"px":9,"kind":"handle"}]}"#).unwrap();
		let mut ops = Vec::new();
		// A 2× screen at zoom 1: the scale is 2, and a 9 px handle and a 1.5 px line are twice that in device pixels.
		paint_overlay(&o, 0.0, 0.0, 2.0, 2.0, &mut ops);
		match (&ops[0], &ops[1]) {
			(Op::Shape { stroke, .. }, Op::Shape { shape, .. }) => {
				assert_eq!(*stroke, Some((3.0, Align::Outside)));
				assert_eq!((shape.w, shape.h), (18.0, 18.0));
				assert_eq!(shape.radii, [0.0; 4]);
			}
			other => panic!("{other:?}"),
		}
	}

	#[test]
	fn an_unknown_kind_paints_nothing_and_a_bad_json_is_none() {
		let o = Overlay::parse(r#"{"boxes":[{"x":0,"y":0,"w":1,"h":1,"kind":"nope"}]}"#).unwrap();
		let mut ops = Vec::new();
		paint_overlay(&o, 0.0, 0.0, 1.0, 1.0, &mut ops);
		assert!(ops.is_empty());
		assert!(Overlay::parse("{").is_none());
	}

	#[test]
	fn outlines_handles_and_marks_are_thin_and_square_whatever_the_item() {
		// A round item (its own corner 40) hovered and selected, with every kind of handle.
		let o = Overlay::parse(r#"{"boxes":[{"x":0,"y":0,"w":80,"h":80,"r":40,"kind":"hover"},{"x":0,"y":0,"w":80,"h":80,"r":40,"kind":"selection"},{"x":0,"y":0,"w":80,"h":80,"r":40,"kind":"join"},{"x":0,"y":0,"w":80,"h":80,"r":40,"kind":"kin"}],"dots":[{"x":0,"y":0,"px":7,"kind":"handle"},{"x":0,"y":0,"px":7,"kind":"handle-round"},{"x":0,"y":0,"px":7,"kind":"radius"},{"x":0,"y":0,"px":7,"kind":"end"},{"x":0,"y":0,"px":7,"kind":"bend"},{"x":0,"y":0,"px":7,"kind":"bend-bent"},{"x":0,"y":0,"px":7,"kind":"anchor"},{"x":0,"y":0,"px":7,"kind":"diamond"},{"x":0,"y":0,"px":7,"kind":"side"},{"x":0,"y":0,"px":7,"kind":"side-on"}]}"#).unwrap();
		let mut ops = Vec::new();
		paint_overlay(&o, 0.0, 0.0, 1.0, 1.0, &mut ops);
		for op in &ops {
			match op {
				// everything square, as the handles were before the whiteboard (C.8, 0.18)
				Op::Shape { shape, .. } => assert!(shape.radii == [0.0; 4] && !shape.ellipse, "{op:?}"),
				other => panic!("only plain shapes: no shadow, no glow, no triangles: {other:?}"),
			}
		}
		let widths: Vec<f32> =
			ops.iter().take(2).map(|op| if let Op::Shape { stroke: Some((width, Align::Outside)), .. } = op { *width } else { panic!("{op:?}") }).collect();
		assert_eq!(widths, vec![2.0, 1.5], "two pixels on hover, one and a half when selected");
		// a handle is the ground's colour inside a line; one under the pointer and a side dot are filled;
		// a joined end is the handle stood on its corner
		let o = Overlay::parse(r#"{"dots":[{"x":0,"y":0,"px":8,"kind":"handle"},{"x":0,"y":0,"px":8,"kind":"handle-on"},{"x":0,"y":0,"px":8,"kind":"end-joined"},{"x":0,"y":0,"px":8,"kind":"dot"}]}"#).unwrap();
		let mut ops = Vec::new();
		paint_overlay(&o, 0.0, 0.0, 1.0, 1.0, &mut ops);
		let squares: Vec<(f32, bool)> =
			ops.iter().map(|op| if let Op::Shape { shape, stroke, .. } = op { (shape.w, stroke.is_some()) } else { panic!() }).collect();
		assert_eq!(squares, vec![(8.0, false), (8.0, true), (8.0, false), (8.0, false), (8.0, true), (8.0, false)]);
		let Op::Shape { transform, .. } = &ops[3] else { panic!() };
		assert!((transform.0[0] - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-6, "the joined end is stood on its corner");
	}

	#[test]
	fn a_turned_items_outline_is_four_lines_as_wide_as_an_upright_ones() {
		// a square turned an eighth of a turn about (50, 50): four sides, selected then hovered
		let side = |kind: &str| {
			format!(
				r#"{{"x1":50,"y1":0,"x2":100,"y2":50,"kind":"{kind}"}},{{"x1":100,"y1":50,"x2":50,"y2":100,"kind":"{kind}"}},{{"x1":50,"y1":100,"x2":0,"y2":50,"kind":"{kind}"}},{{"x1":0,"y1":50,"x2":50,"y2":0,"kind":"{kind}"}}"#
			)
		};
		for (kind, width) in [("selection", 1.5f32), ("hover", 2.0)] {
			let o = Overlay::parse(&format!(r#"{{"lines":[{}]}}"#, side(kind))).unwrap();
			let mut ops = Vec::new();
			paint_overlay(&o, 0.0, 0.0, 1.0, 2.0, &mut ops);
			assert_eq!(ops.len(), 4, "{kind}");
			for op in &ops {
				let Op::Shape { shape, stroke: None, .. } = op else { panic!("{op:?}") };
				assert!(
					(shape.h - width * 2.0).abs() < 1e-4 && (shape.w - 50.0 * std::f32::consts::SQRT_2).abs() < 1e-2 && shape.radii == [0.0; 4],
					"{shape:?}"
				);
			}
		}
	}

	#[test]
	fn a_marquee_is_a_faint_wash_with_a_thin_line_round_it() {
		let o = Overlay::parse(r#"{"boxes":[{"x":10,"y":20,"w":100,"h":50,"kind":"marquee"}]}"#).unwrap();
		let mut ops = Vec::new();
		paint_overlay(&o, 0.0, 0.0, 1.0, 1.0, &mut ops);
		let [Op::Shape { paint: Paint::Solid(wash), stroke: None, .. }, Op::Shape { stroke: Some((width, Align::Outside)), .. }] = ops.as_slice() else {
			panic!("{ops:?}")
		};
		assert!((wash.0[3] - 0.08).abs() < 1e-6 && (*width - 1.0).abs() < 1e-6);
	}
}
