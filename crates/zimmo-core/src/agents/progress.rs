//! The progress story (spec E.4): for each agent, the task it is on, its steps with goal, method,
//! expectation and result, what it made, and its open question.
//!
//! The narrator writes stories with `progress.update`, change by change, so steps keep their ids.
//! An agent may say its own plan first with `progress.plan`. Until either has spoken, the core
//! keeps a plain story of its own from what it sees (the message that started the turn, whether it
//! ended), marked `inferred`, so a bubble always has something true to show.

use crate::agents::{NARRATOR, existing, folder, id_of, set_live, url};
use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, maybe, text};
use crate::{Core, deck, now};
use serde_json::{Value, json};
use std::fs;
use std::sync::Arc;

pub fn bind(table: &mut Table) {
	table.now("progress.read", read);
	table.now("progress.plan", plan);
	table.now("progress.update", update);
}

/// An agent's story, if it has one.
pub fn story(core: &Core, agent: &str) -> Option<Value> {
	fs::read(folder(core, agent).join("progress.json")).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object)
}

fn write(core: &Core, agent: &str, story: &mut Value) {
	story["version"] = json!(1);
	story["agent"] = json!(url(agent));
	story["updated"] = json!(now());
	let _ = fs::write(folder(core, agent).join("progress.json"), deck::pretty(story));
	core.emit("progress.changed", json!({ "story": story }), Some(&url(agent)));
	// the bubble's one line is the current step's title
	let line = current_title(story);
	if !line.is_empty() {
		set_live(core, agent, |live| live.line = line);
	}
}

fn current_title(story: &Value) -> String {
	let current = &story["current"];
	story["steps"].as_array().into_iter().flatten().find(|step| step["id"] == *current).and_then(|step| step["title"].as_str()).unwrap_or_default().to_string()
}

/// True when the agent's bubble line comes from its story rather than from its last tool.
pub fn has_narrated_line(core: &Core, agent: &str) -> bool {
	story(core, agent).is_some_and(|story| story["status"] == "working" && !current_title(&story).is_empty())
}

fn first_line(message: &str) -> String {
	let line = message.lines().find(|line| !line.trim().is_empty()).unwrap_or_default().trim();
	match line.char_indices().nth(90) {
		Some((cut, _)) => format!("{}…", &line[..cut]),
		None => line.to_string(),
	}
}

/// A turn started: with no story at work, the core starts a plain one from the message.
pub fn turn_started(core: &Core, agent: &str, message: &str) {
	if agent == NARRATOR {
		return;
	}
	let mut story = match story(core, agent) {
		Some(mut story) if story["status"] == "working" || story["status"] == "stuck" => {
			story["status"] = json!("working");
			story
		}
		_ => {
			json!({ "task": first_line(message), "status": "working", "current": null, "steps": [], "made": [], "question": null, "relations": [], "inferred": true, "by": "core" })
		}
	};
	write(core, agent, &mut story);
}

/// A turn ended. A story the core inferred ends with it; one that was planned or narrated is left
/// to whoever wrote it, except that a failed turn leaves it stuck.
pub fn turn_ended(core: &Core, agent: &str, well: bool) {
	let Some(mut story) = story(core, agent).filter(|_| agent != NARRATOR) else { return };
	let queued = core.agents.live.lock().get(agent).is_some_and(|live| !live.queue.is_empty());
	if queued && well {
		return;
	}
	let before = story["status"].clone();
	if !well {
		story["status"] = json!("stuck");
	} else if story["inferred"] == true || story["steps"].as_array().is_some_and(|steps| !steps.is_empty() && steps.iter().all(|step| step["status"] == "done"))
	{
		story["status"] = json!("done");
	}
	story["question"] = Value::Null;
	if story["status"] != before {
		write(core, agent, &mut story);
	}
}

/// The agent asked something, or its question was answered (empty text).
pub fn asked(core: &Core, agent: &str, question: &str, ask: Option<&str>) {
	let Some(mut story) = story(core, agent).filter(|_| agent != NARRATOR) else { return };
	let wanted = if question.is_empty() { Value::Null } else { json!({ "text": question, "ask": ask }) };
	if story["question"] != wanted {
		story["question"] = wanted;
		write(core, agent, &mut story);
	}
}

fn read(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	if let Some(agent) = maybe(args, "agent") {
		let id = existing(core, agent)?;
		return Ok(Value::Array(story(core, &id).into_iter().collect()));
	}
	Ok(Value::Array(crate::agents::all(core).iter().filter_map(|agent| story(core, agent["id"].as_str()?)).collect()))
}

/// The fields a step may carry, as the progress card's progress.json names them.
const STEP_FIELDS: &[&str] = &["title", "goal", "method", "expect", "result", "verdict", "status"];

fn check_step(fields: &Value) -> ApiResult<()> {
	if fields.get("status").is_some_and(|s| !matches!(s.as_str(), Some("todo" | "active" | "done"))) {
		return Err(ApiError::bad_args("a step's status is \"todo\", \"active\" or \"done\""));
	}
	if fields.get("verdict").is_some_and(|v| !v.is_null() && !matches!(v.as_str(), Some("held" | "failed"))) {
		return Err(ApiError::bad_args("a step's verdict is \"held\", \"failed\" or null"));
	}
	Ok(())
}

/// An agent says what it is about to do, before it starts.
fn plan(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let agent = caller
		.id
		.clone()
		.filter(|_| caller.kind == Who::Agent)
		.ok_or_else(|| ApiError::refused("progress.plan is an agent's own call: it plans its own work"))?;
	let steps: Vec<Value> = args["steps"]
		.as_array()
		.into_iter()
		.flatten()
		.enumerate()
		.map(|(at, step)| json!({ "id": at + 1, "title": step["title"], "goal": step.get("goal"), "method": step.get("method"), "expect": step.get("expect"), "result": null, "verdict": null, "status": if at == 0 { "active" } else { "todo" } }))
		.collect();
	let made = story(core, &agent).map(|old| old["made"].clone()).filter(Value::is_array).unwrap_or_else(|| json!([]));
	let mut story = json!({ "task": text(args, "task"), "status": "working", "current": if steps.is_empty() { Value::Null } else { json!(1) }, "steps": steps, "made": made, "question": null, "relations": [], "inferred": false, "by": "agent" });
	write(core, &agent, &mut story);
	Ok(story)
}

/// Changes a story step by step. Each change is an object with one key:
/// `setTask`, `setStatus`, `addStep`, `setStep` (with the step's id), `setCurrent`, `addMade`,
/// `setQuestion`, `relate`, `setRange`.
fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let agent = existing(core, text(args, "agent"))?;
	let mut story = story(core, &agent)
		.unwrap_or_else(|| json!({ "task": "", "status": "working", "current": null, "steps": [], "made": [], "question": null, "relations": [] }));
	for key in ["steps", "made", "relations"] {
		if !story[key].is_array() {
			story[key] = json!([]);
		}
	}
	for change in args["changes"].as_array().into_iter().flatten() {
		let (kind, value) = change
			.as_object()
			.and_then(|fields| fields.iter().next())
			.ok_or_else(|| ApiError::bad_args("each change is an object with one key, like { \"addStep\": { \"title\": \"…\" } }"))?;
		match kind.as_str() {
			"setTask" => story["task"] = json!(value.as_str().ok_or_else(|| ApiError::bad_args("setTask takes the task's title"))?),
			"setStatus" => {
				if !matches!(value.as_str(), Some("working" | "done" | "stuck")) {
					return Err(ApiError::bad_args("a story's status is \"working\", \"done\" or \"stuck\""));
				}
				story["status"] = value.clone();
			}
			"addStep" => {
				check_step(value)?;
				let id = story["steps"].as_array().into_iter().flatten().filter_map(|step| step["id"].as_u64()).max().unwrap_or(0) + 1;
				let mut step = json!({ "id": id, "title": value["title"].as_str().ok_or_else(|| ApiError::bad_args("a step needs a title"))?, "result": null, "verdict": null, "status": "todo" });
				for field in STEP_FIELDS.iter().filter(|field| value.get(**field).is_some()) {
					step[*field] = value[*field].clone();
				}
				if let Some(steps) = story["steps"].as_array_mut() {
					steps.push(step);
				}
			}
			"setStep" => {
				check_step(value)?;
				let id = &value["id"];
				let step = story["steps"]
					.as_array_mut()
					.and_then(|steps| steps.iter_mut().find(|step| step["id"] == *id))
					.ok_or_else(|| ApiError::not_found(format!("the step {id}")))?;
				for field in STEP_FIELDS.iter().filter(|field| value.get(**field).is_some()) {
					step[*field] = value[*field].clone();
				}
			}
			"setCurrent" => {
				if !value.is_null() && !story["steps"].as_array().is_some_and(|steps| steps.iter().any(|step| step["id"] == *value)) {
					return Err(ApiError::not_found(format!("the step {value}")));
				}
				story["current"] = value.clone();
				// the current step is the active one; those before it that were active are done
				for step in story["steps"].as_array_mut().into_iter().flatten() {
					if step["id"] == *value {
						step["status"] = json!("active");
					} else if step["status"] == "active" {
						step["status"] = json!("done");
					}
				}
			}
			"addMade" => {
				let made_url = value["url"].as_str().ok_or_else(|| ApiError::bad_args("addMade takes { url, title? }"))?;
				let title =
					value["title"].as_str().map(str::to_string).or_else(|| crate::canvas::links::resolve(core, made_url)["title"].as_str().map(str::to_string));
				if let Some(made) = story["made"].as_array_mut().filter(|made| !made.iter().any(|one| one["url"] == made_url)) {
					made.push(json!({ "url": made_url, "title": title }));
				}
			}
			"setQuestion" => story["question"] = value.clone(),
			"relate" => {
				let other = url(&id_of(value["agent"].as_str().ok_or_else(|| ApiError::bad_args("relate takes { agent, relation }"))?));
				if let Some(relations) = story["relations"].as_array_mut() {
					relations.retain(|relation| relation["agent"] != other.as_str());
					if let Some(relation) = value["relation"].as_str().filter(|r| !r.is_empty()) {
						relations.push(json!({ "agent": other, "relation": relation }));
					}
				}
			}
			"setRange" => story["range"] = value.clone(),
			other => {
				return Err(ApiError::bad_args(format!(
					"{other} is not a change: setTask, setStatus, addStep, setStep, setCurrent, addMade, setQuestion and relate are"
				)));
			}
		}
	}
	// someone has now told this story: it is no longer the core's own guess
	story["inferred"] = json!(false);
	story["by"] = json!(match (caller.kind, caller.id.as_deref()) {
		(Who::Agent, Some(NARRATOR)) => "narrator",
		(Who::Agent, _) => "agent",
		_ => "person",
	});
	write(core, &agent, &mut story);
	Ok(story)
}
