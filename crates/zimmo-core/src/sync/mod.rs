//! Sync with the cloud, the machine's side (spec B.7).
//!
//! - this file: what the machine keeps about sync, the `sync.*` calls, and signing in with a code.
//! - `line`: the one WebSocket to the deck's cell: joining, taking what other machines changed,
//!   sending what this one did.
//! - `join`: what a machine that joins the account's deck with a deck of its own does about it.
//! - `histories`: the deck's histories by the names they go by on the line.
//! - `files`: what is not a history: a project's files, by fingerprint.
//!
//! ```text
//! .zc/sync/state.json    { on, cloud, account, machine, deck, name, joining?, large }
//!                        what the person chose, which deck is the account's (its id and name,
//!                        as the cloud said), and what a join under way has done so far
//! .zc/sync/key           <machine id>.<key>                               readable by the person only
//! .zc/sync/ledger.json   the deck's generation, the last change held, and what the cloud has
//!                        confirmed of each history (zimmo-sync's Ledger)
//! ```
//!
//! None of these three is ever synced: they are this machine's own. Everything works with sync
//! off or the line down: a change is made on this machine first, always, and the line only
//! carries it.
//!
//! What to send is never listed. A part of the core says a history was touched; when the line is
//! up and the history has rested a moment, the ledger asks the history itself what the cloud lacks.

pub mod files;
pub mod histories;
pub mod join;
pub mod line;
pub mod own;

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, maybe};
use crate::deck::{Deck, pretty};
use crate::{Core, now};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::Notify;
use zimmo_sync::{Ledger, rules};

/// What the person chose, kept in `state.json`.
#[derive(Clone, Debug, Default)]
struct Kept {
	on: bool,
	cloud: Option<String>,
	account: Option<Value>,
	machine: Option<Value>,
	/// The id of the account's deck, as the cloud last said; None until it has been asked (this
	/// deck's own id stands in, which is the account's when this machine was its first).
	deck: Option<String>,
	/// The name the account's deck goes by in the cloud.
	deck_name: Option<String>,
	/// Bytes over which a file waits to be asked for; the rules' figure when None.
	large: Option<u64>,
}

/// Where the line stands.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) enum Phase {
	/// Not trying: sync is off or nobody is signed in.
	#[default]
	Idle,
	Joining,
	/// Joined and caught up.
	Live,
	/// No line; trying again.
	Offline,
}

#[derive(Default)]
struct Live {
	phase: Phase,
	/// What needs the person, in words; newest last.
	problems: Vec<String>,
	/// While signing in: { code, address, until }.
	code: Option<Value>,
}

pub struct Sync {
	folder: PathBuf,
	kept: Mutex<Kept>,
	pub(crate) ledger: Mutex<Ledger>,
	/// Histories that changed here and have not been looked at by the line since: when each last changed.
	touched: Mutex<HashMap<String, u64>>,
	/// Histories taken away here, for the cell to be told.
	gone: Mutex<Vec<String>>,
	live: Mutex<Live>,
	/// Wakes the line: something was chosen, signed in or out.
	pub(crate) wake: Notify,
	/// True when the ledger has changed since it was written.
	pub(crate) unwritten: AtomicBool,
	/// Histories to ask the cell for whole: this machine's copy of each was put aside.
	pub(crate) wants: Mutex<Vec<String>>,
	/// Set to compare this machine's copies with the cloud's now, not at the hour.
	pub(crate) check_now: AtomicBool,
	/// The last comparison: when, how many histories were compared, which differed.
	pub(crate) checked: Mutex<Option<(u64, usize, Vec<String>)>>,
	/// Set when the cloud is to be asked which deck is the account's before the line next joins:
	/// it never was, or the machine was signed in again, or the cloud refused the deck it named.
	pub(crate) ask_deck: AtomicBool,
	/// What a join under way has done so far (`join.rs`); None when this machine is not joining.
	pub(crate) joining: Mutex<Option<join::Joining>>,
	/// The projects' files, which sync by fingerprint.
	pub files: files::Files,
	/// The person's settings and workspace, which sync as histories kept beside their files.
	pub own: own::Own,
}

impl Sync {
	/// Reads what this machine keeps about sync for a deck.
	pub fn open(deck: &Deck) -> Sync {
		let folder = deck.own().join("sync");
		let read = |name: &str| fs::read(folder.join(name)).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
		let state = read("state.json").unwrap_or(Value::Null);
		let text = |key: &str| state.get(key).and_then(Value::as_str).map(str::to_string);
		let kept = Kept {
			on: state.get("on").and_then(Value::as_bool).unwrap_or(false),
			cloud: text("cloud"),
			account: state.get("account").filter(|v| v.is_object()).cloned(),
			machine: state.get("machine").filter(|v| v.is_object()).cloned(),
			deck: text("deck"),
			deck_name: text("name"),
			large: state.get("large").and_then(Value::as_u64),
		};
		let ask_deck = kept.deck.is_none();
		let joining = state.get("joining").and_then(join::Joining::from_json);
		let ledger = read("ledger.json").map(|kept| Ledger::from_json(&kept)).unwrap_or_default();
		Sync {
			folder,
			kept: Mutex::new(kept),
			ledger: Mutex::new(ledger),
			touched: Mutex::new(HashMap::new()),
			gone: Mutex::new(vec![]),
			live: Mutex::new(Live::default()),
			wake: Notify::new(),
			unwritten: AtomicBool::new(false),
			wants: Mutex::new(vec![]),
			check_now: AtomicBool::new(false),
			checked: Mutex::new(None),
			ask_deck: AtomicBool::new(ask_deck),
			joining: Mutex::new(joining),
			files: files::Files::default(),
			own: own::Own::default(),
		}
	}

	// ---- what the rest of the core tells sync

	/// A history changed on this machine. Costs a map entry; nothing is read or sent here.
	pub fn touched(&self, history: &str) {
		self.touched.lock().insert(history.to_string(), now());
	}

	/// A history was taken away on this machine.
	pub fn gone(&self, history: &str) {
		self.touched.lock().remove(history);
		if self.ledger.lock().knows(history) {
			self.gone.lock().push(history.to_string());
		}
	}

	// ---- what the line asks

	/// The cloud's address, this machine's key and the id of the account's deck, when sync is on
	/// and signed in: everything the line needs to join. The id is the one last heard; when
	/// `ask_deck` is set the cloud is asked for it first (`claim`).
	pub(crate) fn ready(&self, core: &Core) -> Option<(String, String, String)> {
		let kept = self.kept.lock();
		if !kept.on {
			return None;
		}
		let key = fs::read_to_string(self.folder.join("key")).ok()?.trim().to_string();
		Some((kept.cloud.clone()?, key, kept.deck.clone().unwrap_or_else(|| core.deck.id.clone())))
	}

	/// The histories touched long enough ago to be sent, taken off the list.
	pub(crate) fn rested(&self, at_least: u64) -> Vec<String> {
		let mut touched = self.touched.lock();
		let rested: Vec<String> = touched.iter().filter(|(_, when)| now().saturating_sub(**when) >= at_least).map(|(history, _)| history.clone()).collect();
		for history in &rested {
			touched.remove(history);
		}
		rested
	}

	/// The histories touched and not yet looked at by the line.
	pub(crate) fn waiting_now(&self) -> std::collections::HashSet<String> {
		self.touched.lock().keys().cloned().collect()
	}

	/// Puts a history on the list to be looked at now, whenever it was touched.
	pub(crate) fn look_at(&self, history: &str) {
		self.touched.lock().entry(history.to_string()).or_insert(0);
	}

	/// This machine's id in its account, and its name there.
	pub(crate) fn machine_id(&self) -> Option<String> {
		self.kept.lock().machine.as_ref().and_then(|machine| machine["id"].as_str()).map(str::to_string)
	}

	pub(crate) fn machine_name(&self) -> Option<String> {
		self.kept.lock().machine.as_ref().and_then(|machine| machine["name"].as_str()).map(str::to_string)
	}

	/// Bytes over which a file waits to be asked for, on this machine.
	pub(crate) fn large(&self) -> u64 {
		self.kept.lock().large.unwrap_or(rules().files.waits_past)
	}

	/// True while the line is up and caught up.
	pub(crate) fn is_live(&self) -> bool {
		self.live.lock().phase == Phase::Live
	}

	pub(crate) fn taken_away(&self) -> Vec<String> {
		std::mem::take(&mut *self.gone.lock())
	}

	pub(crate) fn set_phase(&self, core: &Core, phase: Phase) {
		let changed = std::mem::replace(&mut self.live.lock().phase, phase) != phase;
		if changed {
			self.tell(core);
		}
	}

	/// Notes something the person must look at; said once, the newest eight kept.
	pub(crate) fn problem(&self, core: &Core, text: impl Into<String>) {
		let text = text.into();
		{
			let mut live = self.live.lock();
			if live.problems.contains(&text) {
				return;
			}
			live.problems.push(text);
			let extra = live.problems.len().saturating_sub(8);
			live.problems.drain(..extra);
		}
		self.tell(core);
	}

	pub(crate) fn clear_problems(&self) {
		self.live.lock().problems.clear();
	}

	/// Writes the ledger, after everything it speaks of is on disk: a ledger that says a change
	/// is held must never be ahead of the history's own file.
	pub(crate) fn write_ledger(&self, core: &Core) {
		if !self.unwritten.swap(false, Ordering::SeqCst) {
			return;
		}
		core.canvases.write_out(core, true);
		let ledger = self.ledger.lock().to_json();
		if let Err(e) = self.put("ledger.json", pretty(&ledger).as_bytes()) {
			eprintln!("zimmod: the sync ledger could not be written: {e}");
			self.unwritten.store(true, Ordering::SeqCst);
		}
	}

	// ---- how it stands, for the person

	/// How sync stands (the type SyncStatus).
	pub fn status(&self, core: &Core) -> Value {
		let kept = self.kept.lock().clone();
		let live = self.live.lock();
		let signed_in = self.folder.join("key").exists();
		let waiting = self.touched.lock().len() + self.gone.lock().len();
		let state = match (kept.on, signed_in, live.phase) {
			(false, _, _) => "off",
			(true, false, _) if live.code.is_some() => "waiting",
			(true, false, _) => "signed-out",
			(true, true, Phase::Idle | Phase::Joining) => "joining",
			(true, true, Phase::Offline) => "offline",
			(true, true, Phase::Live) if !live.problems.is_empty() => "problem",
			(true, true, Phase::Live) if waiting > 0 => "sending",
			(true, true, Phase::Live) => "in-sync",
		};
		json!({
			"on": kept.on,
			"state": state,
			"cloud": kept.cloud,
			"account": kept.account,
			"machine": kept.machine,
			"deck": kept.deck.unwrap_or_else(|| core.deck.id.clone()),
			"name": kept.deck_name,
			"number": self.ledger.lock().number,
			"waiting": waiting,
			"problems": live.problems,
			"code": live.code,
			"large": kept.large.unwrap_or(rules().files.waits_past),
			"files": self.files.waiting(),
			"checked": self.checked.lock().as_ref().map(|(at, compared, differed)| json!({ "at": at, "compared": compared, "differed": differed })),
		})
	}

	/// Tells the pages how sync stands now.
	pub(crate) fn tell(&self, core: &Core) {
		core.emit("sync.changed", self.status(core), None);
	}

	// ---- its files

	/// Writes one of sync's files whole or not at all.
	fn put(&self, name: &str, bytes: &[u8]) -> std::io::Result<()> {
		fs::create_dir_all(&self.folder)?;
		let beside = self.folder.join(format!("{name}.next"));
		fs::write(&beside, bytes)?;
		fs::rename(&beside, self.folder.join(name))
	}

	fn write_kept(&self) -> ApiResult<()> {
		let kept = self.kept.lock().clone();
		let joining = self.joining.lock().as_ref().map(join::Joining::to_json);
		let mut state = json!({ "on": kept.on, "cloud": kept.cloud, "account": kept.account, "machine": kept.machine, "deck": kept.deck, "name": kept.deck_name, "large": kept.large });
		if let Some(joining) = joining {
			state["joining"] = joining;
		}
		Ok(self.put("state.json", pretty(&state).as_bytes())?)
	}

	/// Keeps this machine's key where only the person can read it.
	fn write_key(&self, key: &str) -> ApiResult<()> {
		self.put("key", key.as_bytes())?;
		#[cfg(unix)]
		{
			use std::os::unix::fs::PermissionsExt;
			fs::set_permissions(self.folder.join("key"), fs::Permissions::from_mode(0o600))?;
		}
		Ok(())
	}

	fn key(&self) -> Option<String> {
		fs::read_to_string(self.folder.join("key")).ok().map(|key| key.trim().to_string())
	}
}

// ---- the calls

pub fn bind(table: &mut Table) {
	table.now("sync.status", |core, _, _| Ok(core.sync.status(core)));
	table.waits("sync.signin", signin);
	table.waits("sync.signout", signout);
	table.now("sync.set", set);
	table.waits("sync.machines", machines);
	table.waits("sync.remove", remove);
	table.now("sync.fetch", fetch);
	table.now("sync.check", |core, _, _| {
		if core.sync.status(core)["state"] == "off" {
			return Err(ApiError::refused("sync is off"));
		}
		core.sync.check_now.store(true, Ordering::SeqCst);
		Ok(Value::Null)
	});
}

/// A cloud's address as it is kept: with its scheme, without a slash at the end.
fn plain_address(address: &str) -> ApiResult<String> {
	let address = address.trim().trim_end_matches('/');
	if !(address.starts_with("https://") || address.starts_with("http://")) || address.len() < 10 {
		return Err(ApiError::bad_args("the cloud's address begins with https://"));
	}
	Ok(address.to_string())
}

/// What this computer calls itself.
fn machine_name() -> String {
	let named = std::process::Command::new("hostname").output().ok().and_then(|out| String::from_utf8(out.stdout).ok());
	named.map(|name| name.trim().trim_end_matches(".local").to_string()).filter(|name| !name.is_empty()).unwrap_or_else(|| "This machine".into())
}

/// One request to the cloud: the status and the answer as JSON.
pub(crate) async fn ask(core: &Core, method: reqwest::Method, address: &str, key: Option<&str>, body: Option<Value>) -> ApiResult<(u16, Value)> {
	let mut request = core.http.request(method, address).timeout(Duration::from_secs(20));
	if let Some(key) = key {
		request = request.header("authorization", format!("Bearer {key}"));
	}
	if let Some(body) = body {
		request = request.header("content-type", "application/json").body(body.to_string());
	}
	let answer = request.send().await.map_err(|e| ApiError::failed(format!("The cloud could not be reached: {e}")))?;
	let status = answer.status().as_u16();
	let text = answer.text().await.unwrap_or_default();
	Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

/// What the cloud said went wrong, in its words.
pub(crate) fn said(status: u16, answer: &Value) -> ApiError {
	let words = answer.get("error").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("The cloud answered {status}"));
	ApiError::failed(words)
}

/// Signing in: the cloud gives a code for the person to type at its own page, and this machine
/// asks every two seconds whether they have. The password never comes here.
async fn signin(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let cloud = match maybe(&args, "cloud") {
		Some(address) => plain_address(address)?,
		None => core.sync.kept.lock().cloud.clone().ok_or_else(|| ApiError::bad_args("say the cloud's address"))?,
	};
	let name = maybe(&args, "name").map(str::to_string).unwrap_or_else(machine_name);
	let (status, started) = ask(&core, reqwest::Method::POST, &format!("{cloud}/api/machine/start"), None, Some(json!({ "name": name }))).await?;
	let (Some(secret), Some(until)) = (started.get("secret").and_then(Value::as_str).map(str::to_string), started.get("until").and_then(Value::as_u64)) else {
		return Err(said(status, &started));
	};
	{
		let mut kept = core.sync.kept.lock();
		kept.cloud = Some(cloud.clone());
		kept.on = true;
	}
	core.sync.write_kept()?;
	core.sync.live.lock().code = Some(json!({ "code": started["code"], "address": started["address"], "until": until }));
	core.sync.tell(&core);
	let waiting = core.clone();
	tokio::spawn(async move {
		let core = waiting;
		let gave_up = loop {
			tokio::time::sleep(Duration::from_secs(2)).await;
			if now() > until {
				break Some("The code was not typed in time. Sign in again".to_string());
			}
			// signed in another way meanwhile, or another code asked for: this one is dropped
			let still = core.sync.live.lock().code.as_ref().is_some_and(|code| code["until"] == until);
			if !still {
				return;
			}
			match ask(&core, reqwest::Method::POST, &format!("{cloud}/api/machine/finish"), None, Some(json!({ "secret": secret }))).await {
				Ok((200, done)) => {
					let key = format!("{}.{}", done["machine"]["id"].as_str().unwrap_or_default(), done["key"].as_str().unwrap_or_default());
					{
						let mut kept = core.sync.kept.lock();
						kept.account = Some(done["account"].clone());
						kept.machine = Some(done["machine"].clone());
					}
					// whichever account this is, its deck is the one to join: asked before the line comes up
					core.sync.ask_deck.store(true, Ordering::SeqCst);
					let written = core.sync.write_key(&key).and_then(|()| core.sync.write_kept());
					break written.err().map(|e| e.to_string());
				}
				Ok((202, _)) => continue,
				Ok((status, answer)) => break Some(said(status, &answer).to_string()),
				// the line may be down for a moment: asked again until the code's time is up
				Err(_) => continue,
			}
		};
		core.sync.live.lock().code = None;
		match gave_up {
			Some(why) => core.sync.problem(&core, why),
			None => core.sync.clear_problems(),
		}
		core.sync.tell(&core);
		core.sync.wake.notify_one();
	});
	Ok(core.sync.status(&core))
}

/// Signing out: the account forgets this machine, and the key is thrown away. The deck stays
/// here, whole, and stays the account's on its other machines.
async fn signout(core: Arc<Core>, _: Value, _: Caller) -> Answer {
	let (cloud, machine) = {
		let kept = core.sync.kept.lock();
		(kept.cloud.clone(), kept.machine.as_ref().and_then(|m| m["id"].as_str()).map(str::to_string))
	};
	if let (Some(cloud), Some(machine), Some(key)) = (cloud, machine, core.sync.key()) {
		// when the cloud cannot be reached the key is still thrown away here; the person removes
		// the machine from another one
		let _ = ask(&core, reqwest::Method::DELETE, &format!("{cloud}/api/machines/{machine}"), Some(&key), None).await;
	}
	let _ = fs::remove_file(core.sync.folder.join("key"));
	{
		let mut kept = core.sync.kept.lock();
		kept.account = None;
		kept.machine = None;
	}
	core.sync.live.lock().code = None;
	core.sync.clear_problems();
	core.sync.write_kept()?;
	core.sync.wake.notify_one();
	core.sync.tell(&core);
	Ok(core.sync.status(&core))
}

/// Why the cloud could not say which deck is the account's.
pub(crate) enum NoDeck {
	/// The cloud could not be reached, or could not answer now: asked again later.
	Lost(String),
	/// The cloud will not say: asking again alone would not help.
	Refused(String),
}

/// Asks the cloud which deck is the account's (spec B.7, one deck for an account), offering this
/// machine's own for when the account has none yet. The answer is the deck this machine joins.
/// When it is not the one the ledger was kept for, nothing the ledger says holds: it starts
/// empty, and joining merges this machine's deck into the account's (`join.rs`).
pub(crate) async fn claim(core: &Core, cloud: &str, key: &str) -> Result<String, NoDeck> {
	let offered = json!({ "id": core.deck.id, "name": core.deck.name });
	let (status, answer) =
		ask(core, reqwest::Method::POST, &format!("{cloud}/api/deck"), Some(key), Some(offered)).await.map_err(|e| NoDeck::Lost(e.to_string()))?;
	let Some(id) = answer.get("id").and_then(Value::as_str).filter(|_| status == 200).map(str::to_string) else {
		return Err(match status {
			401 => NoDeck::Refused("The cloud does not know this machine any more. Sign in again".into()),
			500.. => NoDeck::Lost(said(status, &answer).to_string()),
			_ => NoDeck::Refused(said(status, &answer).to_string()),
		});
	};
	let changed = {
		let mut kept = core.sync.kept.lock();
		let was = kept.deck.clone().unwrap_or_else(|| core.deck.id.clone());
		kept.deck = Some(id.clone());
		kept.deck_name = answer.get("name").and_then(Value::as_str).map(str::to_string);
		was != id
	};
	if changed {
		*core.sync.ledger.lock() = Ledger::default();
		core.sync.unwritten.store(true, Ordering::SeqCst);
		*core.sync.joining.lock() = None;
	}
	core.sync.write_kept().map_err(|e| NoDeck::Lost(e.to_string()))?;
	core.sync.ask_deck.store(false, Ordering::SeqCst);
	core.sync.tell(core);
	Ok(id)
}

fn set(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	{
		let mut kept = core.sync.kept.lock();
		if let Some(on) = args.get("on").and_then(Value::as_bool) {
			kept.on = on;
		}
		if let Some(large) = args.get("large").and_then(Value::as_u64) {
			kept.large = Some(large);
		}
	}
	core.sync.write_kept()?;
	core.sync.wake.notify_one();
	core.sync.tell(core);
	Ok(core.sync.status(core))
}

/// Brings a file here that waited to be asked for: its bytes are asked of the machine that has them.
fn fetch(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let url = crate::calls::text(args, "url");
	let Some((project, path)) = url.strip_prefix("#asset/").and_then(|rest| rest.split_once('/')) else {
		return Err(ApiError::bad_args("a file of a project is named #asset/<project>/<path>"));
	};
	let size = core.sync.files.ask(core, project, path)?;
	Ok(json!({ "url": url, "size": size }))
}

/// The cloud's address and this machine's key, for a call that asks the cloud something.
pub(crate) fn signed_in(core: &Core) -> ApiResult<(String, String)> {
	let cloud = core.sync.kept.lock().cloud.clone();
	cloud.zip(core.sync.key()).ok_or_else(|| ApiError::refused("this machine is not signed in to a cloud"))
}

async fn machines(core: Arc<Core>, _: Value, _: Caller) -> Answer {
	let (cloud, key) = signed_in(&core)?;
	match ask(&core, reqwest::Method::GET, &format!("{cloud}/api/me"), Some(&key), None).await? {
		(200, mine) => Ok(mine),
		(status, answer) => Err(said(status, &answer)),
	}
}

async fn remove(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let (cloud, key) = signed_in(&core)?;
	let machine = crate::calls::text(&args, "machine");
	if !machine.chars().all(|c| c.is_ascii_alphanumeric()) {
		return Err(ApiError::bad_args("that is not a machine's id"));
	}
	match ask(&core, reqwest::Method::DELETE, &format!("{cloud}/api/machines/{machine}"), Some(&key), None).await? {
		(200, _) => Ok(Value::Null),
		(status, answer) => Err(said(status, &answer)),
	}
}

#[cfg(test)]
#[path = "sync_tests.rs"]
pub(crate) mod tests;
