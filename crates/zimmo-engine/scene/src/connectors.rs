//! Arrow items (spec 7.3, B.8): a pen `path` whose `metadata` says what it joins. This file reads
//! each one's ends, finds the boxes they join, routes the line through `arrows.rs`, and bakes it
//! back into the path's own `geometry`, `x`, `y`, `width` and `height`. One function routes and
//! bakes, for the page's editor while a drag runs and for the core when an agent inserts an arrow
//! or a file is edited by hand.
//!
//! ```text
//! { "type": "path", "metadata": { "type": "arrow", "start": End, "end": End,
//!   "route"?: "straight" | "curved" | "elbow", "bend"?: [dx, dy] | number,
//!   "heads"?: "end" | "both" | "none", "label"?: string } }
//! End = { "item": id, "side"?: "top" | "right" | "bottom" | "left", "along"?: number } | { "x", "y" }
//! ```

use crate::Rect;
use crate::arrows::{self, Bend, End, Heads, Pt, Route, Shape, Side};
use serde_json::{Map, Value, json};

/// The stroke an arrow has when it names none, and its ink.
pub const STROKE: f64 = 1.5;
pub const INK: &str = "#64748b";

/// Whether an item's fields make it an arrow: a path whose metadata says so.
pub fn is_arrow(fields: &impl Fields) -> bool {
	fields.field("type").and_then(Value::as_str) == Some("path")
		&& fields.field("metadata").and_then(|m| m.get("type")).and_then(Value::as_str) == Some("arrow")
}

/// Anything with fields by name: a scene item's props, a document item's JSON.
pub trait Fields {
	fn field(&self, key: &str) -> Option<&Value>;
}

impl Fields for Map<String, Value> {
	fn field(&self, key: &str) -> Option<&Value> {
		self.get(key)
	}
}

impl Fields for Value {
	fn field(&self, key: &str) -> Option<&Value> {
		self.get(key)
	}
}

impl Fields for crate::tree::Item {
	fn field(&self, key: &str) -> Option<&Value> {
		self.get(key)
	}
}

/// One end of an arrow as written.
#[derive(Clone, Debug, PartialEq)]
pub enum Joint {
	/// An item, with the side it keeps to and the place along it when it keeps to one.
	Item { id: String, side: Option<Side>, along: Option<f64> },
	/// A point of the canvas.
	Point(Pt),
}

impl Joint {
	pub fn read(end: Option<&Value>) -> Option<Joint> {
		let end = end?;
		if let Some(id) = end.get("item").and_then(Value::as_str).filter(|id| !id.is_empty()) {
			let side = end.get("side").and_then(Value::as_str).and_then(side_named);
			let along = end.get("along").and_then(Value::as_f64).filter(|v| v.is_finite());
			return Some(Joint::Item { id: id.to_owned(), side, along: side.and(along) });
		}
		Some(Joint::Point([end.get("x")?.as_f64()?, end.get("y")?.as_f64()?]))
	}

	pub fn item(&self) -> Option<&str> {
		match self {
			Joint::Item { id, .. } => Some(id),
			Joint::Point(_) => None,
		}
	}

	pub fn to_json(&self) -> Value {
		match self {
			Joint::Item { id, side, along } => {
				let mut end = Map::new();
				end.insert("item".into(), json!(id));
				if let Some(side) = side {
					end.insert("side".into(), json!(side_name(*side)));
					if let Some(along) = along {
						end.insert("along".into(), json!(tidy(*along, 1000.0)));
					}
				}
				Value::Object(end)
			}
			Joint::Point([x, y]) => json!({ "x": tidy(*x, 100.0), "y": tidy(*y, 100.0) }),
		}
	}
}

pub fn side_named(name: &str) -> Option<Side> {
	match name {
		"top" => Some(Side::Top),
		"right" => Some(Side::Right),
		"bottom" => Some(Side::Bottom),
		"left" => Some(Side::Left),
		_ => None,
	}
}

pub fn side_name(side: Side) -> &'static str {
	match side {
		Side::Top => "top",
		Side::Right => "right",
		Side::Bottom => "bottom",
		Side::Left => "left",
	}
}

fn tidy(v: f64, to: f64) -> f64 {
	(v * to).round() / to
}

/// An arrow's metadata, read.
#[derive(Clone, Debug, PartialEq)]
pub struct Spec {
	pub start: Joint,
	pub end: Joint,
	pub route: Route,
	pub bend: Option<Bend>,
	pub heads: Heads,
	pub label: Option<String>,
}

impl Spec {
	pub fn read(fields: &impl Fields) -> Option<Spec> {
		if !is_arrow(fields) {
			return None;
		}
		let meta = fields.field("metadata")?;
		let route = match meta.get("route").and_then(Value::as_str) {
			Some("curved") => Route::Curved,
			Some("elbow") => Route::Elbow,
			_ => Route::Straight,
		};
		let bend = match meta.get("bend") {
			Some(Value::Number(turn)) => turn.as_f64().filter(|v| v.is_finite()).map(|v| Bend::Turn(v.clamp(0.0, 1.0))),
			Some(Value::Array(pull)) if pull.len() == 2 => Some(Bend::Pull(pull[0].as_f64()?, pull[1].as_f64()?)),
			_ => None,
		};
		let heads = match meta.get("heads").and_then(Value::as_str) {
			Some("both") => Heads::Both,
			Some("none") => Heads::None,
			_ => Heads::End,
		};
		let label = meta.get("label").and_then(Value::as_str).map(str::trim).filter(|l| !l.is_empty()).map(str::to_owned);
		Some(Spec { start: Joint::read(meta.get("start"))?, end: Joint::read(meta.get("end"))?, route, bend, heads, label })
	}

	/// Whether both ends join an item: only then does dragging the line bend it.
	pub fn joined_both(&self) -> bool {
		self.start.item().is_some() && self.end.item().is_some()
	}
}

/// An arrow as routed now: its line on the canvas and the path it is drawn as.
#[derive(Clone, Debug, PartialEq)]
pub struct Routed {
	pub points: Vec<Pt>,
	pub route: Route,
	pub shape: Shape,
}

impl Routed {
	/// The line cut into short straight pieces, for distances and crossings.
	pub fn samples(&self) -> Vec<Pt> {
		if self.route == Route::Curved && self.points.len() == 4 {
			return (0..=32).map(|i| bezier(&self.points, i as f64 / 32.0)).collect();
		}
		self.points.clone()
	}

	/// How far a point is from the line.
	pub fn distance(&self, x: f64, y: f64) -> f64 {
		let line = self.samples();
		line.windows(2).map(|pair| to_segment([x, y], pair[0], pair[1])).fold(f64::INFINITY, f64::min)
	}

	/// The middle of the line: the curve's middle, an elbow's middle run, or half way along.
	pub fn middle(&self) -> Pt {
		middle_of(&self.points, self.route)
	}

	pub fn first(&self) -> Pt {
		self.points[0]
	}

	pub fn last(&self) -> Pt {
		self.points[self.points.len() - 1]
	}
}

pub fn middle_of(points: &[Pt], route: Route) -> Pt {
	if route == Route::Curved && points.len() == 4 {
		return bezier(points, 0.5);
	}
	if points.len() == 4 {
		return [(points[1][0] + points[2][0]) / 2.0, (points[1][1] + points[2][1]) / 2.0];
	}
	let total: f64 = points.windows(2).map(|p| (p[1][0] - p[0][0]).hypot(p[1][1] - p[0][1])).sum();
	let mut half = total / 2.0;
	for pair in points.windows(2) {
		let l = (pair[1][0] - pair[0][0]).hypot(pair[1][1] - pair[0][1]);
		if half <= l && l > 0.0 {
			return [pair[0][0] + (pair[1][0] - pair[0][0]) * half / l, pair[0][1] + (pair[1][1] - pair[0][1]) * half / l];
		}
		half -= l;
	}
	points[0]
}

pub fn bezier(p: &[Pt], t: f64) -> Pt {
	let u = 1.0 - t;
	let (a, b, c, d) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
	[a * p[0][0] + b * p[1][0] + c * p[2][0] + d * p[3][0], a * p[0][1] + b * p[1][1] + c * p[2][1] + d * p[3][1]]
}

pub fn to_segment(p: Pt, a: Pt, b: Pt) -> f64 {
	let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
	let l = dx * dx + dy * dy;
	let t = if l > 0.0 { (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l).clamp(0.0, 1.0) } else { 0.0 };
	(p[0] - (a[0] + t * dx)).hypot(p[1] - (a[1] + t * dy))
}

/// Routes an arrow from its spec, with `boxes` saying where each item it joins is on the canvas
/// (the upright box round it). An end whose item is not there is None: the arrow cannot be routed.
pub fn route(spec: &Spec, stroke: f64, boxes: &dyn Fn(&str) -> Option<Rect>) -> Option<Routed> {
	let end = |joint: &Joint| -> Option<End> {
		match joint {
			Joint::Item { id, side, along } => Some(End { rect: boxes(id)?, side: *side, along: *along }),
			Joint::Point([x, y]) => Some(End::facing(Rect { x: *x, y: *y, w: 0.0, h: 0.0 })),
		}
	};
	let points = arrows::points(end(&spec.start)?, end(&spec.end)?, spec.route, spec.bend);
	let shape = arrows::shape(&points, stroke, spec.route, spec.heads);
	Some(Routed { points, route: spec.route, shape })
}

/// An arrow's stroke width, as written or the usual one.
pub fn stroke_of(fields: &impl Fields) -> f64 {
	fields.field("strokeWidth").and_then(Value::as_f64).filter(|w| *w > 0.0).unwrap_or(STROKE)
}

/// The fields baking writes, from a routed shape: where the arrow is, with `offset` the canvas
/// point its parent's space starts at (0, 0 at the top level).
pub fn baked(shape: &Shape, offset: Pt) -> [(&'static str, Value); 5] {
	[
		("x", json!(tidy(shape.x - offset[0], 10.0))),
		("y", json!(tidy(shape.y - offset[1], 10.0))),
		("width", json!(shape.width)),
		("height", json!(shape.height)),
		("geometry", json!(shape.geometry)),
	]
}

/// Whether the fields an item has already say what baking would write.
pub fn is_baked(fields: &impl Fields, bake: &[(&'static str, Value); 5]) -> bool {
	bake.iter().all(|(key, want)| match (fields.field(key), want) {
		(Some(Value::Number(have)), Value::Number(want)) => (have.as_f64().unwrap_or(f64::NAN) - want.as_f64().unwrap_or(0.0)).abs() < 0.05,
		(Some(have), want) => have == want,
		(None, _) => false,
	})
}

/// Writes the routed line into a document item's JSON. Answers whether anything changed.
pub fn bake_json(item: &mut Map<String, Value>, routed: &Routed, offset: Pt) -> bool {
	let bake = baked(&routed.shape, offset);
	if is_baked(item, &bake) {
		return false;
	}
	for (key, value) in bake {
		item.insert(key.into(), value);
	}
	true
}

#[cfg(test)]
mod tests {
	use super::*;

	fn boxes(id: &str) -> Option<Rect> {
		match id {
			"a" => Some(Rect { x: 0.0, y: 0.0, w: 100.0, h: 60.0 }),
			"b" => Some(Rect { x: 300.0, y: 0.0, w: 100.0, h: 60.0 }),
			_ => None,
		}
	}

	#[test]
	fn an_arrow_between_two_items_takes_the_facing_sides_and_bakes_its_line() {
		let item = json!({"type":"path","id":"x","metadata":{"type":"arrow","start":{"item":"a"},"end":{"item":"b"}}});
		let spec = Spec::read(&item).unwrap();
		let routed = route(&spec, stroke_of(&item), &boxes).unwrap();
		assert_eq!(routed.points, vec![[100.0, 30.0], [300.0, 30.0]]);
		let mut fields = item.as_object().unwrap().clone();
		assert!(bake_json(&mut fields, &routed, [0.0, 0.0]));
		assert_eq!(fields["x"], json!(98.5));
		assert!(fields["geometry"].as_str().unwrap().starts_with("M1.5 "));
		assert!(!bake_json(&mut fields, &routed, [0.0, 0.0]), "baked twice is no change");
	}

	#[test]
	fn a_free_end_is_a_point_and_a_missing_item_cannot_be_routed() {
		let item = json!({"type":"path","metadata":{"type":"arrow","start":{"item":"a","side":"right"},"end":{"x":200,"y":30}}});
		let routed = route(&Spec::read(&item).unwrap(), 1.5, &boxes).unwrap();
		assert_eq!(routed.points, vec![[100.0, 30.0], [200.0, 30.0]]);
		let gone = json!({"type":"path","metadata":{"type":"arrow","start":{"item":"zz"},"end":{"x":0,"y":0}}});
		assert!(route(&Spec::read(&gone).unwrap(), 1.5, &boxes).is_none());
		assert!(Spec::read(&json!({"type":"path","metadata":{"type":"other"}})).is_none());
	}
}
