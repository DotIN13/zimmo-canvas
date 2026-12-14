//! The deck's histories by the names they go by on the line (spec B.7), and the few things the
//! line does to any of them, each sent to the part of the core that holds that kind.
//!
//! ```text
//! home                  the Home desktop                  canvas/canvases.rs
//! canvas/<name>         a canvas                          canvas/canvases.rs
//! card/<name>           a card: code and state            canvas/cards.rs
//! state/<app>           an app's state and instances'     canvas/cards.rs
//! files/<project>       a project's files, by path        sync/files.rs
//! person/notifications  the person's notifications        notifications.rs
//! person/settings       the settings that are the person's on every machine   sync/own.rs
//! person/workspace      the desktop in front, cameras and windows             sync/own.rs
//! apps                  which commit of each app to run (D.15)                sync/own.rs, apps_git.rs
//! ```

use super::own::{self, What};
use crate::Core;
use crate::api::{ApiError, ApiResult};
use crate::canvas::canvases::HOME;
use std::sync::Arc;
use zimmo_history::Synced;
use zimmo_sync::name::{kind_of, rest_of};

/// The name a canvas goes by on the line.
pub fn canvas(name: &str) -> String {
	if name == HOME { HOME.to_string() } else { format!("canvas/{name}") }
}

/// The name a card goes by on the line.
pub fn card(name: &str) -> String {
	format!("card/{name}")
}

/// The name an app's state goes by on the line.
pub fn state(app: &str) -> String {
	format!("state/{app}")
}

/// Which part of the core holds a history.
enum Held<'a> {
	Canvas(&'a str),
	Card(&'a str),
	State(&'a str),
	Files(&'a str),
	Notifications,
	Own(What),
}

fn held(history: &str) -> ApiResult<Held<'_>> {
	match (kind_of(history), rest_of(history)) {
		("home", "") => Ok(Held::Canvas(HOME)),
		("canvas", name) if !name.is_empty() && !name.contains('/') => Ok(Held::Canvas(name)),
		("card", name) if !name.is_empty() && !name.contains('/') => Ok(Held::Card(name)),
		("state", name) if !name.is_empty() && !name.contains('/') => Ok(Held::State(name)),
		("files", name) if !name.is_empty() && !name.contains('/') => Ok(Held::Files(name)),
		("person", "notifications") => Ok(Held::Notifications),
		("person", "settings") => Ok(Held::Own(What::Settings)),
		("person", "workspace") => Ok(Held::Own(What::Workspace)),
		("apps", "") => Ok(Held::Own(What::Apps)),
		_ => Err(ApiError::bad_args(format!("{history} is not a history this deck keeps"))),
	}
}

/// Every history the deck has now, by name.
pub fn names(core: &Core) -> Vec<String> {
	let mut names = vec![HOME.to_string()];
	names.extend(core.canvases.names(core).iter().map(|name| canvas(name)));
	names.extend(core.cards.names(core).iter().map(|name| card(name)));
	names.extend(core.cards.state_names(core).iter().map(|app| state(app)));
	names.extend(super::files::projects(core).iter().map(|project| super::files::history(project)));
	names.extend([own::NOTIFICATIONS, own::SETTINGS, own::WORKSPACE, crate::apps_git::PIN].map(str::to_string));
	names
}

/// True when the deck has a history by that name.
pub fn exists(core: &Core, history: &str) -> bool {
	match held(history) {
		Ok(Held::Canvas(name)) => core.canvases.exists(core, name),
		Ok(Held::Card(name)) => core.cards.exists(core, name),
		Ok(Held::State(app)) => core.cards.state_exists(core, app),
		Ok(Held::Files(project)) => core.sync.files.exists(core, project),
		// the person's own are always there: settings never set are the settings at first
		Ok(Held::Notifications | Held::Own(_)) => true,
		Err(_) => false,
	}
}

/// Shows a history to the line: what it has, what the cloud lacks of it.
pub fn on_line<T>(core: &Core, history: &str, run: impl FnOnce(&dyn Synced) -> T) -> ApiResult<T> {
	match held(history)? {
		Held::Canvas(name) => core.canvases.on_line(core, name, run),
		Held::Card(name) => core.cards.on_line(core, name, run),
		Held::State(app) => core.cards.state_on_line(core, app, run),
		Held::Files(project) => core.sync.files.on_line(core, project, run),
		Held::Notifications => core.notifications.on_line(core, run),
		Held::Own(what) => core.sync.own.on_line(core, what, run),
	}
}

/// Takes another machine's changes into a history. `arrives` says this machine holds nothing of
/// it (it never did, or what it held under that name was put aside): the history is made from
/// what came. Gives the files of a card whose text both machines had changed (`mine_ahead` says
/// this machine holds changes the cloud has not seen).
pub fn take(core: &Arc<Core>, history: &str, update: &[u8], arrives: bool, mine_ahead: bool) -> ApiResult<Vec<String>> {
	match held(history)? {
		Held::Canvas(name) => core.canvases.take_from_line(core, name, update, arrives).map(|()| vec![]),
		Held::Card(name) => core.cards.take_from_line(core, name, update, arrives, mine_ahead),
		Held::State(app) => core.cards.state_take_from_line(core, app, update, arrives).map(|()| vec![]),
		Held::Files(project) => core.sync.files.take_from_line(core, project, update, arrives).map(|()| vec![]),
		Held::Notifications => core.notifications.take_from_line(core, update, arrives).map(|()| vec![]),
		Held::Own(what) => core.sync.own.take_from_line(core, what, update, arrives).map(|()| vec![]),
	}
}

/// True when a history holds nothing a person or an agent made: a Home with no canvas on it.
/// Putting such a one aside is not worth telling anyone.
pub fn is_bare(core: &Core, history: &str) -> bool {
	match held(history) {
		Ok(Held::Canvas(HOME)) => core.canvases.names(core).is_empty(),
		// a list of files put aside loses nothing: the files stay and are entered into the one that arrives
		Ok(Held::Files(_)) => true,
		// the settings and the workspace stay in their files until the cloud's are laid over them, and
		// this machine's notifications are entered into the ones that arrive
		Ok(Held::Notifications | Held::Own(_)) => true,
		Ok(Held::State(app)) => core.cards.state_is_empty(core, app),
		_ => false,
	}
}

/// Puts a history's files in the trash, so the cloud's history of that name can take its place.
pub fn set_aside(core: &Core, history: &str) -> ApiResult<()> {
	match held(history)? {
		Held::Canvas(name) => core.canvases.set_aside(core, name),
		Held::Card(name) => core.cards.set_aside(core, name),
		Held::State(app) => core.cards.state_set_aside(core, app),
		Held::Files(project) => core.sync.files.set_aside(core, project),
		// nothing to put aside: taking the one that arrives enters this machine's into it
		Held::Notifications => Ok(()),
		Held::Own(what) => core.sync.own.set_aside(core, what),
	}
}

/// Lets go of a history that was taken away on another machine.
pub fn let_go(core: &Core, history: &str) -> ApiResult<()> {
	match held(history)? {
		Held::Canvas(name) => core.canvases.let_go(core, name),
		Held::Card(name) => core.cards.let_go(core, name),
		// a list of files is never taken away: an emptied project has an empty list. Nor are an
		// app's state or the person's own
		Held::Files(_) | Held::State(_) | Held::Notifications | Held::Own(_) => Ok(()),
	}
}
