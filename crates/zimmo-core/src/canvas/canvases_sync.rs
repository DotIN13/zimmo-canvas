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
			return self.import(core, name, update, None);
		}
		self.arrive(core, name, update)
	}

	/// Writes a canvas that came whole from the line: its history and the pen file made from it.
	fn arrive(&self, core: &Core, name: &str, update: &[u8]) -> ApiResult<()> {
		if name != HOME && !deck::is_name(name) {
			return Err(ApiError::bad_args(format!("{name} is not a name a canvas may have")));
		}
		// whatever was held under that name is not what arrives: it was put aside, or never there
		self.open.lock().remove(name);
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
		self.open.lock().remove(name);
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
