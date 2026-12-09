//! Going into a canvas and coming back out by zooming (spec 3.16, 7.6, section 6).
//!
//! On Home each canvas is a portal: a card item pointing at `#canvas/<name>`. When the person
//! zooms in until one portal fills most of the view, the engine says `enter` with that canvas's
//! name. On any other canvas, when the person zooms out until everything drawn is small in the
//! middle of the view, the engine says `leave`. The shell does the switch; the engine only says
//! when. Each is said once: again only after the view has stopped being so.
//!
//! Only the person's own zooming counts (the wheel, a pinch): a camera set from outside, to fit a
//! canvas or to restore where it was, enters and leaves nothing.

use crate::camera::{Camera, Feel, view};
use engine_scene::Scene;
use engine_scene::hosts::{HostKind, host_of};

/// The name of the canvas that is Home, which is never left by zooming out.
pub const HOME: &str = "home";

/// A portal is entered when it covers this share of the view.
const ENTER_SHARE: f64 = 0.8;
/// A canvas is left when everything drawn on it is at most this share of the view each way, and
/// drawn at this zoom or less (so a canvas holding one small thing is not left at the first step).
const LEAVE_SHARE: f64 = 1.0 / 3.0;
const LEAVE_ZOOM: f64 = 0.5;
/// A canvas with nothing drawn is left at this zoom.
const LEAVE_EMPTY_ZOOM: f64 = 0.25;

/// What the zoom came to.
#[derive(Clone, Debug, PartialEq)]
pub enum Crossing {
	/// Into the canvas of this name.
	Enter(String),
	Leave,
}

/// Remembers what was last said, so each crossing is said once.
#[derive(Default)]
pub struct Watch {
	entered: Option<String>,
	left: bool,
}

impl Watch {
	/// The person zoomed from one camera to another on a screen `width` by `height` CSS pixels.
	pub fn zoomed(&mut self, scene: &Scene, before: Camera, after: Camera, width: f64, height: f64, feel: &Feel) -> Option<Crossing> {
		if after.zoom > before.zoom {
			self.left = false;
			let inside = portal_filling(scene, after, width, height);
			let crossing = inside.clone().filter(|name| self.entered.as_ref() != Some(name)).map(Crossing::Enter);
			self.entered = inside;
			return crossing;
		}
		if after.zoom < before.zoom || (after.zoom <= feel.min_zoom && before.zoom <= feel.min_zoom) {
			self.entered = None;
			let small = scene.canvas != HOME && is_small(scene, after, width, height, feel);
			let crossing = (small && !self.left).then_some(Crossing::Leave);
			self.left = small;
			return crossing;
		}
		None
	}
}

/// The canvas of the portal that covers most of the view, if one does.
fn portal_filling(scene: &Scene, camera: Camera, width: f64, height: f64) -> Option<String> {
	let window = view(camera, width, height);
	let whole = window.w * window.h;
	scene.hosts().find_map(|(root, index)| {
		let root = &scene.roots[root as usize];
		let host = host_of(&root.tree.items[index as usize]).filter(|host| host.kind == HostKind::Portal)?;
		let bounds = root.bounds[index as usize];
		let across = (bounds.right().min(window.right()) - bounds.x.max(window.x)).max(0.0);
		let down = (bounds.bottom().min(window.bottom()) - bounds.y.max(window.y)).max(0.0);
		(root.placed[index as usize].visible && across * down >= whole * ENTER_SHARE).then(|| host.url.trim_start_matches("#canvas/").to_owned())
	})
}

/// Whether everything drawn is small on the screen: the canvas has become a tile again.
fn is_small(scene: &Scene, camera: Camera, width: f64, height: f64, feel: &Feel) -> bool {
	let Some(extent) = scene.extent() else { return camera.zoom <= LEAVE_EMPTY_ZOOM };
	let fits = extent.w * camera.zoom <= width * LEAVE_SHARE && extent.h * camera.zoom <= height * LEAVE_SHARE;
	// a canvas too large to ever look small is left at the least zoom there is
	(fits && camera.zoom <= LEAVE_ZOOM) || camera.zoom <= feel.min_zoom
}

#[cfg(test)]
mod tests {
	use super::*;
	use engine_doc::Document;
	use engine_scene::layout::Estimate;
	use serde_json::{Value, json};

	const SCREEN: (f64, f64) = (1200.0, 800.0);

	fn scene(name: &str, children: Value) -> Scene {
		let document = Document::from_json(json!({ "children": children })).unwrap();
		Scene::named(name, &document, false, &Estimate)
	}

	/// Home with two portals side by side, as B.3 lays it out.
	fn home() -> Scene {
		scene(
			HOME,
			json!([{ "type": "frame", "id": "launch", "name": "Launch", "layout": "none", "x": 0, "y": 0, "width": 1400, "height": 500, "children": [
			{ "type": "card", "id": "p1", "url": "#canvas/launch-plan", "x": 0, "y": 0, "width": 640, "height": 400 },
			{ "type": "card", "id": "p2", "url": "#canvas/roadmap", "x": 700, "y": 0, "width": 640, "height": 400 },
			{ "type": "card", "id": "c", "url": "#card/pricing", "x": 0, "y": 420, "width": 640, "height": 60 }
		] }]),
		)
	}

	/// Zooms about a canvas point by steps, as a wheel does, saying what each step came to.
	fn zoom(watch: &mut Watch, scene: &Scene, from: Camera, about: (f64, f64), factor: f64, steps: usize) -> (Camera, Vec<Crossing>) {
		let feel = Feel::rules();
		let (mut camera, mut said) = (from, Vec::new());
		for _ in 0..steps {
			let screen = ((about.0 - camera.x) * camera.zoom, (about.1 - camera.y) * camera.zoom);
			let next = feel.zoom_about(camera, screen.0, screen.1, factor);
			said.extend(watch.zoomed(scene, camera, next, SCREEN.0, SCREEN.1, &feel));
			camera = next;
		}
		(camera, said)
	}

	#[test]
	fn zooming_into_a_portal_until_it_fills_the_view_enters_its_canvas_once() {
		let home = home();
		let mut watch = Watch::default();
		let start = Camera { x: -100.0, y: -100.0, zoom: 0.8 };
		// towards the middle of the first portal: nothing until it covers most of the screen
		let (camera, said) = zoom(&mut watch, &home, start, (320.0, 200.0), 1.1, 3);
		assert!(said.is_empty(), "{said:?} at {camera:?}");
		let (camera, said) = zoom(&mut watch, &home, camera, (320.0, 200.0), 1.1, 12);
		assert_eq!(said, [Crossing::Enter("launch-plan".into())], "said once however far the zoom goes on");
		// out again and in on the other: that one is entered
		let (camera, said) = zoom(&mut watch, &home, camera, (320.0, 200.0), 1.0 / 1.1, 15);
		assert!(said.is_empty(), "Home is never left by zooming out");
		let (_, said) = zoom(&mut watch, &home, camera, (1020.0, 200.0), 1.1, 20);
		assert_eq!(said, [Crossing::Enter("roadmap".into())]);
	}

	#[test]
	fn a_card_that_is_not_a_portal_enters_nothing() {
		let home = home();
		let mut watch = Watch::default();
		let (_, said) = zoom(&mut watch, &home, Camera { x: 0.0, y: 400.0, zoom: 1.0 }, (320.0, 450.0), 1.2, 12);
		assert!(said.is_empty());
	}

	#[test]
	fn zooming_out_until_the_canvas_is_small_leaves_it_once() {
		let canvas = scene("launch-plan", json!([{ "type": "rectangle", "id": "r", "x": 0, "y": 0, "width": 2000, "height": 1200 }]));
		let mut watch = Watch::default();
		let (camera, said) = zoom(&mut watch, &canvas, Camera { x: 0.0, y: 0.0, zoom: 0.6 }, (1000.0, 600.0), 1.0 / 1.1, 10);
		assert!(said.is_empty(), "2000 wide at {} is still more than a third of the screen", camera.zoom);
		let (camera, said) = zoom(&mut watch, &canvas, camera, (1000.0, 600.0), 1.0 / 1.1, 12);
		assert_eq!(said, [Crossing::Leave]);
		// back in and out again: said again
		let (camera, _) = zoom(&mut watch, &canvas, camera, (1000.0, 600.0), 1.1, 12);
		let (_, said) = zoom(&mut watch, &canvas, camera, (1000.0, 600.0), 1.0 / 1.1, 14);
		assert_eq!(said, [Crossing::Leave]);
	}

	#[test]
	fn a_small_canvas_is_not_left_at_the_first_step_and_a_huge_one_is_left_at_the_least_zoom() {
		let feel = Feel::rules();
		let small = scene("notes", json!([{ "type": "rectangle", "id": "r", "x": 0, "y": 0, "width": 200, "height": 100 }]));
		let mut watch = Watch::default();
		let (camera, said) = zoom(&mut watch, &small, Camera { x: -500.0, y: -350.0, zoom: 1.0 }, (100.0, 50.0), 1.0 / 1.1, 5);
		assert!(said.is_empty(), "small as it is, it is still drawn at more than half size: {}", camera.zoom);
		let (_, said) = zoom(&mut watch, &small, camera, (100.0, 50.0), 1.0 / 1.1, 5);
		assert_eq!(said, [Crossing::Leave]);
		let huge = scene("map", json!([{ "type": "rectangle", "id": "r", "x": 0, "y": 0, "width": 400000, "height": 300000 }]));
		let mut watch = Watch::default();
		let (camera, said) = zoom(&mut watch, &huge, Camera { x: 0.0, y: 0.0, zoom: 0.05 }, (0.0, 0.0), 1.0 / 1.3, 6);
		assert_eq!((camera.zoom, said), (feel.min_zoom, vec![Crossing::Leave]));
		// an empty canvas has nothing to grow small: it is left when zoomed well out
		let empty = scene("new", json!([]));
		let mut watch = Watch::default();
		let (_, said) = zoom(&mut watch, &empty, Camera { x: 0.0, y: 0.0, zoom: 1.0 }, (0.0, 0.0), 1.0 / 1.3, 8);
		assert_eq!(said, [Crossing::Leave]);
	}
}
