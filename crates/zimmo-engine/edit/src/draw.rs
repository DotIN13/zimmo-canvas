//! The tools that make things: frame, rectangle, ellipse, card, arrow, text and note.
//!
//! A drawing tool drags out a draft, shown in the overlay, and the release makes the item with one
//! insert: one change in the history. A press with no drag makes one of a usual size. What is
//! drawn over a frame becomes that frame's child. Shift keeps a box square and a line to the eight
//! directions of the compass; Option draws a box out from its middle. A text or a note is made
//! where the press was and typed in at once. After each item the tool goes back to select.
//!
//! An arrow drawn from one item to another is a link shown as an arrow (spec 7.3), which follows
//! both; an arrow that joins nothing is a pen path with a head.

use crate::geometry::{Point, distance, number, rect_around, rect_between};
use crate::gesture::Gesture;
use crate::items::{find, place_under};
use crate::link::{href_to, link_edit};
use crate::pick::{frame_at, pick};
use crate::{Edit, Editor, Modifiers, Outcome, Pointer, Tool, View};
use engine_scene::Rect;
use engine_scene::layout::{DEFAULT_FONT, DEFAULT_FONT_SIZE, NOTE_PAD, NOTE_WIDTH, TextStyle};
use serde_json::{Map, Value, json};

/// What a new shape is filled with and a new line drawn in: greys that read on a light canvas
/// and on a dark one.
const SHAPE_FILL: &str = "#D9D9D9";
const LINE_INK: &str = "#6E6E73";
/// The size of an item made by a press with no drag.
const USUAL_SIDE: f64 = 100.0;
const USUAL_CARD: (f64, f64) = (360.0, 240.0);
const NEW_TEXT_SIZE: f64 = 16.0;
/// How far a press has to travel to count as a drag, and how wide a text has to be dragged to wrap
/// at that width, in screen pixels.
const DRAG_START: f64 = 3.0;
const TEXT_WRAP_START: f64 = 8.0;
/// The length of an arrow's head, and how far its wings stand out, as a share of that length.
const HEAD_LENGTH: f64 = 12.0;
const HEAD_SPREAD: f64 = 0.6;

/// An item being drawn: where the press was and where the pointer is now.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Draft {
	pub tool: Tool,
	pub start: Point,
	pub now: Point,
	pub modifiers: Modifiers,
	/// Whether the pointer has travelled far enough for this to be a drag.
	pub dragged: bool,
	/// The frame the new item goes into.
	parent: Option<String>,
	/// For an arrow: the item it was pressed on and the item it is over.
	pub source: Option<String>,
	pub target: Option<String>,
}

impl Draft {
	/// The box dragged out, on the canvas.
	pub fn area(&self) -> Rect {
		let (mut across, mut down) = (self.now.0 - self.start.0, self.now.1 - self.start.1);
		if self.modifiers.shift {
			let side = across.abs().max(down.abs());
			across = side.copysign(across);
			down = side.copysign(down);
		}
		if self.modifiers.alt {
			rect_between((self.start.0 - across, self.start.1 - down), (self.start.0 + across, self.start.1 + down))
		} else {
			rect_between(self.start, (self.start.0 + across, self.start.1 + down))
		}
	}

	/// The line dragged out, on the canvas.
	pub fn line(&self) -> (Point, Point) {
		let mut end = self.now;
		if self.modifiers.shift {
			let (across, down) = (end.0 - self.start.0, end.1 - self.start.1);
			let step = std::f64::consts::FRAC_PI_4;
			let angle = (down.atan2(across) / step).round() * step;
			let length = across.hypot(down);
			end = (self.start.0 + length * angle.cos(), self.start.1 + length * angle.sin());
		}
		(self.start, end)
	}
}

fn fields(value: Value) -> Map<String, Value> {
	match value {
		Value::Object(fields) => fields,
		_ => Map::new(),
	}
}

/// The fields of a line from one point to another with an arrow's head at its far end: its box,
/// and its outline starting at the box's corner.
fn arrow_fields(start: Point, end: Point) -> Map<String, Value> {
	let (across, down) = (end.0 - start.0, end.1 - start.1);
	let length = across.hypot(down).max(1e-6);
	let (along_x, along_y) = (across / length, down / length);
	let head = HEAD_LENGTH.min(length / 2.0);
	let wing = |side: f64| (end.0 - along_x * head - along_y * head * HEAD_SPREAD * side, end.1 - along_y * head + along_x * head * HEAD_SPREAD * side);
	let points = [start, end, wing(1.0), end, wing(-1.0)];
	let bounds = rect_around(&points);
	let written = |point: Point| format!("{} {}", number(point.0 - bounds.x), number(point.1 - bounds.y));
	let geometry = format!("M{}L{}M{}L{}L{}", written(points[0]), written(points[1]), written(points[2]), written(points[3]), written(points[4]));
	fields(json!({
		"type": "path", "x": number(bounds.x), "y": number(bounds.y), "width": number(bounds.w), "height": number(bounds.h),
		"geometry": geometry, "stroke": LINE_INK, "strokeWidth": 2, "strokeLinecap": "round", "strokeLinejoin": "round",
	}))
}

/// The next "Frame N", as pen names a new frame.
pub(crate) fn frame_name(view: &View) -> String {
	let taken = view
		.document
		.walk()
		.into_iter()
		.filter_map(|handle| view.document.node(handle))
		.filter_map(|node| node.get("name")?.as_str()?.strip_prefix("Frame ")?.parse::<u32>().ok())
		.max()
		.unwrap_or(0);
	format!("Frame {}", taken + 1)
}

impl Editor {
	/// A double press on empty canvas, or on a region's ground: a text starts there (C.8).
	pub(crate) fn place_text(&mut self, view: &View, canvas: Point) -> Outcome {
		let draft = Draft {
			tool: Tool::Text,
			start: canvas,
			now: canvas,
			modifiers: Modifiers::default(),
			dragged: false,
			parent: frame_at(view, canvas, &[]),
			source: None,
			target: None,
		};
		self.end_draw(view, draft)
	}

	/// A press with a drawing tool.
	pub(crate) fn draw_down(&mut self, view: &View, pointer: &Pointer) -> Outcome {
		let start = view.camera.to_canvas((pointer.x, pointer.y));
		let source = if self.tool == Tool::Arrow { pick(view, self.scope.as_deref(), start, false) } else { None };
		self.hover = None;
		self.gesture = Gesture::Draw(Draft {
			tool: self.tool,
			start,
			now: start,
			modifiers: pointer.modifiers,
			dragged: false,
			parent: frame_at(view, start, &[]),
			source,
			target: None,
		});
		Outcome::redrawn()
	}

	/// The draft followed the pointer.
	pub(crate) fn draw_to(&mut self, view: &View, mut draft: Draft, canvas: Point, modifiers: Modifiers) -> Outcome {
		draft.now = canvas;
		draft.modifiers = modifiers;
		draft.dragged |= distance(draft.start, canvas) * view.camera.zoom >= DRAG_START;
		if draft.source.is_some() {
			draft.target = pick(view, self.scope.as_deref(), canvas, false).filter(|target| Some(target) != draft.source.as_ref());
		}
		self.gesture = Gesture::Draw(draft);
		Outcome::redrawn()
	}

	/// The release: the item is made, selected, and the tool goes back to select.
	pub(crate) fn end_draw(&mut self, view: &View, draft: Draft) -> Outcome {
		let mut outcome = Outcome::redrawn();
		// an arrow from one item to another is a link, not an item
		if let (Some(source), Some(target)) = (&draft.source, &draft.target) {
			outcome.edits.extend(link_edit(view, source, &href_to(view, target), None, Some("arrow")));
			outcome.commit = true;
			self.select(view, vec![source.clone()]);
			self.back_to_select(&mut outcome);
			return outcome;
		}
		let parent = draft.parent.as_deref().and_then(|id| find(view.scene, id));
		let within = |point: Point| place_under(parent.as_ref(), point);
		let area = draft.area();
		let boxed = |kind: &str, usual: (f64, f64)| {
			let (corner, size) = if draft.dragged { ((area.x, area.y), (area.w.round().max(1.0), area.h.round().max(1.0))) } else { (draft.start, usual) };
			let (x, y) = within(corner);
			fields(json!({ "type": kind, "x": number(x.round()), "y": number(y.round()), "width": number(size.0), "height": number(size.1) }))
		};
		let id = self.ids.next(view.document);
		let mut typed: Option<(Rect, TextStyle, f64)> = None;
		let item = match draft.tool {
			Tool::Frame => {
				let mut item = boxed("frame", (USUAL_SIDE, USUAL_SIDE));
				item.insert("name".into(), Value::String(frame_name(view)));
				// children sit where they are put: a frame that laid them out would move what is drawn in it
				item.insert("layout".into(), json!("none"));
				item.insert("fill".into(), json!("#FFFFFF"));
				item
			}
			Tool::Ellipse | Tool::Rectangle => {
				let mut item = boxed(if draft.tool == Tool::Ellipse { "ellipse" } else { "rectangle" }, (USUAL_SIDE, USUAL_SIDE));
				item.insert("fill".into(), json!(SHAPE_FILL));
				item
			}
			// which card it shows is the shell's question: it sets `url` once the person has chosen
			Tool::Card => boxed("card", USUAL_CARD),
			Tool::Arrow => {
				let (start, end) = if draft.dragged { draft.line() } else { (draft.start, (draft.start.0 + USUAL_SIDE, draft.start.1)) };
				let round = |point: Point| (point.0.round(), point.1.round());
				arrow_fields(round(within(start)), round(within(end)))
			}
			Tool::Note => {
				let (x, y) = within(draft.start);
				let style =
					TextStyle { family: DEFAULT_FONT.into(), size: DEFAULT_FONT_SIZE, weight: 400.0, italic: false, letter_spacing: 0.0, line_height: None };
				typed = Some((Rect { x: draft.start.0, y: draft.start.1, w: NOTE_WIDTH, h: DEFAULT_FONT_SIZE * 1.2 + NOTE_PAD * 2.0 }, style, NOTE_PAD));
				fields(json!({ "type": "note", "x": number(x.round()), "y": number(y.round()), "width": NOTE_WIDTH, "content": "" }))
			}
			_ => {
				let style =
					TextStyle { family: DEFAULT_FONT.into(), size: NEW_TEXT_SIZE, weight: 400.0, italic: false, letter_spacing: 0.0, line_height: None };
				let mut item = fields(json!({ "type": "text", "content": "", "fontFamily": DEFAULT_FONT, "fontSize": NEW_TEXT_SIZE }));
				let wide = (draft.now.0 - draft.start.0).abs();
				let mut corner = draft.start;
				let mut width = 0.0;
				if wide * view.camera.zoom >= TEXT_WRAP_START {
					// a text dragged out wraps at the width it was given
					corner.0 = draft.start.0.min(draft.now.0);
					width = wide.round();
					item.insert("textGrowth".into(), json!("fixed-width"));
					item.insert("width".into(), number(width));
				}
				let (x, y) = within(corner);
				item.insert("x".into(), number(x.round()));
				item.insert("y".into(), number(y.round()));
				typed = Some((Rect { x: corner.0, y: corner.1, w: width, h: NEW_TEXT_SIZE * 1.2 }, style, 0.0));
				item
			}
		};
		outcome.edits.push(Edit::Insert { id: id.clone(), parent: draft.parent.clone(), index: usize::MAX, fields: item });
		// the item is in the document once this edit is applied; it is the selection from now on
		self.selection = vec![id.clone()];
		self.scope = draft.parent.clone();
		self.host = None;
		match typed {
			// the item and the words typed into it are one change: it closes when the field gives them back
			Some((rect, style, padding)) => outcome.events.push(self.begin_typing_new(&id, rect, &style, padding)),
			None => outcome.commit = true,
		}
		self.back_to_select(&mut outcome);
		outcome
	}
}

#[cfg(test)]
#[path = "draw_tests.rs"]
mod tests;
