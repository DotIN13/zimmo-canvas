//! One open canvas as the engine holds it (spec 6, C.1): the face's logic, without the browser.
//!
//! A `Canvas` owns the canvas's document (`mirror.rs`), lays it out, takes the person's input,
//! carries out what the editor decides, moves the camera, places the hosts, hands text over on
//! demand, and says what to draw each frame. The wasm bindings (`bind.rs`) only carry calls across
//! and run the draw lists on the graphics card; everything here also runs, and is tested, natively.
//!
//! What a frame is made of:
//!
//! - on the drawing canvas, under the cards: the canvas's ground, the tiles the worker painted
//!   (`screen.rs`), each host's picture in its box (a portal's boxes, from its canvas's outline),
//!   and whatever a drag has lifted, drawn live;
//! - on the overlays canvas, over the cards: what the editor asks for (outlines, handles, guides),
//!   agents at work, and the places a search found.
//!
//! The lists themselves are written in `canvas/drawing.rs`.
//!
//! The worker that paints the tiles is told what it needs through notes (`take_notes`).

mod drawing;

use crate::camera::{Camera, Coast, Feel, pan, view};
use crate::events::of_editor;
use crate::hosts::Hosts;
use crate::mirror::{Mirror, Step};
use crate::painter::{ICON_STROKE, captions_json, ink_of, key_json, key_of, reached};
use crate::portals;
use crate::press::{Holds, Press};
use crate::screen::Screen;
use crate::scripts;
use crate::wire;
use crate::words::{self, Match};
use engine_edit::{Editor, Event, Input, Mode, Outcome, Tool, View};
use engine_paint::hosts::Caption;
use engine_paint::list::DrawList;
use engine_paint::outline::{Outline, Place};
use engine_paint::painter::IconShape;
use engine_paint::tiles::{Key, scale_for};
use engine_scene::hosts::HostKind;
use engine_scene::{Rect, Scene};
use engine_text::Text;
use engine_text::atlas::Atlas;
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet};

/// An agent at work on this canvas (spec E.5).
#[derive(Clone, Debug, PartialEq)]
pub struct Presence {
	pub agent: String,
	pub name: String,
	/// A CSS colour, as the shell has it.
	pub color: String,
	pub items: Vec<String>,
	pub position: Option<(f64, f64)>,
}

/// What one frame did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FrameOut {
	pub drew: bool,
	/// The camera or an animation is still moving, or tiles are still to come: keep asking for frames.
	pub moving: bool,
	pub hosts: usize,
	/// Every tile the view needs at this camera is laid down: nothing it shows waits on the worker.
	pub whole: bool,
}

/// A frame: what it did, and what to draw on the drawing canvas when anything changed.
pub struct Frame {
	pub out: FrameOut,
	pub drawing: Option<DrawList>,
	/// True once when nothing has moved for a while: what is kept for the next gesture may go.
	pub rests: bool,
}

/// The camera on its way somewhere (to a place a search found).
struct Glide {
	from: Camera,
	to: Camera,
	start: f64,
}

/// What was let go of in a row or a column, on its way from under the pointer to its new place.
struct Settle {
	/// The items, and how far from its place each was when it was let go.
	from: Vec<(String, (f64, f64))>,
	/// The frame it began in.
	start: Option<f64>,
}

/// How long what was let go of takes to its place, in milliseconds.
const SETTLE_MS: f64 = 140.0;
/// How long a glide takes, in milliseconds, and how long the page waits for a new level of tiles to
/// cover the window before it shows what has come of it.
const GLIDE_MS: f64 = 260.0;
const SHOW_AFTER_MS: f64 = 500.0;
/// How long nothing has moved when what a gesture needs to be smooth is let go: as much again as
/// what is on the screen takes, and made anew in the first frames of the next one.
const REST_MS: f64 = 4000.0;

pub struct Canvas {
	name: String,
	mirror: Mirror,
	scene: Scene,
	text: Text,
	editor: Editor,
	feel: Feel,
	camera: Camera,
	/// The canvas element's size in CSS pixels, and device pixels a CSS pixel.
	size: (f64, f64),
	dpr: f64,
	dark: bool,
	/// Who makes the changes the editor commits, and what the time is (epoch milliseconds).
	caller: Value,
	clock: Box<dyn Fn() -> u64>,
	hosts: Hosts,
	pub screen: Screen,
	/// The glyph textures: the drawing canvas's, and the overlays' own when they are on another device.
	pub atlas: RefCell<Atlas>,
	pub overlay_atlas: Option<RefCell<Atlas>>,
	events: Vec<Value>,
	/// Notes for the worker that paints the tiles.
	notes: Vec<Value>,
	/// What could not be done and why, for the console.
	pub warnings: Vec<String>,
	selection: HashSet<String>,
	entered: Option<String>,
	/// What the editor is dragging, and what it put down whose tiles have not come back yet: both
	/// are drawn live.
	lifted: HashSet<String>,
	/// What the editor itself holds lifted: `lifted` is these and what is still on its way down.
	held: HashSet<String>,
	settle: Option<Settle>,
	/// The parts of the canvas the person's own change reached whose tiles are not painted with it
	/// yet, each with the mark the worker answers once they are: until then the page paints them
	/// itself, so the drawing never lags behind the cards, and what was picked up is gone from
	/// where it was at once.
	stale: Vec<(u64, Rect)>,
	mark: u64,
	/// What is drawn away from its place this frame, and how far.
	shifts: Vec<(String, (f64, f64))>,
	landing: HashSet<String>,
	/// The text a field is open over, and the hrefs known to be broken.
	muted: Option<String>,
	broken: HashSet<String>,
	presence: Vec<Presence>,
	query: String,
	found: Vec<Match>,
	current: Option<usize>,
	/// The text item the pointer rests on, in browse mode.
	hovered: Option<String>,
	coast: Option<Coast>,
	glide: Option<Glide>,
	/// How far a finger's pan moved the drawing since the last frame, and the speed that makes.
	panned: (f64, f64),
	throw: Option<Coast>,
	last_frame: Option<f64>,
	/// The camera moved since the last frame, and when it last did.
	camera_changed: bool,
	camera_moved_at: f64,
	zoom_changed: bool,
	zoomed_at: f64,
	zooming: bool,
	/// The scale tiles are wanted at, and since when.
	wanted: (u32, f64),
	told_camera: Option<Value>,
	/// When something last moved, and whether what was kept for that has been let go since.
	moved_at: f64,
	rested: bool,
	/// Frames are drawn again after a sleep: the next one is counted as a move.
	woken: bool,
	/// The image fills' pictures asked of the worker that have not come.
	images_asked: HashSet<String>,
	/// Icons by key, for what a drag has lifted; and the words the page gave for hosts, by url.
	icons: HashMap<String, IconShape>,
	captions: HashMap<String, Caption>,
	/// The outlines the page gave for the canvases portals point at, by the portal's url.
	outlines: HashMap<String, Outline>,
	/// The scripts a font file has been handed over for, and the ones the canvas's words still call
	/// for (None: to be read again).
	scripts_given: BTreeSet<String>,
	scripts_wanted: Option<Vec<String>>,
	/// A finger that is down and still, timed for a long press.
	holds: Holds,
	dirty: bool,
}

impl Canvas {
	/// The engine for the canvas called `name`: `fonts` are font files' bytes, `snapshot` is the
	/// canvas as the core sent it (a Loro update holding everything), and `clock` says the time.
	pub fn new(name: &str, fonts: Vec<Vec<u8>>, dark: bool, snapshot: &[u8], clock: Box<dyn Fn() -> u64>) -> Result<Canvas, String> {
		let mirror = Mirror::open(snapshot)?;
		let mut text = Text::new();
		for bytes in fonts {
			text.add_font_file(bytes);
		}
		let scene = Scene::named(name, &mirror.document, dark, &text);
		let mut canvas = Canvas {
			name: name.to_owned(),
			mirror,
			scene,
			text,
			editor: Editor::new(),
			feel: Feel::rules(),
			camera: Camera { x: 0.0, y: 0.0, zoom: 1.0 },
			size: (1.0, 1.0),
			dpr: 1.0,
			dark,
			caller: json!({ "kind": "person" }),
			clock,
			hosts: Hosts::new(),
			screen: Screen::new(),
			atlas: RefCell::new(Atlas::new()),
			overlay_atlas: None,
			events: Vec::new(),
			notes: Vec::new(),
			warnings: Vec::new(),
			selection: HashSet::new(),
			entered: None,
			lifted: HashSet::new(),
			held: HashSet::new(),
			settle: None,
			shifts: Vec::new(),
			stale: Vec::new(),
			mark: 0,
			landing: HashSet::new(),
			muted: None,
			broken: HashSet::new(),
			presence: Vec::new(),
			query: String::new(),
			found: Vec::new(),
			current: None,
			hovered: None,
			coast: None,
			glide: None,
			panned: (0.0, 0.0),
			throw: None,
			last_frame: None,
			camera_changed: false,
			camera_moved_at: f64::NEG_INFINITY,
			zoom_changed: false,
			zoomed_at: f64::NEG_INFINITY,
			zooming: false,
			wanted: (0, 0.0),
			told_camera: None,
			moved_at: f64::NEG_INFINITY,
			rested: true,
			woken: false,
			images_asked: HashSet::new(),
			icons: HashMap::new(),
			captions: HashMap::new(),
			outlines: HashMap::new(),
			scripts_given: BTreeSet::new(),
			scripts_wanted: None,
			holds: Holds::default(),
			dirty: true,
		};
		canvas.hosts.read(&canvas.scene);
		canvas.note_document();
		canvas.note_marks();
		Ok(canvas)
	}

	// ---- the document (spec C.1: apply, takeChanges)

	/// Changes from the core: a Loro update for this canvas. An update that is not this canvas's
	/// leaves the engine where it was and says so (`lost`).
	pub fn apply(&mut self, update: &[u8]) {
		match self.mirror.import(update) {
			Ok(Some(step)) => {
				self.changed(step, false);
				self.tell_editor();
			}
			Ok(None) => {}
			Err(why) => self.events.push(json!({ "lost": why })),
		}
	}

	/// The editor's own changes since the last call, as a Loro update to send.
	pub fn take_changes(&mut self) -> Option<Vec<u8>> {
		self.mirror.take_changes()
	}

	/// The document changed, by the person here (`own`) or elsewhere: lay out what it touched, tell
	/// the worker, and read the hosts again.
	fn changed(&mut self, step: Step, own: bool) {
		let updated = self.scene.update(&self.mirror.document, step.applied.as_ref(), &self.text);
		let areas = if own { reached(&self.scene, &updated, &self.lifted) } else { Vec::new() };
		// new words may call for a font the engine does not have yet
		let words = |change: &engine_doc::Change| match change {
			engine_doc::Change::Insert { .. } => true,
			engine_doc::Change::Set { key, .. } => matches!(key.as_str(), "content" | "label" | "url" | "href" | "links" | "model" | "ref"),
			_ => false,
		};
		if step.changes.as_ref().is_none_or(|changes| changes.iter().any(words)) {
			self.scripts_wanted = None;
		}
		match step.changes {
			Some(changes) => self.notes.push(json!({ "type": "changes", "generation": self.mirror.document.generation, "changes": wire::write(&changes) })),
			None => self.note_document(),
		}
		self.stale_at(areas);
		if self.hosts.read(&self.scene) {
			self.events.push(json!({ "hostsChanged": true }));
		}
		if !self.query.is_empty() {
			self.found = words::find(&self.scene, &self.text, &self.query);
			self.current = self.current.filter(|index| *index < self.found.len());
		}
		if self.hovered.as_ref().is_some_and(|id| self.scene.find(id).is_none()) {
			self.hover(None);
		}
		self.dirty = true;
	}

	/// The tiles on these parts are behind: the worker is to say when they are not.
	fn stale_at(&mut self, areas: Vec<Rect>) {
		if areas.is_empty() {
			return;
		}
		self.mark += 1;
		self.stale.extend(areas.into_iter().map(|area| (self.mark, area)));
		self.notes.push(json!({ "type": "mark", "mark": self.mark }));
	}

	fn note_document(&mut self) {
		self.notes.push(json!({ "type": "document", "pen": self.mirror.document.to_json(), "dark": self.dark, "generation": self.mirror.document.generation }));
	}

	/// The document changed under the editor (someone else's change, an undo): it lets go of what
	/// is gone.
	fn tell_editor(&mut self) {
		let view =
			View { document: &self.mirror.document, scene: &self.scene, measure: &self.text, camera: self.camera, width: self.size.0, height: self.size.1 };
		let outcome = self.editor.document_changed(&view);
		self.carry_out(outcome, true);
	}

	// ---- input (spec C.1: input, setMode, setText; additions: setTool, command, setCaller)

	/// A press, a move, a release, a wheel step or a key. True when the engine took it.
	pub fn input(&mut self, input: &Input) -> bool {
		if let Input::Wheel { x, y, delta_x, delta_y, modifiers, pinch } = input {
			// A card or app that was gone into scrolls itself: the editor knows, and passes the wheel on.
			let view =
				View { document: &self.mirror.document, scene: &self.scene, measure: &self.text, camera: self.camera, width: self.size.0, height: self.size.1 };
			let outcome = self.editor.input(&view, input);
			if !outcome.taken {
				return false;
			}
			// Otherwise the wheel and the pinch are the engine's own, with the rules' limits and feel:
			// pan, and zoom about the pointer. Where the editor would have put the camera is set aside.
			self.carry_out(Outcome { camera: None, ..outcome }, false);
			self.stop_moving();
			let zooming = modifiers.ctrl || modifiers.meta || *pinch;
			let next = self.feel.wheel(self.camera, *x, *y, *delta_x, *delta_y, zooming, *pinch);
			self.move_camera(next);
			return true;
		}
		// a finger held still is a long press, which the engine times for the editor (`press.rs`)
		match input {
			Input::PointerDown(pointer) if pointer.touch => self.holds.down(pointer.pointer, pointer.x, pointer.y, (self.clock)()),
			Input::PointerMove(pointer) => self.holds.moved(pointer.pointer, pointer.x, pointer.y, &Press::rules()),
			Input::PointerUp(pointer) => self.holds.up(pointer.pointer),
			Input::PointerCancel { pointer } => self.holds.up(*pointer),
			_ => {}
		}
		if matches!(input, Input::PointerDown(_)) {
			self.stop_moving();
		}
		let before = self.camera;
		let view =
			View { document: &self.mirror.document, scene: &self.scene, measure: &self.text, camera: self.camera, width: self.size.0, height: self.size.1 };
		let carried = self.editor.carried();
		let places = self.places_of(&carried);
		let outcome = self.editor.input(&view, input);
		let taken = outcome.taken;
		self.carry_out(outcome, false);
		if !places.is_empty() && self.editor.carried().is_empty() {
			self.settle_from(places);
		}
		match input {
			Input::PointerMove(pointer) => {
				// a finger's pan is remembered, to coast on when it lets go
				if pointer.touch && self.camera.zoom == before.zoom {
					self.panned.0 += (before.x - self.camera.x) * self.camera.zoom;
					self.panned.1 += (before.y - self.camera.y) * self.camera.zoom;
				}
				if self.editor.mode() == Mode::Browse {
					let over = words::text_at(&self.scene, self.camera, pointer.x, pointer.y);
					self.hover(over);
				}
			}
			Input::PointerUp(pointer) if pointer.touch => self.coast = self.throw.take(),
			_ => {}
		}
		taken
	}

	/// Where the items a drag carries are drawn: each one's corner on the canvas.
	fn places_of(&self, carried: &[(String, (f64, f64))]) -> Vec<(String, (f64, f64))> {
		let corner = |id: &str| self.scene.find(id).map(|(root, index)| self.scene.roots[root].bounds[index as usize]);
		carried.iter().filter_map(|(id, step)| corner(id).map(|at| (id.clone(), (at.x + step.0, at.y + step.1)))).collect()
	}

	/// A drag let go of what it carried at these corners: each goes from there to the place it has
	/// now, in a moment, and not in one jump.
	fn settle_from(&mut self, places: Vec<(String, (f64, f64))>) {
		let now: HashMap<String, (f64, f64)> = self.places_of(&places.iter().map(|(id, _)| (id.clone(), (0.0, 0.0))).collect::<Vec<_>>()).into_iter().collect();
		let from: Vec<(String, (f64, f64))> = places
			.into_iter()
			.filter_map(|(id, was)| now.get(&id).map(|at| (id, (was.0 - at.0, was.1 - at.1))))
			.filter(|(_, (dx, dy))| dx.hypot(*dy) * self.camera.zoom > 1.0)
			.collect();
		if from.is_empty() {
			return;
		}
		self.settle = Some(Settle { from, start: None });
		self.lift_held();
		self.dirty = true;
	}

	/// What is drawn away from its place at `now`: what a drag carries, and what goes to its place.
	fn shifts_at(&mut self, now: f64) -> Vec<(String, (f64, f64))> {
		let mut shifts = self.editor.carried();
		if let Some(settle) = &mut self.settle {
			let part = ((now - *settle.start.get_or_insert(now)) / SETTLE_MS).clamp(0.0, 1.0);
			let left = (1.0 - part).powi(3);
			let going: Vec<_> = settle.from.iter().filter(|(id, _)| !shifts.iter().any(|(carried, _)| carried == id)).cloned().collect();
			shifts.extend(going.into_iter().map(|(id, (dx, dy))| (id, (dx * left, dy * left))));
			self.dirty = true;
			if part >= 1.0 {
				shifts = self.editor.carried();
				self.settle = None;
				self.lift_held();
			}
		}
		shifts
	}

	/// The word the ids of items made here start with: one of its own for each engine, so two
	/// people drawing at once never make the same id.
	pub fn set_session(&mut self, word: &str) {
		self.editor.set_session(word);
	}

	pub fn mode(&self) -> Mode {
		self.editor.mode()
	}

	/// Edit is the default (3.2): a canvas opens as a whiteboard.
	pub fn set_mode(&mut self, mode: Mode) {
		let outcome = self.editor.set_mode(mode);
		self.carry_out(outcome, false);
		if mode != Mode::Browse {
			self.hover(None);
		}
	}

	pub fn set_tool(&mut self, tool: Tool) {
		let outcome = self.editor.set_tool(tool);
		self.carry_out(outcome, false);
	}

	/// An editor command by name with its arguments; answers the command's own answer.
	pub fn command(&mut self, name: &str, args: &Value) -> Result<Value, String> {
		let view =
			View { document: &self.mirror.document, scene: &self.scene, measure: &self.text, camera: self.camera, width: self.size.0, height: self.size.1 };
		let (outcome, answer) = self.editor.command(&view, name, args)?;
		self.carry_out(outcome, false);
		Ok(answer)
	}

	/// The text field the page laid over a text gave its words back.
	pub fn set_text(&mut self, id: &str, text: &str) {
		let view =
			View { document: &self.mirror.document, scene: &self.scene, measure: &self.text, camera: self.camera, width: self.size.0, height: self.size.1 };
		let outcome = self.editor.set_text(&view, id, text);
		self.carry_out(outcome, false);
		self.mute(None);
	}

	/// Who makes the changes the editor commits: a caller as the API writes one (JSON), or a name.
	pub fn set_caller(&mut self, caller: &str) {
		self.caller = serde_json::from_str(caller).unwrap_or_else(|_| Value::String(caller.to_owned()));
	}

	/// Carries out what the editor decided. `settling` is true for what it decides on hearing the
	/// document changed, which is never heard as a change again.
	fn carry_out(&mut self, outcome: Outcome, settling: bool) {
		if !outcome.edits.is_empty() {
			match self.mirror.edit(&outcome.edits) {
				Ok(Some(step)) => self.changed(step, true),
				Ok(None) => {}
				Err(why) => self.warnings.push(format!("The editor's edit was refused: {why}")),
			}
		}
		if outcome.commit {
			// an arrow is drawn as routed while the gesture runs; the change that ends it writes the
			// line into the arrow's own fields (B.8), so the file says where every arrow is
			self.bake_arrows();
			let (read_again, refused) = self.mirror.commit(&self.caller, (self.clock)());
			if let Some(why) = refused {
				self.warnings.push(format!("The history refused a change, and the canvas is as it was before it: {why}"));
			}
			if let Some(step) = read_again {
				self.changed(step, true);
			}
		} else if outcome.abandon {
			// a cancelled gesture: its last edits put the canvas back, and the history never hears of it
			if let Some(step) = self.mirror.abandon() {
				self.changed(step, true);
			}
		}
		let mut stepped = false;
		if let Some(step) = outcome.step {
			match self.mirror.step(step == engine_edit::Step::Undo, &self.caller, (self.clock)()) {
				Ok(Some(step)) => {
					self.changed(step, true);
					stepped = true;
				}
				Ok(None) => {}
				Err(why) => self.warnings.push(format!("That change could not be taken back: {why}")),
			}
		}
		if let Some(camera) = outcome.camera {
			self.move_camera(camera);
		}
		for event in &outcome.events {
			match event {
				Event::Selection(ids) => {
					self.selection = ids.iter().cloned().collect();
					if self.muted.as_ref().is_some_and(|id| !self.selection.contains(id)) {
						self.mute(None);
					}
				}
				Event::Entered(id) => self.entered = id.clone(),
				Event::EditText { id, .. } => self.mute(Some(id.clone())),
				Event::Mode(_) => self.mute(None),
				_ => {}
			}
			self.events.push(of_editor(event));
			self.dirty = true;
		}
		// every outcome names what is being dragged: none means nothing is
		self.held = outcome.lifted.into_iter().collect();
		self.lift_held();
		if outcome.redraw {
			self.dirty = true;
		}
		if stepped && !settling {
			self.tell_editor();
		}
	}

	/// Writes into the document the line each arrow is drawn with, where the document does not say it yet.
	fn bake_arrows(&mut self) {
		let bakes: Vec<engine_edit::Edit> = self
			.scene
			.unbaked
			.iter()
			.flat_map(|(id, fields)| {
				fields.iter().map(move |(key, value)| engine_edit::Edit::Set { id: id.clone(), key: (*key).to_owned(), value: Some(value.clone()) })
			})
			.map(engine_edit::Edit::normalized)
			.collect();
		if bakes.is_empty() {
			return;
		}
		match self.mirror.edit(&bakes) {
			Ok(Some(step)) => self.changed(step, true),
			Ok(None) => {}
			Err(why) => self.warnings.push(format!("An arrow's line could not be written: {why}")),
		}
	}

	/// Lifts what the editor holds, and what is still on its way to its place after it let go.
	fn lift_held(&mut self) {
		let settling = self.settle.iter().flat_map(|settle| settle.from.iter().map(|(id, _)| id.clone()));
		let ids = self.held.iter().cloned().chain(settling).collect();
		self.lift(ids);
	}

	/// The editor is dragging these items and no others. What it put down is drawn live until the
	/// worker says its tiles are painted with it.
	fn lift(&mut self, ids: HashSet<String>) {
		if ids == self.lifted {
			return;
		}
		self.landing.extend(self.lifted.difference(&ids).cloned());
		for id in &ids {
			self.landing.remove(id);
		}
		let taken: Vec<Rect> = ids.difference(&self.lifted).flat_map(|id| ink_of(&self.scene, id)).collect();
		self.notes.push(json!({ "type": "lifted", "ids": ids.iter().collect::<Vec<_>>() }));
		self.lifted = ids;
		self.stale_at(taken);
		self.dirty = true;
	}

	/// Whether top-level frames show their names: always on Home, where they name the groups, and
	/// elsewhere in edit mode.
	fn names(&self) -> bool {
		self.name == portals::HOME || self.editor.mode() == Mode::Edit
	}

	fn mute(&mut self, id: Option<String>) {
		if id != self.muted {
			self.muted = id;
			self.note_marks();
		}
	}

	fn note_marks(&mut self) {
		let mut broken: Vec<&String> = self.broken.iter().collect();
		broken.sort();
		self.notes.push(json!({ "type": "marks", "mute": self.muted.iter().collect::<Vec<_>>(), "broken": broken, "captions": captions_json(&self.captions) }));
		self.dirty = true;
	}

	/// The pointer rests on this text item, or on none: the page is told when that changes.
	fn hover(&mut self, over: Option<String>) {
		if over == self.hovered {
			return;
		}
		if let Some(gone) = self.hovered.take() {
			self.events.push(json!({ "textGone": gone }));
		}
		if let Some(ready) = &over {
			self.events.push(json!({ "textReady": ready }));
		}
		self.hovered = over;
	}

	// ---- the camera

	pub fn camera(&self) -> Camera {
		self.camera
	}

	/// Looks from somewhere else, at once. Whatever was moving the camera stops.
	pub fn set_camera(&mut self, camera: Camera) {
		self.stop_moving();
		self.move_camera(camera);
		// a jump, not a move: the cards there start at once
		self.camera_changed = false;
	}

	fn move_camera(&mut self, camera: Camera) {
		let camera = self.feel.within(camera, self.camera);
		if camera == self.camera {
			return;
		}
		self.camera_changed = true;
		self.zoom_changed |= camera.zoom != self.camera.zoom;
		self.camera = camera;
		self.dirty = true;
	}

	fn stop_moving(&mut self) {
		self.coast = None;
		self.glide = None;
	}

	/// The least and the greatest zoom of this engine, in place of the rules' (`rules/devices.json`,
	/// under "camera"); None is the rule again. The wheel, a pinch, the zoom commands and a camera
	/// set from outside are all held to it, and the camera is brought within it at once. Numbers
	/// that are not a range (none above zero, the least over the greatest) leave the rules'.
	pub fn set_zoom_range(&mut self, least: Option<f64>, greatest: Option<f64>) {
		let rules = Feel::rules();
		let (least, greatest) = (least.unwrap_or(rules.min_zoom), greatest.unwrap_or(rules.max_zoom));
		let range = if least > 0.0 && least <= greatest && greatest.is_finite() { (least, greatest) } else { (rules.min_zoom, rules.max_zoom) };
		(self.feel.min_zoom, self.feel.max_zoom) = range;
		self.editor.set_zoom_range(range.0, range.1);
		self.move_camera(self.camera);
	}

	/// The canvas element's size in CSS pixels and the screen's pixel ratio.
	pub fn resize(&mut self, width: f64, height: f64, pixel_ratio: f64) {
		let (size, dpr) = ((width.max(1.0), height.max(1.0)), if pixel_ratio.is_finite() && pixel_ratio > 0.0 { pixel_ratio } else { 1.0 });
		if (size, dpr) != (self.size, self.dpr) {
			(self.size, self.dpr) = (size, dpr);
			self.dirty = true;
		}
	}

	/// The drawing canvas's size in device pixels.
	pub fn pixels(&self) -> (u32, u32) {
		((self.size.0 * self.dpr).round().max(1.0) as u32, (self.size.1 * self.dpr).round().max(1.0) as u32)
	}

	pub fn set_theme(&mut self, dark: bool) {
		if dark == self.dark {
			return;
		}
		self.dark = dark;
		self.scene = Scene::named(&self.name, &self.mirror.document, dark, &self.text);
		// every tile is of the other scheme
		self.screen.forget_all_tiles();
		self.note_document();
		self.dirty = true;
	}

	// ---- hosts (spec C.2)

	/// The host table as of the last frame: 12 numbers a host.
	pub fn hosts(&self) -> &[f32] {
		self.hosts.table()
	}

	/// What each host number stands for.
	pub fn host_info(&self) -> Value {
		let kind = |kind: HostKind| match kind {
			HostKind::Card => "card",
			HostKind::App => "app",
			HostKind::Portal => "portal",
		};
		Value::Array(
			self.hosts
				.info()
				.iter()
				.map(|host| json!({ "host": host.host, "id": host.id, "kind": kind(host.kind), "url": host.url, "radii": host.radii }))
				.collect(),
		)
	}

	/// The texture a host's picture goes in, for whoever holds the graphics card to fill. None for
	/// a portal's url: a portal is drawn as boxes (`set_outline`) and shows no picture.
	pub fn put_picture(&mut self, url: &str, width: u32, height: u32) -> Option<u32> {
		if portals::names_canvas(url) {
			return None;
		}
		self.dirty = true;
		self.hosts.unpictured.remove(url);
		Some(self.screen.put_host_picture(url, width, height))
	}

	/// A host has no picture, or none yet: it is shown live however small it is drawn.
	pub fn drop_picture(&mut self, url: &str) {
		self.dirty |= self.hosts.unpictured.insert(url.to_owned());
		self.dirty |= self.screen.drop_host_picture(url);
	}

	/// A host that had a picture is on the canvas no more: its texture is let go of, and nothing is
	/// said of the host. Without this every card ever placed would keep its picture.
	pub fn release_picture(&mut self, url: &str) {
		self.hosts.unpictured.remove(url);
		self.dirty |= self.screen.drop_host_picture(url);
	}

	/// No frame is drawn for a while: the tiles kept for a gesture go now, since the rest that would
	/// let go of them is counted in frames.
	pub fn sleep(&mut self) {
		self.rested = true;
		let gone = self.screen.rest(self.camera, self.size.0, self.size.1);
		self.dropped(&gone);
	}

	/// Frames are drawn again, the first of them whole.
	pub fn wake(&mut self) {
		self.dirty = true;
		self.woken = true;
	}

	/// The texture an image fill's picture goes in: the page draws it in what a drag has lifted.
	pub fn put_image(&mut self, url: &str, width: u32, height: u32) -> u32 {
		self.dirty |= !self.lifted.is_empty() || !self.landing.is_empty();
		self.images_asked.remove(url);
		self.screen.put_image(url, width, height)
	}

	/// The worker let go of an image fill's picture: so does the page. One it needs again (a drag
	/// lifts what shows it) is asked for.
	pub fn drop_image(&mut self, url: &str) {
		self.images_asked.remove(url);
		self.screen.drop_image(url);
	}

	/// Words to draw with a host, by its url: a portal's title and when its canvas changed. None
	/// takes them away.
	pub fn set_caption(&mut self, url: &str, caption: Option<Caption>) {
		let changed = match caption {
			Some(caption) => self.captions.insert(url.to_owned(), caption.clone()) != Some(caption),
			None => self.captions.remove(url).is_some(),
		};
		if changed {
			self.scripts_wanted = None;
			self.note_marks();
		}
	}

	/// A canvas's outline, made from its pen document with this engine's words.
	pub fn outline_of(&self, canvas: &str, pen: &serde_json::Value) -> serde_json::Value {
		engine_paint::outline_of::outline(canvas, pen, &self.text, &engine_paint::outline_of::NoHues)
	}

	/// The outline of the canvas a portal points at, by the portal's url (`#canvas/<name>`): the
	/// portal is drawn as its boxes from the next frame on. None takes it away, and the portal is
	/// its canvas's bare ground again.
	pub fn set_outline(&mut self, url: &str, outline: Option<Outline>) {
		self.dirty |= match outline {
			Some(outline) if self.outlines.get(url) == Some(&outline) => false,
			Some(outline) => {
				self.outlines.insert(url.to_owned(), outline);
				true
			}
			None => self.outlines.remove(url).is_some(),
		};
	}

	/// Where the window of a portal's canvas lies on this canvas, by the portal's url: its top-left
	/// corner in this canvas's units, and how many of them one unit of that canvas takes. None
	/// with no such portal here or no outline for it. It is where the boxes are painted.
	pub fn portal_place(&self, url: &str) -> Option<Place> {
		portals::place_of(&self.scene, &self.outlines, url)
	}

	/// An icon's paths, which the worker found: the page draws it in what a drag has lifted.
	pub fn put_icon(&mut self, key: &str, paths: &[String]) {
		self.icons.insert(key.to_owned(), IconShape::strokes(paths, ICON_STROKE));
		self.dirty |= !self.lifted.is_empty() || !self.landing.is_empty();
	}

	// ---- fonts beyond the ones the engine starts with (`scripts.rs`)

	/// The scripts the canvas's words call for that no font file has been handed over for yet:
	/// "chinese", "emoji". The page fetches the file for each and hands it to `add_font`.
	pub fn wanted_fonts(&mut self) -> &[String] {
		if self.scripts_wanted.is_none() {
			let more = self
				.presence
				.iter()
				.map(|agent| agent.name.as_str())
				.chain(self.captions.values().flat_map(|caption| [caption.title.as_deref(), caption.detail.as_deref()]).flatten());
			let wanted = scripts::needed(&self.scene, more).into_iter().filter(|script| !self.scripts_given.contains(*script)).map(str::to_owned).collect();
			self.scripts_wanted = Some(wanted);
		}
		self.scripts_wanted.as_deref().unwrap_or(&[])
	}

	/// A font file for a script: everything is laid out again with it, and drawn again. A script
	/// is handed over once, whatever was in the file.
	pub fn add_font(&mut self, script: &str, bytes: Vec<u8>) {
		self.scripts_given.insert(script.to_owned());
		self.scripts_wanted = None;
		if !scripts::add_font(&mut self.text, script, bytes) {
			self.warnings.push(format!("The font file for {script} holds no font"));
			return;
		}
		self.scene.update(&self.mirror.document, None, &self.text);
		if self.hosts.read(&self.scene) {
			self.events.push(json!({ "hostsChanged": true }));
		}
		if !self.query.is_empty() {
			self.found = words::find(&self.scene, &self.text, &self.query);
			self.current = self.current.filter(|index| *index < self.found.len());
		}
		self.dirty = true;
	}

	// ---- marks drawn by the engine (additions: setPresence, setBroken; spec C.6: find)

	pub fn set_presence(&mut self, presence: Vec<Presence>) {
		if presence != self.presence {
			self.presence = presence;
			self.scripts_wanted = None;
			self.dirty = true;
		}
	}

	/// Link targets that no longer exist.
	pub fn set_broken(&mut self, hrefs: Vec<String>) {
		let broken: HashSet<String> = hrefs.into_iter().collect();
		if broken != self.broken {
			self.broken = broken;
			self.note_marks();
		}
	}

	/// Every drawn text holding the words; they are drawn as highlights until an empty search.
	pub fn find(&mut self, query: &str) -> &[Match] {
		self.query = query.trim().to_owned();
		self.found = words::find(&self.scene, &self.text, &self.query);
		self.current = None;
		self.dirty = true;
		&self.found
	}

	/// Which match is the current one: it is drawn stronger, and the camera goes to it when it is
	/// not already in view.
	pub fn show_match(&mut self, index: usize) {
		let Some(found) = self.found.get(index) else { return };
		self.current = Some(index);
		self.dirty = true;
		let window = view(self.camera, self.size.0, self.size.1);
		let comfortable = Rect { x: window.x + window.w * 0.1, y: window.y + window.h * 0.1, w: window.w * 0.8, h: window.h * 0.8 };
		if !found.rect.inside(&comfortable) {
			let to = Camera { x: found.rect.cx() - window.w / 2.0, y: found.rect.cy() - window.h / 2.0, zoom: self.camera.zoom };
			self.coast = None;
			self.glide = Some(Glide { from: self.camera, to, start: self.last_frame.unwrap_or(0.0) });
		}
	}

	// ---- text on demand (spec C.6)

	pub fn text_at(&self, x: f64, y: f64) -> Option<String> {
		words::text_at(&self.scene, self.camera, x, y)
	}

	pub fn text_lines(&self, item: &str) -> Option<words::TextLines> {
		words::text_lines(&self.scene, &self.text, item)
	}

	pub fn text_between(&self, start: (f64, f64), end: (f64, f64)) -> Vec<String> {
		words::text_between(&self.scene, self.camera, start, end)
	}

	pub fn text_range(&self, item: &str, offset: usize, length: usize) -> String {
		words::text_range(&self.scene, item, offset, length)
	}

	pub fn reading_copy(&self) -> Vec<words::ReadingNode> {
		words::reading_copy(&self.scene, &view(self.camera, self.size.0, self.size.1))
	}

	// ---- the worker that paints the tiles

	/// The notes for the worker since the last call.
	pub fn take_notes(&mut self) -> Vec<Value> {
		std::mem::take(&mut self.notes)
	}

	/// What the worker says back: the items that landed, the tiles it let go of, or that it lost its
	/// place and needs the whole document.
	pub fn painter_said(&mut self, note: &Value) {
		match note.get("type").and_then(Value::as_str).unwrap_or("") {
			"landed" => {
				for id in note.get("ids").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
					self.landing.remove(id);
				}
			}
			"caughtUp" => {
				let mark = note.get("mark").and_then(Value::as_u64).unwrap_or(0);
				self.stale.retain(|(after, _)| *after > mark);
			}
			"discarded" => {
				let keys: Vec<Key> = note.get("tiles").and_then(Value::as_array).into_iter().flatten().filter_map(key_of).collect();
				self.screen.forget_tiles(&keys);
			}
			"resend" => self.note_document(),
			_ => return,
		}
		self.dirty = true;
	}

	/// A tile's picture arrived: the texture to put it in.
	pub fn tile_texture(&mut self, key: Key) -> u32 {
		self.dirty = true;
		self.screen.tile_texture(key)
	}

	// ---- a frame (spec C.1: frame, events)

	/// What happened since the last call.
	pub fn take_events(&mut self) -> Vec<Value> {
		std::mem::take(&mut self.events)
	}

	/// Once per animation frame, at `now` milliseconds: moves what is moving, places the hosts, and
	/// says what to draw on the drawing canvas if anything changed. `overlays` is asked for after
	/// that list is drawn.
	pub fn frame(&mut self, now: f64) -> Frame {
		let elapsed = self.last_frame.map_or(16.0, |last| (now - last).clamp(0.0, 100.0));
		self.last_frame = Some(now);
		// a finger that has rested long enough is a long press
		if let Some(pointer) = self.holds.due((self.clock)(), &Press::rules()) {
			self.input(&Input::Hold { pointer });
		}
		// a drag near the screen's edge pans the canvas along, a step each frame (C.8)
		if self.editor.gesture_active() {
			self.input(&Input::Frame);
		}
		// a finger's pan since the last frame is the speed it would be thrown at
		self.throw = (self.panned != (0.0, 0.0)).then(|| Coast { vx: self.panned.0 / elapsed.max(1.0), vy: self.panned.1 / elapsed.max(1.0) });
		self.panned = (0.0, 0.0);
		if let Some(coast) = self.coast.take() {
			let ((dx, dy), left) = coast.step(elapsed, &self.feel);
			self.coast = left;
			self.move_camera(pan(self.camera, dx, dy));
		}
		if let Some(glide) = self.glide.take() {
			let part = ((now - glide.start) / GLIDE_MS).clamp(0.0, 1.0);
			// fast at first, then settling
			let eased = 1.0 - (1.0 - part).powi(3);
			let at = |from: f64, to: f64| from + (to - from) * eased;
			self.move_camera(if part >= 1.0 {
				glide.to
			} else {
				Camera { x: at(glide.from.x, glide.to.x), y: at(glide.from.y, glide.to.y), zoom: glide.to.zoom }
			});
			if part < 1.0 {
				self.glide = Some(glide);
			}
		}
		// the zoom is at rest a moment after it last changed: tiles are wanted at the exact scale then
		if std::mem::take(&mut self.zoom_changed) {
			self.zoomed_at = now;
		}
		let zooming = now - self.zoomed_at < self.feel.rest_after;
		self.dirty |= zooming != self.zooming;
		self.zooming = zooming;
		let want = scale_for(self.camera.zoom * self.dpr, zooming);
		if want.to_bits() != self.wanted.0 {
			self.wanted = (want.to_bits(), now);
		}
		self.note_camera();
		// no card starts or goes while the camera moves; the frame after it rests places them again
		if std::mem::take(&mut self.camera_changed) {
			self.camera_moved_at = now;
		}
		let travelling = self.coast.is_some() || self.glide.is_some() || now - self.camera_moved_at < self.feel.rest_after;
		self.dirty |= travelling != self.hosts.moving;
		self.hosts.moving = travelling;
		// The view is whole when the tiles it needs at the scale wanted are all held: this frame
		// lays them down, or an earlier one did, since a tile that comes always asks for a frame.
		// A canvas with nothing on it needs none.
		let covered = self.screen.covers(self.camera, self.size.0, self.size.1, want);
		let whole = covered || self.scene.extent().is_none();
		self.shifts = self.shifts_at(now);
		let waiting = !covered || !self.landing.is_empty() || self.settle.is_some();
		let moving = self.coast.is_some() || self.glide.is_some() || zooming || travelling || waiting || self.holds.waiting();
		if moving || std::mem::take(&mut self.woken) {
			(self.moved_at, self.rested) = (now, false);
		}
		let rests = !self.rested && now - self.moved_at > REST_MS;
		if rests {
			self.rested = true;
			let gone = self.screen.rest(self.camera, self.size.0, self.size.1);
			self.dropped(&gone);
		}
		if !std::mem::take(&mut self.dirty) {
			return Frame { out: FrameOut { drew: false, moving, hosts: self.hosts.count(), whole }, drawing: None, rests };
		}
		let mut active = self.selection.clone();
		active.extend(self.entered.clone());
		self.hosts.shifts.clone_from(&self.shifts);
		self.hosts.place(&self.scene, self.camera, self.size.0, self.size.1, &active, self.entered.as_deref());
		let drawing = self.drawing(want, now - self.wanted.1 > SHOW_AFTER_MS);
		let gone = self.screen.evict();
		self.dropped(&gone);
		Frame { out: FrameOut { drew: true, moving, hosts: self.hosts.count(), whole }, drawing: Some(drawing), rests }
	}

	/// Tells the worker which tiles the page no longer has.
	fn dropped(&mut self, gone: &[Key]) {
		if !gone.is_empty() {
			self.notes.push(json!({ "type": "dropped", "tiles": gone.iter().map(key_json).collect::<Vec<_>>() }));
		}
	}

	/// Tells the worker where the page is looking, when that is not where it last said.
	fn note_camera(&mut self) {
		let note = json!({ "type": "camera", "x": self.camera.x, "y": self.camera.y, "zoom": self.camera.zoom, "dpr": self.dpr, "width": self.size.0, "height": self.size.1, "zooming": self.zooming });
		if self.told_camera.as_ref() != Some(&note) {
			self.told_camera = Some(note.clone());
			self.notes.push(note);
		}
	}

	// ---- for the tests and the bindings

	pub fn scene(&self) -> &Scene {
		&self.scene
	}

	pub fn document(&self) -> &engine_doc::Document {
		&self.mirror.document
	}

	pub fn pen(&self) -> &Value {
		self.mirror.history.pen()
	}

	pub fn dark(&self) -> bool {
		self.dark
	}
}

#[cfg(test)]
#[path = "canvas_tests.rs"]
mod tests;
