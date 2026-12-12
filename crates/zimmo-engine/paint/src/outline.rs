//! A canvas's outline, and the boxes a tile on Home is drawn from it as (spec C.7).
//!
//! The core works an outline out for every canvas: the window the canvas is seen through, and a
//! box for each item in it. A portal shows that window whole: laid contained and centred in the
//! tile's picture area, with every box at its place in it. A box is its item's own hue at one
//! lightness and one strength, or a quiet grey when the item has no colour of its own, so a tile
//! reads as one palette.
//!
//! [`place`] is the one answer to where the window lies in a tile. The painter draws by it and the
//! page works its cameras out from it, so a point of the canvas has one place on Home.

use crate::list::{Affine, Align, Clip, Color, Op, Paint, Shape};
use engine_scene::Rect;
use serde_json::Value;

/// What a box stands for, which decides how it is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BoxKind {
	Card,
	App,
	Note,
	Text,
	Image,
	Shape,
	Frame,
	Line,
}

impl BoxKind {
	/// The kind an outline names; a name not known is a plain box.
	fn named(name: &str) -> BoxKind {
		match name {
			"card" => BoxKind::Card,
			"app" => BoxKind::App,
			"note" => BoxKind::Note,
			"text" => BoxKind::Text,
			"image" => BoxKind::Image,
			"frame" => BoxKind::Frame,
			"line" => BoxKind::Line,
			_ => BoxKind::Shape,
		}
	}
}

/// One item of a canvas as its outline holds it: its box in 1/65535 of the window (across for `x`
/// and `width`, down for `y` and `height`), its kind, and its hue in degrees when it has a colour.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OutlineBox {
	pub x: u16,
	pub y: u16,
	pub width: u16,
	pub height: u16,
	pub kind: BoxKind,
	pub hue: Option<u16>,
}

/// A canvas's outline: its window in its own units, and its boxes in the order they are drawn.
#[derive(Clone, Debug, PartialEq)]
pub struct Outline {
	pub window: Rect,
	pub boxes: Vec<OutlineBox>,
}

/// The parts a window is cut into along each side.
const PARTS: f64 = 65535.0;

impl Outline {
	/// An outline as the API writes one: `{ window: { x, y, width, height }, boxes: [[x, y, width,
	/// height, kind, hue]] }`, a hue of -1 for none. None for a window with no size; a box that is
	/// not written so is left out.
	pub fn from_json(value: &Value) -> Option<Outline> {
		let side = |key: &str| value.get("window")?.get(key)?.as_f64().filter(|number| number.is_finite());
		let window = Rect { x: side("x")?, y: side("y")?, w: side("width")?, h: side("height")? };
		if window.w <= 0.0 || window.h <= 0.0 {
			return None;
		}
		let part = |number: &Value| number.as_f64().map(|number| number.clamp(0.0, PARTS).round() as u16);
		let boxes = value
			.get("boxes")
			.and_then(Value::as_array)
			.into_iter()
			.flatten()
			.filter_map(|written| {
				let written = written.as_array()?;
				let hue = written.get(5).and_then(Value::as_f64).filter(|hue| *hue >= 0.0).map(|hue| (hue.round() as u32 % 360) as u16);
				Some(OutlineBox {
					x: part(written.first()?)?,
					y: part(written.get(1)?)?,
					width: part(written.get(2)?)?,
					height: part(written.get(3)?)?,
					kind: BoxKind::named(written.get(4)?.as_str()?),
					hue,
				})
			})
			.collect();
		Some(Outline { window, boxes })
	}
}

/// Where a canvas's window lies in a tile: its top-left corner from the corner of the tile's
/// picture area, and how many of the tile's units one unit of that canvas takes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
	pub x: f64,
	pub y: f64,
	pub scale: f64,
}

/// A window laid in a picture area `width` by `height`: whole, as large as fits, in the middle.
/// None when the area or the window has no size.
pub fn place(window: &Rect, width: f64, height: f64) -> Option<Place> {
	if !(width > 0.0 && height > 0.0 && window.w > 0.0 && window.h > 0.0) {
		return None;
	}
	let scale = (width / window.w).min(height / window.h);
	Some(Place { x: (width - window.w * scale) / 2.0, y: (height - window.h * scale) / 2.0, scale })
}

/// An OKLCH colour (lightness 0 to 1, chroma, hue in degrees) as sRGB red, green and blue, 0 to 1.
/// A colour sRGB cannot show is clamped to what it can.
pub fn oklch_to_srgb(lightness: f64, chroma: f64, hue: f64) -> [f32; 3] {
	let (a, b) = (chroma * hue.to_radians().cos(), chroma * hue.to_radians().sin());
	let long = (lightness + 0.3963377774 * a + 0.2158037573 * b).powi(3);
	let medium = (lightness - 0.1055613458 * a - 0.0638541728 * b).powi(3);
	let short = (lightness - 0.0894841775 * a - 1.2914855480 * b).powi(3);
	let linear = [
		4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
		-1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
		-0.0041960863 * long - 0.7034186147 * medium + 1.7076147010 * short,
	];
	linear.map(|light| {
		let light = light.clamp(0.0, 1.0);
		(if light <= 0.0031308 { 12.92 * light } else { 1.055 * light.powf(1.0 / 2.4) - 0.055 }) as f32
	})
}

/// The hue of the grey a box with no colour of its own is drawn in, and of every grey mark.
const GREY_HUE: f64 = 260.0;
/// A stripe is this share of its box's height, and at most this share of the window's width; a
/// box less than `STRIPE_LEAST` of the window's width tall has none.
const STRIPE_SHARE: f64 = 0.14;
const STRIPE_MOST: f64 = 0.007;
const STRIPE_LEAST: f64 = 0.014;
/// A box's corners are this share of its width, and at most this share of the window's width.
const CORNER_SHARE: f64 = 0.08;
const CORNER_MOST: f64 = 0.005;
/// The bar a text is drawn as is this share of its box's height.
const TEXT_BAR: f64 = 0.56;
/// A line whose box is thinner than this many of the tile's units either way is filled; a wider
/// one is drawn as its box's outline.
const LINE_THIN: f64 = 6.0;
/// A thin mark's width in screen pixels: a line's, and a frame's edge.
const HAIR: f32 = 1.2;
/// A box smaller than this many target pixels either way is not drawn: it could not be seen.
const LEAST_SEEN: f64 = 0.25;

/// The colours boxes are drawn in, in one scheme.
struct Colours {
	dark: bool,
	grey: [f32; 3],
}

impl Colours {
	fn of(dark: bool) -> Colours {
		Colours { dark, grey: oklch_to_srgb(if dark { 0.62 } else { 0.60 }, 0.02, GREY_HUE) }
	}

	/// A box's own colour: its hue at the scheme's one lightness and strength, or the quiet grey.
	fn fill(&self, hue: Option<u16>) -> [f32; 3] {
		match (hue, self.dark) {
			(Some(hue), false) => oklch_to_srgb(0.77, 0.12, hue as f64),
			(Some(hue), true) => oklch_to_srgb(0.62, 0.12, hue as f64),
			(None, false) => oklch_to_srgb(0.90, 0.012, GREY_HUE),
			(None, true) => oklch_to_srgb(0.36, 0.012, GREY_HUE),
		}
	}

	/// The stripe along the top of a card's or an app's box.
	fn stripe(&self, hue: Option<u16>) -> [f32; 3] {
		match (hue, self.dark) {
			(Some(hue), false) => oklch_to_srgb(0.66, 0.15, hue as f64),
			(Some(hue), true) => oklch_to_srgb(0.50, 0.15, hue as f64),
			(None, false) => oklch_to_srgb(0.82, 0.014, GREY_HUE),
			(None, true) => oklch_to_srgb(0.44, 0.014, GREY_HUE),
		}
	}
}

fn solid(colour: [f32; 3], opacity: f32) -> Paint {
	Paint::Solid(Color::straight([colour[0], colour[1], colour[2], 1.0], opacity))
}

/// A tile's boxes, cut to its picture area. `area` is that area, with its corner at the origin of
/// `transform`; `pixel` is how many target pixels a screen pixel takes, for marks a set number of
/// screen pixels wide; `seen` is the part of the target that shows (left, top, right, bottom),
/// when what lies outside it need not be drawn.
pub fn paint(outline: &Outline, dark: bool, area: Shape, transform: Affine, pixel: f32, seen: Option<[f32; 4]>, ops: &mut Vec<Op>) {
	let Some(place) = place(&outline.window, area.w as f64, area.h as f64) else { return };
	let colours = Colours::of(dark);
	// the window's width in the tile's units, which a stripe and a corner are held to
	let wide = outline.window.w * place.scale;
	let (across, down) = (wide / PARTS, outline.window.h * place.scale / PARTS);
	let zoom = transform.scale_factor().max(1e-6) as f64;
	let hair = (HAIR * pixel) as f64 / zoom;
	let start = ops.len();
	ops.push(Op::PushClip(Clip { shape: area, transform }));
	for held in &outline.boxes {
		let (mut x, mut y) = (place.x + held.x as f64 * across, place.y + held.y as f64 * down);
		let (mut w, mut h) = (held.width as f64 * across, held.height as f64 * down);
		if held.kind == BoxKind::Line {
			// a line straight across or straight down has a box with no thickness: it is drawn a hair thick
			if w < hair {
				(x, w) = (x - (hair - w) / 2.0, hair);
			}
			if h < hair {
				(y, h) = (y - (hair - h) / 2.0, hair);
			}
		} else if w * zoom < LEAST_SEEN || h * zoom < LEAST_SEEN {
			continue;
		}
		let at = transform.then(&Affine::translate(x as f32, y as f32));
		if seen.is_some_and(|seen| out_of(&at, w as f32, h as f32, seen)) {
			continue;
		}
		let rounded = |w: f64, h: f64| {
			let radius = (CORNER_SHARE * w).min(CORNER_MOST * wide).min(w / 2.0).min(h / 2.0).max(0.0) as f32;
			Shape { w: w as f32, h: h as f32, radii: [radius; 4], ellipse: false }
		};
		let shape = rounded(w, h);
		let filled = |paint: Paint| Op::Shape { shape, transform: at, paint, stroke: None };
		let edged = |paint: Paint| Op::Shape { shape, transform: at, paint, stroke: Some((hair as f32, Align::Inside)) };
		match held.kind {
			BoxKind::Card | BoxKind::App => {
				ops.push(filled(solid(colours.fill(held.hue), 1.0)));
				if h >= STRIPE_LEAST * wide {
					// the stripe follows the box's own top corners: a band cut to the box
					let band = Shape { w: w as f32, h: (STRIPE_SHARE * h).min(STRIPE_MOST * wide) as f32, radii: [0.0; 4], ellipse: false };
					ops.push(Op::PushClip(Clip { shape, transform: at }));
					ops.push(Op::Shape { shape: band, transform: at, paint: solid(colours.stripe(held.hue), 1.0), stroke: None });
					ops.push(Op::PopClip);
				}
			}
			BoxKind::Text => {
				let bar = h * TEXT_BAR;
				let middle = transform.then(&Affine::translate(x as f32, (y + (h - bar) / 2.0) as f32));
				ops.push(Op::Shape { shape: rounded(w, bar), transform: middle, paint: solid(colours.grey, 0.55), stroke: None });
			}
			BoxKind::Line if w < LINE_THIN || h < LINE_THIN => ops.push(filled(solid(colours.grey, 0.5))),
			BoxKind::Line => ops.push(edged(solid(colours.grey, 0.5))),
			BoxKind::Frame => {
				if held.hue.is_some() {
					ops.push(filled(solid(colours.fill(held.hue), 0.25)));
				}
				ops.push(edged(solid(colours.grey, 0.3)));
			}
			BoxKind::Note | BoxKind::Image | BoxKind::Shape => ops.push(filled(solid(colours.fill(held.hue), 1.0))),
		}
	}
	// nothing to cut: no clip either
	if ops.len() == start + 1 {
		ops.pop();
	} else {
		ops.push(Op::PopClip);
	}
}

/// Whether a box `w` by `h` at `at` lies wholly outside the part of the target that shows.
fn out_of(at: &Affine, w: f32, h: f32, seen: [f32; 4]) -> bool {
	let corners = [(0.0, 0.0), (w, 0.0), (0.0, h), (w, h)].map(|(x, y)| at.apply(x, y));
	let least = |pick: fn(&(f32, f32)) -> f32| corners.iter().map(pick).fold(f32::INFINITY, f32::min);
	let most = |pick: fn(&(f32, f32)) -> f32| corners.iter().map(pick).fold(f32::NEG_INFINITY, f32::max);
	most(|corner| corner.0) < seen[0] || most(|corner| corner.1) < seen[1] || least(|corner| corner.0) > seen[2] || least(|corner| corner.1) > seen[3]
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	fn close(colour: [f32; 3], bytes: [f64; 3]) -> bool {
		colour.iter().zip(bytes).all(|(channel, byte)| (*channel as f64 * 255.0 - byte).abs() < 0.6)
	}

	#[test]
	fn oklch_becomes_srgb() {
		assert!(close(oklch_to_srgb(1.0, 0.0, 0.0), [255.0, 255.0, 255.0]));
		assert!(close(oklch_to_srgb(0.0, 0.0, 0.0), [0.0, 0.0, 0.0]));
		// CSS steelblue, #4682b4, and the primaries at the gamut's own corners
		assert!(close(oklch_to_srgb(0.588, 0.09934, 245.74), [70.0, 130.0, 180.0]), "{:?}", oklch_to_srgb(0.588, 0.09934, 245.74));
		assert!(close(oklch_to_srgb(0.452014, 0.313214, 264.052), [0.0, 0.0, 255.0]));
		assert!(close(oklch_to_srgb(0.627955, 0.257683, 29.2339), [255.0, 0.0, 0.0]));
		assert!(close(oklch_to_srgb(0.59987, 0.0, 0.0), [128.0, 128.0, 128.0]));
		// past what sRGB can show: held to it, never out of range
		assert_eq!(oklch_to_srgb(0.66, 0.15, 100.0)[2], 0.0);
		assert!(oklch_to_srgb(0.9, 0.4, 150.0).iter().all(|channel| (0.0..=1.0).contains(channel)));
	}

	#[test]
	fn a_box_is_its_hue_at_one_lightness_or_a_quiet_grey() {
		let (light, dark) = (Colours::of(false), Colours::of(true));
		assert!(close(light.fill(Some(250)), [118.4, 185.55, 253.79]));
		assert!(close(dark.fill(Some(250)), [72.09, 138.27, 203.34]));
		assert!(close(light.fill(None), [217.39, 222.28, 230.16]));
		assert!(close(dark.fill(None), [57.45, 61.33, 67.58]));
		assert!(close(light.grey, [121.33, 128.67, 140.51]));
		assert_ne!(light.stripe(Some(250)), light.fill(Some(250)));
	}

	#[test]
	fn a_window_is_laid_whole_in_the_middle_of_the_area() {
		let window = Rect { x: -200.0, y: 50.0, w: 1600.0, h: 1000.0 };
		// a wider area: the window fills its height, with a band left and right
		assert_eq!(place(&window, 800.0, 400.0), Some(Place { x: 80.0, y: 0.0, scale: 0.4 }));
		// a taller one: bands above and below
		assert_eq!(place(&window, 640.0, 500.0), Some(Place { x: 0.0, y: 50.0, scale: 0.4 }));
		assert_eq!(place(&window, 640.0, 400.0), Some(Place { x: 0.0, y: 0.0, scale: 0.4 }));
		assert_eq!(place(&window, 0.0, 400.0), None);
		assert_eq!(place(&Rect { x: 0.0, y: 0.0, w: 0.0, h: 10.0 }, 640.0, 400.0), None);
	}

	#[test]
	fn an_outline_is_read_as_the_api_writes_it() {
		let outline = Outline::from_json(&json!({ "canvas": "plan", "version": "7", "window": { "x": -800, "y": -500, "width": 1600, "height": 1000 },
			"boxes": [[0, 0, 65535, 32768, "card", 210], [100, 200, 300, 400, "text", -1], [1, 2, 3, 4, "blob", 725], ["no"], [1, 2, 3]] }))
		.unwrap();
		assert_eq!(outline.window, Rect { x: -800.0, y: -500.0, w: 1600.0, h: 1000.0 });
		assert_eq!(
			outline.boxes,
			[
				OutlineBox { x: 0, y: 0, width: 65535, height: 32768, kind: BoxKind::Card, hue: Some(210) },
				OutlineBox { x: 100, y: 200, width: 300, height: 400, kind: BoxKind::Text, hue: None },
				OutlineBox { x: 1, y: 2, width: 3, height: 4, kind: BoxKind::Shape, hue: Some(5) },
			]
		);
		assert_eq!(Outline::from_json(&json!({ "window": { "x": 0, "y": 0, "width": 0, "height": 10 }, "boxes": [] })), None);
		assert_eq!(Outline::from_json(&json!({ "boxes": [] })), None);
	}

	/// An outline with a 1600 by 1000 window and these boxes, painted in an area 640 by 400 (so a
	/// unit of the canvas is 0.4 of the tile's) at the target's origin.
	fn painted(boxes: Value, dark: bool) -> Vec<Op> {
		let outline = Outline::from_json(&json!({ "window": { "x": 0, "y": 0, "width": 1600, "height": 1000 }, "boxes": boxes })).unwrap();
		let mut ops = Vec::new();
		paint(&outline, dark, Shape { w: 640.0, h: 400.0, radii: [12.0, 12.0, 0.0, 0.0], ellipse: false }, Affine::IDENTITY, 1.0, None, &mut ops);
		ops
	}

	fn shape_of(op: &Op) -> (f32, f32, f32, f32, f32) {
		let Op::Shape { shape, transform, .. } = op else { panic!("{op:?}") };
		(transform.0[4], transform.0[5], shape.w, shape.h, shape.radii[0])
	}

	fn colour_of(op: &Op) -> [f32; 4] {
		let Op::Shape { paint: Paint::Solid(colour), .. } = op else { panic!("{op:?}") };
		colour.0
	}

	fn near(a: (f32, f32, f32, f32, f32), b: (f32, f32, f32, f32, f32)) -> bool {
		[(a.0, b.0), (a.1, b.1), (a.2, b.2), (a.3, b.3), (a.4, b.4)].iter().all(|(a, b)| (a - b).abs() < 0.01)
	}

	#[test]
	fn a_card_is_its_box_with_a_stripe_along_its_top() {
		// half the window across from its middle, a fifth down: 800 by 200 of the canvas at 400, 100
		let ops = painted(json!([[16384, 6554, 32768, 13107, "card", 250]]), false);
		assert!(matches!(ops.first(), Some(Op::PushClip(clip)) if clip.shape.w == 640.0 && clip.shape.radii == [12.0, 12.0, 0.0, 0.0]));
		assert!(matches!(ops.last(), Some(Op::PopClip)));
		// its corners are 0.5% of the window's width, the lesser of that and 8% of its own
		assert!(near(shape_of(&ops[1]), (160.0, 40.0, 320.0, 80.0, 3.2)), "{:?}", shape_of(&ops[1]));
		assert!(close([colour_of(&ops[1])[0], colour_of(&ops[1])[1], colour_of(&ops[1])[2]], [118.4, 185.55, 253.79]));
		// the stripe: 0.7% of the window's width, the lesser of that and 14% of the box's height, cut to the box
		assert!(matches!((&ops[1], &ops[2]), (Op::Shape { shape, transform, .. }, Op::PushClip(clip)) if clip.shape == *shape && clip.transform == *transform));
		assert!(near(shape_of(&ops[3]), (160.0, 40.0, 320.0, 4.48, 0.0)), "{:?}", shape_of(&ops[3]));
		assert_eq!(colour_of(&ops[3])[..3], oklch_to_srgb(0.66, 0.15, 250.0));
		assert_eq!(ops.len(), 6);
		// a box under 1.4% of the window's width tall has no stripe; an app's is drawn as a card's
		let low = painted(json!([[0, 0, 32768, 550, "app", -1]]), true);
		assert_eq!(low.len(), 3);
		assert_eq!(colour_of(&low[1])[..3], oklch_to_srgb(0.36, 0.012, 260.0));
		// a short card's stripe is 14% of its height
		let short = painted(json!([[0, 0, 32768, 2000, "card", -1]]), false);
		let height = 2000.0 / 65535.0 * 400.0;
		assert!(near(shape_of(&short[3]), (0.0, 0.0, 320.0, 0.14 * height, 0.0)), "{:?}", shape_of(&short[3]));
		assert_eq!(colour_of(&short[3])[..3], oklch_to_srgb(0.82, 0.014, 260.0));
	}

	#[test]
	fn each_kind_of_box_is_drawn_its_own_way_in_the_order_given() {
		let ops = painted(
			json!([
				[0, 0, 65535, 65535, "frame", 30],
				[0, 0, 65535, 65535, "frame", -1],
				[6554, 6554, 16384, 6554, "text", 120],
				[6554, 32768, 16384, 0, "line", -1],
				[32768, 32768, 16384, 16384, "line", -1],
				[0, 49151, 6554, 6554, "note", 90],
				[6554, 49151, 6554, 6554, "image", -1],
				[13107, 49151, 6554, 6554, "shape", 200]
			]),
			false,
		);
		let grey = oklch_to_srgb(0.60, 0.02, 260.0);
		let tinted = |colour: [f32; 3], opacity: f32| Color::straight([colour[0], colour[1], colour[2], 1.0], opacity).0;
		let stroke = |op: &Op| if let Op::Shape { stroke, .. } = op { *stroke } else { None };
		// a frame with a hue: a wash of it, and a grey edge; with none, the edge alone
		assert_eq!((colour_of(&ops[1]), stroke(&ops[1])), (tinted(oklch_to_srgb(0.77, 0.12, 30.0), 0.25), None));
		assert_eq!((colour_of(&ops[2]), stroke(&ops[2])), (tinted(grey, 0.3), Some((1.2, Align::Inside))));
		assert_eq!((colour_of(&ops[3]), stroke(&ops[3])), (tinted(grey, 0.3), Some((1.2, Align::Inside))));
		// a text: a grey bar 56% of its height in the middle of it, whatever its hue
		assert!(near(shape_of(&ops[4]), (64.0, 40.0 + 40.0 * 0.22, 160.0, 22.4, 3.2)), "{:?}", shape_of(&ops[4]));
		assert_eq!(colour_of(&ops[4]), tinted(grey, 0.55));
		// a line with no thickness is filled, a hair thick about where it lies; a wide one is its box's outline
		assert!(near(shape_of(&ops[5]), (64.0, 200.0 - 0.6, 160.0, 1.2, 0.6)), "{:?}", shape_of(&ops[5]));
		assert_eq!((colour_of(&ops[5]), stroke(&ops[5])), (tinted(grey, 0.5), None));
		assert_eq!((colour_of(&ops[6]), stroke(&ops[6])), (tinted(grey, 0.5), Some((1.2, Align::Inside))));
		// a note, an image and a shape are plain boxes
		let plain: Vec<[f32; 4]> = ops[7..10].iter().map(colour_of).collect();
		assert_eq!(
			plain,
			[tinted(oklch_to_srgb(0.77, 0.12, 90.0), 1.0), tinted(oklch_to_srgb(0.90, 0.012, 260.0), 1.0), tinted(oklch_to_srgb(0.77, 0.12, 200.0), 1.0)]
		);
		assert_eq!(ops.len(), 11);
	}

	#[test]
	fn what_cannot_be_seen_is_not_drawn() {
		let boxes = json!([[0, 0, 6554, 6554, "note", 10], [58981, 58981, 6554, 6554, "note", 10], [30000, 30000, 10, 20, "note", 10]]);
		let outline = Outline::from_json(&json!({ "window": { "x": 0, "y": 0, "width": 1600, "height": 1000 }, "boxes": boxes })).unwrap();
		let area = Shape { w: 640.0, h: 400.0, radii: [0.0; 4], ellipse: false };
		let count = |transform: Affine, seen: Option<[f32; 4]>| {
			let mut ops = Vec::new();
			paint(&outline, false, area, transform, 1.0, seen, &mut ops);
			ops.iter().filter(|op| matches!(op, Op::Shape { .. })).count()
		};
		// the third is a tenth of a unit across: under a quarter of a pixel until the tile is drawn large
		assert_eq!(count(Affine::IDENTITY, None), 2);
		assert_eq!(count(Affine::scale(4.0), None), 3);
		// only the first lies in the part of the target that shows
		assert_eq!(count(Affine::IDENTITY, Some([0.0, 0.0, 100.0, 100.0])), 1);
		// nothing to draw: nothing at all, not even the cut
		let mut ops = Vec::new();
		paint(&outline, false, area, Affine::IDENTITY, 1.0, Some([-50.0, -50.0, -10.0, -10.0]), &mut ops);
		assert!(ops.is_empty());
	}
}
