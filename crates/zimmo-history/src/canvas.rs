//! A canvas in its history, as the spec's B.4 lays it out:
//!
//! ```text
//! LoroDoc per canvas
//!   "doc"   : LoroMap   the document's own fields (version, variables, themes)
//!   "tree"  : LoroTree  one node per item, children in order (fractional index)
//!             node.data : LoroMap of the item's fields, without children
//!   "ids"   : LoroMap   pen id → tree node id
//! commit message: { "caller": Caller, "turn": "u9", "time": 1765150300000 }
//! ```
//!
//! Moving an item is a tree move, so two people moving the same item never make two of it. The
//! core keeps one `CanvasHistory` per canvas and writes `canvas.pen` out from it; the engine in the
//! page keeps a replica, and the two exchange Loro updates. Everything that changes a canvas goes
//! through `Edit`s, by item id.

use crate::json::{from_loro, to_loro};
use crate::log::{self, HistoryError, Meta, Revision, Saved, broken};
use crate::pen::{self, Edit, holds_children};
use crate::unapply;
use loro::{LoroDoc, LoroMap, LoroTree, TreeID, TreeParentId, UndoManager, VersionVector};
use serde_json::{Map, Value};

const DOC: &str = "doc";
const TREE: &str = "tree";
const IDS: &str = "ids";

pub struct CanvasHistory {
	doc: LoroDoc,
	/// The canvas as pen JSON, kept in step with the tree so reading it costs nothing.
	pen: Value,
	saved: Saved,
	/// What `take_outgoing` has already handed over.
	sent: VersionVector,
	/// The person's own changes, to take back and bring again; only a page's replica keeps one.
	undo: Option<UndoManager>,
	/// Edits applied and not yet closed as a change.
	pending: Vec<Edit>,
}

impl CanvasHistory {
	// ---- making and reading one

	/// A new history holding a pen document.
	pub fn create(document: &Value, meta: &Meta) -> Result<CanvasHistory, HistoryError> {
		let mut document = document.clone();
		if !document.is_object() {
			return Err(HistoryError("A canvas is an object with its items under children".into()));
		}
		pen::ensure_ids(&mut document);
		pen::normalize(&mut document);
		let doc = LoroDoc::new();
		log::prepare(&doc);
		doc.get_tree(TREE).enable_fractional_index(0);
		let mut history = CanvasHistory {
			doc,
			pen: Value::Object(Map::from_iter([("children".to_string(), Value::Array(vec![]))])),
			saved: Saved::default(),
			sent: VersionVector::default(),
			undo: None,
			pending: vec![],
		};
		let edits = pen::diff(&history.pen, &document);
		history.edit(&edits, &Meta { kind: "created".into(), summary: "Made".into(), ..meta.clone() })?;
		Ok(history)
	}

	/// A history read back from its file.
	pub fn load(bytes: &[u8]) -> Result<CanvasHistory, HistoryError> {
		Self::over(log::load(bytes)?)
	}

	/// A replica made from what another holder of the same canvas exported (`export_all`).
	pub fn replica(update: &[u8]) -> Result<CanvasHistory, HistoryError> {
		let doc = LoroDoc::new();
		log::prepare(&doc);
		doc.import(update).map_err(broken)?;
		Self::over(doc)
	}

	fn over(doc: LoroDoc) -> Result<CanvasHistory, HistoryError> {
		doc.get_tree(TREE).enable_fractional_index(0);
		let pen = read(&doc);
		let saved = Saved::all_of(&doc);
		let sent = doc.oplog_vv();
		Ok(CanvasHistory { doc, pen, saved, sent, undo: None, pending: vec![] })
	}

	/// The canvas as pen JSON.
	pub fn pen(&self) -> &Value {
		&self.pen
	}

	/// The canvas as pen JSON with every item's fields in one fixed order: what `canvas.pen` holds,
	/// so the file changes only where the canvas did.
	pub fn file(&self) -> Value {
		read(&self.doc)
	}

	/// The newest change's version.
	pub fn version(&self) -> String {
		log::revisions(&self.doc).last().map(|r| r.version.clone()).unwrap_or_default()
	}

	// ---- changing it

	/// Applies edits as one change made by `meta`. All of them or none: a refused edit leaves the
	/// canvas as it was.
	pub fn edit(&mut self, edits: &[Edit], meta: &Meta) -> Result<(), HistoryError> {
		self.apply(edits)?;
		self.commit(meta);
		Ok(())
	}

	/// Applies edits without closing the change: a drag applies many, and is one change when it
	/// ends. All of these edits or none.
	pub fn apply(&mut self, edits: &[Edit]) -> Result<(), HistoryError> {
		if edits.is_empty() {
			return Ok(());
		}
		let edits: Vec<Edit> = edits.iter().cloned().map(Edit::normalized).collect();
		// the plain JSON goes first: it is where an edit that cannot be applied is refused
		let mut next = self.pen.clone();
		pen::apply(&mut next, &edits).map_err(HistoryError)?;
		for edit in &edits {
			self.write(edit)?;
		}
		self.pen = next;
		self.pending.extend(edits);
		Ok(())
	}

	/// Closes what `apply` has applied since the last change, as one change made by `meta`. Nothing
	/// happens when nothing was applied.
	pub fn commit(&mut self, meta: &Meta) {
		if self.pending.is_empty() {
			return;
		}
		let summary = if meta.summary.is_empty() { pen::summarize(&self.pending) } else { meta.summary.clone() };
		log::commit(&self.doc, &Meta { summary, ..meta.clone() });
		self.pending.clear();
		debug_assert_eq!(read(&self.doc), self.pen, "the tree and the pen JSON fell apart");
	}

	/// Takes in a pen document found on disk: the edits that turn the canvas into it, applied as one
	/// change. Empty when nothing differs.
	pub fn take_in(&mut self, found: &Value, meta: &Meta) -> Result<Vec<Edit>, HistoryError> {
		let mut found = found.clone();
		if !found.is_object() {
			return Err(HistoryError("A canvas is an object with its items under children".into()));
		}
		pen::ensure_ids(&mut found);
		pen::normalize(&mut found);
		let edits = pen::diff(&self.pen, &found);
		self.edit(&edits, meta)?;
		Ok(edits)
	}

	/// Takes in a pen document made from `base`, the canvas as it was when the document was read (a
	/// file as last written or taken in) and edited since. The edits from `base` to the document go on
	/// top of the canvas as it is now, as one change: a change made meanwhile stays, the document wins
	/// for the fields it changed, and an edit to an item removed meanwhile is dropped (B.5). Answers
	/// the edits made.
	pub fn take_in_from(&mut self, base: &Value, found: &Value, meta: &Meta) -> Result<Vec<Edit>, HistoryError> {
		let mut found = found.clone();
		if !found.is_object() {
			return Err(HistoryError("A canvas is an object with its items under children".into()));
		}
		pen::ensure_ids(&mut found);
		pen::normalize(&mut found);
		let edits = pen::still_apply(&self.pen, pen::diff(base, &found));
		self.edit(&edits, meta)?;
		Ok(edits)
	}

	/// Brings the canvas back to what it was at a version, as a new change on top: nothing is
	/// erased, so going back can itself be undone.
	pub fn restore(&mut self, version: &str, meta: &Meta) -> Result<Vec<Edit>, HistoryError> {
		let then = self.state_at(version)?;
		let edits = pen::diff(&self.pen, &then);
		self.edit(&edits, meta)?;
		Ok(edits)
	}

	/// Takes back everything one agent did in one turn, where it still stands. What others changed
	/// since is kept, and named in the list of clashes.
	pub fn undo_turn(&mut self, agent: &str, turn: &str, meta: &Meta) -> Result<(Vec<Edit>, Vec<String>), HistoryError> {
		let all = log::revisions(&self.doc);
		let mut state = self.pen.clone();
		let mut clashes = vec![];
		// newest first, so each change is taken out of a state that already has the later ones undone
		for at in (0..all.len()).rev().filter(|i| all[*i].is_turn(agent, turn)) {
			let after = self.state_at(&all[at].version)?;
			let before = if at == 0 { Value::Object(Map::new()) } else { self.state_at(&all[at - 1].version)? };
			state = unapply::from_pen(&before, &after, state, &mut clashes);
		}
		let edits = pen::diff(&self.pen, &state);
		self.edit(&edits, meta)?;
		Ok((edits, clashes))
	}

	/// Names a version, so it is kept when old history is folded away.
	pub fn label(&mut self, version: &str, label: &str, time: u64) -> Result<(), HistoryError> {
		log::label(&self.doc, version, label, time)
	}

	// ---- the person's own undo, in a page's replica

	/// Starts remembering this holder's own changes, so they can be taken back.
	pub fn track_undo(&mut self) {
		let mut undo = UndoManager::new(&self.doc);
		undo.set_merge_interval(0);
		self.undo = Some(undo);
	}

	/// Takes back this holder's last change; the edits bring a mirror of the canvas in step. Empty
	/// when there is nothing to take back.
	pub fn undo(&mut self, meta: &Meta) -> Result<Vec<Edit>, HistoryError> {
		self.step(meta, true)
	}

	/// Brings back the change last taken back.
	pub fn redo(&mut self, meta: &Meta) -> Result<Vec<Edit>, HistoryError> {
		self.step(meta, false)
	}

	fn step(&mut self, meta: &Meta, back: bool) -> Result<Vec<Edit>, HistoryError> {
		let Some(undo) = self.undo.as_mut() else { return Ok(vec![]) };
		log::stamp(&self.doc, meta);
		let moved = if back { undo.undo() } else { undo.redo() }.map_err(broken)?;
		if !moved {
			return Ok(vec![]);
		}
		Ok(self.caught_up())
	}

	// ---- keeping replicas in step

	/// The whole history, for a replica to start from.
	pub fn export_all(&self) -> Vec<u8> {
		log::updates_since(&self.doc, None).unwrap_or_default()
	}

	/// Everything a replica that has `have` is missing.
	pub fn updates_since(&self, have: Option<&[u8]>) -> Result<Vec<u8>, HistoryError> {
		log::updates_since(&self.doc, have)
	}

	/// What this history has, for a replica to say what it is missing.
	pub fn have(&self) -> Vec<u8> {
		self.doc.oplog_vv().encode()
	}

	/// Takes another holder's update. The edits bring a mirror of the canvas in step.
	pub fn import(&mut self, update: &[u8]) -> Result<Vec<Edit>, HistoryError> {
		let mine = self.doc.peer_id();
		self.doc.import(update).map_err(|e| HistoryError(format!("That update is not for this canvas: {e}")))?;
		// what arrived is someone else's: it is never handed back as ours
		for (peer, counter) in self.doc.oplog_vv().iter() {
			if *peer != mine {
				self.sent.insert(*peer, *counter);
			}
		}
		Ok(self.caught_up())
	}

	/// Tells apart items that came to share an id. Two holders that each add an item under the
	/// same id while apart (a tile for a canvas of the same name, a note named the same) leave
	/// two items with one id once their changes meet, and an edit by that id could then mean
	/// either. Every such item after the first, in the canvas's own order, is given the next free
	/// id, as one change made by `meta`. The order is the tree's, which every holder that has
	/// both items agrees on, so two holders mending the same canvas make the same change.
	/// Gives each id that was shared with the id given in its place; empty when none was.
	pub fn mend(&mut self, meta: &Meta) -> Result<Vec<(String, String)>, HistoryError> {
		// looked for in the pen JSON first, which is in memory: almost always there is nothing
		let (mut taken, mut shared) = (std::collections::HashSet::new(), std::collections::HashSet::new());
		ids_in(&self.pen, &mut taken, &mut shared);
		if shared.is_empty() {
			return Ok(vec![]);
		}
		let tree = self.doc.get_tree(TREE);
		let ids = self.doc.get_map(IDS);
		let mut nodes = vec![];
		in_order(&tree, TreeParentId::Root, &mut nodes);
		let mut met = std::collections::HashSet::new();
		let mut given = vec![];
		for (node, id) in nodes {
			if !shared.contains(&id) {
				continue;
			}
			if met.insert(id.clone()) {
				// the first keeps the id, and the list names it
				ids.insert(&id, node.to_string()).map_err(broken)?;
				continue;
			}
			let mut n = 2;
			let next = loop {
				let next = format!("{id}-{n}");
				if !taken.contains(&next) {
					break next;
				}
				n += 1;
			};
			taken.insert(next.clone());
			tree.get_meta(node).map_err(broken)?.insert("id", next.as_str()).map_err(broken)?;
			ids.insert(&next, node.to_string()).map_err(broken)?;
			given.push((id, next));
		}
		let summary = if meta.summary.is_empty() { "Told apart items that shared an id".to_string() } else { meta.summary.clone() };
		log::commit(&self.doc, &Meta { summary, ..meta.clone() });
		self.pen = read(&self.doc);
		Ok(given)
	}

	/// This holder's own changes since the last call, as one update; None when there are none.
	pub fn take_outgoing(&mut self) -> Option<Vec<u8>> {
		let now = self.doc.oplog_vv();
		if now == self.sent {
			return None;
		}
		let bytes = log::updates_since(&self.doc, Some(&self.sent.encode())).ok()?;
		self.sent = now;
		Some(bytes)
	}

	// ---- the history itself

	/// The changes, newest first.
	pub fn revisions(&self, limit: usize) -> Vec<Revision> {
		let mut all = log::revisions(&self.doc);
		all.reverse();
		all.truncate(limit);
		all
	}

	/// The canvas as it was at a version.
	pub fn state_at(&self, version: &str) -> Result<Value, HistoryError> {
		Ok(read(&log::at(&self.doc, version)?))
	}

	/// What to append to the history's file since the last call; None when nothing is new.
	pub fn save(&mut self) -> Option<Vec<u8>> {
		self.saved.take(&self.doc)
	}

	/// The whole history as one piece, to rewrite its file.
	pub fn snapshot(&mut self) -> Vec<u8> {
		self.saved.whole(&self.doc)
	}

	// ---- inside

	/// Reads the tree again after it changed under us, and gives the edits that separate the pen
	/// JSON we had from the one we have now.
	fn caught_up(&mut self) -> Vec<Edit> {
		let now = read(&self.doc);
		let edits = pen::diff(&self.pen, &now);
		self.pen = now;
		edits
	}

	/// The tree's node of an item. The list of ids is an index kept beside the tree, and the tree
	/// is what is drawn. Two holders changing one item apart (one takes it off while the other
	/// moves it) can leave the two apart once their changes meet: an item on the canvas that the
	/// list has lost, or the list naming a node that is gone. So what the list says is checked
	/// against the tree, and an item it does not name is looked for in the tree and listed again.
	fn node(&self, id: &str) -> Result<TreeID, HistoryError> {
		let tree = self.doc.get_tree(TREE);
		let ids = self.doc.get_map(IDS);
		let listed = ids.get(id).and_then(|v| v.into_value().ok()).and_then(|v| v.into_string().ok()).and_then(|s| TreeID::try_from(s.as_str()).ok());
		if let Some(node) = listed.filter(|node| shown(&tree, *node)) {
			return Ok(node);
		}
		let found = node_named(&tree, TreeParentId::Root, id).ok_or_else(|| HistoryError(format!("There is no item {id}")))?;
		ids.insert(id, found.to_string()).map_err(broken)?;
		Ok(found)
	}

	fn parent(&self, parent: &Option<String>) -> Result<TreeParentId, HistoryError> {
		Ok(match parent {
			None => TreeParentId::Root,
			Some(id) => TreeParentId::Node(self.node(id)?),
		})
	}

	/// One edit, on the tree.
	fn write(&self, edit: &Edit) -> Result<(), HistoryError> {
		let tree = self.doc.get_tree(TREE);
		let ids = self.doc.get_map(IDS);
		match edit {
			Edit::Insert { id, parent, index, fields } => {
				let parent = self.parent(parent)?;
				let places = tree.children_num(parent).unwrap_or(0);
				let node = tree.create_at(parent, (*index).min(places)).map_err(broken)?;
				let data = tree.get_meta(node).map_err(broken)?;
				data.insert("id", id.as_str()).map_err(broken)?;
				for (key, value) in fields.iter().filter(|(k, _)| *k != "id" && *k != "children") {
					data.insert(key, to_loro(value)).map_err(broken)?;
				}
				ids.insert(id, node.to_string()).map_err(broken)?;
			}
			Edit::Remove { id } => {
				let node = self.node(id)?;
				for inner in pen::find(&self.pen, id).map(ids_within).unwrap_or_default() {
					ids.delete(&inner).map_err(broken)?;
				}
				ids.delete(id).map_err(broken)?;
				tree.delete(node).map_err(broken)?;
			}
			Edit::Set { id, key, value } => {
				let data = tree.get_meta(self.node(id)?).map_err(broken)?;
				match value {
					Some(value) => data.insert(key, to_loro(value)).map_err(broken)?,
					None => data.delete(key).map_err(broken)?,
				}
			}
			Edit::Place { id, parent, index } => {
				let (node, parent) = (self.node(id)?, self.parent(parent)?);
				// taken out of the same list first, a later place in it is one less
				let same = tree.parent(node) == Some(parent);
				let places = tree.children_num(parent).unwrap_or(0) - usize::from(same);
				tree.mov_to(node, parent, (*index).min(places)).map_err(broken)?;
			}
			Edit::SetMeta { key, value } => {
				let own = self.doc.get_map(DOC);
				match value {
					Some(value) => own.insert(key, to_loro(value)).map_err(broken)?,
					None => own.delete(key).map_err(broken)?,
				}
			}
		}
		Ok(())
	}
}

/// Whether a node is on the canvas: under the root, through parents that are.
fn shown(tree: &LoroTree, node: TreeID) -> bool {
	let mut at = node;
	// a tree deeper than this is no canvas
	for _ in 0..4096 {
		match tree.parent(at) {
			Some(TreeParentId::Root) => return true,
			Some(TreeParentId::Node(parent)) => at = parent,
			_ => return false,
		}
	}
	false
}

/// The node on the canvas whose item has this id, looked for through the whole tree.
fn node_named(tree: &LoroTree, parent: TreeParentId, id: &str) -> Option<TreeID> {
	for node in tree.children(parent).unwrap_or_default() {
		let named = tree.get_meta(node).ok().and_then(|data| data.get("id")).and_then(|v| v.into_value().ok()).and_then(|v| v.into_string().ok());
		if named.is_some_and(|named| named.as_str() == id) {
			return Some(node);
		}
		if let Some(found) = node_named(tree, TreeParentId::Node(node), id) {
			return Some(found);
		}
	}
	None
}

/// Every node on the canvas with its item's id, in the canvas's order: an item, then what is in it.
fn in_order(tree: &LoroTree, parent: TreeParentId, into: &mut Vec<(TreeID, String)>) {
	for node in tree.children(parent).unwrap_or_default() {
		let named = tree.get_meta(node).ok().and_then(|data| data.get("id")).and_then(|v| v.into_value().ok()).and_then(|v| v.into_string().ok());
		if let Some(named) = named {
			into.push((node, named.to_string()));
		}
		in_order(tree, TreeParentId::Node(node), into);
	}
}

/// Every id inside an item, and the ones more than one item has.
fn ids_in(item: &Value, all: &mut std::collections::HashSet<String>, shared: &mut std::collections::HashSet<String>) {
	for child in item.get("children").and_then(Value::as_array).into_iter().flatten() {
		if let Some(id) = child.get("id").and_then(Value::as_str)
			&& !all.insert(id.to_string())
		{
			shared.insert(id.to_string());
		}
		ids_in(child, all, shared);
	}
}

/// The ids of every item inside an item.
fn ids_within(item: &Value) -> Vec<String> {
	let mut out = vec![];
	for child in item.get("children").and_then(Value::as_array).into_iter().flatten() {
		if let Some(id) = child.get("id").and_then(Value::as_str) {
			out.push(id.to_string());
		}
		out.extend(ids_within(child));
	}
	out
}

/// The canvas as pen JSON, read from the tree. Fields come in one fixed order, so the file written
/// from it changes only where the canvas did.
fn read(doc: &LoroDoc) -> Value {
	let tree = doc.get_tree(TREE);
	let mut out = match from_loro(&doc.get_map(DOC).get_deep_value()) {
		Value::Object(fields) => fields,
		_ => Map::new(),
	};
	out.insert("children".to_string(), Value::Array(children(&tree, TreeParentId::Root)));
	Value::Object(out)
}

fn children(tree: &LoroTree, parent: TreeParentId) -> Vec<Value> {
	tree.children(parent).unwrap_or_default().into_iter().filter_map(|node| item(tree, node)).collect()
}

fn item(tree: &LoroTree, node: TreeID) -> Option<Value> {
	let data: LoroMap = tree.get_meta(node).ok()?;
	let Value::Object(mut fields) = from_loro(&data.get_deep_value()) else { return None };
	let mut out = Map::new();
	for key in ["type", "id", "name", "x", "y", "width", "height"] {
		if let Some(value) = fields.remove(key) {
			out.insert(key.to_string(), value);
		}
	}
	out.extend(fields);
	let inner = children(tree, TreeParentId::Node(node));
	if !inner.is_empty() || out.get("type").and_then(Value::as_str).is_some_and(holds_children) {
		out.insert("children".to_string(), Value::Array(inner));
	}
	Some(Value::Object(out))
}

impl crate::Synced for CanvasHistory {
	fn have(&self) -> Vec<u8> {
		CanvasHistory::have(self)
	}

	fn state(&self) -> Value {
		loro::ToJson::to_json_value(&self.doc.get_deep_value())
	}

	fn updates_since(&self, have: Option<&[u8]>) -> Result<Vec<u8>, HistoryError> {
		CanvasHistory::updates_since(self, have)
	}
}

#[cfg(test)]
#[path = "canvas_tests.rs"]
mod tests;
