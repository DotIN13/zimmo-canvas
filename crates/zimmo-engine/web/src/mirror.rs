//! The canvas the engine owns (spec 6): a replica of its history, and the drawing's own document
//! kept in step with it.
//!
//! The history (`zimmo_history::CanvasHistory`, on Loro) is the truth: it takes the core's updates,
//! hands the person's own changes back as updates, and remembers them to undo. It names an item's
//! place by its index among its parent's children. The drawing crates read an `engine_doc::Document`,
//! which keeps each place as a fractional key; every edit the history answers is turned into the
//! change that makes the same edit there. Should the two ever disagree, the document is read
//! again whole from the history.
//!
//! The person's own edits show in the document at once and reach the history only when they are
//! closed as a change. So a drag that sets a field sixty times a second is one value in the
//! history, and a gesture that is cancelled leaves no trace in it.

use engine_doc::{Applied, Change, DocError, Document};
use serde_json::Value;
use zimmo_history::pen::holds_children;
use zimmo_history::{CanvasHistory, Edit, Meta};

pub struct Mirror {
	pub history: CanvasHistory,
	pub document: Document,
	/// The person's edits since the last commit: in the document already, not yet in the history.
	uncommitted: Vec<Edit>,
	/// An update came from the core while edits were uncommitted: the two were made without knowing
	/// of each other, so the document is read again from the history once they are closed.
	crossed: bool,
}

/// What a batch of edits did to the document.
pub struct Step {
	/// The changes made, as the worker that paints the tiles is told them; None when the document
	/// was read again whole, and the worker must be too.
	pub changes: Option<Vec<Change>>,
	/// What to lay out again; None for everything.
	pub applied: Option<Applied>,
}

impl Step {
	/// The document was read again whole.
	fn whole() -> Step {
		Step { changes: None, applied: None }
	}
}

impl Mirror {
	/// The replica of a canvas, from everything the core holds of it (a Loro update).
	pub fn open(snapshot: &[u8]) -> Result<Mirror, String> {
		let mut history = CanvasHistory::replica(snapshot).map_err(|e| e.to_string())?;
		history.track_undo();
		let document = Document::from_json(history.pen().clone()).map_err(|e| e.to_string())?;
		Ok(Mirror { history, document, uncommitted: Vec::new(), crossed: false })
	}

	/// The person's own edits: into the document at once, so they show, and kept until `commit`
	/// hands them to the history as one change or `abandon` drops them. A refused edit changes
	/// nothing. A drag sets the same field many times; only the last value of each is kept.
	pub fn edit(&mut self, edits: &[Edit]) -> Result<Option<Step>, String> {
		if edits.is_empty() {
			return Ok(None);
		}
		let (applied, changes) = apply_edits(&mut self.document, edits).map_err(|e| e.to_string())?;
		for edit in edits {
			match edit {
				Edit::Set { id, key, .. } => {
					self.uncommitted.retain(|earlier| !matches!(earlier, Edit::Set { id: was, key: field, .. } if was == id && field == key))
				}
				Edit::SetMeta { key, .. } => self.uncommitted.retain(|earlier| !matches!(earlier, Edit::SetMeta { key: field, .. } if field == key)),
				_ => {}
			}
			self.uncommitted.push(edit.clone());
		}
		Ok(Some(Step { changes: Some(changes), applied: Some(applied) }))
	}

	/// Whether edits are waiting to be closed as a change or dropped.
	pub fn has_uncommitted(&self) -> bool {
		!self.uncommitted.is_empty()
	}

	/// Closes what `edit` took since the last change as one change made by `caller` at `time`
	/// (epoch milliseconds). Answers a step when the document had to be read again from the
	/// history, and why when the history refused the edits (the canvas is then as the history has it).
	pub fn commit(&mut self, caller: &Value, time: u64) -> (Option<Step>, Option<String>) {
		let refused = self.hand_over();
		self.history.commit(&meta(caller, time));
		let step = (refused.is_some() || std::mem::take(&mut self.crossed)).then(|| self.read_again());
		(step, refused)
	}

	/// Drops what `edit` took since the last change: a gesture was cancelled, and its last edits put
	/// the document back as it was. The history never hears of any of it.
	pub fn abandon(&mut self) -> Option<Step> {
		self.uncommitted.clear();
		std::mem::take(&mut self.crossed).then(|| self.read_again())
	}

	/// An update from the core: someone else's changes.
	pub fn import(&mut self, update: &[u8]) -> Result<Option<Step>, String> {
		let edits = self.history.import(update).map_err(|e| e.to_string())?;
		self.crossed |= !self.uncommitted.is_empty();
		// a field the person is changing right now shows what they make of it: another's value for it
		// would throw what they drag back and forth under the pointer
		let held = |edit: &Edit| {
			matches!(edit, Edit::Set { id, key, .. }
				if self.uncommitted.iter().any(|mine| matches!(mine, Edit::Set { id: item, key: field, .. } if item == id && field == key)))
		};
		let edits: Vec<Edit> = edits.into_iter().filter(|edit| !held(edit)).collect();
		Ok((!edits.is_empty()).then(|| self.follow(&edits)))
	}

	/// Takes back the person's last change (`back`), or brings back the one last taken back.
	/// Edits not yet closed are closed first: undo steps through whole changes.
	pub fn step(&mut self, back: bool, caller: &Value, time: u64) -> Result<Option<Step>, String> {
		let meta = meta(caller, time);
		if self.has_uncommitted() {
			self.hand_over();
			self.history.commit(&meta);
		}
		let edits = if back { self.history.undo(&meta) } else { self.history.redo(&meta) }.map_err(|e| e.to_string())?;
		Ok((!edits.is_empty()).then(|| self.follow(&edits)))
	}

	/// The person's own changes since the last call, as a Loro update for the core.
	pub fn take_changes(&mut self) -> Option<Vec<u8>> {
		self.history.take_outgoing()
	}

	/// Gives the history the edits kept since the last change. Answers why when it refused them.
	fn hand_over(&mut self) -> Option<String> {
		let edits = std::mem::take(&mut self.uncommitted);
		if edits.is_empty() {
			return None;
		}
		self.history.apply(&edits).err().map(|refused| refused.to_string())
	}

	/// Makes in the document the edits the history has already made.
	fn follow(&mut self, edits: &[Edit]) -> Step {
		match apply_edits(&mut self.document, edits) {
			Ok((applied, changes)) => Step { changes: Some(changes), applied: Some(applied) },
			// The mirror fell behind the history: read it again whole.
			Err(_) => self.read_again(),
		}
	}

	/// Reads the document again from the history, with the edits not yet closed made in it again
	/// where they still can be.
	fn read_again(&mut self) -> Step {
		if let Ok(document) = Document::from_json(self.history.pen().clone()) {
			self.document = document;
		}
		let waiting = self.uncommitted.clone();
		for edit in &waiting {
			let _ = apply_edits(&mut self.document, std::slice::from_ref(edit));
		}
		Step::whole()
	}
}

fn meta(caller: &Value, time: u64) -> Meta {
	Meta { caller: caller.clone(), time, kind: "canvas".into(), ..Meta::default() }
}

/// Applies edits that name places by index to a document that keeps fractional keys: all of them,
/// or none. Answers what they did and the changes they were made as.
pub fn apply_edits(document: &mut Document, edits: &[Edit]) -> Result<(Applied, Vec<Change>), DocError> {
	let mut made = Vec::with_capacity(edits.len());
	let applied = document.apply_made(edits.len(), |document, index| {
		let change = change_for(document, &edits[index])?;
		made.push(change.clone());
		Ok(change)
	})?;
	Ok((applied, made))
}

/// The change that makes one edit in the document as it stands.
pub fn change_for(document: &Document, edit: &Edit) -> Result<Change, DocError> {
	Ok(match edit {
		Edit::Insert { id, parent, index, fields } => {
			let list = fields.get("type").and_then(Value::as_str).is_some_and(holds_children);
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

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;
	use zimmo_history::pen;

	fn person() -> Value {
		json!({ "kind": "person", "id": "p1" })
	}

	/// The core's history of a small canvas, and the page's mirror of it.
	fn pair() -> (CanvasHistory, Mirror) {
		let core = CanvasHistory::create(
			&json!({ "version": "2.26", "children": [
				{ "type": "frame", "id": "f", "x": 0, "y": 0, "width": 400, "height": 300, "layout": "none", "children": [
					{ "type": "text", "id": "t", "content": "Hello" },
					{ "type": "rectangle", "id": "r", "x": 10, "y": 40, "width": 50, "height": 50 }
				] },
				{ "type": "card", "id": "c", "url": "#card/pricing", "x": 500, "y": 0, "width": 320, "height": 200 }
			] }),
			&Meta { caller: json!({ "kind": "agent", "id": "a1" }), time: 1, ..Meta::default() },
		)
		.unwrap();
		let mirror = Mirror::open(&core.export_all()).unwrap();
		(core, mirror)
	}

	/// The document, as plain JSON with whole numbers as the history writes them.
	fn drawn(mirror: &Mirror) -> Value {
		let mut value = mirror.document.to_json();
		pen::normalize(&mut value);
		sorted(value)
	}

	fn sorted(value: Value) -> Value {
		match value {
			Value::Object(fields) => {
				let mut list: Vec<(String, Value)> = fields.into_iter().collect();
				list.sort_by(|a, b| a.0.cmp(&b.0));
				Value::Object(list.into_iter().map(|(key, value)| (key, sorted(value))).collect())
			}
			Value::Array(items) => Value::Array(items.into_iter().map(sorted).collect()),
			other => other,
		}
	}

	#[test]
	fn the_mirror_opens_as_the_core_has_it() {
		let (core, mirror) = pair();
		assert_eq!(drawn(&mirror), sorted(core.pen().clone()));
		assert_eq!(mirror.document.len(), 4);
	}

	#[test]
	fn an_index_becomes_a_place_among_the_children_there() {
		let (_, mut mirror) = pair();
		let fields = |kind: &str| json!({ "type": kind }).as_object().unwrap().clone();
		let step = mirror
			.edit(&[
				Edit::Insert { id: "first".into(), parent: Some("f".into()), index: 0, fields: fields("ellipse") },
				Edit::Insert { id: "mid".into(), parent: Some("f".into()), index: 2, fields: fields("ellipse") },
				Edit::Insert { id: "g".into(), parent: None, index: 99, fields: fields("group") },
				Edit::Place { id: "t".into(), parent: Some("f".into()), index: 3 },
				Edit::Place { id: "r".into(), parent: Some("g".into()), index: 0 },
				Edit::Set { id: "c".into(), key: "x".into(), value: Some(json!(640)) },
				Edit::Set { id: "c".into(), key: "cornerRadius".into(), value: None },
				Edit::SetMeta { key: "variables".into(), value: Some(json!({ "ink": { "type": "color", "value": "#111" } })) },
			])
			.unwrap()
			.unwrap();
		let order = |parent: Option<&str>| -> Vec<String> {
			let parent = parent.map(|id| mirror.document.handle(id).unwrap());
			mirror.document.child_list(parent).iter().map(|&h| mirror.document.node(h).unwrap().id.clone()).collect()
		};
		assert_eq!(order(Some("f")), ["first", "mid", "t"]);
		assert_eq!(order(None), ["f", "c", "g"]);
		assert_eq!(order(Some("g")), ["r"]);
		// closed as a change, the mirror is the history's document, item for item
		assert!(mirror.has_uncommitted());
		assert!(matches!(mirror.commit(&person(), 5), (None, None)));
		assert_eq!(drawn(&mirror), sorted(mirror.history.pen().clone()));
		// and the changes it was made by carry real places, for the worker's copy
		let changes = step.changes.unwrap();
		assert_eq!(changes.len(), 8);
		assert!(matches!(&changes[0], Change::Insert { pos, list: false, .. } if !pos.is_empty()));
		assert!(matches!(&changes[2], Change::Insert { id, list: true, .. } if id == "g"));
		assert!(step.applied.unwrap().reshaped);
	}

	#[test]
	fn a_refused_edit_changes_neither() {
		let (_, mut mirror) = pair();
		let before = drawn(&mirror);
		assert!(mirror.edit(&[Edit::Set { id: "t".into(), key: "x".into(), value: Some(json!(5)) }, Edit::Remove { id: "nobody".into() }]).is_err());
		assert_eq!(drawn(&mirror), before);
		assert_eq!(sorted(mirror.history.pen().clone()), before);
	}

	#[test]
	fn the_persons_changes_reach_the_core_and_the_cores_reach_the_page() {
		let (mut core, mut mirror) = pair();
		assert!(mirror.take_changes().is_none(), "nothing of the person's yet");
		// a drag: many edits, one change when it ends
		mirror.edit(&[Edit::Set { id: "r".into(), key: "x".into(), value: Some(json!(20)) }]).unwrap();
		mirror.edit(&[Edit::Set { id: "r".into(), key: "x".into(), value: Some(json!(30)) }]).unwrap();
		mirror.commit(&person(), 1_765_150_300_000);
		let update = mirror.take_changes().expect("the person's change");
		assert!(mirror.take_changes().is_none(), "handed over once");
		let edits = core.import(&update).unwrap();
		assert_eq!(edits, vec![Edit::Set { id: "r".into(), key: "x".into(), value: Some(json!(30)) }]);
		let last = &core.revisions(1)[0];
		assert_eq!((last.caller.clone(), last.kind.as_str(), last.time), (person(), "canvas", 1_765_150_300_000));
		// an agent's change in the core comes to the page as an update
		let have = mirror.history.have();
		core.edit(
			&[
				Edit::Insert {
					id: "note".into(),
					parent: None,
					index: 0,
					fields: json!({ "type": "note", "content": "From the agent", "x": 0, "y": 400 }).as_object().unwrap().clone(),
				},
				Edit::Remove { id: "t".into() },
			],
			&Meta { caller: json!({ "kind": "agent", "id": "a1" }), time: 2, kind: "canvas".into(), ..Meta::default() },
		)
		.unwrap();
		let step = mirror.import(&core.updates_since(Some(&have)).unwrap()).unwrap().unwrap();
		assert_eq!(step.changes.unwrap().len(), 2);
		assert_eq!(drawn(&mirror), sorted(core.pen().clone()));
		assert!(mirror.document.get("note").is_some() && mirror.document.get("t").is_none());
		// what came from the core is never handed back as the person's own
		assert!(mirror.take_changes().is_none());
	}

	#[test]
	fn undo_takes_back_the_persons_own_change_only() {
		let (mut core, mut mirror) = pair();
		mirror.edit(&[Edit::Set { id: "r".into(), key: "x".into(), value: Some(json!(99)) }]).unwrap();
		mirror.commit(&person(), 10);
		core.import(&mirror.take_changes().unwrap()).unwrap();
		let have = mirror.history.have();
		core.edit(
			&[Edit::Set { id: "t".into(), key: "content".into(), value: Some(json!("Changed by the agent")) }],
			&Meta { caller: json!({ "kind": "agent", "id": "a1" }), time: 11, kind: "canvas".into(), ..Meta::default() },
		)
		.unwrap();
		mirror.import(&core.updates_since(Some(&have)).unwrap()).unwrap();
		let step = mirror.step(true, &person(), 12).unwrap().expect("something to take back");
		assert_eq!(step.changes.unwrap(), vec![Change::Set { id: "r".into(), key: "x".into(), value: Some(json!(10)) }]);
		assert_eq!(mirror.document.get("t").unwrap().get("content"), Some(&json!("Changed by the agent")), "the agent's change stands");
		// redo brings it back, and both reach the core as the person's
		mirror.step(false, &person(), 13).unwrap().unwrap();
		assert_eq!(mirror.document.get("r").unwrap().get("x"), Some(&json!(99)));
		core.import(&mirror.take_changes().unwrap()).unwrap();
		assert_eq!(sorted(core.pen().clone()), drawn(&mirror));
		assert!(mirror.step(false, &person(), 14).unwrap().is_none(), "nothing more to bring back");
	}

	#[test]
	fn a_drag_is_one_value_in_the_history_and_an_abandoned_one_is_none() {
		let (mut core, mut mirror) = pair();
		let before = drawn(&mirror);
		let revisions = mirror.history.revisions(100).len();
		let set = |x: i64| Edit::Set { id: "r".into(), key: "x".into(), value: Some(json!(x)) };
		// a drag: the document shows each step, the history none of them yet
		for x in [20, 30, 40, 50] {
			mirror.edit(&[set(x)]).unwrap();
		}
		assert_eq!(mirror.document.get("r").unwrap().get("x"), Some(&json!(50)));
		assert_eq!(sorted(mirror.history.pen().clone()), before);
		assert!(mirror.take_changes().is_none(), "nothing leaves for the core until the drag is closed");
		// cancelled: its last edits put the item back, and the history never hears of the drag
		mirror.edit(&[set(10)]).unwrap();
		assert!(mirror.abandon().is_none());
		assert!(!mirror.has_uncommitted());
		assert_eq!(drawn(&mirror), before);
		assert_eq!(mirror.history.revisions(100).len(), revisions);
		mirror.commit(&person(), 20);
		assert!(mirror.take_changes().is_none(), "a commit with nothing to close makes no change");
		// a drag that ends: one change, of the last value alone
		for x in [20, 30, 40] {
			mirror.edit(&[set(x), Edit::Set { id: "r".into(), key: "y".into(), value: Some(json!(x + 1)) }]).unwrap();
		}
		assert!(matches!(mirror.commit(&person(), 30), (None, None)));
		assert_eq!(mirror.history.revisions(100).len(), revisions + 1);
		let edits = core.import(&mirror.take_changes().unwrap()).unwrap();
		assert_eq!(edits, vec![set(40), Edit::Set { id: "r".into(), key: "y".into(), value: Some(json!(41)) }]);
		// undo takes the whole drag back at once
		mirror.step(true, &person(), 40).unwrap().unwrap();
		assert_eq!(drawn(&mirror), before);
	}

	#[test]
	fn the_cores_change_in_the_middle_of_a_drag_is_kept_and_so_is_the_drag() {
		let (mut core, mut mirror) = pair();
		mirror.edit(&[Edit::Set { id: "r".into(), key: "x".into(), value: Some(json!(70)) }]).unwrap();
		// an agent changes another item, and removes one, while the drag is still open
		let have = mirror.history.have();
		core.edit(
			&[
				Edit::Set { id: "c".into(), key: "x".into(), value: Some(json!(900)) },
				Edit::Set { id: "r".into(), key: "x".into(), value: Some(json!(15)) },
				Edit::Remove { id: "t".into() },
			],
			&Meta { caller: json!({ "kind": "agent", "id": "a1" }), time: 2, kind: "canvas".into(), ..Meta::default() },
		)
		.unwrap();
		mirror.import(&core.updates_since(Some(&have)).unwrap()).unwrap();
		assert_eq!(mirror.document.get("c").unwrap().get("x"), Some(&json!(900)));
		assert_eq!(mirror.document.get("r").unwrap().get("x"), Some(&json!(70)), "the drag still shows, though the same field was set elsewhere");
		// closed: the document is read again from the history, which now holds both
		let (step, refused) = mirror.commit(&person(), 3);
		assert!(step.is_some_and(|step| step.changes.is_none()) && refused.is_none());
		assert_eq!(drawn(&mirror), sorted(mirror.history.pen().clone()));
		core.import(&mirror.take_changes().unwrap()).unwrap();
		assert_eq!(sorted(core.pen().clone()), drawn(&mirror));
		assert!(mirror.document.get("t").is_none() && mirror.document.get("r").unwrap().get("x") == Some(&json!(70)));
	}
}
