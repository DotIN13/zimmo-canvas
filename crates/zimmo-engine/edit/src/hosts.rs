//! Cards and apps in edit mode (spec 3.2, C.8): live in both modes, so their own buttons, inputs
//! and links work at once. The page tells the engine where the pointer is inside one
//! (`Input::HostPointer`), and the engine lights it and, on a press, selects it and gives it the
//! keyboard, without taking the press. A card is held by its tab or its edge (target.rs) and
//! resized by its corners only (handles.rs).

use crate::geometry::Point;
use crate::target::Target;
use crate::{Editor, Mode, Modifiers, Outcome, View};

impl Editor {
	/// The pointer is inside a card or an app.
	pub(crate) fn host_pointer(&mut self, view: &View, screen: Point, down: bool, modifiers: Modifiers) -> Outcome {
		if self.mode != Mode::Edit || self.gesture.is_active() {
			return Outcome::passed();
		}
		self.pointer = Some(screen);
		let target = self.under_at(view, screen, modifiers, false);
		let Target::Host(id) = target.clone() else {
			// the page and the engine disagree about where the card is: the engine's answer stands
			let changed = self.hover.as_ref() != Some(&target);
			self.hover = Some(target);
			return Outcome { redraw: changed, ..Outcome::passed() };
		};
		let changed = self.hover.as_ref() != Some(&target);
		self.hover = Some(target.clone());
		if !down {
			return Outcome { redraw: changed, ..Outcome::passed() };
		}
		// a press inside: the card's own, and it selects the card and has the keyboard until Escape
		self.typing = None;
		self.last_press = Some(target);
		if modifiers.shift {
			let mut next = self.selection.clone();
			match next.iter().position(|selected| *selected == id) {
				Some(at) => {
					next.remove(at);
				}
				None => next.push(id.clone()),
			}
			self.select(view, next);
		} else {
			self.select(view, vec![id.clone()]);
		}
		self.host = self.selection.contains(&id).then_some(id);
		Outcome { redraw: true, ..Outcome::passed() }
	}
}
