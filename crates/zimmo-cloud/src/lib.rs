//! Zimmo Cloud for ZimmoCanvas (spec B.7): what a person's machines sync a deck through.
//!
//! - `changes`: a deck's change list on disk: every change the cell took, numbered, appended and
//!   synced before anything is answered.
//! - `deck`: one deck as a cell keeps it: its histories merged, its changes numbered, what was
//!   moved or taken away, and what a machine that was away is sent.
//! - `rooms`: the decks open, each with the machines on its line and a queue for each.
//! - `line`: one machine's WebSocket.
//! - `page`: one page's WebSocket (spec C.9): the person's deck drawn and edited in a browser,
//!   by the same socket a machine's core serves its shell; `view` is what such a page is served
//!   over HTTP: the viewer's own files, and a deck's files by their path.
//! - `kinds`: what a file is answered as, and the one rule in it: a page is never answered as a
//!   page, and a script is a script only where its code may run.
//! - `blobs`: the bytes of files, kept by fingerprint and checked against it.
//! - `accounts`: who is let in: accounts, machines, sign-ins, and the codes that make a machine
//!   a machine of an account.
//! - `web`: what is answered over HTTP: making an account, signing in, a machine's code, the
//!   machines of an account, and the page a person does these on.
//! - `keep`: looking after all of it: a backup that can be opened, the check that it can, the
//!   sweep of files nothing names, how much an account keeps.
//! - `shares`: shared canvases (spec B.10): finished copies kept as plain files; `web_shares`
//!   is how an owner's machine sends them and how whoever may look reads them.
//!
//! The cloud reads the decks it keeps: it merges their histories with the same `zimmo-history`
//! the machines use. It has accounts, code and servers of its own.

pub mod accounts;
pub mod blobs;
pub mod changes;
pub mod deck;
pub mod keep;
mod kinds;
pub mod line;
pub mod page;
pub mod rooms;
pub mod shares;
#[cfg(test)]
mod testing;
pub mod view;
pub mod web;
mod web_shares;

pub use deck::{Deck, Pushed, Refusal};

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The cloud as one program holds it.
pub struct Cloud {
	pub accounts: accounts::Accounts,
	pub rooms: rooms::Rooms,
	pub blobs: blobs::Blobs,
	pub shares: shares::Shares,
	/// The answers to its pages' recent calls, so one sent again is not run twice.
	pub answers: zimmo_logic::page::Answers,
	/// The folder the viewer was built into (`--viewer`): the page that draws a deck. Without it
	/// the cloud serves the deck as a list.
	pub viewer: Option<std::path::PathBuf>,
	/// The address people and machines reach it at, as they would type it: "https://cloud.example".
	pub address: String,
	/// The folder everything is kept under.
	pub data: std::path::PathBuf,
	/// Where a backup is kept, when one is.
	pub backup: Option<std::path::PathBuf>,
}

/// How a cloud is opened.
#[derive(Default)]
pub struct Opened {
	pub address: String,
	pub backup: Option<std::path::PathBuf>,
	/// The folder the viewer was built into.
	pub viewer: Option<std::path::PathBuf>,
	/// The rounds a password is put through; the rules' own when left out.
	pub rounds: Option<u32>,
}

impl Cloud {
	/// Opens the cloud that keeps everything under one folder, making what is not there.
	pub fn open(data: &Path, address: &str) -> Result<Arc<Cloud>, String> {
		Self::open_with(data, address, zimmo_sync::rules().account.rounds)
	}

	/// The same, with the rounds a password is put through said: fewer, for tests.
	pub fn open_with(data: &Path, address: &str, rounds: u32) -> Result<Arc<Cloud>, String> {
		Self::open_as(data, Opened { address: address.to_string(), rounds: Some(rounds), ..Opened::default() })
	}

	pub fn open_as(data: &Path, opened: Opened) -> Result<Arc<Cloud>, String> {
		std::fs::create_dir_all(data).map_err(|e| format!("{} could not be made: {e}", data.display()))?;
		let rounds = opened.rounds.unwrap_or(zimmo_sync::rules().account.rounds);
		let accounts = accounts::Accounts::open(&data.join("accounts.sqlite"), rounds).map_err(|problem| problem.text())?;
		Ok(Arc::new(Cloud {
			accounts,
			rooms: rooms::Rooms::new(data.to_path_buf()),
			blobs: blobs::Blobs::new(data.to_path_buf()),
			shares: shares::Shares::new(data.to_path_buf()),
			answers: Default::default(),
			viewer: opened.viewer.filter(|folder| folder.join("index.html").is_file()),
			address: opened.address.trim_end_matches('/').to_string(),
			data: data.to_path_buf(),
			backup: opened.backup,
		}))
	}

	/// The cloud's own regular work: rooms nobody is in are closed and long change lists folded;
	/// files nothing names are swept; a backup is kept, when it was told where.
	pub fn start(self: &Arc<Self>) {
		let cloud = self.clone();
		tokio::spawn(async move {
			let mut tick = tokio::time::interval(Duration::from_secs(30));
			let (mut swept, mut backed) = (now(), 0u64);
			loop {
				tick.tick().await;
				let cloud = cloud.clone();
				let rules = zimmo_sync::rules();
				let sweep = now().saturating_sub(swept) >= rules.keep.sweep_every;
				let backup = cloud.backup.is_some() && now().saturating_sub(backed) >= rules.keep.backup_every;
				swept = if sweep { now() } else { swept };
				backed = if backup { now() } else { backed };
				let _ = tokio::task::spawn_blocking(move || {
					cloud.rooms.tidy(now());
					if sweep {
						keep::sweep(&cloud, now());
					}
					if let (true, Some(to)) = (backup, &cloud.backup) {
						match keep::backup(&cloud, to) {
							Ok(kept) => {
								eprintln!("zimmo-cloud: backed up {} decks, {} files and {} shares to {}", kept.decks, kept.blobs, kept.shares, to.display())
							}
							Err(e) => eprintln!("zimmo-cloud: THE BACKUP FAILED: {e}"),
						}
					}
				})
				.await;
			}
		});
	}
}

/// Listens and serves until told to stop.
pub async fn serve(cloud: Arc<Cloud>, listener: tokio::net::TcpListener, stop: impl Future<Output = ()> + Send + 'static) -> std::io::Result<()> {
	cloud.start();
	axum::serve(listener, web::router(cloud)).with_graceful_shutdown(stop).await
}

/// Now, in epoch milliseconds.
pub fn now() -> u64 {
	SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
