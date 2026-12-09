//! The long press: a finger held still for about half a second.
//!
//! The editor keeps no clock (`docs/EDITOR.md`), so the face times it: when a finger has been
//! down for the rules' time with no release, no second finger and no move of more than the rules'
//! slop, the face sends the editor `Input::Hold`. The figures are the rules' (`rules/devices.json`,
//! under "press").

use serde_json::Value;
use std::sync::OnceLock;

/// The rules for a press.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Press {
	/// How long a finger rests before it is a long press, in milliseconds.
	pub long_press: u64,
	/// How far a finger may wander and still be resting, in screen pixels.
	pub touch_slop: f64,
}

impl Press {
	pub fn rules() -> Press {
		static RULES: OnceLock<Press> = OnceLock::new();
		*RULES.get_or_init(|| {
			let rules: Value = serde_json::from_str(include_str!("../../../../rules/devices.json")).unwrap_or(Value::Null);
			let press = rules.get("press");
			Press {
				long_press: press.and_then(|press| press.get("longPress")).and_then(Value::as_u64).unwrap_or(480),
				touch_slop: press.and_then(|press| press.get("slop")).and_then(|slop| slop.get("touch")).and_then(Value::as_f64).unwrap_or(10.0),
			}
		})
	}
}

/// A finger that is down and has not moved, lifted or been joined by another.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Resting {
	pointer: u32,
	x: f64,
	y: f64,
	/// When it came down, in the clock's milliseconds.
	since: u64,
}

/// Watches fingers come down, move and lift, and says when one has rested long enough.
#[derive(Default)]
pub struct Holds {
	resting: Option<Resting>,
}

impl Holds {
	/// A finger came down at a screen point. A second finger while one rests ends the rest: two
	/// fingers are a pinch.
	pub fn down(&mut self, pointer: u32, x: f64, y: f64, now: u64) {
		self.resting = if self.resting.is_some() { None } else { Some(Resting { pointer, x, y, since: now }) };
	}

	/// A finger moved: past the slop it is a drag, not a rest.
	pub fn moved(&mut self, pointer: u32, x: f64, y: f64, rules: &Press) {
		if self.resting.is_some_and(|resting| resting.pointer == pointer && (x - resting.x).hypot(y - resting.y) > rules.touch_slop) {
			self.resting = None;
		}
	}

	/// A finger lifted, or its press was cancelled.
	pub fn up(&mut self, pointer: u32) {
		if self.resting.is_some_and(|resting| resting.pointer == pointer) {
			self.resting = None;
		}
	}

	/// Whether a finger is resting: the face keeps looking at the clock while one is.
	pub fn waiting(&self) -> bool {
		self.resting.is_some()
	}

	/// The finger that has now rested long enough, once.
	pub fn due(&mut self, now: u64, rules: &Press) -> Option<u32> {
		let resting = self.resting.filter(|resting| now.saturating_sub(resting.since) >= rules.long_press)?;
		self.resting = None;
		Some(resting.pointer)
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn the_rules_are_read() {
		assert_eq!(Press::rules(), Press { long_press: 480, touch_slop: 10.0 });
	}

	#[test]
	fn a_finger_held_still_is_a_long_press_once() {
		let rules = Press::rules();
		let mut holds = Holds::default();
		holds.down(1, 100.0, 100.0, 1_000);
		assert!(holds.waiting());
		assert_eq!(holds.due(1_479, &rules), None);
		// a few pixels of wander is still a rest
		holds.moved(1, 106.0, 104.0, &rules);
		assert_eq!(holds.due(1_480, &rules), Some(1));
		assert_eq!(holds.due(2_000, &rules), None, "said once");
		assert!(!holds.waiting());
	}

	#[test]
	fn a_move_a_lift_or_a_second_finger_ends_the_rest() {
		let rules = Press::rules();
		let mut holds = Holds::default();
		holds.down(1, 100.0, 100.0, 0);
		holds.moved(1, 100.0, 111.0, &rules);
		assert_eq!(holds.due(1_000, &rules), None, "it became a drag");
		holds.down(1, 100.0, 100.0, 0);
		holds.up(1);
		assert_eq!(holds.due(1_000, &rules), None, "it was a tap");
		holds.down(1, 100.0, 100.0, 0);
		holds.down(2, 200.0, 100.0, 100);
		assert_eq!(holds.due(1_000, &rules), None, "two fingers are a pinch");
		// another finger's move or lift does not end this one's rest
		holds.up(2);
		holds.up(1);
		holds.down(1, 100.0, 100.0, 2_000);
		holds.moved(2, 500.0, 500.0, &rules);
		holds.up(2);
		assert_eq!(holds.due(2_480, &rules), Some(1));
	}
}
