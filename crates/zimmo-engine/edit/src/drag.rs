//! Moving: a press on a selected item that travels three pixels carries the selection with it.
//!
//! An item with a place of its own (x and y) moves in the document as the pointer goes, snapping
//! to its siblings' edges and centres, so every screen sees it travel. An item its parent places
//! (a child of a row or a column) stays where it is until the release: a faint box follows the
//! pointer and a line shows the place it would take. Dropped over another frame, the items become
//! that frame's children, staying where they were dropped. Option carries copies and leaves the
//! originals; Shift keeps to one axis; Command or Control moves without snapping.

use crate::geometry::{Point, inverse, normal_angle, number, shifted, step_through, turn_of};
use crate::gesture::Gesture;
use crate::items::{Found, find, parent_id, place_under, places, tops};
use crate::pick::{frame_at, slot_in};
use crate::snap::{Guide, SNAP_REACH, snap_targets, snapped_step};
use crate::rules;
use crate::{Camera, Edit, Editor, Modifiers, Outcome, Pointer, View};
use engine_scene::Rect;
use engine_scene::geometry::Mat;

/// One item being moved, as it was when the move began.
#[derive(Clone, Debug)]
struct MovedItem {
	id: String,
	x: f64,
	y: f64,
	/// A step on the canvas as a step of this item's x and y.
	into_parent: Mat,
	/// Its parent places it: it has no x and y to change.
	flow: bool,
	bounds: Rect,
	/// An arrow's metadata as the move began: it moves as far as its ends allow, a free end going
	/// along and a joined end staying with its item (C.8).
	arrow: Option<serde_json::Map<String, serde_json::Value>>,
}

/// Where a release would put the moving items.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Drop {
	/// The new parent; None is the top level.
	pub parent: Option<String>,
	/// The place among the parent's children that stay; None is the end.
	pub index: Option<usize>,
	/// The corners of the frame that would take them, when they would change parent.
	pub frame: Option<[Point; 4]>,
	/// The line drawn at the place they would take in a row or a column.
	pub line: Option<[Point; 2]>,
}

#[derive(Clone, Debug)]
pub(crate) struct MoveDrag {
	start: Point,
	items: Vec<MovedItem>,
	/// The box round all of them when the move began.
	bounds: Rect,
	targets: Vec<Rect>,
	/// The parent all of them share (the inner None: the top level), when they share one.
	parent: Option<Option<String>>,
	/// How far they have moved, after snapping.
	step: Point,
	pub guides: Vec<Guide>,
	pub drop: Option<Drop>,
	/// For a move that carries copies: the items they were copied from.
	originals: Option<Vec<String>>,
}

impl MoveDrag {
	pub fn originals(&self) -> Option<Vec<String>> {
		self.originals.clone()
	}

	pub fn ids(&self) -> Vec<String> {
		self.items.iter().map(|item| item.id.clone()).collect()
	}

	/// What a drop places: everything moved but arrows, which stay where they are in the order.
	fn placed_ids(&self) -> Vec<String> {
		self.items.iter().filter(|item| item.arrow.is_none()).map(|item| item.id.clone()).collect()
	}

	/// The boxes that follow the pointer for the items that do not move until the release.
	pub fn ghosts(&self) -> Vec<Rect> {
		self.items.iter().filter(|item| item.flow).map(|item| shifted(&item.bounds, self.step)).collect()
	}
}

impl Editor {
	/// The press travelled: the selection starts to move. With Option held, copies are made and
	/// they are what moves.
	pub(crate) fn begin_move(&mut self, view: &View, start: Point, modifiers: Modifiers) -> Outcome {
		let ids = tops(view.document, &self.selection);
		let found: Vec<Found> = ids.iter().filter_map(|id| find(view.scene, id)).filter(|found| found.visible()).collect();
		let Some(bounds) = found.iter().map(|found| found.bounds()).reduce(|all, bounds| all.union(&bounds)) else {
			self.gesture = Gesture::None;
			return Outcome::took();
		};
		let mut items: Vec<MovedItem> = found
			.iter()
			.map(|found| MovedItem {
				id: found.id().to_string(),
				x: found.number("x"),
				y: found.number("y"),
				into_parent: found.parent().map_or(Mat::IDENTITY, |parent| inverse(&parent.world())),
				flow: found.in_flow(),
				bounds: found.bounds(),
				arrow: crate::handles::is_arrow(found).then(|| view.document.get(found.id()).and_then(|node| node.get("metadata")).and_then(|m| m.as_object()).cloned()).flatten(),
			})
			.collect();
		let originals: Vec<String> = items.iter().map(|item| item.id.clone()).collect();
		let parents: Vec<Option<String>> = originals.iter().map(|id| parent_id(view.document, id)).collect();
		let shared = parents.windows(2).all(|pair| pair[0] == pair[1]);
		let mut edits = Vec::new();
		if modifiers.alt {
			let (inserts, copies) = self.copies(view, &originals, (0.0, 0.0));
			edits = inserts;
			for (item, copy) in items.iter_mut().zip(&copies) {
				item.id = copy.clone();
			}
			// the copies are in the document once these edits are applied; they are the selection from now on
			self.selection = copies;
		}
		// copies snap to their originals too; a plain move never snaps to what is moving
		let targets = snap_targets(view, &originals, !modifiers.alt);
		let parent = if shared { parents.into_iter().next() } else { None };
		self.gesture = Gesture::Move(MoveDrag {
			start,
			items,
			bounds,
			targets,
			parent,
			step: (0.0, 0.0),
			guides: Vec::new(),
			drop: None,
			originals: modifiers.alt.then_some(originals),
		});
		Outcome { taken: true, edits, redraw: true, ..Outcome::default() }
	}

	/// The move followed the pointer.
	pub(crate) fn move_to(&mut self, view: &View, mut drag: MoveDrag, canvas: Point, modifiers: Modifiers) -> Outcome {
		let mut step = (canvas.0 - drag.start.0, canvas.1 - drag.start.1);
		if modifiers.shift {
			if step.0.abs() >= step.1.abs() { step.1 = 0.0 } else { step.0 = 0.0 }
		}
		drag.guides.clear();
		// an arrow's box is wherever its line runs: only items with a place of their own snap
		if drag.items.iter().any(|item| !item.flow && item.arrow.is_none()) {
			let snaps = !(modifiers.meta || modifiers.ctrl);
			(step, drag.guides) = snapped_step(&drag.bounds, step, &drag.targets, SNAP_REACH * view.camera.pixel(), snaps);
		}
		let mut edits = Vec::new();
		if step != drag.step {
			for item in drag.items.iter().filter(|item| !item.flow) {
				if let Some(meta) = &item.arrow {
					let mut moved = meta.clone();
					let mut any = false;
					for key in ["start", "end"] {
						let free = moved.get(key).filter(|end| end.get("item").is_none()).and_then(|end| Some((end.get("x")?.as_f64()?, end.get("y")?.as_f64()?)));
						if let Some((x, y)) = free {
							moved.insert(key.into(), serde_json::json!({ "x": number(x + step.0), "y": number(y + step.1) }));
							any = true;
						}
					}
					if any {
						edits.push(Edit::Set { id: item.id.clone(), key: "metadata".into(), value: Some(serde_json::Value::Object(moved)) });
					}
					continue;
				}
				let (across, down) = step_through(&item.into_parent, step);
				edits.push(Edit::Set { id: item.id.clone(), key: "x".into(), value: Some(number(item.x + across)) });
				edits.push(Edit::Set { id: item.id.clone(), key: "y".into(), value: Some(number(item.y + down)) });
			}
		}
		drag.step = step;
		drag.drop = drop_for(view, &drag, canvas);
		let lifted = drag.ids();
		self.gesture = Gesture::Move(drag);
		Outcome { taken: true, edits, lifted, redraw: true, ..Outcome::default() }
	}

	/// The release: the items take the parent and the place the drop named, where they are.
	pub(crate) fn end_move(&mut self, view: &View, drag: MoveDrag) -> Outcome {
		let mut edits = Vec::new();
		if let Some(drop) = &drag.drop {
			let parent = drop.parent.as_deref().and_then(|id| find(view.scene, id));
			let laid_out = parent.as_ref().is_some_and(|parent| parent.lays_out());
			let parent_turn = parent.as_ref().map_or(0.0, |parent| turn_of(&parent.world()));
			edits.extend(places(view.document, &drag.placed_ids(), drop.parent.as_deref(), drop.index.unwrap_or(usize::MAX)));
			for item in drag.items.iter().filter(|item| item.arrow.is_none()) {
				let Some(now) = find(view.scene, &item.id) else { continue };
				if parent_id(view.document, &item.id) == drop.parent {
					// a new place in the same row or column: nothing else about it changes
					continue;
				}
				if !laid_out {
					let corner = now.world().apply(0.0, 0.0);
					// an item its parent placed has not moved yet: it lands where its box followed the pointer to
					let carried = if item.flow { drag.step } else { (0.0, 0.0) };
					let (x, y) = place_under(parent.as_ref(), (corner.0 + carried.0, corner.1 + carried.1));
					edits.push(Edit::Set { id: item.id.clone(), key: "x".into(), value: Some(number(x)) });
					edits.push(Edit::Set { id: item.id.clone(), key: "y".into(), value: Some(number(y)) });
				}
				// it keeps the turn it shows, whatever the turn of what it is now in
				let turn = normal_angle(turn_of(&now.world()) - parent_turn);
				if (turn - now.turn()).abs() > 0.01 {
					edits.push(Edit::Set { id: item.id.clone(), key: "rotation".into(), value: Some(number(turn)) });
				}
			}
			if drag.parent.as_ref() != Some(&drop.parent) {
				self.scope = drop.parent.clone();
			}
		}
		Outcome { taken: true, edits, commit: true, redraw: true, ..Outcome::default() }
	}
}

impl Editor {
	/// A frame was drawn while a gesture is in hand: within 32 px of the screen's edge a drag pans
	/// the canvas along, up to 18 px a frame, faster nearer the edge, and carries on as if the
	/// pointer had moved by as much over the canvas (C.8).
	pub(crate) fn frame_tick(&mut self, view: &View) -> Outcome {
		let drags = matches!(self.gesture, Gesture::Move(_) | Gesture::Marquee { .. } | Gesture::Resize(_) | Gesture::Arrow(_) | Gesture::End(_) | Gesture::Bend(_));
		let Some(screen) = self.pointer.filter(|_| drags) else { return Outcome::passed() };
		let speed = |gap: f64| {
			if gap < rules::MOVE_EDGE_PAN_WITHIN { rules::MOVE_EDGE_PAN_MOST * (1.0 - gap.max(0.0) / rules::MOVE_EDGE_PAN_WITHIN) } else { 0.0 }
		};
		let across = speed(view.width - screen.0) - speed(screen.0);
		let down = speed(view.height - screen.1) - speed(screen.1);
		if across == 0.0 && down == 0.0 {
			return Outcome::passed();
		}
		let camera = Camera { x: view.camera.x + across / view.camera.zoom, y: view.camera.y + down / view.camera.zoom, zoom: view.camera.zoom };
		let moved = View { document: view.document, scene: view.scene, measure: view.measure, camera, width: view.width, height: view.height };
		let pointer = Pointer { pointer: self.gesture_pointer, x: screen.0, y: screen.1, button: 0, clicks: 1, modifiers: self.last_modifiers, touch: false };
		let outcome = self.pointer_move(&moved, &pointer);
		Outcome { taken: true, camera: Some(camera), redraw: true, ..outcome }
	}
}

/// Where a release at `canvas` would put the moving items: into the frame under the pointer when
/// that is not the one they are in, or at a new place in their own row or column.
fn drop_for(view: &View, drag: &MoveDrag, canvas: Point) -> Option<Drop> {
	let ids = drag.ids();
	let moved = shifted(&drag.bounds, drag.step);
	let own = |frame: &str| drag.parent.as_ref().is_some_and(|parent| parent.as_deref() == Some(frame));
	// a frame takes what fits in it; the frame they are already in keeps them whatever their size
	let fits = |frame: &Found| {
		let (rect, bounds) = (frame.rect(), frame.bounds());
		rect.w >= moved.w * 0.5 && rect.h >= moved.h * 0.5 && bounds.w * bounds.h > moved.w * moved.h
	};
	let under = frame_at(view, canvas, &ids).and_then(|id| find(view.scene, &id)).filter(|frame| own(frame.id()) || fits(frame));
	let under_id = under.as_ref().map(|frame| frame.id().to_string());
	let slot = under.as_ref().and_then(|frame| slot_in(frame, canvas, &ids));
	let changes_parent = drag.parent.as_ref().is_some_and(|parent| *parent != under_id);
	if changes_parent {
		return Some(Drop {
			parent: under_id,
			index: slot.as_ref().map(|slot| slot.index),
			frame: under.map(|frame| frame.corners()),
			line: slot.map(|slot| slot.line),
		});
	}
	let slot = slot.filter(|_| drag.items.iter().any(|item| item.flow))?;
	Some(Drop { parent: under_id, index: Some(slot.index), frame: None, line: Some(slot.line) })
}

#[cfg(test)]
#[path = "drag_tests.rs"]
mod tests;
