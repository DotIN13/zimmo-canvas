//! An agent's turns: a message in, the runtime's events out, one turn at a time with the rest
//! queued behind it (spec E.1, E.2).
//!
//! A turn starts with a status event and ends with usage. Between them come the runtime's events,
//! each written to the conversation as it arrives; a question waits for `agent.answer`.
//!
//! The person's words during a turn are added to it when the runtime can be steered (E.8), else
//! they queue. The queue is kept in the agent's runtime state, so it outlives a restart of the
//! core, and Stop holds it rather than dropping it: nothing more starts until it is let go (3.22).

use crate::agents::{abilities, accounts, assistants, conversations, progress, set_live};
use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::urls::Url;
use crate::{Core, files, notifications, now};
use serde_json::{Value, json};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

/// A message waiting to become a turn.
#[derive(Clone)]
pub struct Waiting {
	pub message: String,
	/// What it is about: a card, an app, a canvas, an item.
	pub subject: Option<String>,
	pub selection: Value,
	pub attachments: Value,
	/// Anything more the turn's context carries: the narrator's ranges of events.
	pub more: Value,
	pub caller: Caller,
}

impl Default for Waiting {
	fn default() -> Self {
		Waiting { message: String::new(), subject: None, selection: json!([]), attachments: json!([]), more: json!({}), caller: Caller::core() }
	}
}

impl Waiting {
	/// As it is kept in the agent's runtime state.
	fn to_json(&self, turn: &str) -> Value {
		json!({ "turn": turn, "message": self.message, "subject": self.subject, "selection": self.selection, "attachments": self.attachments, "more": self.more, "caller": self.caller.to_json() })
	}

	/// Read back from the runtime state; None for anything that is not one.
	fn from_json(kept: &Value) -> Option<(String, Waiting)> {
		let turn = kept["turn"].as_str()?.to_string();
		let waiting = Waiting {
			message: kept["message"].as_str()?.to_string(),
			subject: kept["subject"].as_str().map(str::to_string),
			selection: kept.get("selection").cloned().filter(Value::is_array).unwrap_or_else(|| json!([])),
			attachments: kept.get("attachments").cloned().filter(Value::is_array).unwrap_or_else(|| json!([])),
			more: kept.get("more").cloned().filter(Value::is_object).unwrap_or_else(|| json!({})),
			caller: serde_json::from_value(kept["caller"].clone()).unwrap_or_else(|_| Caller::core()),
		};
		Some((turn, waiting))
	}

	/// As the API shows it: a Queued.
	pub fn queued(&self, turn: &str) -> Value {
		json!({ "turn": turn, "message": self.message, "subject": self.subject, "attachments": self.attachments, "from": self.caller.to_json() })
	}
}

/// Words added to a running turn that its runtime has not read yet (E.8 recall). They are in no
/// conversation until they are read: taken back, they were never said.
#[derive(Clone)]
pub struct Steer {
	pub id: String,
	/// The turn they were added to.
	pub turn: String,
	pub waiting: Waiting,
}

impl Steer {
	/// As the API shows it: a Steer.
	pub fn shown(&self) -> Value {
		let waiting = &self.waiting;
		json!({ "steer": self.id, "turn": self.turn, "message": waiting.message, "subject": waiting.subject, "attachments": waiting.attachments, "from": waiting.caller.to_json() })
	}
}

/// How long a runtime has to say whether it gave words back.
const RECALLS_WITHIN: Duration = Duration::from_secs(5);

/// The most messages an agent's queue holds (3.22).
pub const QUEUE_MOST: usize = 8;

/// How long a stopped turn has to end by itself before its runtime is ended for it.
const STOPS_WITHIN: Duration = Duration::from_secs(5);

/// Queues a message for an agent and answers the turn it will be. The turn starts at once when
/// the agent is idle and its queue is not held.
pub fn send(core: &Arc<Core>, agent: &str, waiting: Waiting) -> ApiResult<String> {
	if waiting.message.trim().is_empty() {
		return Err(ApiError::bad_args("a message needs words"));
	}
	if core.agents.live.lock().get(agent).is_some_and(|live| live.queue.len() >= QUEUE_MOST) {
		return Err(ApiError::new(
			"conflict",
			format!("{QUEUE_MOST} messages already wait for this agent: send one now, remove one, or wait for its turn to end"),
		));
	}
	let state = conversations::set_runtime_state(core, agent, |state| state["turns"] = json!(state["turns"].as_u64().unwrap_or(0) + 1));
	let turn = format!("u{}", state["turns"]);
	core.agents.live.lock().entry(agent.to_string()).or_default().queue.push_back((turn.clone(), waiting));
	queue_changed(core, agent);
	let (core, agent) = (core.clone(), agent.to_string());
	tokio::spawn(async move { pump(&core, &agent).await });
	Ok(turn)
}

/// The person's message: added to the running turn when the runtime can be steered and they did
/// not ask for it to wait, else queued. Answers the turn and whether it was added to it.
pub async fn send_now(core: &Arc<Core>, agent: &str, waiting: Waiting, after: bool) -> ApiResult<(String, bool)> {
	if waiting.message.trim().is_empty() {
		return Err(ApiError::bad_args("a message needs words"));
	}
	let running = {
		let live = core.agents.live.lock();
		live.get(agent).and_then(|live| live.turn.clone().filter(|_| abilities::can_steer(&live.can)))
	};
	match running {
		Some(turn) if !after => {
			steer(core, agent, &turn, waiting).await?;
			Ok((turn, true))
		}
		_ => Ok((send(core, agent, waiting)?, false)),
	}
}

/// Adds the person's words to the turn in progress, taken at its next step (E.8). With a runtime
/// that says when it read them, they wait unread, where they can be taken back (agent.recall), and
/// join the conversation when they are read; with any other they are said at once.
async fn steer(core: &Arc<Core>, agent: &str, turn: &str, waiting: Waiting) -> ApiResult<()> {
	let id = format!("s{}", crate::new_id(8));
	let line = json!({
		"type": "steer", "turn": turn, "steer": id, "message": waiting.message,
		"context": { "subject": waiting.subject, "selection": waiting.selection, "attachments": waiting.attachments },
	});
	let recalls = core.agents.live.lock().get(agent).is_some_and(|live| abilities::can_recall(&live.can));
	if recalls {
		// kept before the runtime hears of them: it may say they were read before the telling returns
		set_live(core, agent, |live| live.steers.push(Steer { id: id.clone(), turn: turn.to_string(), waiting: waiting.clone() }));
	}
	if let Err(error) = core.agents.runtimes.tell(core, agent, &line).await {
		set_live(core, agent, |live| live.steers.retain(|steer| steer.id != id));
		return Err(error);
	}
	if recalls {
		steers_changed(core, agent);
	} else {
		say_steered(core, agent, turn, &waiting);
	}
	Ok(())
}

/// The words added to a turn, in its conversation.
fn say_steered(core: &Core, agent: &str, turn: &str, waiting: &Waiting) {
	conversations::append(
		core,
		agent,
		turn,
		"message",
		"person",
		json!({ "text": waiting.message, "attachments": waiting.attachments, "from": waiting.caller.to_json(), "steered": true }),
	);
}

/// Keeps the words an agent has not read in its runtime state, so a core that stops does not lose
/// them, and tells whoever watches the agent.
fn steers_changed(core: &Core, agent: &str) {
	let kept = {
		let live = core.agents.live.lock();
		let Some(entry) = live.get(agent) else { return };
		Value::Array(entry.steers.iter().map(|steer| steer.waiting.to_json(&steer.turn)).collect())
	};
	conversations::set_runtime_state(core, agent, |state| state["steers"] = kept);
	crate::agents::changed(core, agent);
}

/// The runtime read words added to a turn: they are said in the conversation where it read them.
fn steered(core: &Core, agent: &str, id: &str, turn: &str) {
	let read = {
		let mut live = core.agents.live.lock();
		let Some(entry) = live.get_mut(agent) else { return };
		entry.steers.iter().position(|steer| steer.id == id).map(|at| entry.steers.remove(at))
	};
	let Some(read) = read else { return };
	say_steered(core, agent, if turn.is_empty() { &read.turn } else { turn }, &read.waiting);
	steers_changed(core, agent);
}

/// Asks an agent's runtime to give back words it has not read. True when it did, and when no
/// runtime is running that could still read them.
async fn take_back(core: &Arc<Core>, agent: &str, id: &str) -> bool {
	if !core.agents.runtimes.is_running(agent).await {
		return true;
	}
	let ask = format!("r{}", crate::new_id(8));
	let (tell, answer) = tokio::sync::oneshot::channel();
	core.agents.recall_asks.lock().insert(ask.clone(), tell);
	let told = core.agents.runtimes.tell(core, agent, &json!({ "type": "unsteer", "steer": id, "ask": ask })).await;
	let given = match told {
		Ok(()) => matches!(tokio::time::timeout(RECALLS_WITHIN, answer).await, Ok(Ok(true))),
		Err(_) => false,
	};
	core.agents.recall_asks.lock().remove(&ask);
	given
}

/// Takes back words added to a turn that the agent has not read (agent.recall). Answers the words,
/// for the field they go back to.
pub async fn recall(core: &Arc<Core>, agent: &str, id: &str) -> ApiResult<Value> {
	let gone = || ApiError::new("conflict", "the agent has read these words already: they are part of its turn now");
	let waiting = core
		.agents
		.live
		.lock()
		.get(agent)
		.and_then(|live| live.steers.iter().find(|steer| steer.id == id).map(|steer| steer.waiting.clone()))
		.ok_or_else(gone)?;
	if !take_back(core, agent, id).await {
		return Err(gone());
	}
	// read while it was asked for: then it is said, and is no longer here to take
	let taken = {
		let mut live = core.agents.live.lock();
		live.get_mut(agent).is_some_and(|entry| entry.steers.iter().position(|steer| steer.id == id).map(|at| entry.steers.remove(at)).is_some())
	};
	if !taken {
		return Err(gone());
	}
	steers_changed(core, agent);
	Ok(json!({ "message": waiting.message, "subject": waiting.subject, "attachments": waiting.attachments }))
}

/// Words an agent's runtime will not read any more (it stopped, ended, or starts anew) wait at the
/// front of its queue instead, in the order they were added; `held` holds the queue as Stop does.
fn steers_to_queue(core: &Core, agent: &str, steers: Vec<Steer>, held: bool) {
	if steers.is_empty() {
		return;
	}
	for steer in steers.into_iter().rev() {
		let state = conversations::set_runtime_state(core, agent, |state| state["turns"] = json!(state["turns"].as_u64().unwrap_or(0) + 1));
		let turn = format!("u{}", state["turns"]);
		set_live(core, agent, |live| {
			live.steers.retain(|kept| kept.id != steer.id);
			live.queue.push_front((turn.clone(), steer.waiting.clone()));
			live.held = live.held || held;
		});
	}
	steers_changed(core, agent);
	queue_changed(core, agent);
}

/// Keeps an agent's queue in its runtime state and tells whoever watches it.
pub(crate) fn queue_changed(core: &Core, agent: &str) {
	let (kept, shown, held) = {
		let live = core.agents.live.lock();
		let Some(entry) = live.get(agent) else { return };
		(
			Value::Array(entry.queue.iter().map(|(turn, waiting)| waiting.to_json(turn)).collect()),
			Value::Array(entry.queue.iter().map(|(turn, waiting)| waiting.queued(turn)).collect()),
			entry.held,
		)
	};
	conversations::set_runtime_state(core, agent, |state| {
		state["queue"] = kept;
		state["held"] = json!(held);
	});
	core.emit("queue.changed", json!({ "agent": agent, "queue": shown, "held": held }), Some(&crate::agents::url(agent)));
	crate::agents::changed(core, agent);
}

/// Puts back the queues kept before the core stopped, held: what waited is not started by a
/// restart, the person lets it go.
pub fn restore_queues(core: &Arc<Core>) {
	for agent in crate::agents::all(core) {
		let Some(id) = agent["id"].as_str() else { continue };
		let state = conversations::runtime_state(core, id);
		let kept: Vec<(String, Waiting)> = state["queue"].as_array().into_iter().flatten().filter_map(Waiting::from_json).collect();
		// words added to a turn that were never read: the runtime that held them is gone, so they wait first in the queue
		let unread: Vec<Steer> = state["steers"]
			.as_array()
			.into_iter()
			.flatten()
			.filter_map(Waiting::from_json)
			.map(|(turn, waiting)| Steer { id: format!("s{}", crate::new_id(8)), turn, waiting })
			.collect();
		if kept.is_empty() && unread.is_empty() {
			continue;
		}
		{
			let mut live = core.agents.live.lock();
			let entry = live.entry(id.to_string()).or_default();
			entry.queue = kept.into();
			entry.held = true;
		}
		steers_to_queue(core, id, unread, true);
		queue_changed(core, id);
	}
}

/// What the person does to an agent's queue (agent.queue). Answers the queue after it.
pub async fn change_queue(core: &Arc<Core>, agent: &str, action: &str, turn: Option<&str>, message: Option<&str>, to: Option<usize>) -> ApiResult<Value> {
	let missing = || ApiError::not_found(format!("the queued message {}", turn.unwrap_or("(none named)")));
	let place = |entry: &crate::agents::Live| turn.and_then(|turn| entry.queue.iter().position(|(queued, _)| queued == turn));
	match action {
		"list" => {}
		"release" => {
			core.agents.live.lock().entry(agent.to_string()).or_default().held = false;
			queue_changed(core, agent);
			spawn_pump(core, agent);
		}
		"edit" | "remove" | "move" => {
			{
				let mut live = core.agents.live.lock();
				let entry = live.entry(agent.to_string()).or_default();
				let at = place(entry).ok_or_else(missing)?;
				match action {
					"edit" => {
						let words = message
							.map(str::trim)
							.filter(|words| !words.is_empty())
							.ok_or_else(|| ApiError::bad_args("edit takes the new words in message"))?;
						entry.queue[at].1.message = words.to_string();
					}
					"remove" => {
						entry.queue.remove(at);
					}
					_ => {
						let one = entry.queue.remove(at).ok_or_else(missing)?;
						let to = to.unwrap_or(0).min(entry.queue.len());
						entry.queue.insert(to, one);
					}
				}
			}
			queue_changed(core, agent);
		}
		"now" => {
			let steering = {
				let mut live = core.agents.live.lock();
				let entry = live.entry(agent.to_string()).or_default();
				let at = place(entry).ok_or_else(missing)?;
				let one = entry.queue.remove(at).ok_or_else(missing)?;
				match entry.turn.clone().filter(|_| abilities::can_steer(&entry.can)) {
					Some(current) => Some((current, one)),
					None => {
						// nothing to add it to: it goes first, and a held queue goes on
						entry.queue.push_front(one);
						entry.held = false;
						None
					}
				}
			};
			if let Some((current, one)) = steering
				&& let Err(e) = steer(core, agent, &current, one.1.clone()).await
			{
				// not taken: it waits at the front again, rather than being lost
				core.agents.live.lock().entry(agent.to_string()).or_default().queue.push_front(one);
				queue_changed(core, agent);
				return Err(e);
			}
			queue_changed(core, agent);
			spawn_pump(core, agent);
		}
		other => return Err(ApiError::bad_args(format!("{other} is not something to do to a queue: list, edit, remove, move, now or release"))),
	}
	let live = core.agents.live.lock();
	Ok(Value::Array(live.get(agent).map(|entry| entry.queue.iter().map(|(turn, waiting)| waiting.queued(turn)).collect()).unwrap_or_default()))
}

fn spawn_pump(core: &Arc<Core>, agent: &str) {
	let (core, agent) = (core.clone(), agent.to_string());
	tokio::spawn(async move { pump(&core, &agent).await });
}

/// Starts the next waiting turn when none is in progress.
async fn pump(core: &Arc<Core>, agent: &str) {
	// a runtime about to start anew would never read the words it still holds: they are the next turns instead
	if core.agents.runtimes.restarts(agent) {
		let idle = core.agents.live.lock().get(agent).is_some_and(|live| live.turn.is_none() && !live.steers.is_empty());
		if idle {
			let unread = core.agents.live.lock().get(agent).map(|live| live.steers.clone()).unwrap_or_default();
			steers_to_queue(core, agent, unread, false);
		}
	}
	let next = {
		let mut live = core.agents.live.lock();
		let entry = live.entry(agent.to_string()).or_default();
		if entry.turn.is_some() || entry.held {
			return;
		}
		let next = entry.queue.pop_front();
		if let Some((turn, _)) = &next {
			entry.turn = Some(turn.clone());
		}
		next
	};
	let Some((turn, waiting)) = next else { return };
	queue_changed(core, agent);
	set_live(core, agent, |live| {
		live.status = "working".into();
		live.line = String::new();
	});
	conversations::append(core, agent, &turn, "status", "agent", json!({ "turn": turn, "subject": waiting.subject, "selection": waiting.selection }));
	let author = if waiting.caller.kind == Who::Person || waiting.caller.kind == Who::Card || waiting.caller.kind == Who::App { "person" } else { "agent" };
	conversations::append(
		core,
		agent,
		&turn,
		"message",
		author,
		json!({ "text": waiting.message, "attachments": waiting.attachments, "from": waiting.caller.to_json() }),
	);
	progress::turn_started(core, agent, &waiting);
	notifications::agent_resumed(core, agent);
	// what a card or app exposes goes along as an index when the message is about one
	let exposed = waiting.subject.as_deref().and_then(|subject| match Url::parse(subject).whole() {
		holder @ (Url::Card { .. } | Url::App { .. }) => {
			let exposure = core.exposures.reported(&holder.to_string()).unwrap_or_else(|| json!({}));
			let state = core.cards.with(core, &holder, |open| Ok(open.history.state())).unwrap_or_default();
			Some(exposed_index(&holder.to_string(), &exposure, &state))
		}
		_ => None,
	});
	let mut context = json!({ "subject": waiting.subject, "selection": waiting.selection, "attachments": waiting.attachments, "exposed": exposed });
	crate::workspace::merge(&mut context, &waiting.more);
	let line = json!({ "type": "turn", "turn": turn, "message": waiting.message, "context": context });
	if let Err(error) = core.agents.runtimes.tell(core, agent, &line).await {
		fail(core, agent, &turn, &error.message);
	}
}

/// The agent's line while only its helpers work: empty when none does.
fn helpers_line(helpers: &[Value]) -> String {
	match helpers.len() {
		0 => String::new(),
		1 => format!("Helper working: {}", helpers[0]["title"].as_str().unwrap_or("a helper")),
		count => format!("{count} helpers working"),
	}
}

/// Ends a turn that could not run or whose runtime went away.
fn fail(core: &Arc<Core>, agent: &str, turn: &str, why: &str) {
	conversations::append(core, agent, turn, "status", "agent", json!({ "turn": turn, "failed": why }));
	conversations::append(core, agent, turn, "usage", "agent", json!({ "failed": true }));
	set_live(core, agent, |live| {
		live.status = "failed".into();
		live.line = why.to_string();
		live.turn = None;
		live.asks.clear();
	});
	progress::turn_ended(core, agent, false);
	notifications::asks_ended(core, agent);
	notifications::agent_stopped(core, agent, turn, why);
	assistants::turn_ended(core, agent, turn, "failed");
}

/// One line an agent's runtime said. Boxed and named as sendable, because what a line leads to
/// (the next turn, which may start the runtime, which reads lines) comes back round to here.
pub fn from_runtime(core: Arc<Core>, agent: String, said: Value) -> Pin<Box<dyn Future<Output = ()> + Send>> {
	Box::pin(async move { heard(&core, &agent, said).await })
}

async fn heard(core: &Arc<Core>, agent: &str, said: Value) {
	let current = core.agents.live.lock().get(agent).and_then(|live| live.turn.clone());
	let turn = said["turn"].as_str().filter(|turn| !turn.is_empty()).map(str::to_string).or(current.clone()).unwrap_or_default();
	match said["type"].as_str().unwrap_or_default() {
		"event" => {
			let kind = said["kind"].as_str().unwrap_or("message");
			// words as they are written go straight to whoever watches the agent, and are not kept (E.2 delta)
			if kind == "delta" {
				if let Some(text) = said["data"]["text"].as_str().filter(|text| !text.is_empty()) {
					core.emit("agent.delta", json!({ "agent": agent, "turn": turn, "text": text }), Some(&crate::agents::url(agent)));
				}
				return;
			}
			if !matches!(kind, "message" | "tool.call" | "tool.result" | "file.changed" | "status" | "helper" | "todo") {
				return;
			}
			let mut data = said.get("data").cloned().unwrap_or(Value::Null);
			// a helper's step is kept under the turn that started it, marked as the helper's (E.2 helpers)
			let helper = said["helper"].as_str().map(str::to_string);
			if let (Some(id), Some(fields)) = (helper.as_ref(), data.as_object_mut()) {
				fields.insert("helper".into(), json!(id));
			}
			conversations::append(core, agent, &turn, kind, "agent", data.clone());
			match kind {
				"helper" => {
					let id = data["id"].as_str().unwrap_or_default().to_string();
					let running = data["state"] == "running";
					set_live(core, agent, |live| {
						live.helpers.retain(|one| one["id"] != id.as_str());
						if running {
							live.helpers.push(json!({ "id": id, "title": data["title"], "turn": turn }));
						}
						// with no turn of its own running, the agent's line says its helpers are working
						if live.turn.is_none() && live.asks.is_empty() {
							live.line = helpers_line(&live.helpers);
						}
					});
				}
				"tool.call" if helper.is_some() => {
					// a helper's step changes the line only while the agent itself is not working
					let line = format!("Helper: {}", data["title"].as_str().or(data["name"].as_str()).unwrap_or("working"));
					set_live(core, agent, |live| {
						if live.turn.is_none() && live.asks.is_empty() {
							live.line = line;
						}
					});
				}
				"tool.call" => {
					let line = data["title"].as_str().or(data["name"].as_str()).unwrap_or("Working").to_string();
					set_live(core, agent, |live| {
						if !progress::has_narrated_line(core, agent) {
							live.line = line;
						}
					});
				}
				// the runtime wrote a file: the change is this agent's, in this turn (B.5)
				"file.changed" => {
					if let Some(path) = data["path"].as_str().and_then(|path| core.deck.relative(std::path::Path::new(path)).or_else(|| Some(path.to_string())))
					{
						core.agents.wrote.lock().insert(path.clone(), (agent.to_string(), Some(turn.clone()), now()));
						if let Err(e) = files::took_in(core, &path, &Caller::agent(agent, Some(turn.clone()))) {
							conversations::append(core, agent, &turn, "status", "agent", json!({ "notTaken": path, "why": e.message }));
						}
					}
				}
				_ => {}
			}
		}
		"ask" => {
			let ask = said["ask"].as_str().unwrap_or_default().to_string();
			conversations::append(
				core,
				agent,
				&turn,
				"ask",
				"agent",
				// whose question: the line's helper, or one a runtime put in the detail
				json!({ "ask": ask, "question": said["question"], "choices": said["choices"], "detail": said.get("detail"), "helper": said.get("helper").or_else(|| said["detail"].get("helper")).filter(|helper| helper.is_string()) }),
			);
			set_live(core, agent, |live| {
				live.asks.push(ask.clone());
				live.status = "asking".into();
			});
			progress::asked(core, agent, said["question"].as_str().unwrap_or_default(), said["ask"].as_str());
			let choices: Vec<String> = said["choices"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
			let question = said["question"].as_str().unwrap_or_default();
			let posted = notifications::agent_asked(core, agent, &ask, question, &choices, said.get("detail"));
			// on a task an assistant sent, the assistant hears the question too and may answer it (3.21)
			let approval = said.get("detail").is_some_and(|detail| detail.get("tool").is_some());
			assistants::worker_asked(core, agent, &turn, posted.as_deref(), question, &choices, approval);
		}
		// a question the runtime no longer needs answered (the turn was stopped under it)
		"withdrawn" => {
			let ask = said["ask"].as_str().unwrap_or_default().to_string();
			set_live(core, agent, |live| {
				live.asks.retain(|open| *open != ask);
				if live.asks.is_empty() && live.status == "asking" {
					// a helper's question after the turn ended leaves the agent idle again, not working
					live.status = if live.turn.is_some() { "working" } else { "idle" }.into();
				}
			});
			progress::asked(core, agent, "", None);
			notifications::ask_closed(core, agent, &ask, None);
		}
		"session" => {
			conversations::set_runtime_state(core, agent, |state| state["session"] = said["session"].clone());
		}
		// the runtime began a turn itself: a helper's result came back and the agent goes on (E.2 helpers)
		"begun" => {
			let begun = said["turn"].as_str().filter(|turn| !turn.is_empty()).map(str::to_string).unwrap_or_else(|| format!("r-{}", crate::new_id(6)));
			let why = said["why"].as_str().unwrap_or("It went on by itself").to_string();
			let took = {
				let mut live = core.agents.live.lock();
				let entry = live.entry(agent.to_string()).or_default();
				if entry.turn.is_none() {
					entry.turn = Some(begun.clone());
					true
				} else {
					false
				}
			};
			conversations::append(core, agent, &begun, "status", "agent", json!({ "turn": begun, "begun": why }));
			if took {
				set_live(core, agent, |live| {
					live.status = "working".into();
					live.line = why.clone();
				});
				notifications::agent_resumed(core, agent);
			}
		}
		"done" => {
			// the end of a turn other than the current one (a turn the runtime began while another ran): kept, nothing else changes
			let current_other = current.as_deref().is_some_and(|now| said["turn"].as_str().is_some_and(|ended| !ended.is_empty() && ended != now));
			if current_other {
				conversations::append(
					core,
					agent,
					&turn,
					"usage",
					"agent",
					json!({ "usage": said["usage"], "account": accounts::payer(core, agent), "error": said.get("error") }),
				);
				return;
			}
			let failed = said.get("error").filter(|e| !e.is_null()).cloned();
			conversations::append(
				core,
				agent,
				&turn,
				"usage",
				"agent",
				json!({ "usage": said["usage"], "account": accounts::payer(core, agent), "error": failed }),
			);
			if let Some(session) = said.get("session").filter(|s| s.is_string()) {
				conversations::set_runtime_state(core, agent, |state| state["session"] = session.clone());
			}
			if agent == crate::agents::NARRATOR {
				core.agents.narrator.turn_done(&said["usage"]);
			}
			let stopped = said["stopped"] == true;
			set_live(core, agent, |live| {
				live.turn = None;
				live.asks.clear();
				live.status = if stopped {
					"stopped"
				} else if failed.is_some() {
					"failed"
				} else {
					"idle"
				}
				.into();
				if let Some(error) = failed.as_ref() {
					live.line = error.as_str().map(str::to_string).unwrap_or_else(|| error.to_string());
				} else if !stopped {
					// its helpers may still be at work after the turn
					live.line = helpers_line(&live.helpers);
				}
			});
			// the apps the turn changed are committed, while the task still says what it was for (D.15)
			crate::apps_git::turn_ended(core, agent);
			progress::turn_ended(core, agent, failed.is_none() && !stopped);
			notifications::asks_ended(core, agent);
			if let Some(error) = failed.as_ref().filter(|_| agent != crate::agents::NARRATOR) {
				notifications::agent_stopped(core, agent, &turn, &error.as_str().map(str::to_string).unwrap_or_else(|| error.to_string()));
			}
			assistants::turn_ended(
				core,
				agent,
				&turn,
				if stopped {
					"stopped"
				} else if failed.is_some() {
					"failed"
				} else {
					"done"
				},
			);
			pump(core, agent).await;
		}
		// words added to a turn were read (E.8 recall): they are said where the runtime read them
		"steered" => steered(core, agent, said["steer"].as_str().unwrap_or_default(), &turn),
		// whether words asked back were given back, for whoever asked (agent.recall); or, with no one
		// asking, that its runtime will never read them: they are the next turn instead, held when
		// the turn they were added to was stopped
		"unsteered" => {
			let waiting = said["ask"].as_str().and_then(|ask| core.agents.recall_asks.lock().remove(ask));
			if let Some(waiting) = waiting {
				let _ = waiting.send(said["done"] == true);
			} else if said["ask"].is_null() && said["done"] == true {
				let id = said["steer"].as_str().unwrap_or_default();
				let unread =
					core.agents.live.lock().get(agent).map(|live| live.steers.iter().filter(|steer| steer.id == id).cloned().collect()).unwrap_or_default();
				steers_to_queue(core, agent, unread, said["held"] == true);
				spawn_pump(core, agent);
			}
		}
		kind => abilities::heard(core, agent, kind, &turn, &said).await,
	}
}

/// An agent's runtime ended. A turn in progress is marked failed; the next message starts the
/// runtime anew, resumed from its session.
pub fn runtime_ended(core: &Arc<Core>, agent: &str) {
	let (turn, helpers) = core.agents.live.lock().get(agent).map(|live| (live.turn.clone(), live.helpers.clone())).unwrap_or_default();
	// its helpers went with it: each is told as stopped under the turn that started it
	for helper in &helpers {
		let started = helper["turn"].as_str().unwrap_or_default();
		conversations::append(core, agent, started, "helper", "agent", json!({ "id": helper["id"], "title": helper["title"], "state": "stopped", "summary": "Its runtime stopped" }));
	}
	if !helpers.is_empty() {
		set_live(core, agent, |live| live.helpers.clear());
	}
	// words it had not read went with it: they wait in its queue, held, for the person to let go
	let unread = core.agents.live.lock().get(agent).map(|live| live.steers.clone()).unwrap_or_default();
	steers_to_queue(core, agent, unread, true);
	if let Some(turn) = turn {
		fail(core, agent, &turn, "Its runtime stopped before the turn ended");
	}
}

/// Stops an agent's turn, and holds what was queued behind it until the person lets it go.
pub async fn stop(core: &Arc<Core>, agent: &str, caller: &Caller) {
	// words the agent has not read are not for a turn that is stopped: taken back, they wait held with the queue
	let unread = core.agents.live.lock().get(agent).map(|live| live.steers.clone()).unwrap_or_default();
	let mut back = Vec::new();
	for steer in unread {
		if take_back(core, agent, &steer.id).await {
			back.push(steer);
		}
	}
	steers_to_queue(core, agent, back, true);
	let (turn, queued) = {
		let mut live = core.agents.live.lock();
		let entry = live.entry(agent.to_string()).or_default();
		entry.held = !entry.queue.is_empty();
		(entry.turn.clone(), !entry.queue.is_empty())
	};
	if queued {
		queue_changed(core, agent);
	}
	let Some(turn) = turn else { return };
	conversations::append(
		core,
		agent,
		&turn,
		"status",
		if caller.kind == Who::Agent { "agent" } else { "person" },
		json!({ "turn": turn, "stopped": true, "by": caller.to_json() }),
	);
	let told = core.agents.runtimes.tell(core, agent, &json!({ "type": "stop" })).await;
	let deadline = tokio::time::Instant::now() + STOPS_WITHIN;
	while told.is_ok() && tokio::time::Instant::now() < deadline {
		if core.agents.live.lock().get(agent).is_none_or(|live| live.turn.as_deref() != Some(turn.as_str())) {
			set_live(core, agent, |live| live.status = "stopped".into());
			return;
		}
		tokio::time::sleep(Duration::from_millis(100)).await;
	}
	// it did not end by itself: its runtime goes, and the session resumes on the next message
	core.agents.runtimes.end(core, agent).await;
	conversations::append(core, agent, &turn, "usage", "agent", json!({ "stopped": true }));
	set_live(core, agent, |live| {
		live.turn = None;
		live.asks.clear();
		live.status = "stopped".into();
	});
	progress::turn_ended(core, agent, false);
	notifications::asks_ended(core, agent);
	assistants::turn_ended(core, agent, &turn, "stopped");
}

/// Answers a question an agent's runtime asked.
pub async fn answer(core: &Arc<Core>, agent: &str, ask: &str, value: &Value, caller: &Caller) -> ApiResult<()> {
	let (open, turn) = {
		let live = core.agents.live.lock();
		let entry = live.get(agent);
		(entry.is_some_and(|l| l.asks.iter().any(|a| a == ask)), entry.and_then(|l| l.turn.clone()).unwrap_or_default())
	};
	if !open {
		return Err(ApiError::not_found(format!("the question {ask}: it was answered already, or its turn ended")));
	}
	core.agents.runtimes.tell(core, agent, &json!({ "type": "answer", "ask": ask, "value": value })).await?;
	conversations::append(core, agent, &turn, "answer", "person", json!({ "ask": ask, "value": value, "by": caller.to_json() }));
	set_live(core, agent, |live| {
		live.asks.retain(|a| a != ask);
		if live.asks.is_empty() {
			live.status = if live.turn.is_some() { "working" } else { "idle" }.into();
		}
	});
	progress::asked(core, agent, "", None);
	notifications::ask_closed(core, agent, ask, Some(value));
	Ok(())
}

/// Who wrote a file of the deck in the last two seconds, when an agent's runtime said it did (B.5).
pub fn wrote_lately(core: &Core, path: &str) -> Option<Caller> {
	let mut wrote = core.agents.wrote.lock();
	wrote.retain(|_, (_, _, time)| now().saturating_sub(*time) < 60_000);
	wrote.get(path).filter(|(_, _, time)| now().saturating_sub(*time) <= 2000).map(|(agent, turn, _)| Caller::agent(agent.clone(), turn.clone()))
}

/// The longest a value goes along in a message as it is; a longer one is named with its size.
const SHORT_VALUE: usize = 120;
/// The most the short values together take in a message.
const SHORT_VALUES: usize = 600;

/// What a card or app exposes, as an index for a message about it (E.2): its URL and title, its short
/// values as they are, its longer ones by name and size, and its controls by name. Nothing large is
/// put in the message: the agent reads the rest with state.read when it needs it.
pub(crate) fn exposed_index(url: &str, exposure: &Value, state: &serde_json::Map<String, Value>) -> Value {
	let mut all: Vec<(String, Value)> = state.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
	for (key, value) in exposure["computed"].as_object().into_iter().flatten() {
		all.push((key.clone(), value.clone()));
	}
	let (mut values, mut larger, mut room) = (serde_json::Map::new(), serde_json::Map::new(), SHORT_VALUES);
	for (key, value) in all {
		let size = value.to_string().len();
		if size <= SHORT_VALUE && size <= room {
			room -= size;
			values.insert(key, value);
		} else {
			larger.insert(key, json!(size));
		}
	}
	let controls: Vec<Value> = exposure["controls"].as_object().map(|controls| controls.keys().map(|name| json!(name)).collect()).unwrap_or_default();
	let mut index = json!({ "url": url, "values": values, "larger": larger, "controls": controls });
	if let Some(title) = exposure["title"].as_str() {
		index["title"] = json!(title);
	}
	index
}
