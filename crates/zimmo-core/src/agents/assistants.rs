//! Personal assistants (spec 3.21, E.7): agents of the person's own that hand their work to the
//! other agents. An assistant asks before it guesses, routes each separate task whole to one
//! agent, starting, steering or queueing it, answers workers' questions it can, and reports back.
//! It never orchestrates: no task is split into parts, no agent waits on another, nothing is
//! handed between them.
//!
//! An assistant is an agent whose record has `assistant: { send, answers }`. Its plans are kept in
//! `agents/<id>/plans.json`, so what it sent is still followed after a restart. The core checks
//! the rules (who may be sent to, when the person must say yes); the choosing is the assistant's.

use crate::agents::{self, NARRATOR, abilities, conversations, progress, record, turns};
use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, maybe, text};
use crate::{Core, deck, new_id, notifications, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

/// How an assistant sends work: only after the person's yes, by itself when it is sure of every
/// task, or always by itself. A new agent always waits for the person.
pub const SENDS: [&str; 3] = ["ask", "sure", "always"];

/// The most separate tasks one plan holds.
const TASKS_MOST: usize = 8;

/// The most questions an assistant may have out to workers at once.
const ASKS_MOST: usize = 3;

/// The most plans kept per assistant; older ones that are over are forgotten.
const PLANS_KEPT: usize = 50;

/// How much of a worker's closing message the assistant is told.
const SAID_MOST: usize = 2000;

/// What the core follows of a worker's turn on an assistant's behalf.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Followed {
	/// A question the assistant asked: the turn's closing message is the answer.
	Ask { assistant: String, asked: String, question: String },
	/// A task the assistant sent: the turn's closing message is its report.
	Task { assistant: String, plan: String, row: usize },
}

/// Worker turns followed for assistants, by worker and turn.
#[derive(Default)]
pub struct Following {
	turns: Mutex<HashMap<(String, String), Vec<Followed>>>,
	/// Serialises changes to plans files, which several turns may end into at once.
	plans: Mutex<()>,
}

impl Following {
	fn add(&self, worker: &str, turn: &str, followed: Followed) {
		self.turns.lock().entry((worker.to_string(), turn.to_string())).or_default().push(followed);
	}

	fn take(&self, worker: &str, turn: &str) -> Vec<Followed> {
		self.turns.lock().remove(&(worker.to_string(), turn.to_string())).unwrap_or_default()
	}

	fn of(&self, worker: &str, turn: &str) -> Vec<Followed> {
		self.turns.lock().get(&(worker.to_string(), turn.to_string())).cloned().unwrap_or_default()
	}

	fn asks_out(&self, assistant: &str) -> usize {
		self.turns.lock().values().flatten().filter(|followed| matches!(followed, Followed::Ask { assistant: who, .. } if who == assistant)).count()
	}
}

// ---- who is an assistant

/// An assistant's settings, when the agent is one.
pub fn settings(agent: &Value) -> Option<&Value> {
	agent.get("assistant").filter(|assistant| assistant.is_object())
}

pub fn is_assistant(core: &Core, id: &str) -> bool {
	record(core, id).is_some_and(|agent| settings(&agent).is_some())
}

/// What `assistant` may be on an agent: null, or `{ send, answers }`.
pub(crate) fn check_field(value: &Value) -> ApiResult<()> {
	if value.is_null() {
		return Ok(());
	}
	let fields = value.as_object().ok_or_else(|| ApiError::bad_args("assistant is { send, answers }, or null for an agent that is not one"))?;
	if let Some(key) = fields.keys().find(|key| !matches!(key.as_str(), "send" | "answers")) {
		return Err(ApiError::bad_args(format!("{key} is not an assistant setting: send and answers are")));
	}
	if let Some(send) = fields.get("send")
		&& !send.as_str().is_some_and(|send| SENDS.contains(&send))
	{
		return Err(ApiError::bad_args("send is \"ask\" (ask me first), \"sure\" (send when sure) or \"always\""));
	}
	if fields.get("answers").is_some_and(|answers| !answers.is_boolean()) {
		return Err(ApiError::bad_args("answers is true or false"));
	}
	Ok(())
}

/// An assistant's settings with every one filled: sending when sure and answering, unless set.
pub(crate) fn filled(value: &Value) -> Value {
	if value.is_null() {
		return Value::Null;
	}
	json!({ "send": value["send"].as_str().unwrap_or("sure"), "answers": value["answers"].as_bool().unwrap_or(true) })
}

/// The assistant making a call, or why it may not.
fn calling_assistant(core: &Core, caller: &Caller) -> ApiResult<(String, Value)> {
	let id = caller.id.as_deref().filter(|_| caller.kind == Who::Agent).ok_or_else(|| ApiError::refused("only an assistant makes this call"))?;
	let agent = record(core, id).ok_or_else(|| ApiError::not_found(format!("the agent {id}")))?;
	let found = settings(&agent).cloned().ok_or_else(|| ApiError::refused("only an assistant makes this call: this agent is not one"))?;
	Ok((id.to_string(), filled(&found)))
}

/// A worker an assistant may send to: it exists, and is neither the narrator nor an assistant.
fn worker(core: &Core, written: &str) -> ApiResult<String> {
	let id = agents::existing(core, written)?;
	if id == NARRATOR {
		return Err(ApiError::refused("the narrator keeps progress stories and takes no work"));
	}
	if is_assistant(core, &id) {
		return Err(ApiError::refused("an assistant never sends work to another assistant"));
	}
	Ok(id)
}

// ---- the roster

/// How costly a model is to run, from its name, for weighing a task's size against it.
fn cost_of(model: &Value) -> Value {
	let name = model.as_str().unwrap_or_default().to_lowercase();
	if name.contains("haiku") {
		json!("low")
	} else if name.contains("sonnet") {
		json!("medium")
	} else if name.contains("opus") || name.contains("fable") {
		json!("high")
	} else {
		Value::Null
	}
}

/// Every agent an assistant may send work to, with what it is for, what it is doing now, how
/// much waits for it and what it did lately.
fn roster(core: &Arc<Core>, _: &Value, _: &Caller) -> Answer {
	let tasks = progress::all_tasks(core);
	let workers: Vec<Value> = agents::all(core)
		.into_iter()
		.filter(|agent| agent["id"] != NARRATOR && settings(agent).is_none())
		.map(|agent| {
			let id = agent["id"].as_str().unwrap_or_default().to_string();
			let me = agents::url(&id);
			let (turn, queue, steer) = {
				let live = core.agents.live.lock();
				let entry = live.get(&id);
				(
					entry.and_then(|live| live.turn.clone()),
					entry.map(|live| live.queue.iter().map(|(turn, waiting)| json!({ "turn": turn, "from": waiting.caller.to_json() })).collect::<Vec<_>>()).unwrap_or_default(),
					abilities::can_steer(&agent["can"]),
				)
			};
			let current = progress::at_hand(core, &id);
			let told = progress::current_task(core, &id);
			let recent: Vec<Value> = tasks
				.iter()
				.filter(|task| task["agents"].as_array().is_some_and(|all| all.iter().any(|one| one == me.as_str())))
				.take(5)
				.map(|task| json!({ "task": task["id"], "title": task["title"].as_str().or(task["task"].as_str()), "status": task["status"], "finding": task["finding"] }))
				.collect();
			json!({
				"agent": id, "name": agent["name"], "brief": agent["brief"], "runtime": agent["runtime"],
				"model": agent["model"], "effort": agent["effort"], "status": agent["status"], "line": agent["line"],
				"working": turn.map(|turn| json!({ "turn": turn, "task": told, "title": current.as_ref().and_then(|task| task["title"].as_str().or(task["task"].as_str())) })),
				"waiting": queue.len(), "queue": queue, "steer": steer, "recent": recent, "cost": cost_of(&agent["model"]),
			})
		})
		.collect();
	Ok(Value::Array(workers))
}

// ---- plans

fn plans_file(core: &Core, assistant: &str) -> PathBuf {
	agents::folder(core, assistant).join("plans.json")
}

fn read_plans(core: &Core, assistant: &str) -> Map<String, Value> {
	fs::read(plans_file(core, assistant))
		.ok()
		.and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
		.and_then(|plans| plans.as_object().cloned())
		.unwrap_or_default()
}

fn write_plans(core: &Core, assistant: &str, plans: &Map<String, Value>) {
	// the newest kept, and every plan that still has work out
	let mut all: Vec<(&String, &Value)> = plans.iter().collect();
	all.sort_by_key(|(_, plan)| std::cmp::Reverse(plan["at"].as_u64().unwrap_or(0)));
	let kept: Map<String, Value> =
		all.into_iter().enumerate().filter(|(at, (_, plan))| *at < PLANS_KEPT || !over(plan)).map(|(_, (id, plan))| (id.clone(), plan.clone())).collect();
	if let Err(e) = fs::write(plans_file(core, assistant), deck::pretty(&Value::Object(kept))) {
		eprintln!("zimmod: an assistant's plans were not kept: {e}");
	}
}

/// A plan, read.
fn plan_of(core: &Core, assistant: &str, plan: &str) -> ApiResult<Value> {
	read_plans(core, assistant).get(plan).cloned().ok_or_else(|| ApiError::not_found(format!("the plan {plan}")))
}

/// Changes one plan under the lock, writes it, and answers it as it now is.
fn change_plan(core: &Core, assistant: &str, plan: &str, change: impl FnOnce(&mut Value) -> ApiResult<()>) -> ApiResult<Value> {
	let _held = core.agents.following.plans.lock();
	let mut plans = read_plans(core, assistant);
	let found = plans.get_mut(plan).ok_or_else(|| ApiError::not_found(format!("the plan {plan}")))?;
	change(found)?;
	let changed = found.clone();
	write_plans(core, assistant, &plans);
	Ok(changed)
}

/// Every task of a plan is over: done, failed, stopped or dropped.
fn over(plan: &Value) -> bool {
	plan["state"] == "dropped"
		|| (plan["state"] == "sent"
			&& plan["tasks"]
				.as_array()
				.is_some_and(|tasks| tasks.iter().all(|task| matches!(task["state"].as_str(), Some("done" | "failed" | "stopped" | "dropped")))))
}

/// Whether a plan may go without the person: never with a new agent in it; with "always"; with
/// "sure" when the assistant is sure of every task.
fn sends_alone(send: &str, plan: &Value) -> bool {
	let tasks = plan["tasks"].as_array().cloned().unwrap_or_default();
	if tasks.iter().any(|task| task["new"].is_object()) {
		return false;
	}
	match send {
		"always" => true,
		"sure" => tasks.iter().all(|task| task["sure"] == true),
		_ => false,
	}
}

/// Shows the plan in the assistant's conversation, as it now is, and tells whoever watches.
fn show(core: &Core, assistant: &str, plan: &Value) {
	let turn = core.agents.turn_of(assistant).or_else(|| plan["turn"].as_str().map(str::to_string)).unwrap_or_default();
	conversations::append(core, assistant, &turn, "plan", "agent", plan.clone());
	core.emit("assistant.planned", json!({ "agent": assistant, "plan": plan }), Some(&agents::url(assistant)));
}

/// How a task goes to a worker as it is now: a free one starts at once; a busy one has it added
/// to its running turn when asked and its runtime can be steered, else it waits in its queue.
fn how_for(core: &Core, worker: &str, asked: &str) -> (&'static str, usize) {
	let live = core.agents.live.lock();
	let Some(entry) = live.get(worker) else { return ("start", 0) };
	let ahead = entry.queue.len();
	match &entry.turn {
		None if ahead == 0 && !entry.held => ("start", 0),
		Some(_) if asked == "steer" && abilities::can_steer(&entry.can) => ("steer", 0),
		_ => ("queue", ahead + usize::from(entry.turn.is_some())),
	}
}

/// One task of a plan, checked: a title and a brief, and a worker, or a new agent proposed.
fn checked_task(core: &Core, task: &Value, at: usize) -> ApiResult<Value> {
	let title = task["title"]
		.as_str()
		.map(str::trim)
		.filter(|title| !title.is_empty())
		.ok_or_else(|| ApiError::bad_args(format!("task {at} needs a title: the task in a few plain words")))?;
	let brief = task["brief"]
		.as_str()
		.map(str::trim)
		.filter(|brief| !brief.is_empty())
		.ok_or_else(|| ApiError::bad_args(format!("task {at} needs a brief: what the agent is to do, whole")))?;
	let mut out = json!({
		"title": title, "brief": brief, "why": task["why"].as_str().unwrap_or_default(), "sure": task["sure"] == true,
		"state": "planned", "agent": null, "turn": null, "said": null,
	});
	match &task["to"] {
		Value::String(to) => {
			let id = worker(core, to)?;
			let (how, ahead) = how_for(core, &id, task["how"].as_str().unwrap_or("start"));
			out["agent"] = json!(id);
			out["how"] = json!(how);
			out["ahead"] = json!(ahead);
		}
		Value::Object(to) if to.get("new").is_some_and(Value::is_object) => {
			out["new"] = checked_new(&to["new"], at)?;
			out["how"] = json!("start");
		}
		_ => return Err(ApiError::bad_args(format!("task {at} needs to: an agent's id, or {{ new: {{ name, brief, model, effort }} }} for one to propose"))),
	}
	Ok(out)
}

/// A new agent proposed for a task: a name, and what else is given.
fn checked_new(new: &Value, at: usize) -> ApiResult<Value> {
	let name = new["name"]
		.as_str()
		.map(str::trim)
		.filter(|name| !name.is_empty() && name.len() <= 60)
		.ok_or_else(|| ApiError::bad_args(format!("task {at}: a new agent needs a name of one to sixty letters")))?;
	let mut out = json!({ "name": name, "brief": new["brief"].as_str().unwrap_or_default() });
	for key in ["face", "model", "effort", "account", "runtime"] {
		if let Some(value) = new.get(key).filter(|value| !value.is_null()) {
			out[key] = value.clone();
		}
	}
	// said now, to the assistant that can mend it, and not when the person sends the plan
	if let Some(face) = out.get("face") {
		super::check_face(face).map_err(|wrong| ApiError::bad_args(format!("task {at}: {}", wrong.message)))?;
	}
	Ok(out)
}

/// assistant.plan: shows the routing card, and sends at once when the assistant's rule allows.
async fn plan(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let (assistant, settings) = calling_assistant(&core, &caller)?;
	let asked = args["tasks"]
		.as_array()
		.filter(|tasks| !tasks.is_empty())
		.ok_or_else(|| ApiError::bad_args("a plan has tasks: one for each separate task the person asked for"))?;
	if asked.len() > TASKS_MOST {
		return Err(ApiError::bad_args(format!("a plan holds at most {TASKS_MOST} tasks")));
	}
	let tasks = asked.iter().enumerate().map(|(at, task)| checked_task(&core, task, at)).collect::<ApiResult<Vec<Value>>>()?;
	let learned: Vec<Value> = args["learned"]
		.as_array()
		.into_iter()
		.flatten()
		.filter_map(|one| Some(json!({ "from": agents::existing(&core, one["from"].as_str()?).ok()?, "said": one["said"].as_str()? })))
		.collect();
	let id = format!("p_{}", new_id(8));
	let mut made = json!({
		"id": id, "agent": assistant, "at": now(), "turn": caller.turn, "state": "waiting",
		"learned": learned, "tasks": tasks, "send": settings["send"],
	});
	made["alone"] = json!(sends_alone(settings["send"].as_str().unwrap_or("ask"), &made));
	{
		let _held = core.agents.following.plans.lock();
		let mut plans = read_plans(&core, &assistant);
		plans.insert(id.clone(), made.clone());
		write_plans(&core, &assistant, &plans);
	}
	if made["alone"] == true {
		return dispatch(&core, &assistant, &id, &json!([]), &caller).await;
	}
	show(&core, &assistant, &made);
	Ok(json!({ "plan": made, "sent": false, "says": "The plan waits for the person: they send it, change it, or tell you in words." }))
}

/// assistant.send: the person sends a plan, with their changes; the assistant itself may only
/// when its rule lets the plan go without the person.
async fn send(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let id = text(&args, "plan").to_string();
	let assistant = owner_of(&core, &id, &caller)?;
	if caller.kind == Who::Agent {
		let plan = plan_of(&core, &assistant, &id)?;
		let send = filled(&record(&core, &assistant).map(|agent| agent["assistant"].clone()).unwrap_or_default())["send"].as_str().unwrap_or("ask").to_string();
		if !sends_alone(&send, &plan) {
			return Err(ApiError::refused("this plan waits for the person's yes: they send it from the card"));
		}
	}
	dispatch(&core, &assistant, &id, args.get("changes").unwrap_or(&Value::Null), &caller).await
}

/// The assistant a plan belongs to: the calling assistant's own, or any for the person, who
/// presses the card in the page or in an app that shows it.
fn owner_of(core: &Core, plan: &str, caller: &Caller) -> ApiResult<String> {
	match caller.kind {
		Who::Agent => {
			let (assistant, _) = calling_assistant(core, caller)?;
			plan_of(core, &assistant, plan)?;
			Ok(assistant)
		}
		Who::Person | Who::App => agents::all(core)
			.into_iter()
			.filter(|agent| settings(agent).is_some())
			.filter_map(|agent| agent["id"].as_str().map(str::to_string))
			.find(|assistant| read_plans(core, assistant).contains_key(plan))
			.ok_or_else(|| ApiError::not_found(format!("the plan {plan}"))),
		_ => Err(ApiError::refused("plans are sent by the person, or by their assistant")),
	}
}

/// The person's changes to a plan before it goes: another worker, another way, a task dropped,
/// or the new agent's fields.
fn apply_changes(core: &Core, plan: &mut Value, changes: &Value) -> ApiResult<()> {
	for change in changes.as_array().into_iter().flatten() {
		let at = change["task"].as_u64().ok_or_else(|| ApiError::bad_args("each change names its task by number, from 0"))? as usize;
		let task = plan["tasks"].get_mut(at).ok_or_else(|| ApiError::bad_args(format!("there is no task {at}")))?;
		if change["drop"] == true {
			task["state"] = json!("dropped");
			continue;
		}
		if let Some(to) = change["to"].as_str() {
			let id = worker(core, to)?;
			let (how, ahead) = how_for(core, &id, change["how"].as_str().or(task["how"].as_str()).unwrap_or("start"));
			task["agent"] = json!(id);
			task["how"] = json!(how);
			task["ahead"] = json!(ahead);
			task.as_object_mut().map(|fields| fields.remove("new"));
		} else if let (Some(how), Some(id)) = (change["how"].as_str(), task["agent"].as_str().map(str::to_string)) {
			let (how, ahead) = how_for(core, &id, how);
			task["how"] = json!(how);
			task["ahead"] = json!(ahead);
		}
		if let Some(new) = change.get("new").filter(|new| new.is_object()) {
			let mut fields = task["new"].clone();
			if !fields.is_object() {
				fields = json!({});
			}
			crate::workspace::merge(&mut fields, new);
			task["new"] = checked_new(&fields, at)?;
			task["agent"] = Value::Null;
		}
	}
	Ok(())
}

/// What a worker is sent for a task.
fn task_message(assistant_name: &str, task: &Value) -> String {
	format!(
		"{assistant_name}, the person's assistant, sends you a task from the person.\n\n{}\n\n{}\n\nThe task is yours whole: plan it and divide it among your own helpers as you see fit. Ask the person when something is unclear.",
		task["title"].as_str().unwrap_or_default(),
		task["brief"].as_str().unwrap_or_default()
	)
}

/// Sends every task of a plan that is not dropped: makes any new agent first, then each task goes
/// whole to its agent, started, added to its running turn, or queued.
async fn dispatch(core: &Arc<Core>, assistant: &str, id: &str, changes: &Value, caller: &Caller) -> Answer {
	let mut plan = plan_of(core, assistant, id)?;
	if plan["state"] != "waiting" {
		return Err(ApiError::new("conflict", "this plan was sent or dropped already"));
	}
	apply_changes(core, &mut plan, changes)?;
	let assistant_record = record(core, assistant).ok_or_else(|| ApiError::not_found(format!("the agent {assistant}")))?;
	let name = assistant_record["name"].as_str().unwrap_or("Your assistant").to_string();
	let from = Caller::agent(assistant, core.agents.turn_of(assistant));
	let mut sent = vec![];
	let count = plan["tasks"].as_array().map_or(0, Vec::len);
	for at in 0..count {
		let task = plan["tasks"][at].clone();
		if task["state"] == "dropped" {
			continue;
		}
		let worker_id = match task["agent"].as_str() {
			Some(id) => worker(core, id)?,
			None => {
				// a new agent, made as the person who pressed it, on the assistant's own runtime and account
				let new = &task["new"];
				let mut args = json!({ "name": new["name"], "brief": new["brief"] });
				for key in ["face", "model", "effort"] {
					if let Some(value) = new.get(key) {
						args[key] = value.clone();
					}
				}
				args["runtime"] = new.get("runtime").cloned().unwrap_or_else(|| assistant_record["runtime"].clone());
				if let Some(account) = new.get("account").or(Some(&assistant_record["account"])).filter(|account| account.is_string()) {
					args["account"] = account.clone();
				}
				let person = if caller.kind == Who::Person { caller.clone() } else { core.person() };
				let made = core.call("agent.create", args, person).await?;
				made["id"].as_str().map(str::to_string).ok_or_else(|| ApiError::failed("the new agent was not made"))?
			}
		};
		let waiting = turns::Waiting {
			message: task_message(&name, &task),
			caller: from.clone(),
			more: json!({ "assistant": { "agent": assistant, "plan": id, "task": at } }),
			..turns::Waiting::default()
		};
		let (turn, steered) = turns::send_now(core, &worker_id, waiting, task["how"] != "steer").await?;
		core.agents.following.add(&worker_id, &turn, Followed::Task { assistant: assistant.to_string(), plan: id.to_string(), row: at });
		plan["tasks"][at]["agent"] = json!(worker_id);
		plan["tasks"][at]["turn"] = json!(turn);
		plan["tasks"][at]["how"] = json!(if steered {
			"steer"
		} else if plan["tasks"][at]["how"] == "steer" {
			"queue"
		} else {
			plan["tasks"][at]["how"].as_str().unwrap_or("start")
		});
		plan["tasks"][at]["state"] = json!("sent");
		sent.push(json!({ "task": at, "agent": worker_id, "turn": turn, "steered": steered }));
	}
	plan["state"] = json!(if sent.is_empty() { "dropped" } else { "sent" });
	plan["sentBy"] = caller.to_json();
	plan["sentAt"] = json!(now());
	let written = change_plan(core, assistant, id, |kept| {
		*kept = plan.clone();
		Ok(())
	})?;
	show(core, assistant, &written);
	core.emit("assistant.sent", json!({ "agent": assistant, "plan": written, "tasks": sent }), Some(&agents::url(assistant)));
	// the person's yes is news to the assistant: it is told what went where
	if matches!(caller.kind, Who::Person | Who::App) && !sent.is_empty() {
		let words = sent
			.iter()
			.map(|one| {
				format!(
					"\"{}\" to {}",
					written["tasks"][one["task"].as_u64().unwrap_or(0) as usize]["title"].as_str().unwrap_or_default(),
					agents::name(core, one["agent"].as_str().unwrap_or_default()).unwrap_or_default()
				)
			})
			.collect::<Vec<_>>()
			.join(", ");
		tell_assistant(core, assistant, &format!("The person sent your plan: {words}. You will hear back as each task ends."));
	}
	Ok(json!({ "plan": written, "sent": true, "tasks": sent }))
}

/// assistant.drop: the person drops a waiting plan.
fn drop_plan(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let id = text(args, "plan").to_string();
	let assistant = owner_of(core, &id, caller)?;
	let written = change_plan(core, &assistant, &id, |plan| {
		if plan["state"] != "waiting" {
			return Err(ApiError::new("conflict", "this plan was sent or dropped already"));
		}
		plan["state"] = json!("dropped");
		Ok(())
	})?;
	show(core, &assistant, &written);
	if matches!(caller.kind, Who::Person | Who::App) {
		tell_assistant(core, &assistant, "The person dropped your plan: nothing was sent. Ask them what they want instead, if it is not clear.");
	}
	Ok(written)
}

// ---- asking a worker

/// assistant.ask: a short question to a worker that starts no work, added to its running turn
/// when it can be, else answered in a short turn of its own.
async fn ask(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let (assistant, _) = calling_assistant(&core, &caller)?;
	let to = worker(&core, text(&args, "agent"))?;
	let question = text(&args, "question").trim().to_string();
	if question.is_empty() {
		return Err(ApiError::bad_args("a question needs words"));
	}
	if core.agents.following.asks_out(&assistant) >= ASKS_MOST {
		return Err(ApiError::new("conflict", format!("{ASKS_MOST} questions are out already: wait for their answers")));
	}
	let name = agents::name(&core, &assistant).unwrap_or_else(|| "The person's assistant".into());
	let asked = format!("q_{}", new_id(8));
	let waiting = turns::Waiting {
		message: format!("{name}, the person's assistant, asks: {question}\n\nAnswer in a sentence or two. This is only a question: start no work for it."),
		subject: maybe(&args, "about").map(str::to_string),
		caller: Caller::agent(&assistant, caller.turn.clone()),
		more: json!({ "assistant": { "agent": assistant, "ask": asked } }),
		..turns::Waiting::default()
	};
	let (turn, steered) = turns::send_now(&core, &to, waiting, false).await?;
	core.agents.following.add(&to, &turn, Followed::Ask { assistant: assistant.clone(), asked: asked.clone(), question });
	Ok(json!({ "asked": asked, "agent": to, "turn": turn, "steered": steered, "says": "The answer comes to you as a message when it is given." }))
}

// ---- moving and stopping a task

/// The plan task a worker's turn is, for the assistant or the person.
fn task_at(core: &Core, caller: &Caller, worker: &str, turn: &str) -> ApiResult<(String, String, usize)> {
	let followed = core.agents.following.of(worker, turn);
	let found = followed.iter().find_map(|followed| match followed {
		Followed::Task { assistant, plan, row } => Some((assistant.clone(), plan.clone(), *row)),
		Followed::Ask { .. } => None,
	});
	let (assistant, plan, row) = found.ok_or_else(|| ApiError::not_found(format!("a task sent by an assistant in {worker}'s turn {turn}")))?;
	if caller.kind == Who::Agent && caller.id.as_deref() != Some(assistant.as_str()) {
		return Err(ApiError::refused("only the assistant that sent a task moves or stops it"));
	}
	Ok((assistant, plan, row))
}

/// Takes a sent task off its worker: removed from its queue, or its turn stopped. A task added to
/// a running turn is part of that turn's work and cannot be taken off alone.
async fn take_off(core: &Arc<Core>, worker: &str, turn: &str, plan: &Value, row: usize, caller: &Caller) -> ApiResult<()> {
	if plan["tasks"][row]["how"] == "steer" {
		return Err(ApiError::refused("this task was added to the agent's own running work: stop that agent, or tell it in words"));
	}
	let queued = core.agents.live.lock().get(worker).is_some_and(|live| live.queue.iter().any(|(queued, _)| queued == turn));
	if queued {
		turns::change_queue(core, worker, "remove", Some(turn), None, None).await?;
	} else if core.agents.turn_of(worker).as_deref() == Some(turn) {
		turns::stop(core, worker, caller).await;
		// what waited behind it goes on: stopping one task does not hold the agent's other work
		turns::change_queue(core, worker, "release", None, None, None).await?;
	}
	core.agents.following.take(worker, turn);
	Ok(())
}

/// assistant.move: hands a sent task to another worker, with where it stands.
async fn move_task(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let from = agents::existing(&core, text(&args, "agent"))?;
	let turn = text(&args, "turn").to_string();
	let to = worker(&core, text(&args, "to"))?;
	if to == from {
		return Err(ApiError::bad_args("the task is with that agent already"));
	}
	let (assistant, id, row) = task_at(&core, &caller, &from, &turn)?;
	let plan = plan_of(&core, &assistant, &id)?;
	take_off(&core, &from, &turn, &plan, row, &caller).await?;
	let first = agents::name(&core, &from).unwrap_or_default();
	let stands = progress::story(&core, &from).and_then(|task| task["finding"].as_str().map(str::to_string));
	let name = agents::name(&core, &assistant).unwrap_or_else(|| "The person's assistant".into());
	let mut message = task_message(&name, &plan["tasks"][row]);
	message.push_str(&format!(
		"\n\n{first} had this task before you and was stopped. {}",
		stands.map(|finding| format!("Where it stands: {finding}")).unwrap_or_else(|| "Look at what it made before you start.".into())
	));
	let waiting = turns::Waiting {
		message,
		caller: Caller::agent(&assistant, core.agents.turn_of(&assistant)),
		more: json!({ "assistant": { "agent": assistant, "plan": id, "task": row } }),
		..turns::Waiting::default()
	};
	let (new_turn, _) = turns::send_now(&core, &to, waiting, true).await?;
	core.agents.following.add(&to, &new_turn, Followed::Task { assistant: assistant.clone(), plan: id.clone(), row });
	let written = change_plan(&core, &assistant, &id, |plan| {
		let task = &mut plan["tasks"][row];
		task["movedFrom"] = json!(from);
		task["agent"] = json!(to);
		task["turn"] = json!(new_turn);
		task["how"] = json!("queue");
		task["state"] = json!("sent");
		Ok(())
	})?;
	show(&core, &assistant, &written);
	Ok(json!({ "plan": written, "agent": to, "turn": new_turn }))
}

/// assistant.stop: stops a sent task.
async fn stop_task(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let worker_id = agents::existing(&core, text(&args, "agent"))?;
	let turn = text(&args, "turn").to_string();
	let (assistant, id, row) = task_at(&core, &caller, &worker_id, &turn)?;
	let plan = plan_of(&core, &assistant, &id)?;
	take_off(&core, &worker_id, &turn, &plan, row, &caller).await?;
	let written = change_plan(&core, &assistant, &id, |plan| {
		plan["tasks"][row]["state"] = json!("stopped");
		Ok(())
	})?;
	show(&core, &assistant, &written);
	Ok(written)
}

// ---- workers' questions

/// A worker asked the person something during a turn an assistant follows. Unless it asks to be
/// allowed something, the assistant is told at once and may answer for the person; the person
/// sees the question as always, and whoever answers first settles it.
pub(crate) fn worker_asked(core: &Arc<Core>, worker: &str, turn: &str, notification: Option<&str>, question: &str, choices: &[String], approval: bool) {
	let Some(notification) = notification.filter(|_| !approval) else { return };
	let followed = core.agents.following.of(worker, turn);
	let Some((assistant, plan, row)) = followed.iter().find_map(|followed| match followed {
		Followed::Task { assistant, plan, row } => Some((assistant.clone(), plan.clone(), *row)),
		Followed::Ask { .. } => None,
	}) else {
		return;
	};
	let answers = record(core, &assistant).is_some_and(|agent| filled(&agent["assistant"])["answers"] == true);
	if !answers {
		return;
	}
	let title = plan_of(core, &assistant, &plan).ok().and_then(|plan| plan["tasks"][row]["title"].as_str().map(str::to_string)).unwrap_or_default();
	let name = agents::name(core, worker).unwrap_or_else(|| "An agent".into());
	let offered = if choices.is_empty() { String::new() } else { format!(" Its choices: {}.", choices.join("; ")) };
	tell_assistant(
		core,
		&assistant,
		&format!(
			"{name} asks about \"{title}\", the task you sent: {question}{offered}\n\nAnswer it with assistant_reply (id {notification}) only when what the person said, the items the task uses, or an earlier answer settles it, and say where the answer comes from. Otherwise leave it: the person sees the question too."
		),
	);
}

/// assistant.reply: the assistant answers a worker's question for the person.
async fn reply(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let (assistant, settings) = calling_assistant(&core, &caller)?;
	if settings["answers"] != true {
		return Err(ApiError::refused("the person turned off answering workers' questions for this assistant"));
	}
	let id = text(&args, "id").to_string();
	let answer = text(&args, "answer").trim().to_string();
	let source = text(&args, "from").trim().to_string();
	if answer.is_empty() || source.is_empty() {
		return Err(ApiError::bad_args("a reply has the answer, and from: where it comes from (\"your message at 10:02\")"));
	}
	let one = notifications::get(&core, &id).ok_or_else(|| ApiError::not_found(format!("the notification {id}")))?;
	if one.get("kind") != Some(&json!("ask")) {
		return Err(ApiError::refused("only a worker's question is answered by an assistant: permissions and everything else are the person's"));
	}
	if one.get("state") != Some(&json!("waiting")) {
		return Err(ApiError::new("conflict", "it is not waiting any more: it was answered already"));
	}
	let (worker_id, ask) = one
		.get("ask")
		.and_then(|ask| Some((ask["agent"].as_str()?.to_string(), ask["ask"].as_str()?.to_string())))
		.ok_or_else(|| ApiError::refused("this notification is not an agent's question"))?;
	let turn = core.agents.turn_of(&worker_id).unwrap_or_default();
	let followed = core.agents.following.of(&worker_id, &turn);
	if !followed.iter().any(|followed| matches!(followed, Followed::Task { assistant: who, .. } if *who == assistant)) {
		return Err(ApiError::refused("an assistant answers only questions on tasks it sent"));
	}
	let by = caller.to_json();
	notifications::answered_for_person(&core, &id, &answer, &by, &source)?;
	turns::answer(&core, &worker_id, &ask, &json!(answer), &caller).await?;
	Ok(Value::Null)
}

/// assistant.overrule: the person changes an answer an assistant gave; the worker is told.
async fn overrule(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let (core, args, caller) = (&core, &args, &caller);
	let id = text(args, "id");
	let answer = text(args, "answer").trim().to_string();
	if answer.is_empty() {
		return Err(ApiError::bad_args("the answer needs words"));
	}
	let one = notifications::get(core, id).ok_or_else(|| ApiError::not_found(format!("the notification {id}")))?;
	let given = one.get("answer").cloned().unwrap_or(Value::Null);
	if given["by"]["kind"] != "agent" || given["from"].is_null() {
		return Err(ApiError::refused("only an answer an assistant gave is changed this way"));
	}
	let worker_id = one
		.get("ask")
		.and_then(|ask| ask["agent"].as_str())
		.map(str::to_string)
		.ok_or_else(|| ApiError::refused("this notification is not an agent's question"))?;
	let title = one.get("title").and_then(Value::as_str).unwrap_or_default();
	let assistant = given["by"]["id"].as_str().and_then(|id| agents::name(core, id)).unwrap_or_else(|| "the assistant".into());
	notifications::overruled(core, id, &answer, &caller.to_json())?;
	let message = format!(
		"The person changed the answer to your question \"{title}\": {answer} (not \"{}\", as {assistant} had answered). Go on with that.",
		given["label"].as_str().unwrap_or_default()
	);
	turns::send_now(core, &worker_id, turns::Waiting { message, caller: caller.clone(), ..turns::Waiting::default() }, false).await?;
	Ok(Value::Null)
}

// ---- hearing back

/// A message to an assistant from the core: what came back, a question to answer, the person's yes.
fn tell_assistant(core: &Arc<Core>, assistant: &str, message: &str) {
	let waiting = turns::Waiting { message: message.to_string(), more: json!({ "assistant": { "report": true } }), ..turns::Waiting::default() };
	if let Err(e) = turns::send(core, assistant, waiting) {
		eprintln!("zimmod: an assistant was not told what came back: {e}");
	}
}

/// What a worker said last in a turn: its closing words.
fn closing_words(core: &Core, worker: &str, turn: &str) -> String {
	let said = conversations::events(core, worker, None, false)
		.into_iter()
		.rev()
		.find(|event| event["turn"] == turn && event["kind"] == "message" && event["author"] == "agent" && event["data"]["from"].is_null())
		.and_then(|event| event["data"]["text"].as_str().map(str::to_string))
		.unwrap_or_default();
	let mut words: String = said.chars().take(SAID_MOST).collect();
	if said.chars().count() > SAID_MOST {
		words.push('…');
	}
	words
}

/// A worker's turn ended: the assistants that follow it hear its answer or its report, and when
/// every task of a plan is over, the assistant is asked to tell the person what came back.
pub(crate) fn turn_ended(core: &Arc<Core>, worker: &str, turn: &str, outcome: &str) {
	let followed = core.agents.following.take(worker, turn);
	if followed.is_empty() {
		return;
	}
	let said = closing_words(core, worker, turn);
	let name = agents::name(core, worker).unwrap_or_else(|| "An agent".into());
	for one in followed {
		match one {
			Followed::Ask { assistant, asked, question } => {
				core.emit("assistant.answered", json!({ "agent": assistant, "asked": asked, "from": worker, "answer": said }), Some(&agents::url(&assistant)));
				let words = if said.is_empty() {
					format!("{name} did not answer (its turn ended {outcome}).")
				} else {
					format!("{name} answered your question \"{question}\": {said}")
				};
				tell_assistant(core, &assistant, &words);
			}
			Followed::Task { assistant, plan, row } => {
				let state = match outcome {
					"done" => "done",
					"stopped" => "stopped",
					_ => "failed",
				};
				let written = change_plan(core, &assistant, &plan, |plan| {
					let task = &mut plan["tasks"][row];
					// a moved or stopped task was settled already
					if task["agent"] == worker && task["turn"] == turn && task["state"] == "sent" {
						task["state"] = json!(state);
						task["said"] = json!(said);
					}
					Ok(())
				});
				let Ok(written) = written else { continue };
				show(core, &assistant, &written);
				let title = written["tasks"][row]["title"].as_str().unwrap_or_default();
				let mut words = match state {
					"done" => format!("{name} finished \"{title}\": {}", if said.is_empty() { "it said nothing more." } else { said.as_str() }),
					"stopped" => format!("{name}'s work on \"{title}\" was stopped."),
					_ => format!("{name} could not finish \"{title}\": {}", if said.is_empty() { "its turn failed." } else { said.as_str() }),
				};
				if over(&written) {
					let count = written["tasks"].as_array().map_or(0, |tasks| tasks.iter().filter(|task| task["state"] != "dropped").count());
					words.push_str(&format!(
						"\n\nEvery task you sent from that message of the person's is over ({count}). Tell the person in a few sentences what came back."
					));
				}
				tell_assistant(core, &assistant, &words);
			}
		}
	}
}

/// After a restart: the tasks still out are followed again, by their workers' turns.
pub fn restore(core: &Core) {
	for agent in agents::all(core).into_iter().filter(|agent| settings(agent).is_some()) {
		let Some(assistant) = agent["id"].as_str() else { continue };
		for (id, plan) in read_plans(core, assistant) {
			for (row, task) in plan["tasks"].as_array().into_iter().flatten().enumerate() {
				if let (Some(worker), Some(turn), "sent") = (task["agent"].as_str(), task["turn"].as_str(), task["state"].as_str().unwrap_or_default()) {
					core.agents.following.add(worker, turn, Followed::Task { assistant: assistant.to_string(), plan: id.clone(), row });
				}
			}
		}
	}
}

/// The calls only an assistant is given, beside the deck's reading ones.
pub const ITS_OWN: [&str; 7] = ["agent.roster", "assistant.ask", "assistant.plan", "assistant.send", "assistant.move", "assistant.stop", "assistant.reply"];

/// What an assistant may read of the deck: it talks and routes, and changes nothing itself.
const IT_READS: [&str; 22] = [
	"deck.read",
	"canvas.list",
	"canvas.read",
	"home.read",
	"card.list",
	"card.read",
	"state.read",
	"link.resolve",
	"link.outgoing",
	"link.incoming",
	"search.find",
	"runtime.list",
	"agent.list",
	"agent.events",
	"models.list",
	"progress.read",
	"document.read",
	"file.read",
	"file.list",
	"notify.list",
	"card.history",
	"canvas.history",
];

/// Whether an agent is given a call as a tool: an assistant its own calls and the deck's reading
/// ones; any other agent everything but the assistant's own.
pub fn given(core: &Core, agent: &str, call: &str) -> bool {
	let assistant = is_assistant(core, agent);
	if assistant { ITS_OWN.contains(&call) || IT_READS.contains(&call) } else { !ITS_OWN.contains(&call) && !call.starts_with("assistant.") }
}

pub fn bind(table: &mut Table) {
	table.now("agent.roster", roster);
	table.waits("assistant.ask", ask);
	table.waits("assistant.plan", plan);
	table.waits("assistant.send", send);
	table.now("assistant.drop", drop_plan);
	table.waits("assistant.move", move_task);
	table.waits("assistant.stop", stop_task);
	table.waits("assistant.reply", reply);
	table.waits("assistant.overrule", overrule);
	table.now("assistant.plans", |core, args, caller| {
		let assistant = match caller.kind {
			Who::Agent => calling_assistant(core, caller)?.0,
			_ => agents::existing(core, text(args, "agent"))?,
		};
		let mut plans: Vec<Value> = read_plans(core, &assistant).into_values().collect();
		plans.sort_by_key(|plan| std::cmp::Reverse(plan["at"].as_u64().unwrap_or(0)));
		Ok(Value::Array(plans))
	});
}

#[cfg(test)]
#[path = "assistants_tests.rs"]
mod tests;
