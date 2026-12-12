//! The selection: which items are selected, what a press with the select tool does to it, the
//! marquee, the box drawn round it and the handles on that box.
//!
//! A press on an item selects it, Shift adds it or takes it out, and a press on nothing clears the
//! selection and starts a marquee. A press takes the top-level item; a double press goes in: into
//! a frame or a group (presses then take its children), into a text to type, into a card so its
//! own buttons work. Command or Control picks the deepest item straight away.

use crate::geometry::{Point, rect_between};
use crate::gesture::Gesture;
use crate::items::{WORDED, find, is_inside, is_region, parent_id};
use crate::pick::{in_box, pick};
use crate::target::Target;
use crate::{Editor, Event, Modifiers, Outcome, Pointer, Tool, View};
use engine_scene::connectors::Joint;
use engine_scene::hosts::{HostKind, host_of};

pub(crate) use crate::handles::{Grab, Handle};

impl Editor {
	/// Makes these the selected items: the ones the document has, each once. Presses then pick
	/// among the siblings of the first, and a card that was entered is left.
	pub(crate) fn select(&mut self, view: &View, ids: Vec<String>) {
		let mut next: Vec<String> = Vec::with_capacity(ids.len());
		for id in ids {
			if view.document.get(&id).is_some() && !next.contains(&id) {
				next.push(id);
			}
		}
		self.selection = next;
		self.follow_scope(view);
	}

	/// The frame or group presses pick inside is the one the selection is in, so with a child of
	/// a frame selected its siblings are one press away.
	pub(crate) fn follow_scope(&mut self, view: &View) {
		if let Some(first) = self.selection.first() {
			// a region is seen through, never gone into: the scope is the nearest solid thing round it
			let mut scope = parent_id(view.document, first);
			while let Some(region) = scope.as_deref().and_then(|id| find(view.scene, id)).filter(is_region) {
				scope = parent_id(view.document, region.id());
			}
			self.scope = scope;
		}
		if self.host.as_ref().is_some_and(|host| self.selection.len() != 1 || self.selection[0] != *host) {
			self.host = None;
		}
	}

	/// A press with the select tool: what it does is what the one answer under the pointer says
	/// (target.rs), and a double press is judged by what the first press was on.
	pub(crate) fn select_down(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let screen = (pointer.x, pointer.y);
		let canvas = view.camera.to_canvas(screen);
		let target = self.target_at(view, screen, pointer.modifiers, pointer.touch);
		let first = self.last_press.take();
		if pointer.clicks >= 2 {
			let judged = first.unwrap_or_else(|| target.clone());
			if let Some(outcome) = self.double(view, &judged, canvas) {
				return outcome;
			}
		} else {
			self.last_press = Some(target.clone());
		}
		let deep = pointer.modifiers.meta || pointer.modifiers.ctrl;
		match target {
			Target::Handle(Grab::Resize(handle)) => self.begin_resize(view, handle, canvas),
			Target::Handle(Grab::Turn(_)) => self.begin_turn(view, canvas),
			Target::Handle(Grab::Dot(id, side)) => self.begin_arrow(view, Joint::Item { id, side: Some(side), along: None }, canvas, false),
			Target::Handle(Grab::End(id, which)) => self.begin_end(id, which),
			Target::Handle(Grab::Middle(id)) => self.begin_bend(id),
			// inside a card: the card's own press; the page should have said so, but it is the same
			Target::Host(_) => {
				let outcome = self.host_pointer(view, screen, true, pointer.modifiers);
				Outcome { taken: false, ..outcome }
			}
			Target::Arrow(id) => {
				let bends = crate::handles::spec_of(view, &id).is_some_and(|spec| spec.joined_both());
				let outcome = self.press_on_item(view, id.clone(), screen, canvas, pointer.modifiers, deep);
				if bends && !pointer.modifiers.shift && matches!(self.gesture, Gesture::Press { .. }) {
					// joined at both ends: dragging the line bends it
					self.press_bends = Some(id);
				}
				outcome
			}
			Target::Tab(id) | Target::CardEdge(id) | Target::Name(id) | Target::RegionEdge(id) | Target::Chip(id) | Target::Item(id) => {
				self.press_on_item(view, id, screen, canvas, pointer.modifiers, deep)
			}
			Target::Ground(inside) => {
				let in_scope = inside.is_some() && inside.as_deref() == self.scope.as_deref();
				self.press_on_nothing(view, canvas, pointer.modifiers, in_scope)
			}
			Target::Hand => self.begin_pan(view, screen),
			Target::Place(_) => Outcome::took(),
		}
	}

	/// A double press, judged by what the first press was on: goes in, renames, starts a text,
	/// types a label, straightens, opens a window, follows. None when it does nothing, and the
	/// press is a press like the first.
	fn double(&mut self, view: &View, target: &Target, canvas: Point) -> Option<Outcome> {
		match target {
			Target::Item(id) => self.enter(view, id, canvas),
			Target::Name(id) | Target::RegionEdge(id) => {
				self.select(view, vec![id.clone()]);
				Some(self.begin_naming(view, id))
			}
			Target::Ground(_) => Some(self.place_text(view, canvas)),
			Target::Arrow(id) => {
				self.select(view, vec![id.clone()]);
				Some(self.begin_labelling(view, id))
			}
			Target::Handle(Grab::Middle(id)) => Some(self.straighten(view, id)),
			Target::Tab(id) | Target::CardEdge(id) => {
				let url = find(view.scene, id).and_then(|found| host_of(found.item())).map(|host| host.url)?;
				Some(Outcome { events: vec![Event::Open(url)], ..Outcome::redrawn() })
			}
			Target::Chip(id) => {
				let href = view.scene.links.chips.iter().find(|chip| chip.item == *id).map(|chip| chip.href.clone()).or_else(|| view.document.get(id).and_then(|node| node.get("href")).and_then(serde_json::Value::as_str).map(str::to_owned))?;
				Some(Outcome { events: vec![Event::Follow(href)], ..Outcome::redrawn() })
			}
			_ => None,
		}
	}

	/// A press on an item: it is selected, and the press may become a move.
	pub(crate) fn press_on_item(&mut self, view: &View, id: String, screen: Point, canvas: Point, modifiers: Modifiers, deep: bool) -> Outcome {
		let was_selected = self.selection.contains(&id) || (!deep && self.selection.iter().any(|selected| is_inside(view.document, &id, selected)));
		if modifiers.shift {
			let mut next = self.selection.clone();
			match next.iter().position(|selected| *selected == id) {
				Some(at) => {
					next.remove(at);
				}
				None => next.push(id.clone()),
			}
			self.select(view, next);
			if !self.selection.contains(&id) {
				return Outcome::redrawn();
			}
		} else if !was_selected {
			self.select(view, vec![id.clone()]);
		}
		// a press on one of several selected items narrows to it on release, unless it becomes a move
		let narrow = was_selected && !modifiers.shift && self.selection.len() > 1;
		self.gesture = Gesture::Press { screen, canvas, id, narrow };
		Outcome::redrawn()
	}

	/// A press on nothing: the selection is cleared and a marquee begins. On open canvas the frame
	/// or group gone into is left too; on that frame's own ground (`inside`) it is kept. The arrow
	/// or the chip of a link is not an item, so a press on one selects the item that carries the link.
	fn press_on_nothing(&mut self, _view: &View, canvas: Point, modifiers: Modifiers, inside: bool) -> Outcome {
		let base = if modifiers.shift { self.selection.clone() } else { Vec::new() };
		if !modifiers.shift {
			self.selection.clear();
			self.host = None;
		}
		if !inside && !modifiers.shift {
			self.scope = None;
		}
		self.gesture = Gesture::Marquee { start: canvas, now: canvas, base };
		Outcome::redrawn()
	}

	/// A double press: into a text to type, into a card so its own buttons work, into a frame or a
	/// group so presses take its children. None when the item is none of these, and the press is
	/// a press like the first.
	pub(crate) fn enter(&mut self, view: &View, id: &str, canvas: Point) -> Option<Outcome> {
		let found = find(view.scene, id)?;
		if WORDED.contains(&found.kind()) {
			self.select(view, vec![id.to_string()]);
			return Some(self.begin_typing(view, id));
		}
		if let Some(host) = host_of(found.item()) {
			// a card or an app is live already; a portal is gone into by opening its canvas
			self.select(view, vec![id.to_string()]);
			return (host.kind == HostKind::Portal).then(|| Outcome { events: vec![Event::Open(host.url)], ..Outcome::redrawn() });
		}
		if !found.children().any(|child| child.in_document()) {
			return None;
		}
		if !self.selection.iter().any(|selected| selected == id) {
			self.select(view, vec![id.to_string()]);
		}
		self.scope = Some(id.to_string());
		// a frame or group holding only words (a button and its label) is typed in from a double
		// press anywhere on it, as a note is: one path into words, wherever they sit
		let lone_words = if found.item().children.len() == 1 { found.children().next().filter(|child| WORDED.contains(&child.kind())).map(|child| child.item().id.clone()) } else { None };
		if let Some(words) = lone_words {
			self.select(view, vec![words.clone()]);
			return Some(self.begin_typing(view, &words));
		}
		let Some(child) = pick(view, Some(id), canvas, false).filter(|child| child != id) else {
			return Some(Outcome::redrawn());
		};
		self.select(view, vec![child]);
		Some(Outcome::redrawn())
	}

	/// The marquee followed the pointer: it selects what it touches, on top of what Shift kept.
	pub(crate) fn marquee_to(&mut self, view: &View, start: Point, base: Vec<String>, canvas: Point) -> Outcome {
		let mut next = base.clone();
		for id in in_box(view, &rect_between(start, canvas), self.scope.as_deref()) {
			if !next.contains(&id) {
				next.push(id);
			}
		}
		self.selection = next;
		self.gesture = Gesture::Marquee { start, now: canvas, base };
		Outcome::redrawn()
	}

	/// The pointer moved with nothing held: the one answer under it lights what a press would take
	/// and names the cursor. Under the arrow tool, the item under it shows its side dots.
	pub(crate) fn hover_at(&mut self, view: &View, screen: Point, modifiers: Modifiers) -> Outcome {
		let target = self.target_at(view, screen, modifiers, false);
		let mut changed = self.hover.as_ref() != Some(&target);
		if self.tool == Tool::Arrow {
			let under = match self.under_at(view, screen, modifiers, false) {
				Target::Item(id) | Target::Chip(id) | Target::Tab(id) | Target::Host(id) | Target::CardEdge(id) | Target::Name(id) | Target::RegionEdge(id) => Some(id),
				_ => None,
			};
			let next = under.or_else(|| self.tool_item.clone().filter(|_| self.keeps_tool_dots(view, screen)));
			changed |= next != self.tool_item;
			self.tool_item = next;
		}
		self.hover = Some(target);
		Outcome { taken: true, redraw: changed, ..Outcome::default() }
	}
}

#[cfg(test)]
#[path = "select_tests.rs"]
mod tests;
