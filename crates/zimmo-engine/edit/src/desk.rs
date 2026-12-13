//! A desk for the tests: a canvas with its history, its drawing document, its scene and an
//! editor, and the part the engine's face plays between them.
//!
//! Every outcome is handled as the face handles it: the edits go to the history (a real
//! `CanvasHistory`) and to the drawing document, the scene is laid out again, a commit closes one
//! change, the camera moves, the events are kept. After every edit the two documents are compared,
//! so a test that passes has also shown that the editor's edits mean the same to the history and
//! to the drawing. The camera starts at zoom 1 with the canvas's corner at the screen's, so a
//! screen point and a canvas point are the same numbers unless a test moves the camera.

use crate::{Camera, Edit, Editor, Event, Input, Mode, Modifiers, Outcome, Pointer, Step, Tool, View};
use engine_doc::{Change, DocError, Document};
use engine_paint::overlay::Overlay;
use engine_scene::layout::Estimate;
use engine_scene::{Rect, Scene};
use serde_json::{Value, json};
use zimmo_history::{CanvasHistory, Meta};

pub(crate) const NONE: Modifiers = Modifiers { shift: false, alt: false, meta: false, ctrl: false };
pub(crate) const SHIFT: Modifiers = Modifiers { shift: true, alt: false, meta: false, ctrl: false };
pub(crate) const ALT: Modifiers = Modifiers { shift: false, alt: true, meta: false, ctrl: false };
/// Command: with a pointer it also turns snapping off, so a drag lands exactly where it is taken.
pub(crate) const META: Modifiers = Modifiers { shift: false, alt: false, meta: true, ctrl: false };

pub(crate) struct Desk {
	pub history: CanvasHistory,
	pub document: Document,
	pub scene: Scene,
	pub editor: Editor,
	pub camera: Camera,
	pub width: f64,
	pub height: f64,
	/// Every event since the test last took them.
	pub events: Vec<Event>,
	/// How many changes the editor has closed.
	pub changes: usize,
	/// Whether edits have gone out that no commit has closed yet.
	pub open: bool,
	/// The edits gone out since the last commit: the history takes them when they are committed,
	/// and never sees them when they are abandoned.
	pub uncommitted: Vec<Edit>,
	/// How many gestures were abandoned: cancelled, with what they streamed dropped.
	pub abandoned: usize,
	/// The undo and redo steps the editor asked the history for.
	pub steps: Vec<Step>,
}

fn by_the_person() -> Meta {
	Meta { caller: json!({ "kind": "person", "id": "you" }), turn: None, time: 1_000, kind: "canvas".into(), summary: String::new(), details: None }
}

/// One of the history's edits as the drawing document's change: a place said as a number becomes
/// a key between its neighbours.
fn change_for(document: &Document, edit: &Edit) -> Result<Change, DocError> {
	Ok(match edit {
		Edit::Insert { id, parent, index, fields } => {
			let list = fields.get("type").and_then(Value::as_str).is_some_and(zimmo_history::pen::holds_children);
			Change::Insert { id: id.clone(), parent: parent.clone(), pos: document.place_key(parent.as_deref(), *index, None)?, props: fields.clone(), list }
		}
		Edit::Remove { id } => Change::Remove { id: id.clone() },
		Edit::Set { id, key, value } => Change::Set { id: id.clone(), key: key.clone(), value: value.clone() },
		Edit::Place { id, parent, index } => {
			Change::Place { id: id.clone(), parent: parent.clone(), pos: document.place_key(parent.as_deref(), *index, Some(id))? }
		}
		Edit::SetMeta { key, value } => Change::SetMeta { key: key.clone(), value: value.clone() },
	})
}

/// Three loose boxes and a frame with two things in it.
pub(crate) fn boxes() -> Value {
	json!({"version":"2.26","children":[
		{"type":"rectangle","id":"a","x":0,"y":0,"width":100,"height":100,"fill":"#f00"},
		{"type":"rectangle","id":"b","x":200,"y":0,"width":100,"height":100,"fill":"#0f0"},
		{"type":"rectangle","id":"c","x":400,"y":300,"width":50,"height":50,"fill":"#00f"},
		{"type":"frame","id":"page","name":"Page","x":0,"y":400,"width":300,"height":300,"layout":"none","fill":"#fff","children":[
			{"type":"rectangle","id":"in","x":20,"y":20,"width":60,"height":60,"fill":"#888"},
			{"type":"text","id":"title","x":100,"y":20,"content":"Title","fontSize":20}
		]}
	]})
}

impl Desk {
	/// A canvas in browse mode, as it opens.
	pub fn new(file: Value) -> Desk {
		let mut history = CanvasHistory::create(&file, &by_the_person()).expect("the file is a canvas");
		history.track_undo();
		let document = Document::from_json(history.pen().clone()).expect("the history holds a pen document");
		let scene = Scene::named("desk", &document, false, &Estimate);
		let mut editor = Editor::new();
		editor.set_session("t");
		// the tests written for browse mode start there; `editing` starts in edit mode, as a canvas opens
		editor.set_mode(Mode::Browse);
		Desk {
			history,
			document,
			scene,
			editor,
			camera: Camera { x: 0.0, y: 0.0, zoom: 1.0 },
			width: 1000.0,
			height: 800.0,
			events: Vec::new(),
			changes: 0,
			open: false,
			uncommitted: Vec::new(),
			abandoned: 0,
			steps: Vec::new(),
		}
	}

	/// A canvas in edit mode.
	pub fn editing(file: Value) -> Desk {
		let mut desk = Desk::new(file);
		let outcome = desk.editor.set_mode(Mode::Edit);
		desk.take(outcome);
		desk.events.clear();
		desk
	}

	// ---- what the engine's face does with an outcome

	/// Edits show at once in the drawing document; the history takes them when they are committed.
	fn apply(&mut self, edits: &[Edit]) {
		let applied = self
			.document
			.apply_made(edits.len(), |document, at| change_for(document, &edits[at]))
			.unwrap_or_else(|error| panic!("the drawing document refused {edits:#?}: {error}"));
		self.uncommitted.extend(edits.iter().cloned());
		self.scene.update(&self.document, Some(&applied), &Estimate);
	}

	fn in_step(&self, after: &str) {
		assert_eq!(self.document.to_json()["children"], self.history.pen()["children"], "the history and the drawing fell apart after {after}");
	}

	fn take(&mut self, outcome: Outcome) -> Outcome {
		if !outcome.edits.is_empty() {
			self.apply(&outcome.edits);
			self.open = true;
		}
		assert!(!(outcome.commit && outcome.abandon), "an outcome either closes a change or abandons one");
		if outcome.commit {
			assert!(self.open, "a commit with nothing to close");
			// as the face does: the change that ends a gesture writes each arrow's line into it (B.8)
			let bakes: Vec<Edit> = self
				.scene
				.unbaked
				.iter()
				.flat_map(|(id, fields)| {
					fields.iter().map(move |(key, value)| Edit::Set { id: id.clone(), key: (*key).to_owned(), value: Some(value.clone()) })
				})
				.map(Edit::normalized)
				.collect();
			if !bakes.is_empty() {
				self.apply(&bakes);
			}
			let edits = std::mem::take(&mut self.uncommitted);
			self.history.apply(&edits).unwrap_or_else(|error| panic!("the history refused {edits:#?}: {error:?}"));
			self.history.commit(&by_the_person());
			self.in_step("a commit");
			self.changes += 1;
			self.open = false;
		}
		if outcome.abandon {
			assert!(self.open, "nothing to abandon");
			// the edits put the drawing back; the history never heard of the gesture
			self.uncommitted.clear();
			self.in_step("an abandoned gesture");
			self.abandoned += 1;
			self.open = false;
		}
		if let Some(camera) = outcome.camera {
			self.camera = camera;
		}
		self.steps.extend(outcome.step);
		self.events.extend(outcome.events.iter().cloned());
		outcome
	}

	/// Takes back the last change, as the history does it, and tells the editor.
	pub fn undo(&mut self) {
		let edits = self.history.undo(&by_the_person()).expect("the history can step back");
		let applied = self.document.apply_made(edits.len(), |document, at| change_for(document, &edits[at])).expect("the undo applies to the drawing");
		self.scene.update(&self.document, Some(&applied), &Estimate);
		let outcome = {
			let view = View { document: &self.document, scene: &self.scene, measure: &Estimate, camera: self.camera, width: self.width, height: self.height };
			self.editor.document_changed(&view)
		};
		self.take(outcome);
	}

	// ---- input

	pub fn input(&mut self, input: Input) -> Outcome {
		let outcome = {
			let view = View { document: &self.document, scene: &self.scene, measure: &Estimate, camera: self.camera, width: self.width, height: self.height };
			self.editor.input(&view, &input)
		};
		self.take(outcome)
	}

	pub fn pointer(x: f64, y: f64, modifiers: Modifiers) -> Pointer {
		Pointer { pointer: 1, x, y, button: 0, clicks: 1, modifiers, touch: false }
	}

	pub fn finger(pointer: u32, x: f64, y: f64) -> Pointer {
		Pointer { pointer, x, y, button: 0, clicks: 1, modifiers: NONE, touch: true }
	}

	pub fn down(&mut self, x: f64, y: f64, modifiers: Modifiers) -> Outcome {
		self.input(Input::PointerDown(Desk::pointer(x, y, modifiers)))
	}

	pub fn move_to(&mut self, x: f64, y: f64, modifiers: Modifiers) -> Outcome {
		self.input(Input::PointerMove(Desk::pointer(x, y, modifiers)))
	}

	pub fn up(&mut self, x: f64, y: f64, modifiers: Modifiers) -> Outcome {
		self.input(Input::PointerUp(Desk::pointer(x, y, modifiers)))
	}

	pub fn click(&mut self, x: f64, y: f64, modifiers: Modifiers) -> Outcome {
		self.down(x, y, modifiers);
		self.up(x, y, modifiers)
	}

	/// Two presses in the same place: the second says it is the second.
	pub fn double_click(&mut self, x: f64, y: f64) -> Outcome {
		self.click(x, y, NONE);
		self.input(Input::PointerDown(Pointer { clicks: 2, ..Desk::pointer(x, y, NONE) }));
		self.up(x, y, NONE)
	}

	/// A whole drag: press, move in four steps, release. Answers the release's outcome.
	pub fn drag(&mut self, start: (f64, f64), end: (f64, f64), modifiers: Modifiers) -> Outcome {
		self.down(start.0, start.1, modifiers);
		for step in 1..=4 {
			let share = f64::from(step) / 4.0;
			self.move_to(start.0 + (end.0 - start.0) * share, start.1 + (end.1 - start.1) * share, modifiers);
		}
		self.up(end.0, end.1, modifiers)
	}

	pub fn key(&mut self, key: &str, modifiers: Modifiers) -> Outcome {
		let code = match key {
			" " => "Space".to_string(),
			"]" => "BracketRight".to_string(),
			"[" => "BracketLeft".to_string(),
			_ if key.len() == 1 && key.chars().all(|letter| letter.is_ascii_alphabetic()) => format!("Key{}", key.to_uppercase()),
			_ if key.len() == 1 && key.chars().all(|digit| digit.is_ascii_digit()) => format!("Digit{key}"),
			_ => key.to_string(),
		};
		self.input(Input::KeyDown { key: key.to_string(), code, modifiers })
	}

	pub fn key_up(&mut self, key: &str) -> Outcome {
		let code = if key == " " { "Space" } else { key };
		self.input(Input::KeyUp { key: key.to_string(), code: code.to_string(), modifiers: NONE })
	}

	pub fn command(&mut self, name: &str, args: Value) -> Result<Value, String> {
		let done = {
			let view = View { document: &self.document, scene: &self.scene, measure: &Estimate, camera: self.camera, width: self.width, height: self.height };
			self.editor.command(&view, name, &args)
		};
		let (outcome, answer) = done?;
		self.take(outcome);
		Ok(answer)
	}

	pub fn set_tool(&mut self, tool: Tool) {
		let outcome = self.editor.set_tool(tool);
		self.take(outcome);
	}

	pub fn set_text(&mut self, id: &str, text: &str) -> Outcome {
		let outcome = {
			let view = View { document: &self.document, scene: &self.scene, measure: &Estimate, camera: self.camera, width: self.width, height: self.height };
			self.editor.set_text(&view, id, text)
		};
		self.take(outcome)
	}

	// ---- reading the canvas

	pub fn overlay(&self) -> Overlay {
		let view = View { document: &self.document, scene: &self.scene, measure: &Estimate, camera: self.camera, width: self.width, height: self.height };
		self.editor.overlay(&view)
	}

	/// The one answer under a screen point (target.rs).
	pub fn target(&self, x: f64, y: f64) -> crate::target::Target {
		self.target_with(x, y, NONE)
	}

	/// The one answer under a screen point with these keys held.
	pub fn target_with(&self, x: f64, y: f64, modifiers: crate::Modifiers) -> crate::target::Target {
		let view = View { document: &self.document, scene: &self.scene, measure: &Estimate, camera: self.camera, width: self.width, height: self.height };
		self.editor.target_at(&view, (x, y), modifiers, false)
	}

	pub fn selection(&self) -> Vec<&str> {
		self.editor.selection().iter().map(String::as_str).collect()
	}

	pub fn gesture(&self) -> &'static str {
		self.editor.gesture.name()
	}

	pub fn field(&self, id: &str, key: &str) -> Value {
		self.document.get(id).and_then(|node| node.get(key)).cloned().unwrap_or(Value::Null)
	}

	pub fn number(&self, id: &str, key: &str) -> f64 {
		self.field(id, key).as_f64().unwrap_or(f64::NAN)
	}

	/// An item's x, y, width and height as the document has them.
	pub fn frame(&self, id: &str) -> (f64, f64, f64, f64) {
		(self.number(id, "x"), self.number(id, "y"), self.number(id, "width"), self.number(id, "height"))
	}

	/// The upright box round an item as it is drawn.
	pub fn bounds(&self, id: &str) -> Rect {
		crate::items::find(&self.scene, id).unwrap_or_else(|| panic!("no {id} on the canvas")).bounds()
	}

	/// The ids of an item's children (None: the top level), in order.
	pub fn ids(&self, parent: Option<&str>) -> Vec<String> {
		crate::items::child_ids(&self.document, parent)
	}

	pub fn has(&self, id: &str) -> bool {
		self.document.get(id).is_some()
	}

	/// The canvas as pen JSON.
	pub fn file(&self) -> Value {
		self.document.to_json()
	}

	/// The events since the last call.
	pub fn take_events(&mut self) -> Vec<Event> {
		std::mem::take(&mut self.events)
	}
}
