//! Keys: what each key does, in browse mode and in edit mode. docs/EDITOR.md has the table.
//!
//! A key the editor has no use for is passed on (`taken: false`), so the shell and the browser
//! keep theirs. Copy, cut and paste are passed on too: the shell owns the clipboard, hears the
//! browser's own copy, cut and paste, and runs the commands of those names. A card that has the
//! pointer, and a text being typed in, have the keyboard: only Escape is the editor's then.

use crate::camera::Zoom;
use crate::items::{WORDED, find};
use crate::{Editor, Mode, Modifiers, Outcome, Step, Tool, View};
use engine_scene::hosts::host_of;
use serde_json::{Value, json};

/// The letter a key stands for: the key's own when it is one, else the key's place on the
/// keyboard, since Option turns a letter into a sign on a Mac.
fn letter_of(key: &str, code: &str) -> Option<char> {
	let single = |word: &str| {
		let mut letters = word.chars();
		match (letters.next(), letters.next()) {
			(Some(letter), None) if letter.is_ascii_alphabetic() => Some(letter.to_ascii_lowercase()),
			_ => None,
		}
	};
	single(key).or_else(|| code.strip_prefix("Key").and_then(single))
}

/// The digit of a key by its place on the keyboard, so Shift does not hide it.
fn digit_of(key: &str, code: &str) -> Option<char> {
	let from_code = code.strip_prefix("Digit").or_else(|| code.strip_prefix("Numpad")).and_then(|rest| rest.chars().next()).filter(char::is_ascii_digit);
	from_code.or_else(|| key.chars().next().filter(|digit| key.len() == 1 && digit.is_ascii_digit()))
}

fn tool_for(letter: char) -> Option<Tool> {
	Some(match letter {
		'v' => Tool::Select,
		'h' => Tool::Hand,
		'f' => Tool::Frame,
		't' => Tool::Text,
		'n' => Tool::Note,
		'r' => Tool::Rectangle,
		'o' => Tool::Ellipse,
		'a' => Tool::Arrow,
		'l' => Tool::Link,
		'k' => Tool::Card,
		_ => return None,
	})
}

impl Editor {
	pub(crate) fn key_down(&mut self, view: &View, key: &str, code: &str, modifiers: Modifiers) -> Outcome {
		if key == "Escape" {
			return self.escape(view);
		}
		// a card that has the pointer has the keyboard too, and so does the field a text is typed in
		if self.host.is_some() || self.typing.is_some() {
			return Outcome::passed();
		}
		let command = modifiers.meta || modifiers.ctrl;
		if (key == " " || code == "Space") && !command {
			// held, the space bar is the hand
			self.space_held = true;
			return Outcome::took();
		}
		if self.gesture.is_active() {
			// a drag is not interrupted by a key
			return Outcome::took();
		}
		if !command
			&& !modifiers.alt
			&& let Some(digit) = digit_of(key, code)
		{
			return match digit {
				'0' => self.zoomed(view, Zoom::Fit),
				'1' => self.zoomed(view, Zoom::Whole),
				'2' => self.zoomed(view, Zoom::Selection),
				_ => Outcome::passed(),
			};
		}
		let letter = letter_of(key, code);
		if self.mode == Mode::Browse {
			return if letter == Some('e') && !command && !modifiers.alt { self.change_mode(Mode::Edit) } else { Outcome::passed() };
		}
		// E switches to browse mode and back; Escape never does (C.8)
		if letter == Some('e') && !command && !modifiers.alt {
			return self.change_mode(Mode::Browse);
		}
		let bracket = match (key, code) {
			("]", _) | (_, "BracketRight") => Some(true),
			("[", _) | (_, "BracketLeft") => Some(false),
			_ => None,
		};
		if let Some(forward) = bracket {
			// one step, or with Option all the way
			let name = match (forward, modifiers.alt) {
				(true, false) => "bring-forward",
				(true, true) => "bring-to-front",
				(false, false) => "send-backward",
				(false, true) => "send-to-back",
			};
			return self.keyed(view, name, &Value::Null);
		}
		if command {
			return match letter {
				Some('z') => Outcome { taken: true, step: Some(if modifiers.shift { Step::Redo } else { Step::Undo }), ..Outcome::default() },
				Some('y') => Outcome { taken: true, step: Some(Step::Redo), ..Outcome::default() },
				Some('a') => self.keyed(view, "select-all", &Value::Null),
				Some('d') => self.keyed(view, "duplicate", &Value::Null),
				Some('g') => self.keyed(view, if modifiers.shift { "ungroup" } else { "group" }, &Value::Null),
				// copy, cut and paste are the shell's: it owns the clipboard
				_ => Outcome::passed(),
			};
		}
		let pace = if modifiers.shift { 10.0 } else { 1.0 };
		match key {
			"Delete" | "Backspace" => self.keyed(view, "delete", &Value::Null),
			"ArrowLeft" => self.keyed(view, "nudge", &json!({ "x": -pace })),
			"ArrowRight" => self.keyed(view, "nudge", &json!({ "x": pace })),
			"ArrowUp" => self.keyed(view, "nudge", &json!({ "y": -pace })),
			"ArrowDown" => self.keyed(view, "nudge", &json!({ "y": pace })),
			"Enter" => self.enter_selected(view),
			_ if modifiers.alt => Outcome::passed(),
			_ => match letter.and_then(tool_for) {
				// the key is the editor's even when the tool is already the one in hand
				Some(tool) => Outcome { taken: true, ..self.change_tool(tool) },
				None => Outcome::passed(),
			},
		}
	}

	pub(crate) fn key_up(&mut self, key: &str, code: &str) -> Outcome {
		if (key == " " || code == "Space") && self.space_held {
			self.space_held = false;
			return Outcome::took();
		}
		Outcome::passed()
	}

	/// A command run by a key: the key is the editor's whether or not the command had anything to do.
	fn keyed(&mut self, view: &View, name: &str, args: &Value) -> Outcome {
		match self.run(view, name, args) {
			Ok((outcome, _)) => Outcome { taken: true, ..outcome },
			Err(_) => Outcome::took(),
		}
	}

	/// Enter goes into the one selected item, as a double press does: a text is typed in, a card
	/// takes the pointer, and a frame or a group has everything in it selected.
	pub(crate) fn enter_selected(&mut self, view: &View) -> Outcome {
		let [id] = self.selection.as_slice() else { return Outcome::took() };
		let id = id.clone();
		let Some(found) = find(view.scene, &id) else { return Outcome::took() };
		if WORDED.contains(&found.kind()) {
			return self.begin_typing(view, &id);
		}
		if host_of(found.item()).is_some() {
			return self.enter(view, &id, found.centre()).unwrap_or_else(Outcome::took);
		}
		let inside: Vec<String> = found.children().filter(|child| child.in_document() && child.visible()).map(|child| child.id().to_string()).collect();
		if inside.is_empty() {
			return Outcome::took();
		}
		self.select(view, inside);
		Outcome::redrawn()
	}
}

#[cfg(test)]
#[path = "keys_tests.rs"]
mod tests;
