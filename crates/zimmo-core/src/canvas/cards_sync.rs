//! Cards on the line (spec B.7): how sync reads what a card's history holds, takes another
//! machine's changes into it (its code as merged text, its state key by key, both written to
//! disk as any change is), makes a card that arrives, and lets one go. Part of `cards.rs`.
//!
//! An app's state and its instances' are a history of the same kind with no code in it
//! (`.zc/apps/<name>.loro`), and go the same way. The app itself comes by git (D.15), so its
//! state may be here before it is: the history is then kept as a file for when the app comes.

use super::*;
use zimmo_history::{Replica, Synced};

fn holder_of(name: &str) -> Url {
	Url::Card { name: name.to_string(), part: None }
}

fn app_of(name: &str) -> Url {
	Url::App { name: name.to_string(), part: None }
}

fn behind(what: &str) -> ApiError {
	ApiError::new("behind", format!("the changes to {what} stand on others this machine does not hold"))
}

impl Cards {
	/// Shows a card's history to the line: the one in memory, or its file read without opening
	/// the card.
	pub(crate) fn on_line<T>(&self, core: &Core, name: &str, run: impl FnOnce(&dyn Synced) -> T) -> ApiResult<T> {
		let holder = holder_of(name);
		if !self.exists(core, name) {
			return Err(ApiError::not_found(&holder));
		}
		{
			let open = self.open.lock();
			if let Some(open) = open.get(&holder.to_string()) {
				return Ok(run(&open.history));
			}
		}
		match fs::read(history_file(core, &holder)).ok().and_then(|bytes| Replica::load(&bytes).ok()) {
			Some(replica) => Ok(run(&replica)),
			None => self.with(core, &holder, |open| Ok(run(&open.history))),
		}
	}

	/// Takes another machine's changes to a card. Gives the files whose text both machines had
	/// changed since they last agreed: the merge kept both, and the card may not run as either meant.
	pub(crate) fn take_from_line(&self, core: &Core, name: &str, update: &[u8], arrives: bool, mine_ahead: bool) -> ApiResult<Vec<String>> {
		if arrives || !self.exists(core, name) {
			self.arrive(core, name, update)?;
			return Ok(vec![]);
		}
		let holder = holder_of(name);
		let mut both = vec![];
		self.change(core, &holder, &Caller::core(), |history| {
			let (files, state) = (history.files(), history.state());
			history.import(update).map_err(failed)?;
			let (files_now, state_now) = (history.files(), history.state());
			let mut changed = Changed::default();
			for path in files.keys().chain(files_now.keys().filter(|path| !files.contains_key(*path))) {
				if files.get(path) != files_now.get(path) {
					changed.files.push(FileChange { path: path.clone(), added: 0, removed: 0 });
				}
			}
			for key in state.keys().chain(state_now.keys().filter(|key| !state.contains_key(*key))) {
				if state.get(key) != state_now.get(key) {
					changed.keys.push(key.clone());
				}
			}
			if mine_ahead {
				both = changed.files.iter().map(|change| change.path.clone()).collect();
			}
			Ok(changed)
		})?;
		Ok(both)
	}

	/// Writes a card that came whole from the line: its parts, its state and its history.
	fn arrive(&self, core: &Core, name: &str, update: &[u8]) -> ApiResult<()> {
		if !deck::is_name(name) {
			return Err(ApiError::bad_args(format!("{name} is not a name a card may have")));
		}
		self.forget(&holder_of(name));
		let mut replica = Replica::new();
		if !replica.take(update).map_err(failed)? {
			return Err(behind(name));
		}
		let kept = replica.snapshot();
		let history = CardHistory::load(&kept).map_err(failed)?;
		let folder = folder(core, name);
		for (path, text) in history.files() {
			let file = core.deck.within(&format!("cards/{name}/{path}"))?;
			if let Some(parent) = file.parent() {
				fs::create_dir_all(parent)?;
			}
			fs::write(file, text)?;
		}
		fs::create_dir_all(&folder)?;
		let state = history.state();
		if !state.is_empty() {
			fs::write(folder.join("state.json"), pretty(&Value::Object(state)))?;
		}
		fs::write(folder.join("card.loro"), kept)?;
		core.emit("deck.changed", json!({ "what": "cards" }), None);
		crate::canvas::outlines::card_changed(core, name);
		Ok(())
	}

	/// Puts aside a card whose history is not the one the deck in the cloud holds under its name.
	pub(crate) fn set_aside(&self, core: &Core, name: &str) -> ApiResult<()> {
		self.forget(&holder_of(name));
		let folder = folder(core, name);
		if folder.exists() {
			core.deck.trash(&folder)?;
		}
		Ok(())
	}

	/// Keeps a card under the next free name, so another card of its name can arrive in its place
	/// (a machine that joins, spec B.7): its folder moves, with its code, its state and its history
	/// whole. Gives its new name and its title.
	pub(crate) fn keep_beside(&self, core: &Core, name: &str, taken: &std::collections::HashSet<String>) -> ApiResult<(String, String)> {
		if !self.exists(core, name) {
			return Err(ApiError::not_found(holder_of(name)));
		}
		self.forget(&holder_of(name));
		let now = deck::beside_name(&core.deck.cards(), name, taken);
		fs::rename(folder(core, name), folder(core, &now))?;
		let title = manifest(core, &now).get("title").and_then(Value::as_str).unwrap_or(&now).to_string();
		core.emit("deck.changed", json!({ "what": "cards" }), None);
		Ok((now, title))
	}

	/// Lets go of a card that was taken away on another machine.
	pub(crate) fn let_go(&self, core: &Core, name: &str) -> ApiResult<()> {
		if !self.exists(core, name) {
			return Ok(());
		}
		let title = manifest(core, name).get("title").and_then(Value::as_str).unwrap_or(name).to_string();
		self.set_aside(core, name)?;
		core.emit("deck.changed", json!({ "what": "cards" }), None);
		crate::canvas::links::target_gone(core, &card_url(name), &title);
		Ok(())
	}
}

// ---- an app's state

impl Cards {
	/// The apps whose state has a history on this machine, installed here or not.
	pub(crate) fn state_names(&self, core: &Core) -> Vec<String> {
		let mut names: Vec<String> = fs::read_dir(core.deck.own().join("apps"))
			.into_iter()
			.flatten()
			.flatten()
			.filter_map(|entry| entry.file_name().to_str().and_then(|file| file.strip_suffix(".loro")).map(str::to_string))
			.filter(|name| deck::is_name(name))
			.collect();
		names.sort();
		names
	}

	pub(crate) fn state_exists(&self, core: &Core, app: &str) -> bool {
		deck::is_name(app) && history_file(core, &app_of(app)).is_file()
	}

	/// Shows an app's state history to the line: the one in memory, or its file.
	pub(crate) fn state_on_line<T>(&self, core: &Core, app: &str, run: impl FnOnce(&dyn Synced) -> T) -> ApiResult<T> {
		let holder = app_of(app);
		{
			let open = self.open.lock();
			if let Some(open) = open.get(&holder.to_string()) {
				return Ok(run(&open.history));
			}
		}
		let bytes = fs::read(history_file(core, &holder)).map_err(|_| ApiError::not_found(&holder))?;
		Ok(run(&Replica::load(&bytes).map_err(failed)?))
	}

	/// Takes another machine's changes to an app's state and its instances'. A page showing the
	/// app, or an instance of it, is told what changed.
	pub(crate) fn state_take_from_line(&self, core: &Core, app: &str, update: &[u8], arrives: bool) -> ApiResult<()> {
		if !deck::is_name(app) {
			return Err(ApiError::bad_args(format!("{app} is not a name an app may have")));
		}
		let holder = app_of(app);
		let file = history_file(core, &holder);
		let installed = crate::apps::exists(core, app);
		if arrives || !file.is_file() || !installed {
			// written as a file: whole when it arrives, merged with the file when the app is not here to open it
			let mut replica = match fs::read(&file) {
				Ok(bytes) if !arrives => Replica::load(&bytes).map_err(failed)?,
				_ => Replica::new(),
			};
			if !replica.take(update).map_err(failed)? {
				return Err(behind(&format!("the state of {app}")));
			}
			self.forget(&holder);
			if let Some(folder) = file.parent() {
				fs::create_dir_all(folder)?;
			}
			fs::write(&file, replica.snapshot())?;
			if installed {
				let (state, version) = self.with(core, &holder, |open| Ok((open.history.state(), open.history.version())))?;
				let keys: Vec<&String> = state.keys().collect();
				core.emit(
					"state.changed",
					json!({ "url": holder.to_string(), "keys": keys, "version": version, "caller": Caller::core().to_json(), "state": state }),
					Some(&holder.to_string()),
				);
			}
			return Ok(());
		}
		let mut instances = vec![];
		let (_, version) = self.change(core, &holder, &Caller::core(), |history| {
			let state = history.state();
			let before: Vec<(String, Map<String, Value>)> =
				history.instances().iter().map(|one| (one.open.clone(), history.instance_state(&one.open))).collect();
			history.import(update).map_err(failed)?;
			let state_now = history.state();
			let mut changed = Changed::default();
			for key in state.keys().chain(state_now.keys().filter(|key| !state.contains_key(*key))) {
				if state.get(key) != state_now.get(key) {
					changed.keys.push(key.clone());
				}
			}
			for one in history.instances() {
				let now = history.instance_state(&one.open);
				let was = before.iter().find(|(open, _)| *open == one.open).map(|(_, state)| state);
				if was != Some(&now) {
					let mut keys: Vec<String> = now.keys().filter(|key| was.and_then(|was| was.get(*key)) != now.get(*key)).cloned().collect();
					keys.extend(was.into_iter().flat_map(|was| was.keys()).filter(|key| !now.contains_key(*key)).cloned());
					instances.push((one.open, keys, now));
				}
			}
			Ok(changed)
		})?;
		for (open, keys, state) in instances {
			let url = crate::urls::with_open(&holder.to_string(), Some(&open));
			core.emit(
				"state.changed",
				json!({ "url": url, "keys": keys, "version": version, "caller": Caller::core().to_json(), "state": state, "quiet": true }),
				Some(&url),
			);
		}
		Ok(())
	}

	/// Puts aside an app's state that is not the one the deck in the cloud holds under its name.
	pub(crate) fn state_set_aside(&self, core: &Core, app: &str) -> ApiResult<()> {
		let holder = app_of(app);
		self.forget(&holder);
		let file = history_file(core, &holder);
		if file.is_file() {
			core.deck.trash(&file)?;
		}
		Ok(())
	}

	/// True when an app's state holds nothing: no key of its own, no instance.
	pub(crate) fn state_is_empty(&self, core: &Core, app: &str) -> bool {
		let holder = app_of(app);
		match fs::read(history_file(core, &holder)).ok().and_then(|bytes| CardHistory::load(&bytes).ok()) {
			Some(history) => history.state().is_empty() && history.instances().is_empty(),
			None => true,
		}
	}
}
