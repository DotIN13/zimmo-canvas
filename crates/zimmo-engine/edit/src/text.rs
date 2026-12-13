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

/// What a text field is laid over to type: an item's words, a frame's name, or an arrow's label.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub(crate) enum Field {
	#[default]
	Content,
	Name,
	Label,
}

impl Editor {
	/// Starts typing a frame's name in place, over the name drawn above it (C.8: a double press on
	/// a region's name renames it).
	pub(crate) fn begin_naming(&mut self, view: &View, id: &str) -> Outcome {
		let Some(found) = find(view.scene, id) else { return Outcome::took() };
		let name = found.item().get("name").and_then(Value::as_str).unwrap_or("").to_string();
		let corner = found.corners()[0];
		let pixel = view.camera.pixel();
		let h = crate::rules::LOOK_NAME_HEIGHT * pixel;
		let rect = Rect { x: corner.0, y: corner.1 - crate::rules::LOOK_NAME_GAP * pixel - h, w: (found.rect().w).max(160.0 * pixel), h };
		let style = TextStyle {
			family: engine_scene::layout::DEFAULT_FONT.into(),
			size: crate::rules::LOOK_NAME_FONT,
			weight: 500.0,
			italic: false,
			letter_spacing: 0.0,
			line_height: None,
		};
		self.typing = Some(id.to_string());
		self.typing_field = Field::Name;
		Outcome { events: vec![Event::EditText { id: id.to_string(), rect, style: field_style(&style, "left", None, 0.0), text: name }], ..Outcome::redrawn() }
	}

	/// Starts typing an arrow's label, at the middle of its line (C.8: a double press on the line).
	pub(crate) fn begin_labelling(&mut self, view: &View, id: &str) -> Outcome {
		let (Some(routed), Some(spec)) = (view.scene.arrows.get(id), crate::handles::spec_of(view, id)) else { return Outcome::took() };
		let middle = routed.middle();
		let pixel = view.camera.pixel();
		let (w, h) = (160.0 * pixel, 24.0 * pixel);
		let rect = Rect { x: middle[0] - w / 2.0, y: middle[1] - h / 2.0, w, h };
		let style =
			TextStyle { family: engine_scene::layout::DEFAULT_FONT.into(), size: 14.0, weight: 400.0, italic: false, letter_spacing: 0.0, line_height: None };
		self.typing = Some(id.to_string());
		self.typing_field = Field::Label;
		Outcome {
			events: vec![Event::EditText { id: id.to_string(), rect, style: field_style(&style, "center", None, 0.0), text: spec.label.unwrap_or_default() }],
			..Outcome::redrawn()
		}
	}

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
		self.typing_field = Field::Content;
		let event = Event::EditText { id: id.to_string(), rect: found.rect(), style: field_style(&style, align, color, padding), text };
		Outcome { events: vec![event], ..Outcome::redrawn() }
	}

	/// Starts typing in an item the editor has just made, which the scene has not laid out yet.
	pub(crate) fn begin_typing_new(&mut self, id: &str, rect: Rect, style: &TextStyle, padding: f64) -> Event {
		self.typing = Some(id.to_string());
		self.typing_field = Field::Content;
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
		let field = std::mem::take(&mut self.typing_field);
		if field == Field::Name {
			let name = text.trim();
			if !name.is_empty() && node.get("name").and_then(Value::as_str) != Some(name) {
				outcome.edits.push(Edit::Set { id: id.to_string(), key: "name".into(), value: Some(Value::String(name.to_string())) });
			}
			return outcome;
		}
		if field == Field::Label {
			if let Some(mut meta) = node.get("metadata").cloned().filter(Value::is_object) {
				let label = text.trim();
				let was = meta.get("label").and_then(Value::as_str).unwrap_or("").to_string();
				if label != was {
					if label.is_empty() {
						meta.as_object_mut().map(|m| m.remove("label"));
					} else {
						meta["label"] = Value::String(label.to_string());
					}
					outcome.edits.push(Edit::Set { id: id.to_string(), key: "metadata".into(), value: Some(meta) });
				}
			}
			return outcome;
		}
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
