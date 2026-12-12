//! The camera: the two maps between the screen and the canvas, and everything that moves the view.
//! A wheel pans and a pinch zooms about the pointer; a drag with the hand, the space bar or the
//! middle button pans; zoom to fit, to the selection and to 100 percent are commands.
//!
//! The editor does not keep the camera. Each input comes with the camera as it is, and what moves
//! the view answers where the camera should be now (`Outcome.camera`).

use crate::geometry::Point;
use crate::gesture::Gesture;
use crate::items::find;
use crate::{Camera, Editor, Modifiers, Outcome, View};
use engine_scene::Rect;

/// The least and the greatest zoom, until the engine's face says another (`Editor::set_zoom_range`).
pub(crate) const MIN_ZOOM: f64 = 0.02;
pub(crate) const MAX_ZOOM: f64 = 64.0;
/// The room left round what a zoom to fit shows, in screen pixels.
const FIT_MARGIN: f64 = 64.0;
/// A zoom to fit never comes closer than this: a single small item is not blown up to the screen.
const FIT_MOST: f64 = 2.0;
/// How much one unit of a pinch's wheel changes the zoom.
const PINCH_RATE: f64 = 0.01;

impl Camera {
	pub(crate) fn to_canvas(&self, screen: Point) -> Point {
		(self.x + screen.0 / self.zoom, self.y + screen.1 / self.zoom)
	}

	pub(crate) fn to_screen(&self, canvas: Point) -> Point {
		((canvas.0 - self.x) * self.zoom, (canvas.1 - self.y) * self.zoom)
	}

	/// How many canvas units one screen pixel is.
	pub(crate) fn pixel(&self) -> f64 {
		1.0 / self.zoom
	}

	/// The part of the canvas a screen of this size shows.
	pub(crate) fn view_box(&self, width: f64, height: f64) -> Rect {
		Rect { x: self.x, y: self.y, w: width / self.zoom, h: height / self.zoom }
	}

	/// This camera at another zoom, held to `range` (the least and the greatest there is), with the
	/// canvas point under a screen point staying under it.
	pub(crate) fn zoomed_about(&self, screen: Point, zoom: f64, range: (f64, f64)) -> Camera {
		let zoom = zoom.max(range.0).min(range.1);
		let (x, y) = self.to_canvas(screen);
		Camera { x: x - screen.0 / zoom, y: y - screen.1 / zoom, zoom }
	}

	/// The camera that shows a box of the canvas whole in the middle of a screen, with a margin,
	/// never closer than `most` and never past `range`, the least and the greatest zoom there is.
	pub(crate) fn showing(area: &Rect, width: f64, height: f64, margin: f64, most: f64, range: (f64, f64)) -> Camera {
		let room = |side: f64| (side - margin * 2.0).max(40.0);
		let zoom = (room(width) / area.w.max(1.0)).min(room(height) / area.h.max(1.0)).min(most).max(range.0).min(range.1);
		Camera { x: area.cx() - width / zoom / 2.0, y: area.cy() - height / zoom / 2.0, zoom }
	}
}

/// What a zoom command shows.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Zoom {
	/// Everything on the canvas.
	Fit,
	/// The selection, or everything when nothing is selected.
	Selection,
	/// One screen pixel per canvas unit, about the middle of the screen.
	Whole,
	/// Closer or farther by a factor, about the middle of the screen.
	By(f64),
}

impl Editor {
	/// A wheel step: a pinch, or the wheel with Command or Control held, zooms about the pointer;
	/// anything else pans.
	pub(crate) fn wheel(&mut self, view: &View, screen: Point, delta: Point, modifiers: Modifiers, pinch: bool) -> Outcome {
		// a card whose own buttons work scrolls itself
		if self.over_entered_host(view, view.camera.to_canvas(screen)) {
			return Outcome::passed();
		}
		let camera = if pinch || modifiers.meta || modifiers.ctrl {
			// a mouse wheel's notch is a large number and a trackpad's pinch a small one: bound the step
			let step = (-delta.1 * PINCH_RATE).clamp(-0.5, 0.5);
			view.camera.zoomed_about(screen, view.camera.zoom * step.exp(), self.zoom_range)
		} else {
			// Shift turns an up and down wheel sideways, where the browser has not already
			let (across, down) = if modifiers.shift && delta.0 == 0.0 { (delta.1, 0.0) } else { delta };
			Camera { x: view.camera.x + across / view.camera.zoom, y: view.camera.y + down / view.camera.zoom, zoom: view.camera.zoom }
		};
		Outcome { taken: true, camera: Some(camera), redraw: true, ..Outcome::default() }
	}

	/// Starts a pan: the canvas point under the pointer stays under it until the release.
	pub(crate) fn begin_pan(&mut self, view: &View, screen: Point) -> Outcome {
		self.gesture = Gesture::Pan { screen, camera: view.camera };
		Outcome::took()
	}

	/// The camera of a pan that began at `screen` with `camera` and has come to `now`.
	pub(crate) fn panned(camera: Camera, screen: Point, now: Point) -> Camera {
		Camera { x: camera.x - (now.0 - screen.0) / camera.zoom, y: camera.y - (now.1 - screen.1) / camera.zoom, zoom: camera.zoom }
	}

	/// Where a zoom command puts the camera.
	pub(crate) fn zoom(&self, view: &View, zoom: Zoom) -> Camera {
		let middle = (view.width / 2.0, view.height / 2.0);
		let everything = || view.scene.extent();
		let area = match zoom {
			Zoom::Whole => return view.camera.zoomed_about(middle, 1.0, self.zoom_range),
			Zoom::By(factor) => return view.camera.zoomed_about(middle, view.camera.zoom * factor, self.zoom_range),
			Zoom::Fit => everything(),
			Zoom::Selection => self.selection_bounds(view).or_else(everything),
		};
		match area {
			Some(area) => Camera::showing(&area, view.width, view.height, FIT_MARGIN, FIT_MOST, self.zoom_range),
			// an empty canvas: its corner in the middle of the screen
			None => Camera { x: -middle.0, y: -middle.1, zoom: 1.0 },
		}
	}

	/// The upright box round the selection on the canvas.
	pub(crate) fn selection_bounds(&self, view: &View) -> Option<Rect> {
		self.selection.iter().filter_map(|id| find(view.scene, id)).map(|found| found.bounds()).reduce(|all, bounds| all.union(&bounds))
	}
}

#[cfg(test)]
#[path = "camera_tests.rs"]
mod tests;
