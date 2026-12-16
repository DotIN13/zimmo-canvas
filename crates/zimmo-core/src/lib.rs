//! The core of ZimmoCanvas, as a library (spec 5).
//!
//! The core keeps the deck on disk, each canvas's and each card's history, answers every call of
//! the API, tells pages what changed over one WebSocket, and runs each agent's runtime as its own
//! process. `zimmod` is the program that starts it.
//!
//! One `Core` holds the parts, each behind its own lock and each in the file its calls are named
//! for: `canvas.insert` is in `canvas/canvases.rs`, `card.restore` in `canvas/cards.rs`,
//! `link.resolve` in `canvas/links.rs`. `calls.rs` is the table that sends a call to its handler.

// Loro's document is a deep tree of types; proving it can cross threads needs more steps than the default.
#![recursion_limit = "512"]

pub mod agents;
pub mod api;
pub mod apps;
pub mod apps_git;
pub mod calls;
pub mod canvas;
pub mod db;
pub mod deck;
pub mod documents;
pub mod events;
pub mod files;
pub mod http;
pub mod instances;
pub mod compile;
pub mod keys;
pub mod mcp;
pub mod notifications;
pub mod pdf;
pub mod pdf_draw;
pub mod pictures;
pub mod sandbox;
pub mod search;
pub mod settings;
pub mod share;
pub mod signature;
pub mod socket;
pub mod sync;
pub mod turn;
pub mod urls;
pub mod watch;
pub mod windows;
pub mod workspace;

use api::{ApiResult, Caller};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU16, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// How the core is started.
#[derive(Clone, Debug)]
pub struct Options {
	/// The deck's folder; made when it is not there.
	pub deck: PathBuf,
	/// Where the built page (`shell/`) and the sidecar (`src/sidecar`) are: the repository, or an
	/// installed copy.
	pub install: PathBuf,
	/// The port to listen on; 0 lets the system choose.
	pub port: u16,
	/// The person this core works for.
	pub person: String,
	/// The command that runs an agent's runtime, when it is not the sidecar in `install`.
	pub sidecar: Option<Vec<String>>,
	/// False keeps the narrator asleep: the checks run without spending anything on a model.
	pub narrate: bool,
	/// Other addresses the page is opened at, such as a private network's own name for this
	/// machine ("https://mac.example.ts.net:8476"). A page at one of them is answered like the
	/// core's own. There is no sign-in: whoever can open that address is the person.
	pub origins: Vec<String>,
}

pub struct Core {
	pub options: Options,
	pub deck: deck::Deck,
	pub db: db::Db,
	pub events: events::Events,
	pub sockets: zimmo_logic::page::Sockets,
	pub keys: keys::Keys,
	pub canvases: canvas::canvases::Canvases,
	pub cards: canvas::cards::Cards,
	pub states: canvas::state::States,
	pub exposures: canvas::exposures::Exposures,
	pub controls: canvas::controls::Controls,
	pub workspace: workspace::Workspace,
	pub apps: apps::Apps,
	/// The apps' repositories and their pins (D.15).
	pub repos: apps_git::Repos,
	pub agents: agents::Agents,
	pub pictures: pictures::Pictures,
	pub outlines: canvas::outlines::Outlines,
	pub fits: canvas::fit::Fits,
	pub documents: documents::Documents,
	pub notifications: notifications::Notifications,
	pub compile: compile::Compile,
	pub sync: sync::Sync,
	pub(crate) answers: zimmo_logic::page::Answers,
	pub(crate) http: reqwest::Client,
	pub(crate) table: calls::Table,
	port: AtomicU16,
}

impl Core {
	/// Opens the deck and everything that stands on it. Nothing listens or runs yet: `http::serve`
	/// listens, and `start` begins the core's own regular work.
	pub fn open(options: Options) -> ApiResult<Arc<Core>> {
		let deck = deck::Deck::open(&options.deck)?;
		let db = db::Db::open(&deck.own().join("core.sqlite"))?;
		let events = events::Events::new(db.last_seq());
		let mut table = calls::Table::default();
		canvas::canvases::bind(&mut table);
		canvas::cards::bind(&mut table);
		canvas::state::bind(&mut table);
		canvas::exposures::bind(&mut table);
		canvas::fit::bind(&mut table);
		canvas::controls::bind(&mut table);
		canvas::links::bind(&mut table);
		canvas::outlines::bind(&mut table);
		turn::bind(&mut table);
		search::bind(&mut table);
		workspace::bind(&mut table);
		windows::bind(&mut table);
		files::bind(&mut table);
		pdf::bind(&mut table);
		documents::bind(&mut table);
		signature::bind(&mut table);
		pictures::bind(&mut table);
		apps::bind(&mut table);
		apps_git::bind(&mut table);
		share::bind(&mut table);
		instances::bind(&mut table);
		settings::bind(&mut table);
		agents::bind(&mut table);
		notifications::bind(&mut table);
		sync::bind(&mut table);
		let port = AtomicU16::new(options.port);
		let sync = sync::Sync::open(&deck);
		let core = Arc::new(Core {
			options,
			deck,
			db,
			events,
			sockets: Default::default(),
			keys: Default::default(),
			canvases: Default::default(),
			cards: Default::default(),
			states: Default::default(),
			exposures: Default::default(),
			controls: Default::default(),
			workspace: Default::default(),
			apps: Default::default(),
			repos: Default::default(),
			agents: Default::default(),
			pictures: Default::default(),
			outlines: Default::default(),
			fits: Default::default(),
			documents: Default::default(),
			notifications: Default::default(),
			compile: Default::default(),
			sync,
			answers: Default::default(),
			http: reqwest::Client::new(),
			table,
			port,
		});
		core.deck.empty_old_trash();
		core.db.thin(now());
		agents::ensure_narrator(&core);
		agents::conversations::index_once(&core);
		agents::progress::tidy_once(&core);
		agents::progress::illustrate_once(&core);
		agents::turns::restore_queues(&core);
		agents::assistants::restore(&core);
		core.copy_skills();
		// settings saved under the old names are written under the new (3.13, 3.23)
		settings::convert(&core);
		canvas::links::rebuild_if_behind(&core);
		canvas::outlines::forget_if_behind(&core);
		Ok(core)
	}

	/// Puts ZimmoCanvas's skills (plugin/skills: drawing, writing cards and apps, and the references
	/// for canvas items, the bridge and every call) in the deck's `.zc/skills/`, inside every agent's
	/// working folder, for a runtime that cannot load them as skills to read as files. Written each
	/// start, so they follow the installed version.
	fn copy_skills(&self) {
		let folder = self.deck.own().join("skills");
		let _ = std::fs::remove_dir_all(self.deck.own().join("reference"));
		let Ok(skills) = std::fs::read_dir(self.options.install.join("plugin/skills")) else { return };
		for skill in skills.flatten() {
			let Ok(text) = std::fs::read_to_string(skill.path().join("SKILL.md")) else { continue };
			let into = folder.join(skill.file_name());
			if std::fs::create_dir_all(&into).is_ok() {
				let _ = std::fs::write(into.join("SKILL.md"), text);
			}
		}
	}

	/// Begins the core's own regular work: writing out what settled, telling editors, waking the
	/// narrator, tidying server apps, and watching the deck's folder for changes from outside.
	pub fn start(self: &Arc<Self>) {
		if let Err(e) = watch::start(self.clone()) {
			eprintln!("zimmod: the deck's folder is not watched, so files edited by hand are taken in only when read: {e}");
		}
		// what each runtime can do is known before any agent starts, so the page shows its controls (E.8)
		let listing = self.clone();
		tokio::spawn(async move {
			agents::runtimes::list(&listing).await;
		});
		// the runtimes ZimmoCanvas installs for itself are kept up to date, unless the person turned it off
		agents::installs::keep_up_to_date(self);
		// the line to the cloud, which sleeps until sync is on and this machine is signed in (B.7)
		sync::line::start(self.clone());
		sync::files::start(self.clone());
		// apps are brought to the commits their pins name, in case those moved while the core was not running (D.15)
		apps_git::start(self);
		let core = self.clone();
		tokio::spawn(async move {
			let mut tick = tokio::time::interval(Duration::from_millis(250));
			let mut ticks: u64 = 0;
			loop {
				tick.tick().await;
				ticks += 1;
				core.canvases.write_out(&core, false);
				core.outlines.remake_waiting(&core);
				canvas::fit::measure_waiting(&core);
				core.workspace.write_out(&core, false);
				core.states.tell_editors(&core);
				if ticks.is_multiple_of(4) && core.options.narrate {
					core.agents.narrator.tick(&core).await;
				}
				if ticks.is_multiple_of(20) {
					core.apps.tidy(&core).await;
					apps_git::tick(&core, None).await;
					share::cloud::tick(&core).await;
				}
				// notifications past their time, about once a minute
				if ticks.is_multiple_of(240) {
					notifications::sweep(&core);
				}
			}
		});
	}

	/// Writes out everything that waits and ends what the core started. Called on the way out.
	pub async fn stop(&self) {
		self.canvases.write_out(self, true);
		self.workspace.write_out(self, true);
		self.sync.write_ledger(self);
		self.agents.runtimes.end_all(self).await;
		self.apps.stop_all().await;
	}

	/// The person, as the caller of what the page does for them.
	pub fn person(&self) -> Caller {
		Caller::person(self.options.person.clone())
	}

	/// The port the core listens on.
	pub fn port(&self) -> u16 {
		self.port.load(Ordering::SeqCst)
	}

	pub(crate) fn set_port(&self, port: u16) {
		self.port.store(port, Ordering::SeqCst);
	}

	/// Tells pages something happened, and keeps it in the log.
	pub fn emit(&self, name: &str, data: Value, about: Option<&str>) {
		let event = self.events.emit(name, data, about);
		// an agent's conversation is already kept line by line in its own file, and an outline in its own table
		if event.name != "agent.event" && event.name != "agent.presence" && event.name != "outline.changed" {
			self.db.log_event(event.seq, event.time, event.name, event.about.as_deref(), &event.data.to_string());
		}
	}
}

/// How long the core waits before it looks again or goes on, in milliseconds. A test waits a tenth
/// of it: what happens is the same, sooner.
pub(crate) const fn pause(ms: u64) -> Duration {
	Duration::from_millis(if cfg!(test) { ms / 10 } else { ms })
}

/// Now, in epoch milliseconds.
pub fn now() -> u64 {
	SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// A new id: lower case letters and digits, hard to guess.
pub fn new_id(length: usize) -> String {
	const LETTERS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
	(0..length).map(|_| LETTERS[rand::random_range(0..LETTERS.len())] as char).collect()
}

#[cfg(test)]
pub(crate) mod testing {
	//! A core on a deck in a temporary folder, for tests.
	use super::*;

	pub struct Scratch {
		pub core: Arc<Core>,
		pub root: PathBuf,
	}

	impl Drop for Scratch {
		fn drop(&mut self) {
			let _ = std::fs::remove_dir_all(&self.root);
		}
	}

	pub fn core() -> Scratch {
		core_with(None)
	}

	/// A core whose agents run a stand-in runtime: the command given.
	pub fn core_with(sidecar: Option<Vec<String>>) -> Scratch {
		let root = std::env::temp_dir().join(format!("zc-core-{}", new_id(10)));
		let core =
			Core::open(Options { deck: root.clone(), install: PathBuf::from("."), port: 0, person: "you".into(), sidecar, narrate: false, origins: vec![] })
				.expect("a core on an empty folder");
		Scratch { core, root }
	}

	/// A second core on the same deck, as after a restart: nothing it held in memory is there.
	pub fn reopen(scratch: &Scratch) -> Arc<Core> {
		Core::open(Options {
			deck: scratch.root.clone(),
			install: PathBuf::from("."),
			port: 0,
			person: "you".into(),
			sidecar: None,
			narrate: false,
			origins: vec![],
		})
		.expect("the same deck again")
	}

	/// Makes a call as the person and expects it to succeed.
	pub async fn call(core: &Arc<Core>, name: &str, args: Value) -> Value {
		core.call(name, args, core.person()).await.unwrap_or_else(|e| panic!("{name} failed: {e}"))
	}
}
