//! The gesture machine: what a press, a drag and a release of a pointer do, mode by mode and tool
//! by tool.
//!
//! One gesture is in hand at a time, begun by a press and ended by the release of the same
//! pointer. A press chooses the gesture (pan, follow a link, select, resize, turn, draw, link);
//! each move hands the gesture to the file that owns it; the release ends it, and what it changed
//! closes as one change. Escape, a cancelled pointer and a second finger take back what the
//! gesture has done so far and leave the canvas as it found it.

use crate::arrow::{ArrowDraft, BendDrag, EndDrag};
use crate::camera::Zoom;
use crate::drag::MoveDrag;
use crate::draw::Draft;
use crate::geometry::{Point, distance, inverse};
use crate::items::{find, is_inside};
use crate::rules;
use crate::link::LinkDrag;
use crate::pick::pick;
use crate::resize::ResizeDrag;
use crate::touch::Pinch;
use crate::turn::TurnDrag;
use crate::{Camera, Editor, Event, Mode, Outcome, Pointer, Tool, View};

/// How far a press may travel and still be a press, in screen pixels: a pointer's, and a finger's.
const PRESS_TRAVEL: f64 = rules::TRAVEL_MOUSE;
const FINGER_TRAVEL: f64 = rules::TRAVEL_FINGER;

/// The gesture in hand.
#[derive(Clone, Debug, Default)]
pub(crate) enum Gesture {
	#[default]
	None,
	/// Browse mode: a press on something that is followed on release, if the pointer stays put.
	Follow {
		screen: Point,
		event: Event,
	},
	/// A press on an item that has not travelled yet: a press, or the start of a move.
	Press {
		screen: Point,
		canvas: Point,
		id: String,
		narrow: bool,
	},
	/// A finger down that has not yet said what it is: a tap, a pan, or a long press.
	Finger {
		screen: Point,
		camera: Camera,
		id: Option<String>,
		follow: Option<Event>,
	},
	Move(MoveDrag),
	Marquee {
		start: Point,
		now: Point,
		base: Vec<String>,
	},
	Resize(ResizeDrag),
	Turn(TurnDrag),
	/// The canvas point that was under the pointer at `screen`, with `camera`, stays under it.
	Pan {
		screen: Point,
		camera: Camera,
	},
	Pinch(Pinch),
	Draw(Draft),
	Link(LinkDrag),
	/// A new arrow, out of a side dot or with the arrow tool.
	Arrow(ArrowDraft),
	/// An arrow's end, moved: it joins, or goes free.
	End(EndDrag),
	/// An arrow's middle, or the line of one joined at both ends: it bends.
	Bend(BendDrag),
}

impl Gesture {
	pub fn is_active(&self) -> bool {
		!matches!(self, Gesture::None)
	}

	/// The gesture's name, as docs/EDITOR.md calls it: what the tests ask after.
	#[cfg(test)]
	pub fn name(&self) -> &'static str {
		match self {
			Gesture::None => "none",
			Gesture::Follow { .. } => "follow",
			Gesture::Press { .. } => "press",
			Gesture::Finger { .. } => "finger",
			Gesture::Move(_) => "move",
			Gesture::Marquee { .. } => "marquee",
			Gesture::Resize(_) => "resize",
			Gesture::Turn(_) => "turn",
			Gesture::Pan { .. } => "pan",
			Gesture::Pinch(_) => "pinch",
			Gesture::Draw(_) => "draw",
			Gesture::Link(_) => "link",
			Gesture::Arrow(_) => "draw",
			Gesture::End(_) => "end",
			Gesture::Bend(_) => "bend",
		}
	}

	/// The items the gesture cannot go on without.
	pub fn held_ids(&self) -> Vec<String> {
		match self {
			Gesture::Press { id, .. } => vec![id.clone()],
			Gesture::Move(drag) => drag.ids(),
			Gesture::Resize(drag) => drag.ids(),
			Gesture::Turn(drag) => drag.ids(),
			Gesture::Link(drag) => vec![drag.source.clone()],
			Gesture::End(drag) => vec![drag.id.clone()],
			Gesture::Bend(drag) => vec![drag.id.clone()],
			_ => Vec::new(),
		}
	}
}

impl Editor {
	pub(crate) fn pointer_down(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let screen = (pointer.x, pointer.y);
		if pointer.touch {
			if let Some(outcome) = self.finger_down(view, pointer) {
				return outcome;
			}
		} else {
			self.pointer = Some(screen);
		}
		if self.gesture.is_active() {
			// another button pressed in the middle of a drag changes nothing
			return Outcome::took();
		}
		self.gesture_pointer = pointer.pointer;
		let canvas = view.camera.to_canvas(screen);
		let hand = self.space_held || (self.mode == Mode::Edit && self.tool == Tool::Hand);
		if pointer.button == 1 || (pointer.button == 0 && hand) {
			return self.begin_pan(view, screen);
		}
		if pointer.button != 0 {
			return self.secondary_down(view, canvas);
		}
		if self.mode == Mode::Browse {
			return if pointer.touch { self.finger_browse_down(view, pointer) } else { self.browse_down(view, pointer) };
		}
		// a press on the canvas takes the pointer back from a card, and ends typing as far as the editor knows
		self.host = None;
		self.typing = None;
		self.press_bends = None;
		// cards and apps stay live under every tool: a press inside one is the card's own
		if self.tool != Tool::Select && matches!(self.under_at(view, screen, pointer.modifiers, pointer.touch), crate::target::Target::Host(_)) {
			return self.select_down(view, pointer);
		}
		self.hover = None;
		match self.tool {
			Tool::Select if pointer.touch => self.finger_select_down(view, pointer),
			Tool::Select => self.select_down(view, pointer),
			Tool::Link => self.link_down(view, pointer),
			Tool::Hand => self.begin_pan(view, screen),
			Tool::Arrow => match self.tool_dot_at(view, screen) {
				Some(crate::handles::Grab::Dot(id, side)) => self.begin_arrow(view, engine_scene::connectors::Joint::Item { id, side: Some(side), along: None }, canvas, true),
				_ => self.arrow_down(view, canvas),
			},
			_ => self.draw_down(view, pointer),
		}
	}

	/// The secondary button: the shell shows its menu, and in edit mode the menu is about the item
	/// under the pointer, so that item is selected first unless it already is.
	fn secondary_down(&mut self, view: &View, canvas: Point) -> Outcome {
		if self.mode != Mode::Edit || self.tool != Tool::Select {
			return Outcome::passed();
		}
		let mut redraw = false;
		if let Some(id) = pick(view, self.scope.as_deref(), canvas, false).filter(|id| !self.selection.contains(id)) {
			self.select(view, vec![id]);
			redraw = true;
		}
		Outcome { redraw, ..Outcome::passed() }
	}

	/// Whether a canvas point is on the card or app whose own buttons work for now.
	pub(crate) fn over_entered_host(&self, view: &View, canvas: Point) -> bool {
		let Some(found) = self.host.as_deref().and_then(|id| find(view.scene, id)) else { return false };
		let (x, y) = inverse(&found.world()).apply(canvas.0, canvas.1);
		let rect = found.rect();
		x >= 0.0 && y >= 0.0 && x <= rect.w && y <= rect.h
	}

	/// A finger down with the select tool. A finger that drags pans the canvas, so only a drag
	/// that starts on a handle or on what is already selected acts on the selection; anything
	/// else waits to see whether it is a tap, a pan or a long press.
	fn finger_select_down(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let screen = (pointer.x, pointer.y);
		let canvas = view.camera.to_canvas(screen);
		if self.handle_at(view, screen, true).is_some() {
			return self.select_down(view, pointer);
		}
		// the ground of the frame gone into is empty canvas to its children
		let id = pick(view, self.scope.as_deref(), canvas, false).filter(|id| self.scope.as_deref() != Some(id.as_str()));
		if pointer.clicks >= 2
			&& let Some(outcome) = id.as_deref().and_then(|id| self.enter(view, id, canvas))
		{
			return outcome;
		}
		let on_selection = |id: &String| self.selection.contains(id) || self.selection.iter().any(|selected| is_inside(view.document, id, selected));
		match id {
			Some(id) if on_selection(&id) => self.press_on_item(view, id, screen, canvas, pointer.modifiers, false),
			id => {
				self.gesture = Gesture::Finger { screen, camera: view.camera, id, follow: None };
				Outcome::took()
			}
		}
	}

	pub(crate) fn pointer_move(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let screen = (pointer.x, pointer.y);
		self.last_modifiers = pointer.modifiers;
		if pointer.touch {
			if let Some(outcome) = self.finger_moved(pointer) {
				return outcome;
			}
		} else {
			self.pointer = Some(screen);
		}
		let canvas = view.camera.to_canvas(screen);
		if !self.gesture.is_active() {
			// nothing is held: in edit mode a pointer outlines what it is over
			let _ = canvas;
			let hovers = !pointer.touch && self.mode == Mode::Edit;
			return if hovers { self.hover_at(view, screen, pointer.modifiers) } else { Outcome::passed() };
		}
		if pointer.pointer != self.gesture_pointer {
			return Outcome::took();
		}
		let travel = if pointer.touch { FINGER_TRAVEL } else { PRESS_TRAVEL };
		match std::mem::take(&mut self.gesture) {
			Gesture::None => Outcome::passed(),
			Gesture::Follow { screen: from, event } => {
				// a press that travels is not a press on the link
				if distance(from, screen) < travel {
					self.gesture = Gesture::Follow { screen: from, event };
				}
				Outcome::took()
			}
			Gesture::Press { screen: from, canvas: start, id, narrow } => {
				if distance(from, screen) < travel {
					self.gesture = Gesture::Press { screen: from, canvas: start, id, narrow };
					return Outcome::took();
				}
				// the line of an arrow joined at both ends bends; anything else moves
				if let Some(arrow) = self.press_bends.take().filter(|arrow| *arrow == id) {
					let outcome = self.begin_bend(arrow);
					return match std::mem::take(&mut self.gesture) {
						Gesture::Bend(drag) => {
							let bent = self.bend_to(view, drag, canvas);
							Outcome { edits: bent.edits, ..outcome }
						}
						_ => outcome,
					};
				}
				let mut outcome = self.begin_move(view, start, pointer.modifiers);
				if let Gesture::Move(drag) = std::mem::take(&mut self.gesture) {
					let moved = self.move_to(view, drag, canvas, pointer.modifiers);
					outcome.edits.extend(moved.edits);
					outcome.lifted = moved.lifted;
				}
				outcome
			}
			Gesture::Finger { screen: from, camera, id, follow } => {
				if distance(from, screen) < travel {
					self.gesture = Gesture::Finger { screen: from, camera, id, follow };
					return Outcome::took();
				}
				self.gesture = Gesture::Pan { screen: from, camera };
				Outcome { taken: true, camera: Some(Editor::panned(camera, from, screen)), redraw: true, ..Outcome::default() }
			}
			Gesture::Move(drag) => self.move_to(view, drag, canvas, pointer.modifiers),
			Gesture::Marquee { start, base, .. } => self.marquee_to(view, start, base, canvas),
			Gesture::Resize(drag) => self.resize_to(view, drag, canvas, pointer.modifiers),
			Gesture::Turn(drag) => self.turn_to(drag, canvas, pointer.modifiers),
			Gesture::Pan { screen: from, camera } => {
				self.gesture = Gesture::Pan { screen: from, camera };
				Outcome { taken: true, camera: Some(Editor::panned(camera, from, screen)), redraw: true, ..Outcome::default() }
			}
			Gesture::Pinch(pinch) => {
				self.gesture = Gesture::Pinch(pinch);
				Outcome::took()
			}
			Gesture::Draw(draft) => self.draw_to(view, draft, canvas, pointer.modifiers),
			Gesture::Link(drag) => self.link_to(view, drag, canvas, pointer.modifiers),
			Gesture::Arrow(draft) => self.arrow_to(view, draft, canvas, pointer.modifiers),
			Gesture::End(drag) => self.end_to(view, drag, canvas, pointer.modifiers),
			Gesture::Bend(drag) => self.bend_to(view, drag, canvas),
		}
	}

	pub(crate) fn pointer_up(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let screen = (pointer.x, pointer.y);
		if pointer.touch
			&& let Some(outcome) = self.finger_up(pointer.pointer)
		{
			return outcome;
		}
		if !self.gesture.is_active() {
			return Outcome::passed();
		}
		if pointer.pointer != self.gesture_pointer {
			return Outcome::took();
		}
		let canvas = view.camera.to_canvas(screen);
		let travel = if pointer.touch { FINGER_TRAVEL } else { PRESS_TRAVEL };
		match std::mem::take(&mut self.gesture) {
			Gesture::None => Outcome::passed(),
			Gesture::Follow { screen: from, event } => {
				Outcome { taken: true, events: if distance(from, screen) < travel { vec![event] } else { Vec::new() }, ..Outcome::default() }
			}
			Gesture::Press { id, narrow, .. } => {
				if narrow {
					self.select(view, vec![id]);
				}
				Outcome::redrawn()
			}
			Gesture::Finger { id, follow, .. } => self.tapped(view, id, follow),
			Gesture::Move(drag) => self.end_move(view, drag),
			Gesture::Marquee { .. } => {
				self.follow_scope(view);
				Outcome::redrawn()
			}
			Gesture::Resize(_) | Gesture::Turn(_) => Outcome { commit: true, ..Outcome::redrawn() },
			Gesture::Pan { .. } | Gesture::Pinch(_) => Outcome::took(),
			Gesture::Draw(draft) => {
				// the release may come with no move before it: the draft ends where the pointer is now
				self.draw_to(view, draft, canvas, pointer.modifiers);
				match std::mem::take(&mut self.gesture) {
					Gesture::Draw(draft) => self.end_draw(view, draft),
					_ => Outcome::took(),
				}
			}
			Gesture::Link(drag) => {
				self.link_to(view, drag, canvas, pointer.modifiers);
				match std::mem::take(&mut self.gesture) {
					Gesture::Link(drag) => self.end_link(view, drag),
					_ => Outcome::took(),
				}
			}
			Gesture::Arrow(draft) => {
				self.arrow_to(view, draft, canvas, pointer.modifiers);
				match std::mem::take(&mut self.gesture) {
					Gesture::Arrow(draft) => self.end_arrow(view, draft),
					_ => Outcome::took(),
				}
			}
			Gesture::End(drag) => self.end_end(view, drag, canvas, pointer.modifiers),
			Gesture::Bend(drag) => {
				let mut outcome = self.bend_to(view, drag, canvas);
				self.gesture = Gesture::None;
				outcome.commit = true;
				outcome
			}
		}
	}

	/// A finger lifted where it came down. In browse mode it follows what it was on; in edit mode
	/// it selects the item under it, or clears the selection on empty canvas.
	fn tapped(&mut self, view: &View, id: Option<String>, follow: Option<Event>) -> Outcome {
		if self.mode == Mode::Browse {
			return Outcome { taken: true, events: follow.into_iter().collect(), ..Outcome::default() };
		}
		match id {
			Some(id) => self.select(view, vec![id]),
			None => {
				self.selection.clear();
				self.scope = None;
			}
		}
		Outcome::redrawn()
	}

	/// The face says a finger has been held still for long enough to be a long press. In edit mode
	/// it does what a pointer's press does: it selects the item under it, and the drag that follows
	/// moves it; on empty canvas the drag that follows is a marquee.
	pub(crate) fn held(&mut self, view: &View, pointer: u32) -> Outcome {
		if self.mode != Mode::Edit || pointer != self.gesture_pointer {
			return Outcome::passed();
		}
		let Gesture::Finger { screen, id, .. } = &self.gesture else { return Outcome::passed() };
		let (screen, id) = (*screen, id.clone());
		let canvas = view.camera.to_canvas(screen);
		match id {
			Some(id) => {
				self.select(view, vec![id.clone()]);
				self.gesture = Gesture::Press { screen, canvas, id, narrow: false };
			}
			None => {
				self.selection.clear();
				self.scope = None;
				self.gesture = Gesture::Marquee { start: canvas, now: canvas, base: Vec::new() };
			}
		}
		Outcome::redrawn()
	}

	/// The system took the pointer away: whatever it was doing is taken back.
	pub(crate) fn pointer_cancel(&mut self, pointer: u32) -> Outcome {
		let pinching = matches!(self.gesture, Gesture::Pinch(_));
		let was_finger = self.fingers.lift(pointer);
		if pinching && was_finger {
			self.gesture = Gesture::None;
			return Outcome::took();
		}
		if self.gesture.is_active() && pointer == self.gesture_pointer { self.cancel_gesture() } else { Outcome::passed() }
	}

	/// Drops the gesture in hand and takes back what it has changed.
	pub(crate) fn cancel_gesture(&mut self) -> Outcome {
		match std::mem::take(&mut self.gesture) {
			Gesture::None => Outcome::passed(),
			Gesture::Move(drag) => {
				// copies made for an Option drag go, and the originals are the selection again
				if let Some(originals) = drag.originals() {
					self.selection = originals;
				}
				self.taken_back()
			}
			Gesture::Resize(_) | Gesture::Turn(_) | Gesture::End(_) | Gesture::Bend(_) => self.taken_back(),
			Gesture::Marquee { base, .. } => {
				self.selection = base;
				Outcome::redrawn()
			}
			_ => Outcome::redrawn(),
		}
	}

	/// A cancelled gesture: the edits that put back what it streamed, to be abandoned, not closed
	/// as a change. A gesture that streamed nothing has nothing to abandon.
	fn taken_back(&mut self) -> Outcome {
		let abandon = !self.uncommitted.is_empty();
		Outcome { edits: self.uncommitted.take_back(), abandon, ..Outcome::redrawn() }
	}

	/// Escape steps out of one thing at a time: a gesture, the card that has the keyboard, a text
	/// being typed in, a tool, the frame or group gone into, the selection. It never leaves edit
	/// mode: E and the control do (C.8).
	pub(crate) fn escape(&mut self, view: &View) -> Outcome {
		if self.gesture.is_active() {
			return self.cancel_gesture();
		}
		if self.mode == Mode::Browse {
			return Outcome::passed();
		}
		if self.host.take().is_some() {
			return Outcome::redrawn();
		}
		if self.typing.take().is_some() {
			self.typing_field = Default::default();
			return Outcome::redrawn();
		}
		if self.tool != Tool::Select {
			let mut outcome = Outcome::redrawn();
			self.back_to_select(&mut outcome);
			return outcome;
		}
		if let Some(scope) = self.scope.take() {
			self.select(view, vec![scope]);
			return Outcome::redrawn();
		}
		if !self.selection.is_empty() {
			self.selection.clear();
			return Outcome::redrawn();
		}
		Outcome::passed()
	}

	/// After a tool has made its item, the select tool is the tool again.
	pub(crate) fn back_to_select(&mut self, outcome: &mut Outcome) {
		if self.tool != Tool::Select {
			self.tool = Tool::Select;
			outcome.events.push(Event::Tool(Tool::Select));
		}
	}

	/// A zoom, as an outcome that moves the camera.
	pub(crate) fn zoomed(&self, view: &View, zoom: Zoom) -> Outcome {
		Outcome { taken: true, camera: Some(self.zoom(view, zoom)), redraw: true, ..Outcome::default() }
	}
}

#[cfg(test)]
#[path = "gesture_tests.rs"]
mod tests;
