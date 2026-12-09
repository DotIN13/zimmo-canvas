//! Typing: a text or a note is edited in a real text field the shell lays over it, for the
//! keyboard, the input method and screen readers. The editor says which item, where, and in what
//! style (`Event::EditText`); the field gives its words back through `set_text`.

use crate::items::{WORDED, find};
use crate::{Edit, Editor, Event, Outcome, View};
use engine_scene::Rect;
use engine_scene::layout::{NOTE_PAD, TextStyle, text_style};
use serde_json::Value;

/// The CSS that makes a text field look like the words it lies over: the font shorthand, the
/// letter spacing, the alignment, the colour when the item names one, and a note's padding.
pub(crate) fn field_style(style: &TextStyle, align: &str, color: Option<&str>, padding: f64) -> String {
	let slant = if style.italic { "italic " } else { "" };
	let line = style.line_height.map_or_else(|| "normal".to_string(), |height| format!("{height}"));
	let mut css =
		format!("font: {slant}{} {}px/{line} \"{}\"; letter-spacing: {}px; text-align: {align}", style.weight, style.size, style.family, style.letter_spacing);
	if let Some(color) = color {
		css.push_str(&format!("; color: {color}"));
	}
	if padding > 0.0 {
		css.push_str(&format!("; padding: {padding}px"));
	}
	css
}

impl Editor {
	/// Starts typing in a text or a note that is on the canvas.
	pub(crate) fn begin_typing(&mut self, view: &View, id: &str) -> Outcome {
		let Some(found) = find(view.scene, id).filter(|found| WORDED.contains(&found.kind())) else {
			return Outcome::took();
		};
		let item = found.item();
		let theme = &found.root.placed[found.index as usize].theme;
		let vars = &view.scene.vars;
		let style = text_style(item, vars, theme);
		let align = item.get("textAlign").and_then(Value::as_str).unwrap_or("left");
		// a plain colour is handed over; a gradient or a missing fill is the field's own business
		let color = vars.str(item.get("fill"), theme).filter(|fill| fill.starts_with('#'));
		let padding = if found.kind() == "text" { 0.0 } else { NOTE_PAD };
		let text = match vars.resolve(item.get("content"), theme) {
			Some(Value::String(words)) => words.clone(),
			Some(Value::Null) | None => String::new(),
			Some(other) => other.to_string(),
		};
		self.typing = Some(id.to_string());
		let event = Event::EditText { id: id.to_string(), rect: found.rect(), style: field_style(&style, align, color, padding), text };
		Outcome { events: vec![event], ..Outcome::redrawn() }
	}

	/// Starts typing in an item the editor has just made, which the scene has not laid out yet.
	pub(crate) fn begin_typing_new(&mut self, id: &str, rect: Rect, style: &TextStyle, padding: f64) -> Event {
		self.typing = Some(id.to_string());
		Event::EditText { id: id.to_string(), rect, style: field_style(style, "left", None, padding), text: String::new() }
	}

	/// The field gave its words back. A text left with no words is taken away again; anything else
	/// takes the words as its content. Either way what was typed closes as one change, together
	/// with the making of the item when the text tool made it for these words.
	pub(crate) fn typed(&mut self, view: &View, id: &str, text: &str) -> Outcome {
		if self.typing.as_deref() == Some(id) {
			self.typing = None;
		}
		let Some(node) = view.document.get(id) else {
			return Outcome::passed();
		};
		let mut outcome = Outcome { taken: true, commit: true, redraw: true, ..Outcome::default() };
		if node.kind() == "text" && text.trim().is_empty() {
			outcome.edits.push(Edit::Remove { id: id.to_string() });
			self.selection.retain(|selected| selected != id);
		} else if node.get("content").and_then(Value::as_str) != Some(text) {
			outcome.edits.push(Edit::Set { id: id.to_string(), key: "content".into(), value: Some(Value::String(text.to_string())) });
		}
		outcome
	}
}

#[cfg(test)]
#[path = "text_tests.rs"]
mod tests;
