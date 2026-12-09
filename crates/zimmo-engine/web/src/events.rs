//! What happened, as the page reads it: the events of the engine's face (spec C.1, and the
//! additions `face.ts` marks), each a small JSON object.

use engine_edit::{Event, Mode, Tool};
use serde_json::{Value, json};

pub fn mode_name(mode: Mode) -> &'static str {
	match mode {
		Mode::Browse => "browse",
		Mode::Edit => "edit",
	}
}

pub fn mode_named(name: &str) -> Option<Mode> {
	match name {
		"browse" => Some(Mode::Browse),
		"edit" => Some(Mode::Edit),
		_ => None,
	}
}

const TOOLS: [(Tool, &str); 10] = [
	(Tool::Select, "select"),
	(Tool::Hand, "hand"),
	(Tool::Frame, "frame"),
	(Tool::Text, "text"),
	(Tool::Note, "note"),
	(Tool::Rectangle, "rectangle"),
	(Tool::Ellipse, "ellipse"),
	(Tool::Arrow, "arrow"),
	(Tool::Link, "link"),
	(Tool::Card, "card"),
];

pub fn tool_name(tool: Tool) -> &'static str {
	TOOLS.iter().find(|(known, _)| *known == tool).map_or("select", |(_, name)| name)
}

pub fn tool_named(name: &str) -> Option<Tool> {
	TOOLS.iter().find(|(_, known)| *known == name).map(|(tool, _)| *tool)
}

/// One of the editor's events as the face writes it.
pub fn of_editor(event: &Event) -> Value {
	match event {
		Event::Selection(ids) => json!({ "selection": ids }),
		Event::Follow(href) => json!({ "follow": href }),
		Event::EditText { id, rect, style, text } => {
			json!({ "editText": { "id": id, "box": { "x": rect.x, "y": rect.y, "width": rect.w, "height": rect.h }, "style": style, "text": text } })
		}
		Event::Cursor(cursor) => json!({ "cursor": cursor }),
		Event::Open(url) => json!({ "open": url }),
		Event::Mode(mode) => json!({ "mode": mode_name(*mode) }),
		Event::Tool(tool) => json!({ "tool": tool_name(*tool) }),
		Event::LinkTarget { item, x, y } => json!({ "linkTarget": { "item": item, "point": { "x": x, "y": y } } }),
		Event::Entered(id) => json!({ "entered": id }),
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use engine_scene::Rect;

	#[test]
	fn events_are_written_as_the_face_declares_them() {
		assert_eq!(of_editor(&Event::Selection(vec!["a".into()])), json!({ "selection": ["a"] }));
		assert_eq!(of_editor(&Event::Mode(Mode::Edit)), json!({ "mode": "edit" }));
		assert_eq!(of_editor(&Event::Tool(Tool::Rectangle)), json!({ "tool": "rectangle" }));
		assert_eq!(of_editor(&Event::Entered(None)), json!({ "entered": null }));
		assert_eq!(
			of_editor(&Event::LinkTarget { item: "a".into(), x: 1.0, y: 2.0 }),
			json!({ "linkTarget": { "item": "a", "point": { "x": 1.0, "y": 2.0 } } })
		);
		let edit = of_editor(&Event::EditText {
			id: "t".into(),
			rect: Rect { x: 1.0, y: 2.0, w: 30.0, h: 14.0 },
			style: "font: 14px Inter".into(),
			text: "Hi".into(),
		});
		assert_eq!(edit["editText"]["box"], json!({ "x": 1.0, "y": 2.0, "width": 30.0, "height": 14.0 }));
		for (tool, name) in TOOLS {
			assert_eq!((tool_name(tool), tool_named(name)), (name, Some(tool)));
		}
		assert_eq!(tool_named("lasso"), None);
		assert_eq!(mode_named("edit"), Some(Mode::Edit));
	}
}
