//! What the page and the engine tell each other, as JSON (spec C.1, and the additions `face.ts`
//! marks): the input the page hands in, and what happened, as the page reads it.

use engine_edit::{Event, Input, Mode, Modifiers, Pointer, Tool};
use serde_json::{Value, json};

/// An input as the face writes it (`face.ts`, `InputEvent`): a pointer event, a wheel step or a key.
pub fn input_of(event: &Value) -> Option<Input> {
	let number = |key: &str| event.get(key).and_then(Value::as_f64).unwrap_or(0.0);
	let flag = |key: &str| event.get(key).and_then(Value::as_bool).unwrap_or(false);
	let words = |key: &str| event.get(key).and_then(Value::as_str).unwrap_or("").to_owned();
	let modifiers = Modifiers { shift: flag("shift"), alt: flag("alt"), meta: flag("meta"), ctrl: flag("ctrl") };
	let pointer = || Pointer {
		pointer: number("pointer") as u32,
		x: number("x"),
		y: number("y"),
		button: number("button") as u8,
		clicks: (number("clicks") as u8).max(1),
		modifiers,
		touch: flag("touch"),
	};
	Some(match event.get("type").and_then(Value::as_str)? {
		"pointerdown" => Input::PointerDown(pointer()),
		"pointermove" => Input::PointerMove(pointer()),
		"pointerup" => Input::PointerUp(pointer()),
		"pointercancel" => Input::PointerCancel { pointer: number("pointer") as u32 },
		"wheel" => Input::Wheel { x: number("x"), y: number("y"), delta_x: number("deltaX"), delta_y: number("deltaY"), modifiers, pinch: flag("pinch") },
		"keydown" => Input::KeyDown { key: words("key"), code: words("code"), modifiers },
		"keyup" => Input::KeyUp { key: words("key"), code: words("code"), modifiers },
		// the pointer inside a card or an app, which has it in both modes (C.8)
		"hostPointer" => Input::HostPointer { x: number("x"), y: number("y"), down: flag("down"), modifiers },
		_ => return None,
	})
}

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
	fn an_input_is_read_as_the_face_writes_it() {
		let down = input_of(&json!({ "type": "pointerdown", "pointer": 3, "x": 10.5, "y": 20, "button": 2, "clicks": 2, "shift": true, "alt": false, "meta": false, "ctrl": false, "touch": true })).unwrap();
		assert_eq!(
			down,
			Input::PointerDown(Pointer {
				pointer: 3,
				x: 10.5,
				y: 20.0,
				button: 2,
				clicks: 2,
				modifiers: Modifiers { shift: true, ..Modifiers::default() },
				touch: true
			})
		);
		assert_eq!(
			input_of(&json!({ "type": "wheel", "x": 1, "y": 2, "deltaX": 3, "deltaY": -4, "ctrl": true, "meta": false, "pinch": true })).unwrap(),
			Input::Wheel { x: 1.0, y: 2.0, delta_x: 3.0, delta_y: -4.0, modifiers: Modifiers { ctrl: true, ..Modifiers::default() }, pinch: true }
		);
		assert_eq!(
			input_of(&json!({ "type": "keydown", "key": "e", "code": "KeyE", "shift": false, "alt": false, "meta": true, "ctrl": false })).unwrap(),
			Input::KeyDown { key: "e".into(), code: "KeyE".into(), modifiers: Modifiers { meta: true, ..Modifiers::default() } }
		);
		assert_eq!(input_of(&json!({ "type": "pointercancel", "pointer": 3 })).unwrap(), Input::PointerCancel { pointer: 3 });
		assert_eq!(input_of(&json!({ "type": "scroll" })), None);
	}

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
