//! Agents (spec 11, E.1): who they are, their conversations, and the calls that make, change,
//! message and stop them.
//!
//! An agent is a folder, `agents/<id>/`: `agent.json` is the record, `conversations/<c>.jsonl`
//! holds one event a line, `progress.json` is its story. Its runtime is a process of its own
//! (runtimes.rs) that the core feeds one turn at a time (turns.rs).

pub mod abilities;
pub mod accounts;
pub mod assistants;
pub mod conversations;
pub mod installs;
pub mod limits;
pub mod narrator;
pub mod presence;
pub mod progress;
pub mod runtimes;
mod shown;
pub mod signin;
pub mod templates;
pub mod turns;

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, text};
use crate::urls::Url;
use crate::workspace::merge;
use crate::{Core, deck, now};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

/// The narrator's id (E.3): one per deck, made with it, never deleted.
pub const NARRATOR: &str = "narrator";

/// What the core holds of an agent while it runs; none of it is kept between runs.
#[derive(Default)]
pub(crate) struct Live {
	/// idle, working, asking, stopped or failed.
	pub status: String,
	/// One line of what it is doing now: the narrator's current step, else its last tool.
	pub line: String,
	/// The turn in progress.
	pub turn: Option<String>,
	/// Turns waiting behind it.
	pub queue: VecDeque<(String, turns::Waiting)>,
	/// The questions its runtime asked and nobody has answered.
	pub asks: Vec<String>,
	/// Words added to a turn that its runtime has not read yet: they can still be taken back (E.8 recall).
	pub steers: Vec<turns::Steer>,
	/// True when Stop held the queue: nothing more starts until the person lets it go (3.22).
	pub held: bool,
	/// What its runtime said it can do when it started (E.8); null until it has.
	pub can: Value,
	/// Its runtime's own slash commands, as it last listed them.
	pub commands: Value,
	/// What its runtime last said of its usage.
	pub usage: Value,
	/// The helper agents its runtime started that are still working (`can.helpers`): `{ id, title, turn }`.
	/// They may outlive the turn that started them; the agent takes new turns meanwhile.
	pub helpers: Vec<Value>,
}

#[derive(Default)]
pub struct Agents {
	pub(crate) live: Mutex<HashMap<String, Live>>,
	pub(crate) runtimes: runtimes::Runtimes,
	pub(crate) narrator: narrator::Narrator,
	/// The files agents' runtimes said they wrote, each with who, in which turn and when (B.5).
	pub(crate) wrote: Mutex<HashMap<String, (String, Option<String>, u64)>>,
	/// The models runtimes listed for their accounts (E.8).
	pub(crate) accounts_said: abilities::AccountsSaid,
	/// How far accounts' plans are used (3.22).
	pub(crate) limits: limits::Limits,
	/// Questions to runtimes about what fills their context window, waiting for the answer, by id (3.22).
	pub(crate) context_asks: Mutex<HashMap<String, tokio::sync::oneshot::Sender<Value>>>,
	/// Runtimes asked to give back words they have not read, waiting for whether they did, by id (E.8 recall).
	pub(crate) recall_asks: Mutex<HashMap<String, tokio::sync::oneshot::Sender<bool>>>,
	/// Worker turns followed for personal assistants (3.21): what comes back goes to them.
	pub(crate) following: assistants::Following,
	/// The one Claude sign-in under way from the Accounts wizard (3.10).
	pub(crate) signin: signin::SignIn,
	/// Runtimes ZimmoCanvas installs and updates for itself (E.2).
	pub(crate) installs: installs::Installs,
}

impl Agents {
	/// The turn an agent is in, if any: what its calls are stamped with.
	pub fn turn_of(&self, agent: &str) -> Option<String> {
		self.live.lock().get(agent).and_then(|live| live.turn.clone())
	}
}

// ---- the record

pub fn folder(core: &Core, id: &str) -> PathBuf {
	core.deck.agents().join(id)
}

/// An agent's record as it is on disk.
pub fn record(core: &Core, id: &str) -> Option<Value> {
	if !deck::is_name(id) {
		return None;
	}
	fs::read(folder(core, id).join("agent.json")).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object)
}

fn write_record(core: &Core, record: &Value) -> ApiResult<()> {
	let folder = folder(core, record["id"].as_str().unwrap_or_default());
	fs::create_dir_all(folder.join("conversations"))?;
	deck::put_whole(&folder.join("agent.json"), record)?;
	Ok(())
}

pub fn name(core: &Core, id: &str) -> Option<String> {
	record(core, id).map(|record| record["name"].as_str().unwrap_or(id).to_string())
}

pub fn url(id: &str) -> String {
	Url::Agent(id.to_string()).to_string()
}

/// An agent's id from its id or its URL.
pub fn id_of(written: &str) -> String {
	match Url::parse(written) {
		Url::Agent(id) => id,
		_ => written.to_string(),
	}
}

/// An agent as the API answers it: its record, with what it is doing now.
pub fn agent_json(core: &Core, id: &str) -> Option<Value> {
	let mut agent = record(core, id)?;
	agent["work"] = progress::work_of(core, id);
	let live = core.agents.live.lock();
	let (status, line) = live.get(id).map(|l| (l.status.as_str(), l.line.as_str())).unwrap_or(("idle", ""));
	agent["status"] = json!(if status.is_empty() { "idle" } else { status });
	agent["line"] = json!(line);
	// what its runtime can do: as it said when it started, else as the runtime declares it (E.8)
	let declared = || runtimes::declared(core, agent["runtime"].as_str().unwrap_or("claude"));
	agent["can"] = live.get(id).map(|live| live.can.clone()).filter(|can| !can.is_null()).unwrap_or_else(declared);
	if let Some(live) = live.get(id) {
		agent["usage"] = live.usage.clone();
		agent["queue"] = Value::Array(live.queue.iter().map(|(turn, waiting)| waiting.queued(turn)).collect());
		agent["steers"] = Value::Array(live.steers.iter().map(turns::Steer::shown).collect());
		agent["held"] = json!(live.held);
		agent["helpers"] = Value::Array(live.helpers.clone());
	}
	Some(agent)
}

/// Every agent, oldest first; the narrator last.
pub fn all(core: &Core) -> Vec<Value> {
	let mut agents: Vec<Value> =
		fs::read_dir(core.deck.agents()).into_iter().flatten().flatten().filter_map(|entry| agent_json(core, entry.file_name().to_str()?)).collect();
	// by when they were made; two made in the same moment keep one order, by id, however the folder lists them
	agents.sort_by_key(|agent| (agent["id"] == NARRATOR, agent["created"].as_u64().unwrap_or(0), agent["id"].as_str().unwrap_or_default().to_string()));
	agents
}

/// Tells everyone an agent changed.
pub(crate) fn changed(core: &Core, id: &str) {
	if let Some(agent) = agent_json(core, id) {
		core.emit("agent.changed", json!({ "agent": agent }), Some(&url(id)));
	}
}

/// Sets what an agent is doing, and tells everyone when that differs from before.
pub(crate) fn set_live(core: &Core, id: &str, change: impl FnOnce(&mut Live)) {
	let differs = {
		let mut live = core.agents.live.lock();
		let entry = live.entry(id.to_string()).or_default();
		let before = (entry.status.clone(), entry.line.clone(), entry.helpers.len());
		change(entry);
		before != (entry.status.clone(), entry.line.clone(), entry.helpers.len())
	};
	if differs {
		changed(core, id);
	}
}

/// Makes the narrator when the deck has none (E.3).
pub fn ensure_narrator(core: &Core) {
	if record(core, NARRATOR).is_some() {
		return;
	}
	let narrator = json!({
		"id": NARRATOR, "name": "Narrator", "face": { "color": "#6b7280", "emoji": "✎" },
		"runtime": "claude", "model": "claude-haiku-5-5", "account": null,
		"brief": "Keep a progress story for every agent's task in this deck: read their events, write with progress.update, nothing else.",
		"created": now(), "permission": "auto", "role": { "narrates": "deck" },
	});
	if let Err(e) = write_record(core, &narrator) {
		eprintln!("zimmod: the narrator could not be made: {e}");
	}
}

/// Sends an agent a message from the core itself (a card's state changed, say). Nothing is said
/// when the agent is gone.
pub fn send(core: &Arc<Core>, agent: &str, message: &str, subject: Option<&str>, caller: &Caller) {
	if record(core, agent).is_some() {
		let _ = turns::send(
			core,
			agent,
			turns::Waiting { message: message.to_string(), subject: subject.map(str::to_string), caller: caller.clone(), ..turns::Waiting::default() },
		);
	}
}

// ---- the calls

pub fn bind(table: &mut Table) {
	table.now("agent.list", |core, _, _| Ok(Value::Array(all(core))));
	table.now("agent.create", create);
	table.waits("agent.update", |core, args, caller| async move { update(&core, &args, &caller).await });
	table.waits("agent.reset", reset);
	table.waits("agent.remove", remove);
	table.waits("agent.send", |core, args, caller| async move {
		let agent = existing(&core, text(&args, "agent"))?;
		let message = text(&args, "message").to_string();
		// one of ZimmoCanvas's own commands is answered here, without a turn (3.22)
		if let Some(answered) = abilities::own_command(&core, &agent, &message, &caller).await {
			return answered;
		}
		let waiting = turns::Waiting {
			message,
			subject: args.get("subject").and_then(Value::as_str).map(str::to_string),
			selection: args.get("selection").cloned().unwrap_or_else(|| json!([])),
			attachments: args.get("attachments").cloned().unwrap_or_else(|| json!([])),
			more: json!({}),
			caller: caller.clone(),
		};
		// The person steers a running turn. So do words typed in a card's or an app's composer, which
		// says `when: "now"` outright; whatever else a card, an app or an agent sends queues behind it.
		let typed = matches!(caller.kind, crate::api::Who::Card | crate::api::Who::App) && args["when"] == "now";
		if caller.kind == crate::api::Who::Person || typed {
			let (turn, steered) = turns::send_now(&core, &agent, waiting, args["when"] == "after").await?;
			return Ok(json!({ "turn": turn, "steered": steered }));
		}
		Ok(json!({ "turn": turns::send(&core, &agent, waiting)?, "steered": false }))
	});
	table.waits("agent.recall", |core, args, _| async move { turns::recall(&core, &existing(&core, text(&args, "agent"))?, text(&args, "steer")).await });
	table.waits("agent.stop", |core, args, caller| async move {
		turns::stop(&core, &existing(&core, text(&args, "agent"))?, &caller).await;
		Ok(Value::Null)
	});
	table.waits("agent.answer", |core, args, caller| async move {
		turns::answer(&core, &existing(&core, text(&args, "agent"))?, text(&args, "ask"), &args["value"], &caller).await?;
		Ok(Value::Null)
	});
	table.now("agent.events", |core, args, _| {
		let id = existing(core, text(args, "agent"))?;
		let range = args["range"].as_array().map(|r| (r.first().and_then(Value::as_u64).unwrap_or(1), r.get(1).and_then(Value::as_u64).unwrap_or(u64::MAX)));
		Ok(Value::Array(conversations::events(core, &id, range, args["brief"].as_bool().unwrap_or(false))))
	});
	runtimes::bind(table);
	abilities::bind(table);
	limits::bind(table);
	assistants::bind(table);
	accounts::bind(table);
	signin::bind(table);
	installs::bind(table);
	progress::bind(table);
	templates::bind(table);
	presence::bind(table);
}

/// The id of an agent that exists, from its id or URL.
pub(crate) fn existing(core: &Core, written: &str) -> ApiResult<String> {
	let id = id_of(written);
	record(core, &id).map(|_| id.clone()).ok_or_else(|| ApiError::not_found(format!("the agent {id}")))
}

/// What may be set on an agent, with what each must be.
fn check_fields(core: &Core, fields: &Value) -> ApiResult<()> {
	if let Some(name) = fields.get("name")
		&& name.as_str().is_none_or(|n| n.trim().is_empty() || n.len() > 60)
	{
		return Err(ApiError::bad_args("an agent's name is one to sixty letters"));
	}
	if let Some(face) = fields.get("face").filter(|face| !face.is_null()) {
		check_face(face)?;
	}
	if let Some(permission) = fields.get("permission")
		&& !matches!(permission.as_str(), Some("ask" | "edit" | "auto"))
	{
		return Err(ApiError::bad_args("permission is \"ask\", \"edit\" or \"auto\""));
	}
	if let Some(runtime) = fields.get("runtime").and_then(Value::as_str)
		&& !runtimes::known(core).iter().any(|known| known == runtime)
	{
		return Err(ApiError::bad_args(format!("{runtime} is not a runtime this core can run: runtime.list names them")));
	}
	if let Some(account) = fields.get("account").and_then(Value::as_str)
		&& accounts::find(core, account).is_none()
	{
		return Err(ApiError::not_found(format!("the account {account}")));
	}
	if let Some(effort) = fields.get("effort").filter(|e| !e.is_null())
		&& !matches!(effort.as_str(), Some("low" | "medium" | "high" | "xhigh" | "max"))
	{
		return Err(ApiError::bad_args("effort is low, medium, high, xhigh, max, or null for the model's own"));
	}
	if let Some(skills) = fields.get("skills").filter(|s| !s.is_null())
		&& !skills.as_array().is_some_and(|all| all.iter().all(|one| matches!(one.as_str(), Some("own" | "user"))))
	{
		return Err(ApiError::bad_args("skills is a list of \"own\" and \"user\""));
	}
	if let Some(assistant) = fields.get("assistant") {
		assistants::check_field(assistant)?;
	}
	if let Some(folders) = fields.get("folders") {
		crate::sandbox::check_agent_folders(folders)?;
	}
	if let Some(mcp) = fields.get("mcp").filter(|m| !m.is_null()) {
		let servers = mcp.as_object().ok_or_else(|| ApiError::bad_args("mcp is an object of servers by name"))?;
		if let Some((name, _)) = servers.iter().find(|(name, server)| name.as_str() == "zimmo" || !server.is_object()) {
			return Err(ApiError::bad_args(format!("the MCP server {name} is not one to add: each is an object, and zimmo is ZimmoCanvas's own")));
		}
	}
	Ok(())
}

/// A face is drawn in every page that shows its agent, and an agent may write its own, so it holds
/// only what a face is: a colour, and an emoji or a drawing.
pub(crate) fn check_face(face: &Value) -> ApiResult<()> {
	/// The longest drawing kept: a small photo inside an SVG fits well within it.
	const LARGEST_DRAWING: usize = 256 * 1024;
	let wrong = || {
		ApiError::bad_args(
			"a face is { color: \"#rrggbb\", emoji: one emoji, svg: a drawing that starts with <svg, up to 256 KB }, each left out or null when it has none",
		)
	};
	let fields = face.as_object().ok_or_else(wrong)?;
	for (key, value) in fields.iter().filter(|(_, value)| !value.is_null()) {
		let written = value.as_str().ok_or_else(wrong)?;
		let fits = match key.as_str() {
			"color" => written.strip_prefix('#').is_some_and(|hex| matches!(hex.len(), 3 | 6 | 8) && hex.bytes().all(|digit| digit.is_ascii_hexdigit())),
			// one emoji may be several signs joined
			"emoji" => written.chars().count() <= 12 && !written.chars().any(char::is_control),
			"svg" => written.trim_start().starts_with("<svg") && written.len() <= LARGEST_DRAWING,
			_ => false,
		};
		if !fits {
			return Err(wrong());
		}
	}
	Ok(())
}

/// A colour for a new agent's face, different for each as long as the list lasts.
fn next_color(core: &Core) -> &'static str {
	const COLORS: &[&str] = &["#2563eb", "#db2777", "#059669", "#d97706", "#7c3aed", "#0891b2", "#dc2626", "#4d7c0f"];
	COLORS[all(core).len().saturating_sub(1) % COLORS.len()]
}

fn create(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	check_fields(core, args)?;
	// an agent may not give another more freedom than the person gave it (A.3: agents do not change accounts)
	if caller.kind == crate::api::Who::Agent && args.get("account").is_some() {
		return Err(ApiError::refused("an agent does not choose which account pays: the person does"));
	}
	let mut id = crate::new_id(8);
	while folder(core, &id).exists() {
		id = crate::new_id(8);
	}
	let mut face = json!({ "color": next_color(core) });
	// none given leaves the colour: merging a null would take its place
	if let Some(given) = args.get("face").filter(|given| given.is_object()) {
		merge(&mut face, given);
	}
	// an agent may not give another more than ZimmoCanvas's own skills, or servers of the person's
	if caller.kind == crate::api::Who::Agent
		&& (args.get("skills").is_some_and(|s| s.as_array().is_some_and(|all| all.iter().any(|one| one != "own"))) || args.get("mcp").is_some())
	{
		return Err(ApiError::refused("an agent does not give another the person's own skills or MCP servers: the person does"));
	}
	if caller.kind == crate::api::Who::Agent && args.get("assistant").is_some_and(|a| !a.is_null()) {
		return Err(ApiError::refused("an agent does not make personal assistants: the person does"));
	}
	// an assistant only reads and routes (its tools are its own), so nothing it does needs asking
	let assistant = assistants::filled(args.get("assistant").unwrap_or(&Value::Null));
	let mut agent = json!({
		"id": id, "name": text(args, "name").trim(), "face": face,
		"runtime": args.get("runtime").and_then(Value::as_str).unwrap_or("claude"),
		"model": args.get("model").cloned().unwrap_or(Value::Null),
		"account": args.get("account").cloned().unwrap_or(Value::Null),
		"brief": args.get("brief").and_then(Value::as_str).unwrap_or_default(),
		"created": now(),
		"permission": if assistant.is_null() { args.get("permission").and_then(Value::as_str).unwrap_or("edit") } else { "auto" },
		"effort": args.get("effort").cloned().unwrap_or(Value::Null),
		"skills": args.get("skills").cloned().unwrap_or(Value::Null),
		"mcp": args.get("mcp").cloned().unwrap_or(Value::Null),
		"assistant": assistant,
		// with the sandbox on, the listed folders it may use; null for all of them (3.23)
		"folders": args.get("folders").cloned().unwrap_or(Value::Null),
		"role": null,
	});
	// one made with only a runtime chosen is called after it until it names itself, at its first start (3.10)
	if args["namesItself"] == true && agent["assistant"].is_null() {
		agent["namesItself"] = json!(true);
	}
	write_record(core, &agent)?;
	changed(core, &id);
	agent_json(core, &id).ok_or_else(|| ApiError::failed("the agent was not written"))
}

async fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let id = existing(core, text(args, "agent"))?;
	let set = &args["set"];
	if let Some(key) = set.as_object().and_then(|fields| {
		fields.keys().find(|key| {
			!matches!(key.as_str(), "name" | "face" | "model" | "account" | "brief" | "permission" | "effort" | "skills" | "mcp" | "assistant" | "folders")
		})
	}) {
		return Err(ApiError::bad_args(format!(
			"{key} is not something to set on an agent: name, face, model, account, brief, permission, effort, skills, mcp, assistant and folders are"
		)));
	}
	if caller.kind == crate::api::Who::Agent && ["account", "permission", "skills", "mcp", "assistant", "folders"].iter().any(|key| set.get(*key).is_some()) {
		return Err(ApiError::refused("an agent does not change accounts, permissions, skills, MCP servers, assistants or folders: the person does"));
	}
	if id == NARRATOR && set.get("assistant").is_some() {
		return Err(ApiError::refused("the narrator keeps progress stories and is not an assistant"));
	}
	check_fields(core, set)?;
	let mut agent = record(core, &id).ok_or_else(|| ApiError::not_found(format!("the agent {id}")))?;
	let before = agent.clone();
	// a face is replaced whole: a drawn one does not keep the emoji it had
	for (key, value) in set.as_object().into_iter().flatten() {
		agent[key] = if key == "assistant" { assistants::filled(value) } else { value.clone() };
	}
	// named or given a face, by itself or by the person: it is no longer asked to choose its own
	if (set.get("name").is_some() || set.get("face").is_some())
		&& let Some(fields) = agent.as_object_mut()
	{
		fields.remove("namesItself");
	}
	// an assistant needs nothing asked: its tools only read and route (3.21)
	if !agent["assistant"].is_null() {
		agent["permission"] = json!("auto");
	} else if !before["assistant"].is_null() && set.get("permission").is_none() {
		agent["permission"] = json!("edit");
	}
	write_record(core, &agent)?;
	// what its runtime can take at once is sent to it (E.8); the rest starts it anew at the next turn
	if abilities::apply(core, &id, &before, &agent).await {
		core.agents.runtimes.restart_when_idle(&id);
	}
	changed(core, &id);
	agent_json(core, &id).ok_or_else(|| ApiError::failed("the agent was not written"))
}

/// Forgets an agent's conversations and its runtime's session; the agent stays (E.1).
async fn reset(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let id = existing(&core, text(&args, "agent"))?;
	core.agents.runtimes.end(&core, &id).await;
	progress::leave(&core, &id);
	let conversations = folder(&core, &id).join("conversations");
	if conversations.exists() {
		core.deck.trash(&conversations)?;
	}
	fs::create_dir_all(&conversations)?;
	let _ = fs::remove_file(folder(&core, &id).join("runtime.json"));
	let _ = fs::remove_file(folder(&core, &id).join("progress.json"));
	core.db.forget_said(&id);
	core.agents.live.lock().remove(&id);
	changed(&core, &id);
	Ok(Value::Null)
}

/// Deletes an agent: its folder goes to the trash, and history keeps the name it had.
async fn remove(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let id = existing(&core, text(&args, "agent"))?;
	if id == NARRATOR {
		return Err(ApiError::refused("the narrator is part of the deck and is not deleted"));
	}
	let agent = agent_json(&core, &id).unwrap_or_else(|| json!({ "id": id }));
	core.agents.runtimes.end(&core, &id).await;
	progress::leave(&core, &id);
	core.deck.trash(&folder(&core, &id))?;
	core.db.forget_said(&id);
	core.agents.live.lock().remove(&id);
	core.emit("agent.changed", json!({ "agent": agent, "removed": true }), Some(&url(&id)));
	crate::canvas::links::target_gone(&core, &url(&id), agent["name"].as_str().unwrap_or(&id));
	Ok(Value::Null)
}

#[cfg(test)]
#[path = "agents_tests.rs"]
mod tests;
