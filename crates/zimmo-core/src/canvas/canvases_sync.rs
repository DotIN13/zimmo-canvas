//! Canvases on the line (spec B.7): how sync reads what a canvas's history holds, takes another
//! machine's changes into it, makes a canvas that arrives, and lets one go that was taken away
//! elsewhere. Part of `canvases.rs`, so it holds a canvas the same way every other step does.

use super::*;
use zimmo_history::{Replica, Synced};

impl Canvases {
	/// Shows a canvas's history to the line. One that is in memory is shown as it is; one that is
	/// not is read from its file without being opened, so asking what the cloud lacks of every
	/// canvas does not bring every canvas into memory.
	pub(crate) fn on_line<T>(&self, core: &Core, name: &str, run: impl FnOnce(&dyn Synced) -> T) -> ApiResult<T> {
		if !self.exists(core, name) {
			return Err(ApiError::not_found(format!("the canvas {name}")));
		}
		{
			let open = self.open.lock();
			if let Some(open) = open.get(name) {
				return Ok(run(&open.history));
			}
		}
		let (_, history_file) = files(core, name);
		match fs::read(&history_file).ok().and_then(|bytes| Replica::load(&bytes).ok()) {
			Some(replica) => Ok(run(&replica)),
			// no history yet (a canvas made by hand): opening it makes one from its pen file
			None => self.with(core, name, |open| Ok(run(&open.history))),
		}
	}

	/// Takes another machine's changes to a canvas, from the line. A canvas this machine does not
	/// have arrives: its folder is made and its files written, and it is opened when first asked for.
	pub(crate) fn take_from_line(&self, core: &Core, name: &str, update: &[u8], arrives: bool) -> ApiResult<()> {
		// Home is always there to ask for, so only the line can say that this one is to arrive
		if !arrives && self.exists(core, name) {
			self.import(core, name, update, None)?;
			return self.mend(core, name);
		}
		self.arrive(core, name, update)
	}

	/// Lets a canvas out of memory because another history is taking its name (it was put aside,
	/// kept under a new name, or the deck's own arrived in its place). A page that shows it holds
	/// a copy of the history that is leaving: it is told, and opens the canvas again from the
	/// start. Until it has, it is no watcher, and `import` takes nothing from it.
	fn let_out(&self, core: &Core, name: &str) {
		let Some(was) = self.open.lock().remove(name) else { return };
		for page in was.watchers {
			core.sockets.send(page, Outgoing::Text(json!({ "type": "replaced", "canvas": name }).to_string()));
		}
	}

	/// Tells apart items that came to share an id: this machine and another each added one under
	/// it while apart (a tile on Home for a canvas of the same name, a note named the same), and
	/// their changes have now met. One change by the core, sent to the pages watching and on to
	/// the other machines, which make the same change if they come to it first.
	pub(crate) fn mend(&self, core: &Core, name: &str) -> ApiResult<()> {
		let mended = self.with(core, name, |open| {
			let had = open.history.have();
			if open.history.mend(&meta(&Caller::core(), "")).map_err(refused)?.is_empty() {
				return Ok(None);
			}
			let update = open.history.updates_since(Some(&had)).map_err(refused)?;
			for page in &open.watchers {
				core.sockets.send(*page, Outgoing::Binary(frame(UPDATE, name, &update)));
			}
			open.unwritten = Some(now());
			let newest = open.history.revisions(1).pop();
			Ok(Some((
				newest.as_ref().map(|r| r.version.clone()).unwrap_or_default(),
				newest.map(|r| r.summary).unwrap_or_default(),
				open.history.pen().clone(),
			)))
		})?;
		if let Some((version, summary, pen)) = mended {
			changed(core, name, &Caller::core(), &version, &summary, &[], &pen);
		}
		Ok(())
	}

	/// Writes a canvas that came whole from the line: its history and the pen file made from it.
	fn arrive(&self, core: &Core, name: &str, update: &[u8]) -> ApiResult<()> {
		if name != HOME && !deck::is_name(name) {
			return Err(ApiError::bad_args(format!("{name} is not a name a canvas may have")));
		}
		// whatever was held under that name is not what arrives: it was put aside, or never there
		self.let_out(core, name);
		let mut history = CanvasHistory::replica(update).map_err(refused)?;
		if history.have().is_empty() {
			return Err(ApiError::new("behind", format!("the changes to {name} stand on others this machine does not hold")));
		}
		let (pen_file, history_file) = files(core, name);
		for file in [&pen_file, &history_file] {
			if let Some(folder) = file.parent() {
				fs::create_dir_all(folder)?;
			}
		}
		fs::write(&history_file, history.snapshot())?;
		fs::write(&pen_file, pretty(&history.file()))?;
		let pen = history.pen().clone();
		crate::canvas::links::reindex_newest(core, name, &pen);
		crate::canvas::outlines::canvas_changed(core, name);
		core.emit("deck.changed", json!({ "what": if name == HOME { "home" } else { "canvases" } }), None);
		Ok(())
	}

	/// Puts aside a canvas whose history is not the one the deck in the cloud holds under its
	/// name (this machine joined a deck made elsewhere): its files go to the trash, where they
	/// wait 30 days, and the cloud's canvas can then arrive in its place.
	pub(crate) fn set_aside(&self, core: &Core, name: &str) -> ApiResult<()> {
		self.write_out(core, true);
		self.let_out(core, name);
		if name == HOME {
			let (pen_file, history_file) = files(core, name);
			for file in [pen_file, history_file] {
				if file.exists() {
					core.deck.trash(&file)?;
				}
			}
			return Ok(());
		}
		let folder = core.deck.canvases().join(name);
		if folder.exists() {
			core.deck.trash(&folder)?;
		}
		Ok(())
	}

	/// True when a canvas holds no item: putting such a one aside loses nothing.
	pub(crate) fn is_empty(&self, core: &Core, name: &str) -> bool {
		name != HOME && self.pen(core, name).is_ok_and(|pen| zimmo_logic::deck::items(&pen) == 0)
	}

	/// Keeps a canvas under the next free name, so another canvas of its name can arrive in its
	/// place (a machine that joins, spec B.7). Its folder moves with its history whole, and its
	/// title says which machine it came from. `taken` are names not to take though no folder has
	/// them yet. Gives its new name, its new title and its title before.
	pub(crate) fn keep_beside(&self, core: &Core, name: &str, machine: &str, taken: &HashSet<String>) -> ApiResult<(String, String, String)> {
		if name == HOME || !self.exists(core, name) {
			return Err(ApiError::not_found(format!("the canvas {name}")));
		}
		self.write_out(core, true);
		self.let_out(core, name);
		let now = deck::beside_name(&core.deck.canvases(), name, taken);
		fs::rename(core.deck.canvases().join(name), core.deck.canvases().join(&now))?;
		let _ = core.db.set_links(name, &[]);
		core.db.forget_outlines(Some(name));
		let was = self.pen(core, &now)?.get("name").and_then(Value::as_str).unwrap_or(name).to_string();
		// kept beside a second time (the name it was given was taken too), it is not named twice
		let from = format!(" (from {machine})");
		let title = if was.ends_with(&from) { was.clone() } else { format!("{was}{from}") };
		// the change also makes its index and its outline under the new name, and tells the pages
		self.change(core, &now, &Caller::core(), "Kept beside the account's", |_| Ok(vec![Edit::SetMeta { key: "name".into(), value: Some(json!(title)) }]))?;
		if title == was {
			crate::canvas::links::reindex_newest(core, &now, &Value::Null);
			crate::canvas::outlines::canvas_changed(core, &now);
		}
		core.emit("deck.changed", json!({ "what": "canvases" }), None);
		Ok((now, title, was.strip_suffix(&from).unwrap_or(&was).to_string()))
	}

	/// Points every item of a canvas that names something kept under a new name at that name: a
	/// placed card or canvas (`url`), a link item (`href`) and an item's links. One change, by the
	/// core. A pair is (the URL before, the URL now); what is under the URL follows too.
	pub(crate) fn follow(&self, core: &Core, name: &str, pairs: &[(String, String)]) -> ApiResult<()> {
		if !self.exists(core, name) {
			return Ok(());
		}
		fn moved(url: &str, pairs: &[(String, String)]) -> Option<String> {
			pairs.iter().find_map(|(was, now)| match url.strip_prefix(was.as_str()) {
				Some(rest) if rest.is_empty() || rest.starts_with('/') => Some(format!("{now}{rest}")),
				_ => None,
			})
		}
		fn walk(item: &Value, pairs: &[(String, String)], edits: &mut Vec<Edit>) {
			for child in item.get("children").and_then(Value::as_array).into_iter().flatten() {
				if let Some(id) = child.get("id").and_then(Value::as_str) {
					for key in ["url", "href"] {
						if let Some(now) = child.get(key).and_then(Value::as_str).and_then(|url| moved(url, pairs)) {
							edits.push(Edit::Set { id: id.to_string(), key: key.into(), value: Some(json!(now)) });
						}
					}
					if let Some(links) = child.get("links").and_then(Value::as_array) {
						let mut any = false;
						let now: Vec<Value> = links
							.iter()
							.map(|link| match link.get("href").and_then(Value::as_str).and_then(|href| moved(href, pairs)) {
								Some(href) => {
									any = true;
									let mut link = link.clone();
									link["href"] = json!(href);
									link
								}
								None => link.clone(),
							})
							.collect();
						if any {
							edits.push(Edit::Set { id: id.to_string(), key: "links".into(), value: Some(Value::Array(now)) });
						}
					}
				}
				walk(child, pairs, edits);
			}
		}
		self.change(core, name, &Caller::core(), "Kept beside the account's", |pen| {
			let mut edits = vec![];
			walk(pen, pairs, &mut edits);
			Ok(edits)
		})?;
		Ok(())
	}

	/// Lets go of a canvas that was taken away on another machine: its folder goes to the trash.
	/// Its tile leaves Home with Home's own changes, which come down the same line.
	pub(crate) fn let_go(&self, core: &Core, name: &str) -> ApiResult<()> {
		if name == HOME || !self.exists(core, name) {
			return Ok(());
		}
		self.set_aside(core, name)?;
		core.emit("deck.changed", json!({ "what": "canvases" }), None);
		crate::canvas::links::target_gone(core, &format!("#canvas/{name}"), name);
		Ok(())
	}
}
