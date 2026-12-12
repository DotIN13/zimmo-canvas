//! Portals: the tiles on Home, each a card item pointing at `#canvas/<name>` (spec 3.16, 7.6, C.7).
//!
//! A portal shows its canvas's whole window, drawn as boxes from the outline the page gave for it
//! (`engine_paint::outline`). Home and that canvas so share one space: every point of the canvas
//! has one place on Home, which [`place_of`] answers. The page works out from it the camera on
//! one that shows the same pixels as a camera on the other, and decides by itself when the zoom
//! has gone into a canvas or come back out; the engine says nothing of that.

use engine_paint::hosts::foot_of;
use engine_paint::outline::{Outline, Place, place};
use engine_scene::Scene;
use engine_scene::hosts::{HostKind, host_of};
use std::collections::HashMap;

/// The name of the canvas that is Home.
pub const HOME: &str = "home";

/// Whether a url names a canvas, as a portal's does: such a host is drawn as boxes, never as a picture.
pub fn names_canvas(url: &str) -> bool {
	url.starts_with("#canvas/")
}

/// Where the window of a portal's canvas lies on this canvas: its top-left corner in this canvas's
/// own units, and how many of them one unit of that canvas takes. None when no portal on this
/// canvas has that url, or there is no outline for it. The painter lays the boxes by the same
/// [`place`], in the same area: the portal's box without its foot.
pub fn place_of(scene: &Scene, outlines: &HashMap<String, Outline>, url: &str) -> Option<Place> {
	let outline = outlines.get(url)?;
	scene.hosts().find_map(|(root, index)| {
		let root = &scene.roots[root as usize];
		host_of(&root.tree.items[index as usize]).filter(|host| host.kind == HostKind::Portal && host.url == url)?;
		let (rect, world) = (root.placed[index as usize].rect, root.world[index as usize]);
		let within = place(&outline.window, rect.w, rect.h - foot_of(Some(HostKind::Portal), rect.h))?;
		let (x, y) = world.apply(within.x, within.y);
		// a portal inside something scaled is scaled with it
		let [a, b, c, d, ..] = world.0;
		Some(Place { x, y, scale: within.scale * (a * d - b * c).abs().sqrt() })
	})
}

#[cfg(test)]
mod tests {
	use super::*;
	use engine_doc::Document;
	use engine_scene::layout::Estimate;
	use serde_json::json;

	fn outlines(url: &str, window: serde_json::Value) -> HashMap<String, Outline> {
		HashMap::from([(url.to_owned(), Outline::from_json(&json!({ "window": window, "boxes": [] })).unwrap())])
	}

	#[test]
	fn a_portals_window_lies_in_the_middle_of_its_box_above_its_foot() {
		let document = Document::from_json(
			json!({ "children": [{ "type": "frame", "id": "launch", "layout": "none", "x": 100, "y": 50, "width": 1700, "height": 500, "children": [
			{ "type": "card", "id": "wide", "url": "#canvas/launch-plan", "x": 20, "y": 30, "width": 800, "height": 436 },
			{ "type": "card", "id": "low", "url": "#canvas/roadmap", "x": 900, "y": 30, "width": 640, "height": 80 },
			{ "type": "card", "id": "card", "url": "#card/pricing", "x": 900, "y": 200, "width": 640, "height": 200 }
		] }] }),
		)
		.unwrap();
		let scene = Scene::named(HOME, &document, false, &Estimate);
		// a 16:10 window in a wider tile, 800 by 400 above its foot: as tall as that, a band each side
		let held = outlines("#canvas/launch-plan", json!({ "x": -300, "y": 40, "width": 1600, "height": 1000 }));
		assert_eq!(place_of(&scene, &held, "#canvas/launch-plan"), Some(Place { x: 100.0 + 20.0 + 80.0, y: 50.0 + 30.0, scale: 0.4 }));
		// a tile too low for a foot gives its window all of its box
		let low = outlines("#canvas/roadmap", json!({ "x": 0, "y": 0, "width": 1600, "height": 1000 }));
		assert_eq!(place_of(&scene, &low, "#canvas/roadmap"), Some(Place { x: 100.0 + 900.0 + 256.0, y: 50.0 + 30.0, scale: 0.08 }));
		// no outline, no such portal, and a card that is no portal: nowhere
		assert_eq!(place_of(&scene, &held, "#canvas/roadmap"), None);
		assert_eq!(place_of(&scene, &outlines("#canvas/gone", json!({ "x": 0, "y": 0, "width": 1600, "height": 1000 })), "#canvas/gone"), None);
		assert_eq!(place_of(&scene, &outlines("#card/pricing", json!({ "x": 0, "y": 0, "width": 1600, "height": 1000 })), "#card/pricing"), None);
		assert!(names_canvas("#canvas/roadmap") && !names_canvas("#card/pricing"));
	}
}
