//! What agents can do beyond a turn (spec 3.22, E.8), for every runtime alike.
//!
//! A runtime says what it can do when it starts (`ready`, with `can`), and lists its commands, its
//! account's models and its usage as it goes. The core keeps what it says, answers the calls that
//! use it, and does for every runtime what needs no runtime's help: ZimmoCanvas's own commands,
//! usage by day, the switch at a plan limit, export, and undoing canvas changes with a rewind.
//!
//! ```text
//! rt   → { "type": "ready", "can": { "steer", "commands", "compact", "usage", "rewind", "fork", … } }
//! rt   → { "type": "commands", "commands": [{ "name", "about", "args", "from" }] }
//! rt   → { "type": "models", "models": [{ "id", "title", "about", "effort" }] }
//! rt   → { "type": "usage", "turn", "tokens", "cost", "context": { "used", "max" }, "limits": [..] }
//! rt   → { "type": "limit", "window", "resets" }          rt → { "type": "compacted", "before", "after" }
//! rt   → { "type": "mark", "turn", "message" }            rt → { "type": "forked", "agent", "session" }
//! rt   → { "type": "effort", "level", "model" }           the thinking level it runs at
//! core → { "type": "steer" | "set" | "rewind" | "fork", … }
//! ```

use crate::agents::{self, accounts, conversations, existing, record, runtimes, set_live, turns};
use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, count, maybe, number, text};
use crate::{Core, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs;
use std::sync::Arc;

/// What runtimes said of their accounts: the models each can use, and its plan limits.
#[derive(Default)]
pub struct AccountsSaid {
	/// By runtime and account ("claude|machine" for the server's login).
	models: Mutex<HashMap<String, Value>>,
	/// By account: the limits and when they were told.
	limits: Mutex<HashMap<String, (u64, Value)>>,
}

/// Where the thinking level a model runs at when none is asked for is kept, by runtime and model.
fn effort_key(runtime: &str, model: &str) -> String {
	format!("effort-default|{runtime}|{model}")
}

/// Thinking levels as runtimes name them, lowest first.
const EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];

/// Accounts by id; an agent with none set is paid for by the server's login.
fn account_key(account: Option<&str>) -> String {
	account.unwrap_or(accounts::MACHINE).to_string()
}

/// True when a runtime said its running turns take more words (E.8).
pub fn can_steer(can: &Value) -> bool {
	can["steer"] == "next-step"
}

fn can(core: &Core, agent: &str) -> Value {
	core.agents.live.lock().get(agent).map(|live| live.can.clone()).unwrap_or(Value::Null)
}

/// ZimmoCanvas's own commands, answered by the core without a turn (3.22).
const OWN_COMMANDS: &[(&str, &str, &str)] = &[
	("status", "What the agent is doing, its model, account and how full its conversation is", ""),
	("usage", "What the agent used today and its account's plan limits", ""),
	("model", "Show the agent's model, or change it", "<model>"),
	("rewind", "Go back to before the last turn; your words come back to send again", ""),
	("context", "What fills the agent's context window, part by part", ""),
	("help", "The commands this agent takes", ""),
];

/// How long a runtime has to say what fills its context window.
const CONTEXT_WITHIN: std::time::Duration = std::time::Duration::from_secs(30);

pub fn bind(table: &mut Table) {
	table.waits("agent.queue", |core, args, _| async move {
		let agent = existing(&core, text(&args, "agent"))?;
		let to = count(&args, "to");
		turns::change_queue(&core, &agent, maybe(&args, "action").unwrap_or("list"), maybe(&args, "turn"), maybe(&args, "message"), to).await
	});
	table.now("skill.read", |core, args, _| skill_read(core, maybe(args, "name")));
	table.waits("agent.wake", |core, args, _| async move { wake(&core, &existing(&core, text(&args, "agent"))?).await });
	table.now("agent.commands", |core, args, _| Ok(Value::Array(commands(core, &existing(core, text(args, "agent"))?))));
	table.waits("agent.rewind", |core, args, caller| async move { rewind(&core, &args, &caller).await });
	table.waits("agent.fork", |core, args, caller| async move { fork(&core, &args, &caller).await });
	table.now("agent.export", |core, args, _| export(core, &existing(core, text(args, "agent"))?));
	table.waits("agent.context", |core, args, _| async move { context(&core, &existing(&core, text(&args, "agent"))?).await });
	table.now("usage.read", usage_read);
	table.waits("models.list", |core, args, _| async move { Ok(models(&core, maybe(&args, "runtime").unwrap_or("claude"), maybe(&args, "account")).await) });
}

// ---- what runtimes say

/// One line a runtime said beyond its turn's events.
pub async fn heard(core: &Arc<Core>, agent: &str, kind: &str, turn: &str, said: &Value) {
	match kind {
		// something the core asked for could not be done (a rewind, a fork, a live setting): the conversation says so
		"failed" => {
			let of = match said["of"].as_str().unwrap_or_default() {
				"rewind" => "Going back",
				"fork" => "Making the second agent",
				"set" => "Changing the setting",
				_ => "What was asked",
			};
			conversations::append(
				core,
				agent,
				turn,
				"status",
				"agent",
				json!({ "turn": turn, "failed": format!("{of} did not work: {}", said["message"].as_str().unwrap_or("the runtime said no more")) }),
			);
		}
		// what fills its context window, for whoever asked (agent.context)
		"context" => {
			let waiting = said["ask"].as_str().and_then(|ask| core.agents.context_asks.lock().remove(ask));
			if let Some(waiting) = waiting {
				let _ = waiting.send(said.clone());
			}
		}
		"ready" => {
			let can = said.get("can").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
			set_live(core, agent, |live| live.can = can);
			agents::changed(core, agent);
		}
		"commands" => {
			let listed = said["commands"].as_array().cloned().unwrap_or_default();
			let commands: Vec<Value> = listed
				.into_iter()
				.filter_map(|one| {
					let name = one["name"].as_str()?.trim_start_matches('/').to_string();
					let from = one["from"].as_str().filter(|from| matches!(*from, "skill" | "user")).unwrap_or("runtime");
					(!name.is_empty() && !OWN_COMMANDS.iter().any(|(own, _, _)| *own == name)).then(
						|| json!({ "name": name, "about": one["about"].as_str().unwrap_or_default(), "args": one["args"].as_str().unwrap_or_default(), "from": from }),
					)
				})
				.collect();
			set_live(core, agent, |live| live.commands = Value::Array(commands));
		}
		"models" => {
			let runtime = record(core, agent).and_then(|r| r["runtime"].as_str().map(str::to_string)).unwrap_or_else(|| "claude".into());
			let account = record(core, agent).and_then(|r| r["account"].as_str().map(str::to_string));
			let models: Vec<Value> = said["models"].as_array().into_iter().flatten().filter(|one| one["id"].is_string()).cloned().collect();
			if !models.is_empty() {
				remember_models(core, &runtime, account.as_deref(), Value::Array(models));
			}
		}
		"usage" => usage_said(core, agent, said),
		"limit" => {
			let account = record(core, agent).and_then(|r| r["account"].as_str().map(str::to_string));
			let window = said["window"].as_str().unwrap_or("five_hour").to_string();
			let resets = said["resets"].as_u64();
			let limit = json!({ "window": window, "used": 1.0, "resets": resets, "status": "rejected" });
			merge_limits(core, account.as_deref(), &[limit]);
			crate::notifications::limit_reached(core, agent, &window, resets);
		}
		// the level the session runs at: an agent with none of its own takes it, so its level is never left unsaid (3.22)
		"effort" => {
			let Some(level) = said["level"].as_str().filter(|level| EFFORTS.contains(level)) else { return };
			let Some(found) = record(core, agent) else { return };
			if found["effort"].is_string() {
				return;
			}
			let runtime = found["runtime"].as_str().unwrap_or("claude");
			let model = said["model"].as_str().or(found["model"].as_str()).unwrap_or("default");
			core.db.keep(&effort_key(runtime, model), level);
			if let Err(e) = core.call("agent.update", json!({ "agent": agent, "set": { "effort": level } }), Caller::core()).await {
				eprintln!("zimmod: the thinking level {level} was not kept for {agent}: {e}");
			}
		}
		"compacted" => {
			conversations::append(
				core,
				agent,
				turn,
				"status",
				"agent",
				json!({ "turn": turn, "compacted": { "before": said["before"], "after": said["after"] } }),
			);
		}
		// where a turn's message is in the runtime's own conversation, so a rewind or fork can cut there after a restart
		"mark" => {
			if let (Some(at), Some(message)) = (said["turn"].as_str(), said["message"].as_str()) {
				conversations::set_runtime_state(core, agent, |state| {
					if !state["marks"].is_object() {
						state["marks"] = json!({});
					}
					state["marks"][at] = json!(message);
				});
			}
		}
		"forked" => {
			if let (Some(made), Some(session)) = (said["agent"].as_str(), said["session"].as_str())
				&& record(core, made).is_some()
			{
				let marks = conversations::runtime_state(core, agent)["marks"].clone();
				conversations::set_runtime_state(core, made, |state| {
					state["session"] = json!(session);
					state["marks"] = marks;
				});
			}
		}
		_ => {}
	}
}

/// What a runtime said of its usage: kept on the agent, its limits kept for the account, a warning
/// when one nears its end.
/// Where a model's context window is kept once a runtime has said it, by runtime and model.
fn window_key(runtime: &str, model: &str) -> String {
	format!("window|{runtime}|{model}")
}

/// The agent's runtime and model ("default" when it has none of its own), for what is kept by model.
fn runtime_and_model(core: &Core, agent: &str) -> (String, String) {
	let found = record(core, agent);
	let runtime = found.as_ref().and_then(|r| r["runtime"].as_str().map(str::to_string)).unwrap_or_else(|| "claude".into());
	let model = found.as_ref().and_then(|r| r["model"].as_str().map(str::to_string)).filter(|m| !m.is_empty()).unwrap_or_else(|| "default".into());
	(runtime, model)
}

fn usage_said(core: &Arc<Core>, agent: &str, said: &Value) {
	// a model's window, once said, is kept, so a new agent on it shows how full it is before its first turn
	if let Some(max) = said["context"]["max"].as_u64().filter(|max| *max > 0) {
		let (runtime, model) = runtime_and_model(core, agent);
		core.db.keep(&window_key(&runtime, &model), &max.to_string());
	}
	let account = record(core, agent).and_then(|r| r["account"].as_str().map(str::to_string));
	let mut usage = Map::new();
	for key in ["tokens", "cost", "context", "limits"] {
		if let Some(value) = said.get(key).filter(|v| !v.is_null()) {
			usage.insert(key.into(), value.clone());
		}
	}
	usage.insert("at".into(), json!(now()));
	let limits: Vec<Value> = said["limits"].as_array().cloned().unwrap_or_default();
	if !limits.is_empty() {
		merge_limits(core, account.as_deref(), &limits);
		for limit in &limits {
			if limit["status"] == "rejected" {
				crate::notifications::limit_reached(core, agent, limit["window"].as_str().unwrap_or("five_hour"), limit["resets"].as_u64());
			} else if limit["used"].as_f64().is_some_and(|used| used >= 0.9) {
				crate::notifications::limit_near(
					core,
					agent,
					limit["window"].as_str().unwrap_or("five_hour"),
					limit["used"].as_f64().unwrap_or(0.9),
					limit["resets"].as_u64(),
				);
			}
		}
	}
	let usage = Value::Object(usage);
	set_live(core, agent, |live| {
		let mut merged = if live.usage.is_object() { live.usage.clone() } else { json!({}) };
		crate::workspace::merge(&mut merged, &usage);
		live.usage = merged;
	});
	let shown = core.agents.live.lock().get(agent).map(|live| live.usage.clone()).unwrap_or(usage);
	core.emit("agent.usage", json!({ "agent": agent, "usage": shown }), Some(&agents::url(agent)));
	agents::changed(core, agent);
}

fn merge_limits(core: &Core, account: Option<&str>, limits: &[Value]) {
	let mut held = core.agents.accounts_said.limits.lock();
	let entry = held.entry(account_key(account)).or_insert((0, json!([])));
	let mut known: Vec<Value> = entry.1.as_array().cloned().unwrap_or_default();
	for limit in limits {
		known.retain(|had| had["window"] != limit["window"]);
		known.push(limit.clone());
	}
	*entry = (now(), Value::Array(known));
}

// ---- commands

/// The commands an agent takes: ZimmoCanvas's own first, then its runtime's.
fn commands(core: &Core, agent: &str) -> Vec<Value> {
	// /context only for a runtime that can say what fills its window
	let says_context = can(core, agent)["context"] == true;
	let mut all: Vec<Value> = OWN_COMMANDS
		.iter()
		.filter(|(name, _, _)| *name != "context" || says_context)
		.map(|(name, about, args)| json!({ "name": name, "about": about, "args": args, "from": "zimmo" }))
		.collect();
	if let Some(listed) = core.agents.live.lock().get(agent).and_then(|live| live.commands.as_array().cloned()) {
		all.extend(listed);
	}
	all
}

/// One of ZimmoCanvas's own commands, when the message is one; None lets it go to the agent.
pub async fn own_command(core: &Arc<Core>, agent: &str, message: &str, caller: &Caller) -> Option<ApiResult<Value>> {
	let line = message.trim();
	let (name, rest) = line.strip_prefix('/')?.split_once(char::is_whitespace).map_or((line.trim_start_matches('/'), ""), |(n, r)| (n, r.trim()));
	if !OWN_COMMANDS.iter().any(|(own, _, _)| *own == name) {
		return None;
	}
	Some(match name {
		"help" => Ok(
			json!({ "answer": commands(core, agent).iter().map(|c| format!("/{}{} {}", c["name"].as_str().unwrap_or_default(), c["args"].as_str().filter(|a| !a.is_empty()).map(|a| format!(" {a}")).unwrap_or_default(), c["about"].as_str().unwrap_or_default())).collect::<Vec<_>>().join("\n") }),
		),
		"status" => Ok(json!({ "answer": status_words(core, agent) })),
		"usage" => Ok(json!({ "answer": usage_words(core, agent) })),
		"context" => context(core, agent).await.map(|breakdown| json!({ "answer": context_words(&breakdown), "context": breakdown })),
		"model" if rest.is_empty() => Ok(
			json!({ "answer": format!("The model is {}.", record(core, agent).and_then(|r| r["model"].as_str().filter(|m| *m != "default").map(str::to_string)).unwrap_or_else(|| "Default".into())) }),
		),
		"model" => core
			.call("agent.update", json!({ "agent": agent, "set": { "model": rest } }), caller.clone())
			.await
			.map(|_| json!({ "answer": format!("The model is now {rest}.") })),
		"rewind" => match last_turn(core, agent) {
			Some(turn) => rewind(core, &json!({ "agent": agent, "turn": turn }), caller)
				.await
				.map(|done| json!({ "answer": "Back to before the last turn.", "message": done["message"] })),
			None => Err(ApiError::not_found("a turn to go back to: this conversation has none yet")),
		},
		_ => return None,
	})
}

/// What fills an agent's context window, part by part, as its runtime says it (3.22): asked of the
/// runtime, which is started for it when it is not running, and answered within half a minute.
pub async fn context(core: &Arc<Core>, agent: &str) -> Answer {
	if can(core, agent)["context"] != true {
		return Err(ApiError::new("not-built", "this agent's runtime does not say what fills its context window"));
	}
	let ask = format!("x{}", crate::new_id(8));
	let (tell, answer) = tokio::sync::oneshot::channel();
	core.agents.context_asks.lock().insert(ask.clone(), tell);
	if let Err(e) = core.agents.runtimes.tell(core, agent, &json!({ "type": "context", "ask": ask })).await {
		core.agents.context_asks.lock().remove(&ask);
		return Err(e);
	}
	let said = match tokio::time::timeout(CONTEXT_WITHIN, answer).await {
		Ok(Ok(said)) => said,
		_ => {
			core.agents.context_asks.lock().remove(&ask);
			return Err(ApiError::failed("the agent's runtime did not say what fills its context window in time"));
		}
	};
	if let Some(error) = said["error"].as_str() {
		return Err(ApiError::failed(error.to_string()));
	}
	let breakdown = said["breakdown"].clone();
	if !breakdown.is_object() {
		return Err(ApiError::failed("the agent's runtime answered with no breakdown"));
	}
	Ok(breakdown)
}

// ---- skills

/// A skill's text, as copied into the deck's .zc/skills; with no name, each skill's name and what it is
/// for, from its header. For an agent with no file tools of its own (the narrator, an assistant) this is
/// how it reads one; any agent may.
fn skill_read(core: &Core, name: Option<&str>) -> Answer {
	let folder = core.deck.own().join("skills");
	let Some(name) = name.map(str::trim).filter(|name| !name.is_empty()) else {
		let mut listed: Vec<Value> = fs::read_dir(&folder)
			.into_iter()
			.flatten()
			.flatten()
			.filter_map(|entry| {
				let name = entry.file_name().to_string_lossy().to_string();
				let text = fs::read_to_string(entry.path().join("SKILL.md")).ok()?;
				let about = text.lines().find_map(|line| line.strip_prefix("description:")).unwrap_or_default().trim().trim_matches('"').to_string();
				Some(json!({ "name": name, "about": about }))
			})
			.collect();
		listed.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
		return Ok(Value::Array(listed));
	};
	if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
		return Err(ApiError::bad_args("a skill is named in letters, digits and dashes: skill.read with no name lists them"));
	}
	fs::read_to_string(folder.join(name).join("SKILL.md"))
		.map(Value::String)
		.map_err(|_| ApiError::not_found(format!("the skill {name}: skill.read with no name lists them")))
}

/// How long a woken runtime has to say it is ready, and then its commands.
const WAKE_WITHIN: std::time::Duration = std::time::Duration::from_secs(20);

/// Starts an agent's runtime with no turn, as the person switches to it, so its own commands (/compact)
/// and how full its conversation is show before the first message: answers once the runtime is ready
/// and has listed its commands (or the time is up), having asked what fills its window when it can say
/// and nothing has said it yet.
async fn wake(core: &Arc<Core>, agent: &str) -> Answer {
	core.agents.runtimes.ensure(core, agent).await?;
	let deadline = tokio::time::Instant::now() + WAKE_WITHIN;
	let live = |pick: fn(&agents::Live) -> bool| core.agents.live.lock().get(agent).is_some_and(pick);
	while !live(|one| !one.can.is_null()) && tokio::time::Instant::now() < deadline {
		tokio::time::sleep(std::time::Duration::from_millis(100)).await;
	}
	// commands come a moment after ready, from the runtime's own session
	let listed_by = (tokio::time::Instant::now() + std::time::Duration::from_secs(5)).min(deadline);
	while !live(|one| one.commands.is_array()) && tokio::time::Instant::now() < listed_by {
		tokio::time::sleep(std::time::Duration::from_millis(100)).await;
	}
	let known = || core.agents.live.lock().get(agent).is_some_and(|one| one.usage["context"]["max"].is_u64());
	if !known()
		&& can(core, agent)["context"] == true
		&& let Ok(breakdown) = context(core, agent).await
		&& breakdown["max"].as_u64().is_some_and(|max| max > 0)
	{
		usage_said(core, agent, &json!({ "context": { "used": breakdown["used"], "max": breakdown["max"] } }));
	}
	// a runtime that says its window only during a turn (Codex): an agent that has had none starts empty, in
	// the window its model was last seen with
	if !known() && conversations::is_empty(core, agent) {
		let (runtime, model) = runtime_and_model(core, agent);
		if let Some(max) = core.db.kept(&window_key(&runtime, &model)).and_then(|kept| kept.parse::<u64>().ok()) {
			usage_said(core, agent, &json!({ "context": { "used": 0, "max": max } }));
		}
	}
	Ok(json!({ "running": core.agents.runtimes.is_running(agent).await }))
}

/// Tokens in a few letters: 840, 12k, 1.2M.
fn tokens_words(tokens: u64) -> String {
	match tokens {
		0..=999 => tokens.to_string(),
		1_000..=999_999 => format!("{}k", (tokens as f64 / 1000.0).round()),
		_ => format!("{:.1}M", tokens as f64 / 1_000_000.0),
	}
}

/// A breakdown in a few lines, for /context.
fn context_words(breakdown: &Value) -> String {
	let (used, max) = (breakdown["used"].as_u64().unwrap_or(0), breakdown["max"].as_u64().unwrap_or(0));
	let share = |tokens: u64| match tokens as f64 * 100.0 / max.max(1) as f64 {
		_ if max == 0 => String::new(),
		share if share > 0.0 && share < 1.0 => "<1%".to_string(),
		share => format!("{}%", share.round()),
	};
	let mut lines = vec![format!("{} of {} tokens ({})", tokens_words(used), tokens_words(max), share(used))];
	for part in breakdown["parts"].as_array().into_iter().flatten() {
		let tokens = part["tokens"].as_u64().unwrap_or(0);
		let said = if part["kind"] == "deferred" { "not in the window until used".to_string() } else { share(tokens) };
		lines.push(format!("{}: {} ({said})", part["name"].as_str().unwrap_or_default(), tokens_words(tokens)));
	}
	lines.join("\n")
}

fn status_words(core: &Core, agent: &str) -> String {
	let Some(found) = agents::agent_json(core, agent) else { return String::new() };
	let mut lines = vec![format!("{} is {}.", found["name"].as_str().unwrap_or(agent), found["status"].as_str().unwrap_or("idle"))];
	if let Some(line) = found["line"].as_str().filter(|l| !l.is_empty()) {
		lines.push(format!("Now: {line}"));
	}
	lines.push(format!("Model: {}.", found["model"].as_str().filter(|m| *m != "default").unwrap_or("Default")));
	if let Some(effort) = found["effort"].as_str() {
		lines.push(format!("Thinking: {effort}."));
	}
	let account = found["account"]
		.as_str()
		.and_then(|id| accounts::find(core, id))
		.and_then(|a| a["title"].as_str().map(str::to_string))
		.unwrap_or_else(|| "the server's Claude login".into());
	lines.push(format!("Account: {account}."));
	if let (Some(used), Some(max)) = (found["usage"]["context"]["used"].as_u64(), found["usage"]["context"]["max"].as_u64().filter(|m| *m > 0)) {
		lines.push(format!("Conversation: {}% full ({used} of {max} tokens).", used * 100 / max));
	}
	let queued = found["queue"].as_array().map(Vec::len).unwrap_or(0);
	if queued > 0 {
		lines.push(format!("{queued} message{} waiting{}.", if queued == 1 { "" } else { "s" }, if found["held"] == true { ", held" } else { "" }));
	}
	lines.join("\n")
}

fn usage_words(core: &Core, agent: &str) -> String {
	let today = turns_since(core, Some(agent), now().saturating_sub(24 * 3_600_000));
	let (count, tokens, cost) = today.iter().fold((0, 0u64, 0f64), |(n, t, c), (_, _, tokens, cost)| (n + 1, t + tokens, c + cost.unwrap_or(0.0)));
	let mut lines = vec![format!("Last 24 hours: {count} turns, {tokens} tokens, ${cost:.2}.")];
	let account = record(core, agent).and_then(|r| r["account"].as_str().map(str::to_string));
	if let Some((_, limits)) = core.agents.accounts_said.limits.lock().get(&account_key(account.as_deref())) {
		for limit in limits.as_array().into_iter().flatten() {
			let used = limit["used"].as_f64().map(|u| format!("{:.0}% used", u * 100.0)).unwrap_or_else(|| "use unknown".into());
			lines.push(format!("{}: {used}.", window_words(limit["window"].as_str().unwrap_or_default())));
		}
	}
	lines.join("\n")
}

/// A plan window in plain words.
pub fn window_words(window: &str) -> &'static str {
	match window {
		"five_hour" => "The five-hour limit",
		"seven_day" => "The weekly limit",
		"seven_day_opus" => "The weekly Opus limit",
		"seven_day_sonnet" => "The weekly Sonnet limit",
		"overage" | "seven_day_overage_included" => "Extra usage",
		_ => "A plan limit",
	}
}

// ---- rewind and fork

fn turn_number(turn: &str) -> Option<u64> {
	turn.strip_prefix('u')?.parse().ok()
}

fn last_turn(core: &Core, agent: &str) -> Option<String> {
	conversations::events(core, agent, None, false)
		.iter()
		.rev()
		.find(|e| e["kind"] == "message" && e["author"] == "person")
		.and_then(|e| e["turn"].as_str().map(str::to_string))
}

/// Takes an agent's conversation back to before one of its turns (3.22), and with `undo` takes
/// back what its turns changed from there on.
async fn rewind(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let agent = existing(core, text(args, "agent"))?;
	let turn = text(args, "turn").to_string();
	let from = turn_number(&turn).ok_or_else(|| ApiError::bad_args(format!("{turn} is not a turn: turns are u1, u2 and so on")))?;
	if can(core, &agent)["rewind"] != true {
		return Err(ApiError::refused("this agent's runtime cannot go back in its conversation; its turns' changes can still be undone in History"));
	}
	if core.agents.turn_of(&agent).is_some() {
		return Err(ApiError::new("conflict", "the agent is in a turn: stop it first, then go back"));
	}
	let events = conversations::events(core, &agent, None, false);
	let message = events
		.iter()
		.find(|e| e["turn"] == turn.as_str() && e["kind"] == "message" && e["author"] == "person")
		.and_then(|e| e["data"]["text"].as_str())
		.map(str::to_string);
	let Some(message) = message else { return Err(ApiError::not_found(format!("the turn {turn} in this conversation"))) };
	// undoing changes also puts back the files its own tools changed, when its runtime can (E.8 rewindFiles)
	let files = args["undo"] == true && can(core, &agent)["rewindFiles"] == true;
	core.agents.runtimes.tell(core, &agent, &json!({ "type": "rewind", "toTurn": turn, "marks": conversations::runtime_state(core, &agent)["marks"], "files": files })).await?;
	let mut undone = 0;
	if args["undo"] == true {
		let mut later: Vec<String> =
			events.iter().filter_map(|e| e["turn"].as_str()).filter(|t| turn_number(t).is_some_and(|n| n >= from)).map(str::to_string).collect();
		later.sort_by_key(|t| std::cmp::Reverse(turn_number(t)));
		later.dedup();
		for one in later {
			let done = core.call("turn.undo", json!({ "agent": agent, "turn": one }), caller.clone()).await?;
			if done["canvases"].as_array().is_some_and(|c| !c.is_empty()) || done["cards"].as_array().is_some_and(|c| !c.is_empty()) {
				undone += 1;
			}
		}
	}
	conversations::append(
		core,
		&agent,
		&turn,
		"status",
		if caller.kind == Who::Agent { "agent" } else { "person" },
		json!({ "rewound": turn, "undone": undone }),
	);
	Ok(json!({ "message": message, "undone": undone }))
}

/// Starts a second agent from one of an agent's turns: the same record, a copy of its conversation
/// up to that turn, and its runtime's conversation forked there.
async fn fork(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let agent = existing(core, text(args, "agent"))?;
	let turn = text(args, "turn").to_string();
	let upto = turn_number(&turn).ok_or_else(|| ApiError::bad_args(format!("{turn} is not a turn: turns are u1, u2 and so on")))?;
	let forks = can(core, &agent)["fork"].clone();
	if forks != true && forks != "latest" {
		return Err(ApiError::refused("this agent's runtime cannot start a second agent from its conversation"));
	}
	let source = record(core, &agent).ok_or_else(|| ApiError::not_found(format!("the agent {agent}")))?;
	let events = conversations::events(core, &agent, None, false);
	if !events.iter().any(|e| e["turn"] == turn.as_str()) {
		return Err(ApiError::not_found(format!("the turn {turn} in this conversation")));
	}
	// a runtime that copies its whole conversation forks from the newest message alone (E.8 fork "latest")
	if forks == "latest" {
		let newest = events.iter().filter(|e| e["kind"] == "message" && e["author"] == "person").filter_map(|e| e["turn"].as_str()).filter_map(turn_number).max();
		if newest != Some(upto) {
			return Err(ApiError::refused("this agent's runtime forks from its newest message only"));
		}
	}
	let name = maybe(args, "name").map(str::to_string).unwrap_or_else(|| format!("{} (fork)", source["name"].as_str().unwrap_or(&agent)));
	let mut fields = json!({ "name": name });
	for key in ["runtime", "model", "brief", "permission", "effort", "skills", "mcp"] {
		if !source[key].is_null() {
			fields[key] = source[key].clone();
		}
	}
	let made = core.call("agent.create", fields, caller.clone()).await?;
	let made_id = made["id"].as_str().unwrap_or_default().to_string();
	// the account is the person's to choose, so it is copied as the core, not as whoever asked
	if !source["account"].is_null() {
		core.call("agent.update", json!({ "agent": made_id, "set": { "account": source["account"] } }), Caller::core()).await?;
	}
	for event in events.iter().filter(|e| e["turn"].as_str().and_then(turn_number).is_some_and(|n| n <= upto)) {
		conversations::append(
			core,
			&made_id,
			event["turn"].as_str().unwrap_or_default(),
			event["kind"].as_str().unwrap_or("message"),
			event["author"].as_str().unwrap_or("agent"),
			event["data"].clone(),
		);
	}
	conversations::set_runtime_state(core, &made_id, |state| state["turns"] = json!(upto));
	let told = core.agents.runtimes.tell(core, &agent, &json!({ "type": "fork", "fromTurn": turn, "agent": made_id, "marks": conversations::runtime_state(core, &agent)["marks"] })).await;
	if let Err(e) = told {
		// the runtime could not fork it: the half-made agent goes again
		let _ = core.call("agent.remove", json!({ "agent": made_id }), Caller::core()).await;
		return Err(e);
	}
	agents::agent_json(core, &made_id).ok_or_else(|| ApiError::failed("the fork was not written"))
}

// ---- export

/// An agent's conversation as Markdown: who said what, the tools it used, its questions and answers.
fn export(core: &Core, agent: &str) -> Answer {
	let found = record(core, agent).ok_or_else(|| ApiError::not_found(format!("the agent {agent}")))?;
	let name = found["name"].as_str().unwrap_or(agent);
	let mut out = vec![format!("# A conversation with {name}\n")];
	for event in conversations::events(core, agent, Some((1, u64::MAX)), false) {
		let data = &event["data"];
		match event["kind"].as_str().unwrap_or_default() {
			"message" if event["author"] == "person" => {
				out.push(format!("**You{}:** {}\n", if data["steered"] == true { " (during the turn)" } else { "" }, data["text"].as_str().unwrap_or_default()))
			}
			"message" => out.push(format!("**{name}:** {}\n", data["text"].as_str().unwrap_or_default())),
			"tool.call" => out.push(format!("- {}", data["title"].as_str().or(data["name"].as_str()).unwrap_or("A tool"))),
			"ask" => out.push(format!("\n> {name} asked: {}", data["question"].as_str().unwrap_or_default())),
			"answer" => out.push(format!("> You answered: {}\n", data["value"].as_str().map(str::to_string).unwrap_or_else(|| data["value"].to_string()))),
			_ => {}
		}
	}
	let file = format!("{}.md", name.chars().map(|c| if c.is_alphanumeric() { c } else { '-' }).collect::<String>().trim_matches('-').to_lowercase());
	Ok(json!({ "name": file, "markdown": out.join("\n") }))
}

// ---- usage

/// Every turn's usage since a time: (time, agent, tokens, what the turn cost), from every conversation kept.
fn turns_since(core: &Core, only: Option<&str>, since: u64) -> Vec<(u64, String, u64, Option<f64>)> {
	let mut found = vec![];
	for agent in agents::all(core) {
		let Some(id) = agent["id"].as_str() else { continue };
		if only.is_some_and(|only| only != id) {
			continue;
		}
		let folder = agents::folder(core, id).join("conversations");
		for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
			let Ok(whole) = fs::read_to_string(entry.path()) else { continue };
			// a runtime tells its session's running cost (E.8): a turn cost what it added, and a
			// smaller figure than the last means a new session, which started from nothing
			let mut before: Option<f64> = None;
			for line in whole.lines().filter(|line| line.contains("\"kind\":\"usage\"")) {
				let Ok(event) = serde_json::from_str::<Value>(line) else { continue };
				let usage = &event["data"]["usage"];
				let running = usage["cost"].as_f64();
				let cost = running.map(|now| match before {
					Some(was) if now >= was => now - was,
					_ => now,
				});
				if running.is_some() {
					before = running;
				}
				let time = event["time"].as_u64().unwrap_or(0);
				if time >= since {
					found.push((time, id.to_string(), usage["tokens"].as_u64().unwrap_or(0), cost));
				}
			}
		}
	}
	found
}

/// Turns, tokens and cost, summed.
type Totals = (u64, u64, Option<f64>);

fn usage_read(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let only = maybe(args, "agent").map(agents::id_of);
	let days = count(args, "days").unwrap_or(30).clamp(1, 366) as u64;
	// days are the page's own: it says how far its time zone is from UTC, as getTimezoneOffset does
	let offset = number(args, "offset").unwrap_or(0.0) as i64 * 60_000;
	let local = |time: u64| (time as i64 - offset).max(0) as u64;
	let since = now().saturating_sub(days * 86_400_000);
	let mut buckets: HashMap<(u64, String), Totals> = HashMap::new();
	for (time, agent, tokens, cost) in turns_since(core, only.as_deref(), since) {
		let entry = buckets.entry((local(time) / 86_400_000, agent)).or_insert((0, 0, None));
		entry.0 += 1;
		entry.1 += tokens;
		if let Some(cost) = cost {
			entry.2 = Some(entry.2.unwrap_or(0.0) + cost);
		}
	}
	let mut rows: Vec<((u64, String), Totals)> = buckets.into_iter().collect();
	rows.sort_by(|a, b| b.0.0.cmp(&a.0.0).then(a.0.1.cmp(&b.0.1)));
	let days: Vec<Value> = rows
		.into_iter()
		.map(|((day, agent), (turns, tokens, cost))| json!({ "day": day_name(day), "agent": agent, "turns": turns, "tokens": tokens, "cost": cost }))
		.collect();
	let accounts: Vec<Value> =
		core.agents.accounts_said.limits.lock().iter().map(|(account, (at, limits))| json!({ "account": account, "limits": limits, "at": at })).collect();
	Ok(json!({ "days": days, "accounts": accounts }))
}

/// A day counted from 1970-01-01 as YYYY-MM-DD (the civil calendar, proleptic Gregorian).
fn day_name(day: u64) -> String {
	let z = day as i64 + 719_468;
	let era = z.div_euclid(146_097);
	let doe = z - era * 146_097;
	let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
	let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
	let mp = (5 * doy + 2) / 153;
	let d = doy - (153 * mp + 2) / 5 + 1;
	let m = if mp < 10 { mp + 3 } else { mp - 9 };
	let y = yoe + era * 400 + i64::from(m <= 2);
	format!("{y:04}-{m:02}-{d:02}")
}

// ---- models

/// Where an account's models are kept between starts, by runtime and account.
fn models_key(runtime: &str, account: Option<&str>) -> String {
	format!("models|{runtime}|{}", account_key(account))
}

/// Keeps the models an account can use, as its runtime said them, for this run and the next.
fn remember_models(core: &Core, runtime: &str, account: Option<&str>, models: Value) {
	core.db.keep(&models_key(runtime, account), &models.to_string());
	core.agents.accounts_said.models.lock().insert(format!("{runtime}|{}", account_key(account)), models);
}

/// How long the runtime has to list an account's models when asked (`main.ts models <runtime>`).
const MODELS_WITHIN: std::time::Duration = std::time::Duration::from_secs(30);

/// Asks the runtime itself which models the account can use, with no turn and no cost: the sidecar's
/// `models <runtime>`, run with the account's variables as its agents are. Nothing when it cannot say.
async fn ask_models(core: &Arc<Core>, runtime: &str, account: Option<&str>) -> Option<Value> {
	let command = runtimes::sidecar(core);
	let asked = tokio::process::Command::new(&command[0])
		.args(&command[1..])
		.arg("models")
		.arg(runtime)
		.current_dir(&core.deck.root)
		.envs(accounts::env(core, account))
		.stdin(std::process::Stdio::null())
		.stderr(std::process::Stdio::null())
		.kill_on_drop(true)
		.output();
	let output = tokio::time::timeout(MODELS_WITHIN, asked).await.ok()?.ok()?;
	let said: Value = String::from_utf8_lossy(&output.stdout).lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()).find(|line| line["type"] == "models")?;
	let models: Vec<Value> = said["models"].as_array()?.iter().filter(|one| one["id"].is_string()).cloned().collect();
	(!models.is_empty()).then(|| Value::Array(models))
}

/// The models an account can use: as its runtime last listed them (kept across starts), else asked of
/// the runtime now, else the runtime's own list.
async fn models(core: &Arc<Core>, runtime: &str, account: Option<&str>) -> Value {
	let mut listed = core.agents.accounts_said.models.lock().get(&format!("{runtime}|{}", account_key(account))).cloned();
	if listed.is_none()
		&& let Some(kept) = core.db.kept(&models_key(runtime, account)).and_then(|text| serde_json::from_str::<Value>(&text).ok())
	{
		core.agents.accounts_said.models.lock().insert(format!("{runtime}|{}", account_key(account)), kept.clone());
		listed = Some(kept);
	}
	if listed.is_none()
		&& let Some(asked) = ask_models(core, runtime, account).await
	{
		remember_models(core, runtime, account, asked.clone());
		listed = Some(asked);
	}
	let mut listed = match listed {
		Some(listed) => listed,
		None => {
			let all = runtimes::list(core).await;
			all.as_array().into_iter().flatten().find(|one| one["runtime"] == runtime).map(|one| one["models"].clone()).unwrap_or_else(|| json!([]))
		}
	};
	// the level each model ran at when none was asked for, once a session has said it
	for model in listed.as_array_mut().into_iter().flatten() {
		if let Some(level) = model["id"].as_str().and_then(|id| core.db.kept(&effort_key(runtime, id))) {
			model["effortDefault"] = json!(level);
		}
	}
	listed
}

// ---- settings applied live

/// After an agent's record changed: what its runtime can apply at once is sent to it; the rest
/// waits for its next start. Answers whether a restart is still needed.
pub async fn apply(core: &Arc<Core>, agent: &str, before: &Value, after: &Value) -> bool {
	let live_keys: Vec<String> = can(core, agent)["live"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
	let changed: Vec<&str> = ["model", "effort", "permission", "account", "brief", "skills", "mcp", "assistant", "name", "folders"]
		.into_iter()
		.filter(|key| before[*key] != after[*key])
		.collect();
	if changed.is_empty() {
		return false;
	}
	let running = core.agents.runtimes.is_running(agent).await;
	let all_live = changed.iter().all(|key| live_keys.iter().any(|live| live == key));
	if running && all_live {
		let mut set = json!({ "type": "set" });
		for key in &changed {
			set[*key] = after[*key].clone();
		}
		if core.agents.runtimes.tell(core, agent, &set).await.is_ok() {
			return false;
		}
	}
	true
}

#[cfg(test)]
mod tests {
	use super::day_name;

	#[test]
	fn days_are_named_in_the_civil_calendar() {
		assert_eq!(day_name(0), "1970-01-01");
		assert_eq!(day_name(20_800), "2026-12-13");
		assert_eq!(day_name(11_016), "2000-02-29");
	}
}
