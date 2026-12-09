//! An agent's turns: a message in, the runtime's events out, one turn at a time with the rest
//! queued behind it (spec E.1, E.2).
//!
//! A turn starts with a status event and ends with usage. Between them come the runtime's events,
//! each written to the conversation as it arrives; a question waits for `agent.answer`.

use crate::agents::{conversations, progress, set_live};
use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::urls::Url;
use crate::{Core, files, now};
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

/// How long a stopped turn has to end by itself before its runtime is ended for it.
const STOPS_WITHIN: Duration = Duration::from_secs(5);

/// Queues a message for an agent and answers the turn it will be. The turn starts at once when
/// the agent is idle.
pub fn send(core: &Arc<Core>, agent: &str, waiting: Waiting) -> ApiResult<String> {
	if waiting.message.trim().is_empty() {
		return Err(ApiError::bad_args("a message needs words"));
	}
	let state = conversations::set_runtime_state(core, agent, |state| state["turns"] = json!(state["turns"].as_u64().unwrap_or(0) + 1));
	let turn = format!("u{}", state["turns"]);
	core.agents.live.lock().entry(agent.to_string()).or_default().queue.push_back((turn.clone(), waiting));
	let (core, agent) = (core.clone(), agent.to_string());
	tokio::spawn(async move { pump(&core, &agent).await });
	Ok(turn)
}

/// Starts the next waiting turn when none is in progress.
async fn pump(core: &Arc<Core>, agent: &str) {
	let next = {
		let mut live = core.agents.live.lock();
		let entry = live.entry(agent.to_string()).or_default();
		if entry.turn.is_some() {
			return;
		}
		let next = entry.queue.pop_front();
		if let Some((turn, _)) = &next {
			entry.turn = Some(turn.clone());
		}
		next
	};
	let Some((turn, waiting)) = next else { return };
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
	progress::turn_started(core, agent, &waiting.message);
	// what a card or app exposes goes along when the message is about one
	let exposed = waiting.subject.as_deref().and_then(|subject| match Url::parse(subject).whole() {
		holder @ (Url::Card { .. } | Url::App { .. }) => {
			let mut exposure = core.exposures.reported(&holder.to_string()).unwrap_or_else(|| json!({}));
			exposure["state"] = core.cards.with(core, &holder, |open| Ok(Value::Object(open.history.state()))).unwrap_or(Value::Null);
			Some(exposure)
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
			if !matches!(kind, "message" | "tool.call" | "tool.result" | "file.changed" | "status") {
				return;
			}
			let data = said.get("data").cloned().unwrap_or(Value::Null);
			conversations::append(core, agent, &turn, kind, "agent", data.clone());
			match kind {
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
				json!({ "ask": ask, "question": said["question"], "choices": said["choices"], "detail": said.get("detail") }),
			);
			set_live(core, agent, |live| {
				live.asks.push(ask);
				live.status = "asking".into();
			});
			progress::asked(core, agent, said["question"].as_str().unwrap_or_default(), said["ask"].as_str());
		}
		// a question the runtime no longer needs answered (the turn was stopped under it)
		"withdrawn" => {
			let ask = said["ask"].as_str().unwrap_or_default().to_string();
			set_live(core, agent, |live| {
				live.asks.retain(|open| *open != ask);
				if live.asks.is_empty() && live.status == "asking" {
					live.status = "working".into();
				}
			});
			progress::asked(core, agent, "", None);
		}
		"session" => {
			conversations::set_runtime_state(core, agent, |state| state["session"] = said["session"].clone());
		}
		"done" => {
			let failed = said.get("error").filter(|e| !e.is_null()).cloned();
			conversations::append(core, agent, &turn, "usage", "agent", json!({ "usage": said["usage"], "error": failed }));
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
					live.line = String::new();
				}
			});
			progress::turn_ended(core, agent, failed.is_none() && !stopped);
			pump(core, agent).await;
		}
		_ => {}
	}
}

/// An agent's runtime ended. A turn in progress is marked failed; the next message starts the
/// runtime anew, resumed from its session.
pub fn runtime_ended(core: &Arc<Core>, agent: &str) {
	let turn = core.agents.live.lock().get(agent).and_then(|live| live.turn.clone());
	if let Some(turn) = turn {
		fail(core, agent, &turn, "Its runtime stopped before the turn ended");
	}
}

/// Stops an agent's turn, and drops what was queued behind it.
pub async fn stop(core: &Arc<Core>, agent: &str, caller: &Caller) {
	let turn = {
		let mut live = core.agents.live.lock();
		let entry = live.entry(agent.to_string()).or_default();
		entry.queue.clear();
		entry.turn.clone()
	};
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
	core.agents.runtimes.end(agent).await;
	conversations::append(core, agent, &turn, "usage", "agent", json!({ "stopped": true }));
	set_live(core, agent, |live| {
		live.turn = None;
		live.asks.clear();
		live.status = "stopped".into();
	});
	progress::turn_ended(core, agent, false);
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
			live.status = "working".into();
		}
	});
	progress::asked(core, agent, "", None);
	Ok(())
}

/// Who wrote a file of the deck in the last two seconds, when an agent's runtime said it did (B.5).
pub fn wrote_lately(core: &Core, path: &str) -> Option<Caller> {
	let mut wrote = core.agents.wrote.lock();
	wrote.retain(|_, (_, _, time)| now().saturating_sub(*time) < 60_000);
	wrote.get(path).filter(|(_, _, time)| now().saturating_sub(*time) <= 2000).map(|(agent, turn, _)| Caller::agent(agent.clone(), turn.clone()))
}
