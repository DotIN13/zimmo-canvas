//! An item's own outline, as an SVG path in its own space ((0, 0) its corner): a rounded box, an
//! ellipse, a pill for a link chip. Hover follows it (spec C.8), so a round item lights up round.
//! An arrow's outline is its line, which `connectors.rs` routes.

use crate::tree::Item;
use serde_json::Value;

/// The corner an item is drawn with, in its own units: its `cornerRadius` (the first of four), a
/// chip's half height, a card's 12 when it sets none.
pub fn radius_of(item: &Item, w: f64, h: f64) -> f64 {
	let own = match item.get("cornerRadius") {
		Some(Value::Number(n)) => n.as_f64(),
		Some(Value::Array(list)) => list.first().and_then(Value::as_f64),
		_ => None,
	};
	let r = match item.kind() {
		"link" => h / 2.0,
		"card" | "browser" => own.unwrap_or(12.0),
		_ => own.unwrap_or(0.0),
	};
	r.clamp(0.0, w.min(h) / 2.0)
}

/// The outline of an item `w` by `h`, as SVG path data from its own corner.
pub fn outline(item: &Item, w: f64, h: f64) -> String {
	if item.kind() == "ellipse" {
		let (rx, ry) = (w / 2.0, h / 2.0);
		return format!("M0 {ry} A{rx} {ry} 0 1 0 {w} {ry} A{rx} {ry} 0 1 0 0 {ry} Z");
	}
	rounded(w, h, radius_of(item, w, h))
}

/// A box with round corners, as SVG path data.
pub fn rounded(w: f64, h: f64, r: f64) -> String {
	if r <= 0.0 {
		return format!("M0 0 H{w} V{h} H0 Z");
	}
	format!(
		"M{r} 0 H{} A{r} {r} 0 0 1 {w} {r} V{} A{r} {r} 0 0 1 {} {h} H{r} A{r} {r} 0 0 1 0 {} V{r} A{r} {r} 0 0 1 {r} 0 Z",
		w - r,
		h - r,
		w - r,
		h - r
	)
}

/// An arrow's line as SVG path data on the canvas: a cubic for a curve, straight runs otherwise.
pub fn line_path(points: &[[f64; 2]], curved: bool) -> String {
	let at = |p: &[f64; 2]| format!("{} {}", p[0], p[1]);
	if curved && points.len() == 4 {
		return format!("M{} C{} {} {}", at(&points[0]), at(&points[1]), at(&points[2]), at(&points[3]));
	}
	format!("M{}", points.iter().map(at).collect::<Vec<_>>().join(" L"))
}
