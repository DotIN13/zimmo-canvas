//! Browse mode: the canvas reads like a page. Nothing moves when pressed and nothing is selected.
//!
//! A press on a link follows it, on release: a chip, an arrow, a link item, linked words in a
//! text, or an item whose link is hidden (`show: "none"`), where the item itself is the way to
//! follow it. A press on a portal opens its canvas. A card or an app takes the pointer itself, so
//! a press on one is left to it, and two presses open it in a window. Any other press is left to
//! the shell, which makes real text under the pointer for selecting and copying.

use crate::geometry::Point;
use crate::gesture::Gesture;
use crate::pick::{host_at, path_at};
use crate::{Editor, Event, Outcome, Pointer, View};
use engine_scene::hosts::HostKind;
use engine_scene::links::{Show, links_of};

/// How far from an arrow's line a press still follows it, in screen pixels.
const LINK_SLOP: f64 = 3.0;

/// What a press at a canvas point follows in browse mode, if anything.
pub(crate) fn followed_at(view: &View, canvas: Point) -> Option<Event> {
	if let Some(link) = view.scene.href_at(canvas.0, canvas.1, LINK_SLOP * view.camera.pixel(), view.measure) {
		return Some(Event::Follow(link.href));
	}
	if let Some((_, host)) = host_at(view, canvas) {
		// a portal has no page of its own: the press opens the canvas it shows
		return (host.kind == HostKind::Portal).then_some(Event::Open(host.url));
	}
	// a link that is not drawn: the nearest item under the pointer that carries one
	let path = path_at(view, canvas)?;
	path.iter()
		.rev()
		.filter_map(|id| view.document.get(id))
		.find_map(|node| links_of(&node.props).into_iter().find(|link| link.show == Some(Show::None)))
		.map(|link| Event::Follow(link.href))
}

impl Editor {
	/// A press of the main button in browse mode.
	pub(crate) fn browse_down(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let screen = (pointer.x, pointer.y);
		let canvas = view.camera.to_canvas(screen);
		if let Some((_, host)) = host_at(view, canvas).filter(|(_, host)| host.kind != HostKind::Portal) {
			// its own page takes the pointer; when the press reaches the editor twice, the person
			// is asking for the card or app itself
			return if pointer.clicks >= 2 { Outcome { taken: true, events: vec![Event::Open(host.url)], ..Outcome::default() } } else { Outcome::passed() };
		}
		match followed_at(view, canvas) {
			Some(event) => {
				self.gesture = Gesture::Follow { screen, event };
				Outcome::took()
			}
			None => Outcome::passed(),
		}
	}

	/// A finger down in browse mode: a drag pans, as a page scrolls under a finger, and a tap
	/// follows what it is on.
	pub(crate) fn finger_browse_down(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let screen = (pointer.x, pointer.y);
		let canvas = view.camera.to_canvas(screen);
		if let Some((_, host)) = host_at(view, canvas).filter(|(_, host)| host.kind != HostKind::Portal) {
			return if pointer.clicks >= 2 { Outcome { taken: true, events: vec![Event::Open(host.url)], ..Outcome::default() } } else { Outcome::passed() };
		}
		self.gesture = Gesture::Finger { screen, camera: view.camera, id: None, follow: followed_at(view, canvas) };
		Outcome::took()
	}
}

#[cfg(test)]
#[path = "browse_tests.rs"]
mod tests;
