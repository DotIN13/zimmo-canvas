//! Where the canvas is looked at from, and how the wheel, a pinch and a thrown pan move it.
//!
//! The camera is the canvas point at the screen's top-left corner and the screen pixels a canvas
//! unit takes. The wheel pans; with ⌘ or Ctrl held, or as a trackpad pinch, it zooms about the
//! pointer. A pan let go while moving coasts to a stop. The limits and the feel are the rules'
//! (`rules/devices.json`, under "camera"), read once.

use engine_scene::Rect;
use serde_json::Value;
use std::sync::OnceLock;

pub use engine_edit::Camera;

/// The camera's limits and feel.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Feel {
	pub min_zoom: f64,
	pub max_zoom: f64,
	/// Wheel units for the zoom to grow e times: a mouse wheel with ⌘ held, and a pinch.
	pub wheel_travel: f64,
	pub pinch_travel: f64,
	/// The most one wheel event multiplies the zoom by: a mouse notch is one large step, a pinch many small ones.
	pub max_step: f64,
	/// A coast's speed falls to 1/e in this many milliseconds, and stops under this many pixels a millisecond.
	pub coast_tau: f64,
	pub coast_stop: f64,
	/// The zoom is at rest this many milliseconds after it last changed: tiles are painted at the exact scale then.
	pub rest_after: f64,
}

impl Feel {
	/// The feel the rules give.
	pub fn rules() -> Feel {
		static RULES: OnceLock<Feel> = OnceLock::new();
		*RULES.get_or_init(|| {
			let rules: Value = serde_json::from_str(include_str!("../../../../rules/devices.json")).unwrap_or(Value::Null);
			let number = |key: &str, fallback: f64| rules.get("camera").and_then(|camera| camera.get(key)).and_then(Value::as_f64).unwrap_or(fallback);
			Feel {
				min_zoom: number("minZoom", 0.02),
				max_zoom: number("maxZoom", 8.0),
				wheel_travel: number("wheelTravel", 80.0),
				pinch_travel: number("pinchTravel", 64.0),
				max_step: number("maxStep", 1.3),
				coast_tau: number("coastTau", 325.0),
				coast_stop: number("coastStop", 0.01),
				rest_after: number("restAfter", 150.0),
			}
		})
	}

	/// A camera within the limits: a zoom between the least and the most, and numbers that are numbers.
	pub fn within(&self, camera: Camera, fallback: Camera) -> Camera {
		if !(camera.x.is_finite() && camera.y.is_finite() && camera.zoom.is_finite() && camera.zoom > 0.0) {
			return fallback;
		}
		Camera { zoom: camera.zoom.clamp(self.min_zoom, self.max_zoom), ..camera }
	}

	/// The camera after one wheel event at a screen point. `zooming` is ⌘ or Ctrl held, or a pinch.
	pub fn wheel(&self, camera: Camera, x: f64, y: f64, delta_x: f64, delta_y: f64, zooming: bool, pinch: bool) -> Camera {
		if !zooming {
			return pan(camera, -delta_x, -delta_y);
		}
		// A pinch arrives as a stream of small steps and a ⌘ wheel notch as one of 100 or more, so
		// the step is held to `max_step`: without that one notch of a mouse wheel would jump 2.7 times.
		let travel = if pinch { self.pinch_travel } else { self.wheel_travel };
		let factor = (-delta_y / travel).exp().clamp(1.0 / self.max_step, self.max_step);
		self.zoom_about(camera, x, y, factor)
	}

	/// The camera zoomed by `factor` with the canvas point under a screen point kept under it.
	pub fn zoom_about(&self, camera: Camera, x: f64, y: f64, factor: f64) -> Camera {
		let zoom = (camera.zoom * factor).clamp(self.min_zoom, self.max_zoom);
		if zoom == camera.zoom {
			return camera;
		}
		let (anchor_x, anchor_y) = (camera.x + x / camera.zoom, camera.y + y / camera.zoom);
		Camera { x: anchor_x - x / zoom, y: anchor_y - y / zoom, zoom }
	}
}

/// The camera moved by screen pixels: the drawing follows the hand.
pub fn pan(camera: Camera, dx: f64, dy: f64) -> Camera {
	Camera { x: camera.x - dx / camera.zoom, y: camera.y - dy / camera.zoom, ..camera }
}

/// What the screen shows of the canvas, in canvas units, for a screen `width` by `height` pixels.
pub fn view(camera: Camera, width: f64, height: f64) -> Rect {
	Rect { x: camera.x, y: camera.y, w: width / camera.zoom, h: height / camera.zoom }
}

/// A pan still moving after it was let go: its speed in screen pixels a millisecond.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Coast {
	pub vx: f64,
	pub vy: f64,
}

impl Coast {
	/// One step of `dt` milliseconds: how far the drawing moves, and the coast that is left, None
	/// once it is too slow to see.
	pub fn step(self, dt: f64, feel: &Feel) -> ((f64, f64), Option<Coast>) {
		let keep = (-dt / feel.coast_tau).exp();
		let travel = feel.coast_tau * (1.0 - keep);
		let left = Coast { vx: self.vx * keep, vy: self.vy * keep };
		((self.vx * travel, self.vy * travel), (left.vx.hypot(left.vy) >= feel.coast_stop).then_some(left))
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	const START: Camera = Camera { x: 100.0, y: 50.0, zoom: 1.0 };

	#[test]
	fn the_rules_are_read() {
		let feel = Feel::rules();
		assert_eq!((feel.min_zoom, feel.max_zoom, feel.wheel_travel, feel.pinch_travel, feel.max_step), (0.02, 8.0, 80.0, 64.0, 1.3));
		assert_eq!((feel.coast_tau, feel.coast_stop, feel.rest_after), (325.0, 0.01, 150.0));
	}

	#[test]
	fn the_wheel_pans_and_the_drawing_follows() {
		let moved = Feel::rules().wheel(Camera { zoom: 2.0, ..START }, 0.0, 0.0, 30.0, -10.0, false, false);
		assert_eq!(moved, Camera { x: 115.0, y: 45.0, zoom: 2.0 });
	}

	#[test]
	fn a_zoom_keeps_the_point_under_the_pointer() {
		let feel = Feel::rules();
		let (x, y) = (400.0, 300.0);
		let under = |camera: Camera| (camera.x + x / camera.zoom, camera.y + y / camera.zoom);
		// a small pinch step zooms by its own amount
		let pinched = feel.wheel(START, x, y, 0.0, -6.4, true, true);
		assert!((pinched.zoom - 0.1f64.exp()).abs() < 1e-12);
		let (before, after) = (under(START), under(pinched));
		assert!((before.0 - after.0).abs() < 1e-9 && (before.1 - after.1).abs() < 1e-9);
		// a mouse wheel's notch is held to the most one step may be, either way
		assert!((feel.wheel(START, x, y, 0.0, -120.0, true, false).zoom - 1.3).abs() < 1e-12);
		assert!((feel.wheel(START, x, y, 0.0, 120.0, true, false).zoom - 1.0 / 1.3).abs() < 1e-12);
	}

	#[test]
	fn the_zoom_stops_at_its_limits() {
		let feel = Feel::rules();
		let mut camera = START;
		for _ in 0..40 {
			camera = feel.wheel(camera, 10.0, 10.0, 0.0, -500.0, true, false);
		}
		assert_eq!(camera.zoom, feel.max_zoom);
		assert_eq!(feel.wheel(camera, 10.0, 10.0, 0.0, -500.0, true, false), camera, "at the limit nothing moves");
		for _ in 0..80 {
			camera = feel.wheel(camera, 10.0, 10.0, 0.0, 500.0, true, false);
		}
		assert_eq!(camera.zoom, feel.min_zoom);
		// a camera that is not numbers is not taken
		assert_eq!(feel.within(Camera { x: f64::NAN, y: 0.0, zoom: 1.0 }, START), START);
		assert_eq!(feel.within(Camera { x: 0.0, y: 0.0, zoom: 100.0 }, START).zoom, 8.0);
	}

	#[test]
	fn a_coast_slows_to_a_stop() {
		let feel = Feel::rules();
		let mut coast = Some(Coast { vx: 2.0, vy: 0.0 });
		let (mut travelled, mut steps) = (0.0, 0);
		while let Some(now) = coast {
			let ((dx, _), left) = now.step(16.0, &feel);
			assert!(left.is_none_or(|left| left.vx < now.vx));
			travelled += dx;
			coast = left;
			steps += 1;
		}
		// all the way, a coast covers its speed times the time its speed takes to fall to 1/e
		assert!((travelled - 2.0 * feel.coast_tau).abs() < 5.0, "{travelled}");
		assert!(steps > 60 && steps < 200, "{steps}");
	}
}
