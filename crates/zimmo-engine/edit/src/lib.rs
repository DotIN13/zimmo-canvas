//! The editor: what a press, a drag, a key and a command do to a canvas.
//!
//! This crate is pure logic. It is handed input and a view of the canvas (the document, the laid
//! out scene, the camera), and answers with an `Outcome`: the edits to make, by item id; whether
//! the gesture ended, which closes them as one change; what to tell the shell; and whether its
//! overlay changed. It draws nothing itself: `overlay` gives the outlines, handles and guides as a
//! model the painter draws, in the same frame as the canvas. It knows nothing of the page, of
//! wasm, or of Loro: the engine's face applies the edits to the document and to the history.
//!
//! This file is the contract between the editor and the engine's face. The types here are fixed;
//! the behaviour behind them is the editor's own modules.

mod arrange;
mod arrow;
mod browse;
mod camera;
mod clipboard;
mod commands;
mod drag;
mod draw;
mod geometry;
mod gesture;
mod handles;
mod hosts;
mod items;
mod keys;
mod link;
mod overlay;
mod pick;
mod resize;
mod select;
mod snap;
mod target;
mod text;
mod touch;
mod turn;
mod uncommitted;

/// Every number and row of C.8, generated from rules/editing.json by tools/gen-rules.mjs.
// written by a tool, as it writes it: not formatted
#[rustfmt::skip]
#[path = "gen/rules.rs"]
pub mod rules;

#[cfg(test)]
mod desk;

use engine_doc::{Document, Ids};
use engine_paint::overlay::Overlay;
use engine_scene::layout::Measure;
use engine_scene::{Rect, Scene};
use serde_json::Value;

pub use zimmo_history::Edit;

/// Edit: items are objects to select and change, as on a whiteboard; a canvas opens in it (3.2).
/// Browse: the canvas reads like a page and nothing moves.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Mode {
	Browse,
	#[default]
	Edit,
}

/// The tools of edit mode (spec 3.2).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Tool {
	#[default]
	Select,
	Hand,
	Frame,
	Text,
	Note,
	Rectangle,
	Ellipse,
	Arrow,
	Link,
	Card,
}

/// Where the canvas is looked at from: the canvas point at the screen's top-left corner, and screen
/// pixels per canvas unit.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Camera {
	pub x: f64,
	pub y: f64,
	pub zoom: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Modifiers {
	pub shift: bool,
	pub alt: bool,
	pub meta: bool,
	pub ctrl: bool,
}

/// One pointer event's facts, in screen pixels from the canvas's top-left corner.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pointer {
	pub pointer: u32,
	pub x: f64,
	pub y: f64,
	/// 0 the main button, 1 the middle, 2 the secondary.
	pub button: u8,
	/// 1 for a press, 2 for a double press, 3 for a triple.
	pub clicks: u8,
	pub modifiers: Modifiers,
	/// True for a finger or a pen.
	pub touch: bool,
}

/// What the person did.
#[derive(Clone, Debug, PartialEq)]
pub enum Input {
	PointerDown(Pointer),
	PointerMove(Pointer),
	PointerUp(Pointer),
	PointerCancel {
		pointer: u32,
	},
	/// A finger has been down and still for long enough to be a long press. The editor keeps no
	/// clock, so the engine's face times it: about half a second after a touch PointerDown with no
	/// PointerUp and no move of more than a few pixels.
	Hold {
		pointer: u32,
	},
	Wheel {
		x: f64,
		y: f64,
		delta_x: f64,
		delta_y: f64,
		modifiers: Modifiers,
		pinch: bool,
	},
	KeyDown {
		key: String,
		code: String,
		modifiers: Modifiers,
	},
	KeyUp {
		key: String,
		code: String,
		modifiers: Modifiers,
	},
	/// The pointer is inside a card or an app, which has it in both modes (C.8): the page tells the
	/// engine where it is, in screen pixels, and whether it was pressed there. The engine lights
	/// the card and, on a press, selects it and gives it the keyboard, without taking the press.
	HostPointer {
		x: f64,
		y: f64,
		down: bool,
		modifiers: Modifiers,
	},
	/// The page drew a frame while a gesture is in hand: near the screen's edge a drag pans the
	/// canvas along (C.8), and the editor has no clock of its own.
	Frame,
}

/// What the editor may look at when it decides.
pub struct View<'a> {
	pub document: &'a Document,
	pub scene: &'a Scene,
	pub measure: &'a dyn Measure,
	pub camera: Camera,
	/// The canvas element's size in screen pixels.
	pub width: f64,
	pub height: f64,
}

/// What the editor tells the shell (the events of spec C.1, and a few more).
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
	/// The selection settled.
	Selection(Vec<String>),
	/// A link was pressed in browse mode.
	Follow(String),
	/// A text is to be edited in a real text field laid over it; `rect` is in canvas units.
	EditText {
		id: String,
		rect: Rect,
		style: String,
		text: String,
	},
	/// The CSS cursor to show.
	Cursor(String),
	/// A card or an app is to be opened in a window.
	Open(String),
	Mode(Mode),
	Tool(Tool),
	/// The link tool was released away from any item, at a canvas point.
	LinkTarget {
		item: String,
		x: f64,
		y: f64,
	},
	/// The person went into an item in edit mode: a card or app was double pressed, to let its own
	/// buttons work, or a frame or group, whose children presses then take. None ends it; leaving
	/// a card or app is always told as None, before anything else gone into is named.
	Entered(Option<String>),
}

/// A step through the person's own changes, which the history keeps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
	Undo,
	Redo,
}

/// What came of an input or a command.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Outcome {
	/// True when the editor took the input; false leaves it to what is under the pointer (a card
	/// in browse mode, real text made on demand) or to the shell.
	pub taken: bool,
	/// The edits to make, in order. They show at once.
	pub edits: Vec<Edit>,
	/// True when the gesture ended: everything applied since the last commit becomes one change.
	pub commit: bool,
	/// True when a gesture was cancelled: `edits` put the canvas back as the gesture found it, and
	/// the face drops everything applied since the last commit from the history, so no change that
	/// comes to nothing is kept. Never true together with `commit`.
	pub abandon: bool,
	/// Take back or bring again one of the person's own changes.
	pub step: Option<Step>,
	/// Where the camera should be now, when the input moved it.
	pub camera: Option<Camera>,
	pub events: Vec<Event>,
	/// The items being dragged, which the painter draws live over the tiles until the drag ends.
	pub lifted: Vec<String>,
	/// True when the overlay changed and the frame should be drawn again.
	pub redraw: bool,
}

impl Outcome {
	/// The input was not the editor's.
	pub fn passed() -> Outcome {
		Outcome::default()
	}

	/// The input was the editor's, and nothing on the screen changed.
	pub(crate) fn took() -> Outcome {
		Outcome { taken: true, ..Outcome::default() }
	}

	/// The input was the editor's, and its overlay changed.
	pub(crate) fn redrawn() -> Outcome {
		Outcome { taken: true, redraw: true, ..Outcome::default() }
	}
}

/// What the shell was last told, so it is told only of changes.
#[derive(Default)]
struct Told {
	selection: Vec<String>,
	entered: Option<String>,
	/// Whether what was told as entered is a card or an app, which has the pointer until told None.
	entered_host: bool,
	cursor: String,
}

/// The editor's own state: the mode, the tool, the selection, the gesture in hand.
pub struct Editor {
	mode: Mode,
	tool: Tool,
	selection: Vec<String>,
	/// The card or app that has the pointer and the keyboard until Escape.
	host: Option<String>,
	/// What is under the pointer in edit mode: the one answer, which lights it (target.rs).
	hover: Option<target::Target>,
	/// The item under the arrow tool, whose side dots show.
	tool_item: Option<String>,
	/// What the last single press was on: a double press is judged by it (C.8).
	last_press: Option<target::Target>,
	/// The arrow joined at both ends whose line was pressed: a drag from the press bends it.
	press_bends: Option<String>,
	/// The card or app whose inside was pressed: let go in place, it becomes active.
	press_activates: Option<String>,
	/// The modifiers of the last pointer event, for a drag carried on by the edge of the screen.
	last_modifiers: Modifiers,
	gesture: gesture::Gesture,
	/// The pointer that began the gesture: only its moves and its release are the gesture's.
	gesture_pointer: u32,
	fingers: touch::Fingers,
	/// The space bar is down: the pointer is the hand.
	space_held: bool,
	/// The text or note a field is laid over.
	typing: Option<String>,
	/// What the field is typing: an item's words, a frame's name, or an arrow's label.
	typing_field: text::Field,
	/// Where the mouse last was on the screen, for the cursor.
	pointer: Option<geometry::Point>,
	ids: Ids,
	uncommitted: uncommitted::Uncommitted,
	told: Told,
	/// The items on their way to the place they were let go for, and how far from it each is drawn now.
	gliding: Vec<(String, geometry::Point)>,
	/// The least and the greatest zoom a pinch or a zoom command may come to.
	zoom_range: (f64, f64),
}

#[cfg(test)]
#[test]
fn a_canvas_opens_in_edit_mode() {
	assert_eq!(Editor::new().mode(), Mode::Edit, "a canvas opens as a whiteboard (3.2)");
}

impl Default for Editor {
	fn default() -> Editor {
		Editor {
			mode: Mode::default(),
			tool: Tool::default(),
			selection: Vec::new(),
			host: None,
			hover: None,
			tool_item: None,
			last_press: None,
			press_bends: None,
			press_activates: None,
			last_modifiers: Modifiers::default(),
			gesture: gesture::Gesture::None,
			gesture_pointer: 0,
			fingers: touch::Fingers::default(),
			space_held: false,
			typing: None,
			typing_field: text::Field::Content,
			pointer: None,
			ids: Ids::new("item"),
			uncommitted: uncommitted::Uncommitted::default(),
			told: Told { cursor: "default".into(), ..Told::default() },
			gliding: Vec::new(),
			zoom_range: (camera::MIN_ZOOM, camera::MAX_ZOOM),
		}
	}
}

impl Editor {
	pub fn new() -> Editor {
		Editor::default()
	}

	/// The word the ids of new items start with. It should be unique to this session (a random
	/// word), so two people drawing on the same canvas at once never make the same id.
	pub fn set_session(&mut self, session: &str) {
		self.ids = Ids::new(session);
	}

	/// The least and the greatest zoom a pinch or a zoom command may come to, in place of the
	/// editor's own (0.02 and 64). Numbers that are not a range are not taken.
	pub fn set_zoom_range(&mut self, least: f64, greatest: f64) {
		if least > 0.0 && least <= greatest && greatest.is_finite() {
			self.zoom_range = (least, greatest);
		}
	}

	pub fn mode(&self) -> Mode {
		self.mode
	}

	/// Changes the mode. Leaving edit mode ends any gesture and clears the selection.
	pub fn set_mode(&mut self, mode: Mode) -> Outcome {
		let outcome = self.change_mode(mode);
		self.finish(None, outcome)
	}

	pub fn tool(&self) -> Tool {
		self.tool
	}

	/// Changes the tool. Tools belong to edit mode: in browse mode nothing happens.
	pub fn set_tool(&mut self, tool: Tool) -> Outcome {
		let outcome = self.change_tool(tool);
		self.finish(None, outcome)
	}

	/// Whether a gesture is in hand: the face sends `Input::Frame` with every frame while one is,
	/// so a drag near the screen's edge pans the canvas along.
	pub fn gesture_active(&self) -> bool {
		self.gesture.is_active()
	}

	/// The items drawn somewhere else than the document has them, and how far off: what a drag
	/// carries out of a row or a column, which takes its new place at the release.
	pub fn carried(&self) -> Vec<(String, (f64, f64))> {
		match &self.gesture {
			gesture::Gesture::Move(drag) => drag.carried(),
			_ => Vec::new(),
		}
	}

	/// The face draws these on their way to their places: the outlines round them go with them.
	pub fn set_gliding(&mut self, gliding: Vec<(String, (f64, f64))>) {
		self.gliding = gliding;
	}

	/// The ids of the selected items.
	pub fn selection(&self) -> &[String] {
		&self.selection
	}

	/// One input from the person.
	pub fn input(&mut self, view: &View, input: &Input) -> Outcome {
		let outcome = match input {
			Input::PointerDown(pointer) => self.pointer_down(view, pointer),
			Input::PointerMove(pointer) => self.pointer_move(view, pointer),
			Input::PointerUp(pointer) => self.pointer_up(view, pointer),
			Input::PointerCancel { pointer } => self.pointer_cancel(*pointer),
			Input::Hold { pointer } => self.held(view, *pointer),
			Input::Wheel { x, y, delta_x, delta_y, modifiers, pinch } => self.wheel(view, (*x, *y), (*delta_x, *delta_y), *modifiers, *pinch),
			Input::KeyDown { key, code, modifiers } => self.key_down(view, key, code, *modifiers),
			Input::KeyUp { key, code, .. } => self.key_up(key, code),
			Input::HostPointer { x, y, down, modifiers } => self.host_pointer(view, (*x, *y), *down, *modifiers),
			Input::Frame => self.frame_tick(view),
		};
		self.finish(Some(view), outcome)
	}

	/// An editor command by name (docs/EDITOR.md lists them). Answers the outcome and the command's own answer.
	pub fn command(&mut self, view: &View, name: &str, args: &Value) -> Result<(Outcome, Value), String> {
		let (outcome, answer) = self.run(view, name, args)?;
		Ok((self.finish(Some(view), Outcome { taken: true, ..outcome }), answer))
	}

	/// The text field the shell laid over a text gave its words back.
	pub fn set_text(&mut self, view: &View, id: &str, text: &str) -> Outcome {
		let outcome = self.typed(view, id, text);
		self.finish(Some(view), outcome)
	}

	/// The document changed under the editor (someone else's change, an undo): what it held on to
	/// that is gone is let go.
	pub fn document_changed(&mut self, view: &View) -> Outcome {
		let here = |id: &String| view.document.get(id).is_some();
		let mut outcome = Outcome::default();
		let before = self.selection.len();
		self.selection.retain(here);
		let mut changed = self.selection.len() != before;
		if self.hover.as_ref().and_then(|t| t.id()).is_some_and(|id| view.document.get(id).is_none()) {
			self.hover = None;
			changed = true;
		}
		for held in [&mut self.host, &mut self.tool_item, &mut self.typing] {
			if held.as_ref().is_some_and(|id| !here(id)) {
				*held = None;
				changed = true;
			}
		}
		// a gesture cannot go on without what it holds: it ends where it stands, as one change
		if self.gesture.held_ids().iter().any(|id| !here(id)) {
			self.gesture = gesture::Gesture::None;
			outcome.commit = true;
			changed = true;
		}
		outcome.redraw = changed;
		self.finish(Some(view), outcome)
	}

	/// What to paint over the canvas now: outlines, handles, guides, drafts.
	pub fn overlay(&self, view: &View) -> Overlay {
		self.overlay_now(view)
	}

	/// The mode changes: the tool is select again, and leaving edit mode drops the gesture in hand
	/// and everything edit mode held.
	pub(crate) fn change_mode(&mut self, mode: Mode) -> Outcome {
		if mode == self.mode {
			return Outcome::passed();
		}
		let mut outcome = self.cancel_gesture();
		self.mode = mode;
		self.fingers.clear();
		self.selection.clear();
		self.host = None;
		self.hover = None;
		self.typing = None;
		outcome.events.push(Event::Mode(mode));
		if self.tool != Tool::Select {
			self.tool = Tool::Select;
			outcome.events.push(Event::Tool(Tool::Select));
		}
		Outcome { taken: true, redraw: true, ..outcome }
	}

	pub(crate) fn change_tool(&mut self, tool: Tool) -> Outcome {
		if tool == self.tool || self.mode != Mode::Edit {
			return Outcome::passed();
		}
		let mut outcome = self.cancel_gesture();
		self.tool = tool;
		self.hover = None;
		outcome.events.push(Event::Tool(tool));
		Outcome { taken: true, redraw: true, ..outcome }
	}

	/// Every outcome leaves through here. What a gesture streams is remembered until it is
	/// committed, so it can be taken back; and the shell is told what settled: the selection, the
	/// item gone into, the cursor.
	fn finish(&mut self, view: Option<&View>, mut outcome: Outcome) -> Outcome {
		// whole numbers go out as integers, as the history keeps them, so 120.0 and 120 never differ
		outcome.edits = std::mem::take(&mut outcome.edits).into_iter().map(Edit::normalized).collect();
		if outcome.edits.is_empty() {
			// a gesture that changed nothing has nothing to close
			outcome.commit &= !self.uncommitted.is_empty();
		} else if let (false, false, Some(view)) = (outcome.commit, outcome.abandon, view) {
			self.uncommitted.note(view.document, &outcome.edits);
		}
		if outcome.commit || outcome.abandon {
			self.uncommitted.clear();
		}
		// what is being dragged stays lifted through an input that is not a move of it (a key, another pointer)
		if outcome.lifted.is_empty() && matches!(self.gesture, gesture::Gesture::Move(_) | gesture::Gesture::Resize(_) | gesture::Gesture::Turn(_)) {
			outcome.lifted = self.gesture.held_ids();
		}
		// an arrow joined to what is being dragged is drawn live with it, as it follows (B.8)
		if !outcome.lifted.is_empty()
			&& let Some(view) = view
		{
			let joined: Vec<String> = view
				.scene
				.arrows
				.keys()
				.filter(|id| !outcome.lifted.contains(id))
				.filter(|id| {
					handles::spec_of(view, id).is_some_and(|spec| {
						[spec.start.item(), spec.end.item()].into_iter().flatten().any(|end| outcome.lifted.iter().any(|lifted| lifted == end))
					})
				})
				.cloned()
				.collect();
			outcome.lifted.extend(joined);
		}
		// a marquee changes the selection with every move; it has settled when the marquee ends
		if !matches!(self.gesture, gesture::Gesture::Marquee { .. }) && self.selection != self.told.selection {
			self.told.selection = self.selection.clone();
			outcome.events.push(Event::Selection(self.selection.clone()));
		}
		let entered = self.host.clone();
		if entered != self.told.entered {
			// a card gives the pointer back on None, even when the person is still inside a frame
			if self.told.entered_host && entered.is_some() {
				outcome.events.push(Event::Entered(None));
			}
			self.told.entered_host = self.host.is_some();
			self.told.entered = entered.clone();
			outcome.events.push(Event::Entered(entered));
		}
		let cursor = self.cursor(view);
		if cursor != self.told.cursor {
			self.told.cursor = cursor.to_string();
			outcome.events.push(Event::Cursor(cursor.to_string()));
		}
		outcome
	}

	/// The CSS cursor that says what a press here would do: the one answer's (target.rs).
	fn cursor(&self, view: Option<&View>) -> &'static str {
		use gesture::Gesture;
		match &self.gesture {
			Gesture::Pan { .. } | Gesture::Pinch(_) => return "grabbing",
			Gesture::Turn(_) => return "turn",
			// while something is dragged, the closed hand (C.8)
			Gesture::Move(_) | Gesture::Bend(_) => return "grabbing",
			Gesture::Resize(drag) => return drag.handle().cursor(),
			Gesture::Draw(_) | Gesture::Link(_) | Gesture::Arrow(_) | Gesture::End(_) => return "crosshair",
			_ => {}
		}
		if self.space_held {
			return "grab";
		}
		let under = view.zip(self.pointer);
		if self.mode == Mode::Browse {
			let follows = under.is_some_and(|(view, screen)| browse::followed_at(view, view.camera.to_canvas(screen)).is_some());
			return if follows { "pointer" } else { "default" };
		}
		match &self.hover {
			Some(target) => target.cursor(),
			None => match self.tool {
				Tool::Hand => "grab",
				Tool::Text => "text",
				Tool::Select => "default",
				_ => "crosshair",
			},
		}
	}
}
