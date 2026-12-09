//! Agents (spec 11, E.1): who they are, their conversations, and the calls that make, change,
//! message and stop them.
//!
//! An agent is a folder, `agents/<id>/`: `agent.json` is the record, `conversations/<c>.jsonl`
//! holds one event a line, `progress.json` is its story. Its runtime is a process of its own
//! (runtimes.rs) that the core feeds one turn at a time (turns.rs).

pub mod accounts;
pub mod conversations;
pub mod narrator;
pub mod presence;
pub mod progress;
pub mod runtimes;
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
}

#[derive(Default)]
pub struct Agents {
	pub(crate) live: Mutex<HashMap<String, Live>>,
	pub(crate) runtimes: runtimes::Runtimes,
	pub(crate) narrator: narrator::Narrator,
	/// The files agents' runtimes said they wrote, each with who, in which turn and when (B.5).
	pub(crate) wrote: Mutex<HashMap<String, (String, Option<String>, u64)>>,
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
	fs::write(folder.join("agent.json"), deck::pretty(record))?;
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
	let live = core.agents.live.lock();
	let (status, line) = live.get(id).map(|l| (l.status.as_str(), l.line.as_str())).unwrap_or(("idle", ""));
	agent["status"] = json!(if status.is_empty() { "idle" } else { status });
	agent["line"] = json!(line);
	Some(agent)
}

/// Every agent, oldest first; the narrator last.
pub fn all(core: &Core) -> Vec<Value> {
	let mut agents: Vec<Value> =
		fs::read_dir(core.deck.agents()).into_iter().flatten().flatten().filter_map(|entry| agent_json(core, entry.file_name().to_str()?)).collect();
	agents.sort_by_key(|agent| (agent["id"] == NARRATOR, agent["created"].as_u64().unwrap_or(0)));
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
		let before = (entry.status.clone(), entry.line.clone());
		change(entry);
		before != (entry.status.clone(), entry.line.clone())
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
	table.now("agent.update", update);
	table.waits("agent.reset", reset);
	table.waits("agent.remove", remove);
	table.now("agent.send", |core, args, caller| {
		let waiting = turns::Waiting {
			message: text(args, "message").to_string(),
			subject: args.get("subject").and_then(Value::as_str).map(str::to_string),
			selection: args.get("selection").cloned().unwrap_or_else(|| json!([])),
			attachments: args.get("attachments").cloned().unwrap_or_else(|| json!([])),
			more: json!({}),
			caller: caller.clone(),
		};
		Ok(json!({ "turn": turns::send(core, &existing(core, text(args, "agent"))?, waiting)? }))
	});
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
	accounts::bind(table);
	progress::bind(table);
	presence::bind(table);
}

/// The id of an agent that exists, from its id or URL.
pub(crate) fn existing(core: &Core, written: &str) -> ApiResult<String> {
	let id = id_of(written);
	record(core, &id).map(|_| id.clone()).ok_or_else(|| ApiError::not_found(format!("the agent {id}")))
}

/// What may be set on an agent, with what each must be.
fn check_fields(core: &Core, fields: &Value) -> ApiResult<()> {
	if let Some(name) = fields.get("name") {
		if name.as_str().is_none_or(|n| n.trim().is_empty() || n.len() > 60) {
			return Err(ApiError::bad_args("an agent's name is one to sixty letters"));
		}
	}
	if let Some(permission) = fields.get("permission") {
		if !matches!(permission.as_str(), Some("ask" | "edit" | "auto")) {
			return Err(ApiError::bad_args("permission is \"ask\", \"edit\" or \"auto\""));
		}
	}
	if let Some(runtime) = fields.get("runtime").and_then(Value::as_str) {
		if !runtimes::known(core).iter().any(|known| known == runtime) {
			return Err(ApiError::bad_args(format!("{runtime} is not a runtime this core can run: runtime.list names them")));
		}
	}
	if let Some(account) = fields.get("account").and_then(Value::as_str) {
		if accounts::find(core, account).is_none() {
			return Err(ApiError::not_found(format!("the account {account}")));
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
	merge(&mut face, &args["face"]);
	let agent = json!({
		"id": id, "name": text(args, "name").trim(), "face": face,
		"runtime": args.get("runtime").and_then(Value::as_str).unwrap_or("claude"),
		"model": args.get("model").cloned().unwrap_or(Value::Null),
		"account": args.get("account").cloned().unwrap_or(Value::Null),
		"brief": args.get("brief").and_then(Value::as_str).unwrap_or_default(),
		"created": now(),
		"permission": args.get("permission").and_then(Value::as_str).unwrap_or("edit"),
		"role": null,
	});
	write_record(core, &agent)?;
	changed(core, &id);
	agent_json(core, &id).ok_or_else(|| ApiError::failed("the agent was not written"))
}

fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let id = existing(core, text(args, "agent"))?;
	let set = &args["set"];
	if let Some(key) =
		set.as_object().and_then(|fields| fields.keys().find(|key| !matches!(key.as_str(), "name" | "face" | "model" | "account" | "brief" | "permission")))
	{
		return Err(ApiError::bad_args(format!("{key} is not something to set on an agent: name, face, model, account, brief and permission are")));
	}
	if caller.kind == crate::api::Who::Agent && (set.get("account").is_some() || set.get("permission").is_some()) {
		return Err(ApiError::refused("an agent does not change accounts or permissions: the person does"));
	}
	check_fields(core, set)?;
	let mut agent = record(core, &id).ok_or_else(|| ApiError::not_found(format!("the agent {id}")))?;
	let before = agent.clone();
	// a face is replaced whole: a drawn one does not keep the emoji it had
	for (key, value) in set.as_object().into_iter().flatten() {
		agent[key] = value.clone();
	}
	write_record(core, &agent)?;
	// its runtime was started with the old model, account and permission: the next turn starts it anew
	if ["model", "account", "permission", "brief"].iter().any(|key| before[*key] != agent[*key]) {
		core.agents.runtimes.restart_when_idle(&id);
	}
	changed(core, &id);
	agent_json(core, &id).ok_or_else(|| ApiError::failed("the agent was not written"))
}

/// Forgets an agent's conversations and its runtime's session; the agent stays (E.1).
async fn reset(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let id = existing(&core, text(&args, "agent"))?;
	core.agents.runtimes.end(&id).await;
	let conversations = folder(&core, &id).join("conversations");
	if conversations.exists() {
		core.deck.trash(&conversations)?;
	}
	fs::create_dir_all(&conversations)?;
	let _ = fs::remove_file(folder(&core, &id).join("runtime.json"));
	let _ = fs::remove_file(folder(&core, &id).join("progress.json"));
	core.agents.live.lock().remove(&id);
	changed(&core, &id);
	core.emit("progress.changed", json!({ "story": { "agent": url(&id), "task": "", "status": "done", "steps": [] } }), Some(&url(&id)));
	Ok(Value::Null)
}

/// Deletes an agent: its folder goes to the trash, and history keeps the name it had.
async fn remove(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let id = existing(&core, text(&args, "agent"))?;
	if id == NARRATOR {
		return Err(ApiError::refused("the narrator is part of the deck and is not deleted"));
	}
	let agent = agent_json(&core, &id).unwrap_or_else(|| json!({ "id": id }));
	core.agents.runtimes.end(&id).await;
	core.deck.trash(&folder(&core, &id))?;
	core.agents.live.lock().remove(&id);
	core.emit("agent.changed", json!({ "agent": agent, "removed": true }), Some(&url(&id)));
	crate::canvas::links::target_gone(&core, &url(&id), agent["name"].as_str().unwrap_or(&id));
	Ok(Value::Null)
}

#[cfg(test)]
#[path = "agents_tests.rs"]
mod tests;
