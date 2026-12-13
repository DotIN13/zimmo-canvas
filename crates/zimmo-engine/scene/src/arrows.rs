//! The router of arrows: the line from one box to another, and the shape it is drawn as.
//!
//! An arrow joins two boxes (a point is a box with no size). Left to itself it runs from the side
//! of the first that faces the second to the side of the second that faces the first; an end may
//! instead keep to a side it names, at a place along it. The line is straight, curved (a cubic), or
//! an elbow (square turns). `links.rs` routes every link drawn as an arrow through here, at each
//! layout, so an arrow follows both of its items as they move. `tests.rs` holds the router to a
//! thousand cases written by pen's own (`fixtures/arrows.json`), to a tenth of a pixel.

use crate::Rect;

/// The head's length and half-width, per unit of stroke width, with a floor for thin lines.
const HEAD: f64 = 5.0;

pub type Pt = [f64; 2];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
	Straight,
	Curved,
	Elbow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heads {
	End,
	Both,
	None,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
	Top,
	Right,
	Bottom,
	Left,
}

/// How a line is bent away from its plain route: where an elbow turns, from 0 to 1 of the way, or
/// how far a curve's middle is pulled.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Bend {
	Turn(f64),
	Pull(f64, f64),
}

/// One end of an arrow: the box it joins, and the side it keeps to (with how far along it, 0 to 1)
/// when it does not take the side facing the other end.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct End {
	pub rect: Rect,
	pub side: Option<Side>,
	pub along: Option<f64>,
}

impl End {
	/// An end that takes whichever side faces the other.
	pub fn facing(rect: Rect) -> End {
		End { rect, side: None, along: None }
	}
}

/// The line from one end to the other: two points for a straight line, four for a curve (its two
/// controls in the middle), or an elbow's corners.
pub fn points(from: End, to: End, route: Route, bend: Option<Bend>) -> Vec<Pt> {
	let along = |end: &End| end.along.filter(|v| v.is_finite()).map(|v| v.clamp(0.0, 1.0));
	let line = if from.side.is_some() || to.side.is_some() {
		sided(from.rect, to.rect, route, from.side, to.side, along(&from), along(&to), bend)
	} else {
		auto(from.rect, to.rect, route, bend)
	};
	pulled(line, route, bend)
}

/// A curve's middle pulled by a `[dx, dy]` bend: both controls move by 4/3 of the pull.
fn pulled(points: Vec<Pt>, route: Route, bend: Option<Bend>) -> Vec<Pt> {
	let Some(Bend::Pull(bx, by)) = bend else { return points };
	if route != Route::Curved {
		return points;
	}
	let (p, q) = (points[0], points[points.len() - 1]);
	let controls = if points.len() == 4 {
		[points[1], points[2]]
	} else {
		[[p[0] + (q[0] - p[0]) / 3.0, p[1] + (q[1] - p[1]) / 3.0], [p[0] + (q[0] - p[0]) * 2.0 / 3.0, p[1] + (q[1] - p[1]) * 2.0 / 3.0]]
	};
	let k = 4.0 / 3.0;
	vec![p, [controls[0][0] + bx * k, controls[0][1] + by * k], [controls[1][0] + bx * k, controls[1][1] + by * k], q]
}

fn side_point(b: Rect, side: Side, at: f64) -> Pt {
	match side {
		Side::Top => [b.x + b.w * at, b.y],
		Side::Bottom => [b.x + b.w * at, b.y + b.h],
		Side::Left => [b.x, b.y + b.h * at],
		Side::Right => [b.x + b.w, b.y + b.h * at],
	}
}

fn normal(side: Side) -> Pt {
	match side {
		Side::Top => [0.0, -1.0],
		Side::Right => [1.0, 0.0],
		Side::Bottom => [0.0, 1.0],
		Side::Left => [-1.0, 0.0],
	}
}

/// The side of `b` that faces a point: across when the point is further across than down.
fn facing(b: Rect, toward: Pt) -> Side {
	let dx = toward[0] - (b.x + b.w / 2.0);
	let dy = toward[1] - (b.y + b.h / 2.0);
	if dx.abs() * b.h.max(1.0) >= dy.abs() * b.w.max(1.0) {
		if dx >= 0.0 { Side::Right } else { Side::Left }
	} else if dy >= 0.0 {
		Side::Bottom
	} else {
		Side::Top
	}
}

#[allow(clippy::too_many_arguments)]
fn sided(a: Rect, b: Rect, route: Route, a_side: Option<Side>, b_side: Option<Side>, from_at: Option<f64>, to_at: Option<f64>, bend: Option<Bend>) -> Vec<Pt> {
	// An end's `at` counts only on the side it keeps to: a side chosen for it moves as things move.
	let a_at = if a_side.is_some() { from_at.unwrap_or(0.5) } else { 0.5 };
	let b_at = if b_side.is_some() { to_at.unwrap_or(0.5) } else { 0.5 };
	let sa = a_side.unwrap_or_else(|| {
		facing(
			a,
			match b_side {
				Some(s) => side_point(b, s, b_at),
				None => [b.x + b.w / 2.0, b.y + b.h / 2.0],
			},
		)
	});
	let sb = b_side.unwrap_or_else(|| facing(b, side_point(a, sa, a_at)));
	let p = if a.w == 0.0 && a.h == 0.0 { [a.x, a.y] } else { side_point(a, sa, a_at) };
	let q = if b.w == 0.0 && b.h == 0.0 { [b.x, b.y] } else { side_point(b, sb, b_at) };
	let turn = if let Some(Bend::Turn(t)) = bend { t } else { 0.5 };
	match route {
		Route::Straight => vec![p, q],
		Route::Curved => {
			let (na, nb) = (normal(sa), normal(sb));
			let reach = 24f64.max((q[0] - p[0]).hypot(q[1] - p[1]) / 3.0);
			vec![p, [p[0] + na[0] * reach, p[1] + na[1] * reach], [q[0] + nb[0] * reach, q[1] + nb[1] * reach], q]
		}
		Route::Elbow => {
			let across = |s: Side| matches!(s, Side::Left | Side::Right);
			if across(sa) && across(sb) {
				let mid = p[0] + (q[0] - p[0]) * turn;
				if p[1] == q[1] { vec![p, q] } else { vec![p, [mid, p[1]], [mid, q[1]], q] }
			} else if !across(sa) && !across(sb) {
				let mid = p[1] + (q[1] - p[1]) * turn;
				if p[0] == q[0] { vec![p, q] } else { vec![p, [p[0], mid], [q[0], mid], q] }
			} else if across(sa) {
				vec![p, [q[0], p[1]], q]
			} else {
				vec![p, [p[0], q[1]], q]
			}
		}
	}
}

/// From the edge of `a` that faces `b` to the edge of `b` that faces `a`.
fn auto(a: Rect, b: Rect, route: Route, bend: Option<Bend>) -> Vec<Pt> {
	let turn = if let Some(Bend::Turn(t)) = bend { t } else { 0.5 };
	let curve = |start: Pt, end: Pt, across: bool| -> Vec<Pt> {
		let reach = 24f64.max(if across { (end[0] - start[0]).abs() } else { (end[1] - start[1]).abs() } / 2.0);
		let sign = |v: f64| {
			if v > 0.0 {
				1.0
			} else if v < 0.0 {
				-1.0
			} else {
				1.0
			}
		};
		let s = if across { sign(end[0] - start[0]) } else { sign(end[1] - start[1]) };
		let c1 = if across { [start[0] + s * reach, start[1]] } else { [start[0], start[1] + s * reach] };
		let c2 = if across { [end[0] - s * reach, end[1]] } else { [end[0], end[1] - s * reach] };
		vec![start, c1, c2, end]
	};
	let ac = [a.x + a.w / 2.0, a.y + a.h / 2.0];
	let bc = [b.x + b.w / 2.0, b.y + b.h / 2.0];
	let (dx, dy) = (bc[0] - ac[0], bc[1] - ac[1]);
	let gap_x = (b.x - (a.x + a.w)).max(a.x - (b.x + b.w));
	let gap_y = (b.y - (a.y + a.h)).max(a.y - (b.y + b.h));
	let shared = |a0: f64, a1: f64, b0: f64, b1: f64| -> Option<f64> {
		let (lo, hi) = (a0.max(b0), a1.min(b1));
		(hi > lo).then(|| (lo + hi) / 2.0)
	};
	if gap_x >= gap_y {
		let level = shared(a.y, a.y + a.h, b.y, b.y + b.h);
		let start = [if dx >= 0.0 { a.x + a.w } else { a.x }, level.unwrap_or(ac[1])];
		let end = [if dx >= 0.0 { b.x } else { b.x + b.w }, level.unwrap_or(bc[1])];
		if route == Route::Curved && start[1] != end[1] {
			return curve(start, end, true);
		}
		if route != Route::Elbow || start[1] == end[1] {
			return vec![start, end];
		}
		let mid = start[0] + (end[0] - start[0]) * turn;
		return vec![start, [mid, start[1]], [mid, end[1]], end];
	}
	let column = shared(a.x, a.x + a.w, b.x, b.x + b.w);
	let start = [column.unwrap_or(ac[0]), if dy >= 0.0 { a.y + a.h } else { a.y }];
	let end = [column.unwrap_or(bc[0]), if dy >= 0.0 { b.y } else { b.y + b.h }];
	if route == Route::Curved && start[0] != end[0] {
		return curve(start, end, false);
	}
	if route != Route::Elbow || start[0] == end[0] {
		return vec![start, end];
	}
	let mid = start[1] + (end[1] - start[1]) * turn;
	vec![start, [start[0], mid], [end[0], mid], end]
}

/// An arrow as a path: its corner on the canvas, its size and its geometry from that corner.
#[derive(Clone, Debug, PartialEq)]
pub struct Shape {
	pub x: f64,
	pub y: f64,
	pub width: f64,
	pub height: f64,
	pub geometry: String,
}

/// How long an arrow's head is for a line `stroke` wide.
pub fn head_size(stroke: f64) -> f64 {
	8f64.max(stroke * HEAD)
}

/// A line through `points` with its heads: the line first, then each head.
pub fn shape(points: &[Pt], stroke: f64, route: Route, heads: Heads) -> Shape {
	let head = head_size(stroke);
	let curved = route == Route::Curved && points.len() == 4;
	let mut arms: Vec<[Pt; 3]> = Vec::new();
	if heads != Heads::None {
		arms.push(head_points(points, head));
	}
	if heads == Heads::Both {
		let back: Vec<Pt> = points.iter().rev().copied().collect();
		arms.push(head_points(&back, head));
	}
	let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
	for p in points.iter().chain(arms.iter().flatten()) {
		min_x = min_x.min(p[0]);
		min_y = min_y.min(p[1]);
		max_x = max_x.max(p[0]);
		max_y = max_y.max(p[1]);
	}
	let pad = stroke;
	let (min_x, min_y, max_x, max_y) = (min_x - pad, min_y - pad, max_x + pad, max_y + pad);
	let local = |p: Pt| format!("{} {}", num(round(p[0] - min_x)), num(round(p[1] - min_y)));
	let mut geometry = if curved {
		format!("M{} C{} {} {}", local(points[0]), local(points[1]), local(points[2]), local(points[3]))
	} else {
		format!("M{}", points.iter().map(|p| local(*p)).collect::<Vec<_>>().join(" L"))
	};
	for [a, b, c] in &arms {
		geometry.push_str(&format!(" M{} L{} L{}", local(*a), local(*b), local(*c)));
	}
	Shape { x: round(min_x), y: round(min_y), width: round(max_x - min_x), height: round(max_y - min_y), geometry }
}

/// The chevron at the end of the last segment: one arm, the tip, the other arm.
pub fn head_points(points: &[Pt], head: f64) -> [Pt; 3] {
	let tip = points[points.len() - 1];
	let from = points[points.len() - 2];
	let len = (tip[0] - from[0]).hypot(tip[1] - from[1]);
	let len = if len == 0.0 { 1.0 } else { len };
	let (ux, uy) = ((tip[0] - from[0]) / len, (tip[1] - from[1]) / len);
	let back = [tip[0] - ux * head, tip[1] - uy * head];
	let half = head * 0.6;
	[[back[0] - uy * half, back[1] + ux * half], tip, [back[0] + uy * half, back[1] - ux * half]]
}

/// JavaScript's `Math.round(n * 10) / 10`: halves go up, toward positive infinity.
pub fn round(n: f64) -> f64 {
	(n * 10.0 + 0.5).floor() / 10.0
}

/// A number as JavaScript writes it in a template string (`-0` is `0`).
fn num(n: f64) -> String {
	if n == 0.0 { "0".into() } else { format!("{n}") }
}
