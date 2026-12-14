//! Tasks and their reports (spec E.4): what the person asked, the agents that worked on it, what it
//! found, its steps (goal, method, expectation, result) each with one picture, what it made, and its
//! open question. Progress follows tasks, not agents: one task can pass from agent to agent, and the
//! Progress app lists tasks (3.7).
//!
//! A task starts with what was asked: a message from the person, a card or an app starts a new one
//! unless the agent's own task is still open, when the message goes on with it; a message from
//! another agent brings the agent onto that agent's task. Each task is a file, `.zc/tasks/<id>.json`;
//! each agent's runtime state names the task it is on now.
//!
//! The narrator writes reports with `progress.update`, change by change, so steps keep their ids; an
//! agent may say its own plan first with `progress.plan`. Until either has spoken, the core keeps a
//! plain report of its own from what it sees, marked `inferred`, so a bubble always has something
//! true to show. A task that ends is put in the notification center with its finding (B.9).

use crate::agents::{NARRATOR, conversations, existing, folder, id_of, set_live, turns::Waiting, url};
use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, count, maybe, text};
use crate::{Core, deck, new_id, now};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

pub fn bind(table: &mut Table) {
	table.now("progress.read", read);
	table.now("progress.plan", plan);
	table.now("progress.update", update);
}

fn tasks_folder(core: &Core) -> PathBuf {
	core.deck.own().join("tasks")
}

fn task_file(core: &Core, id: &str) -> Option<PathBuf> {
	// an id is "t_" and letters and digits: anything else names no file
	(id.len() > 2 && id.starts_with("t_") && id[2..].chars().all(|c| c.is_ascii_alphanumeric())).then(|| tasks_folder(core).join(format!("{id}.json")))
}

/// A task, if there is one of that id.
pub fn task(core: &Core, id: &str) -> Option<Value> {
	fs::read(task_file(core, id)?).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object)
}

/// Every task, newest change first.
pub fn all_tasks(core: &Core) -> Vec<Value> {
	let mut out: Vec<Value> = fs::read_dir(tasks_folder(core))
		.into_iter()
		.flatten()
		.flatten()
		.filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
		.filter_map(|entry| fs::read(entry.path()).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()))
		.filter(Value::is_object)
		.collect();
	out.sort_by_key(|task| std::cmp::Reverse(task["updated"].as_u64().unwrap_or(0)));
	out
}

fn open(task: &Value) -> bool {
	matches!(task["status"].as_str(), Some("working" | "stuck"))
}

/// The id of the task an agent is on now. An agent from before tasks has its story made into one.
pub fn current_task(core: &Core, agent: &str) -> Option<String> {
	if let Some(id) = conversations::runtime_state(core, agent)["task"].as_str().filter(|id| task(core, id).is_some()) {
		return Some(id.to_string());
	}
	// the story an agent kept before tasks: it becomes the agent's task, once
	let old = folder(core, agent).join("progress.json");
	let mut made = fs::read(&old).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object)?;
	let id = format!("t_{}", new_id(10));
	made["id"] = json!(id);
	made["agent"] = json!(url(agent));
	made["agents"] = json!([url(agent)]);
	made["started"] = made["updated"].clone();
	write(core, &mut made);
	conversations::set_runtime_state(core, agent, |state| state["task"] = json!(id));
	let _ = fs::remove_file(old);
	Some(id)
}

/// The task an agent is on now, if it has one: what its bubble and its presence tell.
pub fn story(core: &Core, agent: &str) -> Option<Value> {
	current_task(core, agent).and_then(|id| task(core, &id))
}

/// Writes a task, tells the pages, sets the bubbles of the agents on it, and puts a task that just
/// ended in the notification center.
fn write(core: &Core, task: &mut Value) {
	let id = task["id"].as_str().unwrap_or_default().to_string();
	let Some(path) = task_file(core, &id) else { return };
	let was = fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).unwrap_or(Value::Null);
	task["version"] = json!(2);
	task["updated"] = json!(now());
	if task["started"].is_null() {
		task["started"] = task["updated"].clone();
	}
	let _ = fs::create_dir_all(tasks_folder(core));
	let _ = fs::write(&path, deck::pretty(task));
	core.emit("progress.changed", json!({ "task": task }), task["agent"].as_str());
	// each agent on it whose task this is now has the current step as its one line
	let line = current_title(task);
	if !line.is_empty() {
		for agent in task["agents"].as_array().into_iter().flatten().filter_map(Value::as_str).map(id_of) {
			if conversations::runtime_state(core, &agent)["task"].as_str() == Some(id.as_str()) {
				let line = line.clone();
				set_live(core, &agent, |live| live.line = line);
			}
		}
	}
	// a task that ended is in the notification center, and stays as its report says it now
	// a task made already over (an agent's story from before tasks) is not news
	let told = was.is_object() && ["status", "title", "finding", "hero", "task"].iter().any(|key| was[*key] != task[*key]);
	if task["status"] == "done" && told {
		crate::notifications::task_done(core, task);
	}
}

fn current_title(task: &Value) -> String {
	let current = &task["current"];
	task["steps"].as_array().into_iter().flatten().find(|step| step["id"] == *current).and_then(|step| step["title"].as_str()).unwrap_or_default().to_string()
}

/// True when the agent's bubble line comes from its task's report rather than from its last tool.
pub fn has_narrated_line(core: &Core, agent: &str) -> bool {
	story(core, agent).is_some_and(|task| task["status"] == "working" && !current_title(&task).is_empty())
}

/// The most a task's title holds: a few words naming what it is for (spec 3.7).
const TITLE: usize = 40;

/// A task's title: its first line, cut on a word past `TITLE` characters.
fn title(named: &str) -> String {
	let line = first_line(named);
	if line.chars().count() <= TITLE {
		return line;
	}
	let cut: String = line.chars().take(TITLE).collect();
	let words = cut.rfind(' ').filter(|at| *at > TITLE / 2).map_or(cut.as_str(), |at| &cut[..at]);
	format!("{}…", words.trim_end_matches([',', ';', ':', ' ']))
}

fn first_line(message: &str) -> String {
	let line = message.lines().find(|line| !line.trim().is_empty()).unwrap_or_default().trim();
	match line.char_indices().nth(90) {
		Some((cut, _)) => format!("{}…", &line[..cut]),
		None => line.to_string(),
	}
}

/// A new task with an agent, started by what was asked.
fn start(core: &Core, agent: &str, asked: &str, from: Value) -> Value {
	let id = format!("t_{}", new_id(10));
	let mut task = json!({
		"id": id, "task": first_line(asked), "title": null, "finding": null, "hero": null, "status": "working", "agent": url(agent), "agents": [url(agent)],
		"current": null, "steps": [], "made": [], "question": null, "relations": [], "inferred": true, "by": "core", "from": from,
	});
	write(core, &mut task);
	conversations::set_runtime_state(core, agent, |state| state["task"] = json!(id));
	task
}

/// What started a turn, as a task keeps it.
fn from_of(caller: &Caller) -> Value {
	match caller.kind {
		Who::Agent => json!({ "kind": "agent", "url": caller.id.as_deref().map(url) }),
		Who::Card => json!({ "kind": "card", "url": caller.url }),
		Who::App => json!({ "kind": "app", "url": caller.url }),
		_ => json!({ "kind": "message" }),
	}
}

/// A turn started: the agent goes on with its open task, joins the task of the agent that asked
/// it, or starts a new one.
pub fn turn_started(core: &Core, agent: &str, waiting: &Waiting) {
	// the narrator writes stories, and an assistant routes work: neither has tasks of its own (3.21)
	if agent == NARRATOR || super::assistants::is_assistant(core, agent) {
		return;
	}
	let from_assistant = &waiting.more["assistant"];
	// an assistant's question starts no work
	if from_assistant["ask"].is_string() {
		return;
	}
	// a task an assistant sent is a task of its own, as if the person had sent it, never a part of another
	if from_assistant["plan"].is_string() {
		let from = json!({ "kind": "assistant", "url": from_assistant["agent"].as_str().map(url) });
		// a turn of its own (one added to a running turn does not start here): the task's title is its third line
		let title = waiting.message.lines().nth(2).filter(|line| !line.trim().is_empty()).unwrap_or(&waiting.message);
		start(core, agent, title, from);
		return;
	}
	// a message from another agent brings this one onto that agent's task
	let handed = (waiting.caller.kind == Who::Agent)
		.then(|| waiting.caller.id.clone())
		.flatten()
		.filter(|other| other != NARRATOR && other != agent)
		.and_then(|other| story(core, &other))
		.filter(open);
	if let Some(mut task) = handed {
		let me = url(agent);
		if let Some(agents) = task["agents"].as_array_mut().filter(|agents| !agents.iter().any(|a| a == me.as_str())) {
			agents.push(json!(me));
		}
		task["agent"] = json!(me);
		task["status"] = json!("working");
		let id = task["id"].as_str().unwrap_or_default().to_string();
		conversations::set_runtime_state(core, agent, |state| state["task"] = json!(id));
		write(core, &mut task);
		return;
	}
	match story(core, agent).filter(open) {
		Some(mut task) => {
			task["status"] = json!("working");
			task["agent"] = json!(url(agent));
			write(core, &mut task);
		}
		None if waiting.caller.kind == Who::Core => {}
		None => {
			start(core, agent, &waiting.message, from_of(&waiting.caller));
		}
	}
}

/// A turn ended. A task the core inferred ends with it; one that was planned or narrated is left to
/// whoever wrote it, except that a failed turn leaves it stuck.
pub fn turn_ended(core: &Core, agent: &str, well: bool) {
	let Some(mut task) = story(core, agent).filter(|_| agent != NARRATOR) else { return };
	let queued = core.agents.live.lock().get(agent).is_some_and(|live| !live.queue.is_empty());
	if queued && well {
		return;
	}
	// another agent on the task is still at it: the task is not over with this one's turn
	let id = task["id"].as_str().unwrap_or_default().to_string();
	let others_at_it = task["agents"].as_array().into_iter().flatten().filter_map(Value::as_str).map(id_of).filter(|other| other != agent).any(|other| {
		conversations::runtime_state(core, &other)["task"].as_str() == Some(id.as_str())
			&& core.agents.live.lock().get(&other).is_some_and(|live| live.turn.is_some() || !live.queue.is_empty())
	});
	if others_at_it && well {
		return;
	}
	let before = task["status"].clone();
	if !well {
		task["status"] = json!("stuck");
	} else if task["inferred"] == true || task["steps"].as_array().is_some_and(|steps| !steps.is_empty() && steps.iter().all(|step| step["status"] == "done")) {
		task["status"] = json!("done");
	}
	let asked = !task["question"].is_null();
	task["question"] = Value::Null;
	if task["status"] != before || asked {
		write(core, &mut task);
	}
}

/// The agent asked something, or its question was answered (empty text).
pub fn asked(core: &Core, agent: &str, question: &str, ask: Option<&str>) {
	let Some(mut task) = story(core, agent).filter(|_| agent != NARRATOR) else { return };
	let wanted = if question.is_empty() { Value::Null } else { json!({ "text": question, "ask": ask, "agent": url(agent) }) };
	if task["question"] != wanted {
		task["question"] = wanted;
		write(core, &mut task);
	}
}

fn read(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	if let Some(id) = maybe(args, "task") {
		return Ok(Value::Array(task(core, id).into_iter().collect()));
	}
	let agent = maybe(args, "agent").map(|agent| existing(core, agent)).transpose()?;
	// an agent from before tasks has its story made into one first: the one asked about, or every one
	match &agent {
		Some(agent) => {
			current_task(core, agent);
		}
		None => {
			for one in crate::agents::all(core) {
				if let Some(id) = one["id"].as_str() {
					current_task(core, id);
				}
			}
		}
	}
	let limit = count(args, "limit").unwrap_or(100);
	let out: Vec<Value> = all_tasks(core)
		.into_iter()
		.filter(|task| agent.as_ref().is_none_or(|agent| task["agents"].as_array().is_some_and(|agents| agents.iter().any(|a| a == url(agent).as_str()))))
		.take(limit)
		.collect();
	Ok(Value::Array(out))
}

/// The fields a step may carry, as the progress card's progress.json names them.
const STEP_FIELDS: &[&str] = &["title", "goal", "method", "expect", "result", "verdict", "status", "picture", "agent"];

fn check_step(fields: &Value) -> ApiResult<()> {
	if fields.get("status").is_some_and(|s| !matches!(s.as_str(), Some("todo" | "active" | "done"))) {
		return Err(ApiError::bad_args("a step's status is \"todo\", \"active\" or \"done\""));
	}
	if fields.get("verdict").is_some_and(|v| !v.is_null() && !matches!(v.as_str(), Some("held" | "failed"))) {
		return Err(ApiError::bad_args("a step's verdict is \"held\", \"failed\" or null"));
	}
	if let Some(picture) = fields.get("picture").filter(|p| !p.is_null()) {
		check_picture(picture)?;
	}
	Ok(())
}

/// A picture is one of the kinds the page draws, with what that kind needs (spec E.4).
fn check_picture(picture: &Value) -> ApiResult<()> {
	let needs: &[&str] = match picture["kind"].as_str() {
		Some("checks") => &["passed", "runs"],
		Some("diff") => &["files"],
		Some("chart") => &["labels", "values"],
		Some("sources") => &["items"],
		Some("item" | "image") => &["url"],
		Some("progress") => &["done", "of"],
		Some("quote") => &["text"],
		Some("html") => &["html"],
		_ => return Err(ApiError::bad_args("a picture's kind is html, checks, diff, chart, sources, item, image, progress or quote")),
	};
	if let Some(missing) = needs.iter().find(|field| picture.get(**field).is_none_or(Value::is_null)) {
		return Err(ApiError::bad_args(format!("a {} picture needs {missing}", picture["kind"].as_str().unwrap_or_default())));
	}
	if picture["kind"] == "html" {
		let html = picture["html"].as_str().ok_or_else(|| ApiError::bad_args("an html picture's html is text"))?;
		if html.len() > super::templates::MOST {
			return Err(ApiError::bad_args(format!("an html picture holds at most {} KB", super::templates::MOST / 1000)));
		}
	}
	if picture.get("caption").is_some_and(|caption| !caption.is_null() && caption.as_str().is_none_or(|words| words.chars().count() > 300)) {
		return Err(ApiError::bad_args("a picture's caption is text of up to 300 characters"));
	}
	if picture["kind"] == "chart" && picture["labels"].as_array().map(Vec::len) != picture["values"].as_array().map(Vec::len) {
		return Err(ApiError::bad_args("a chart has one value for each label"));
	}
	Ok(())
}

/// An agent says what it is about to do on its task, before it starts.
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
		.map(|(at, step)| json!({ "id": at + 1, "title": step["title"], "goal": step.get("goal"), "method": step.get("method"), "expect": step.get("expect"), "result": null, "verdict": null, "status": if at == 0 { "active" } else { "todo" }, "agent": url(&agent) }))
		.collect();
	let mut task = story(core, &agent).filter(open).unwrap_or_else(|| start(core, &agent, text(args, "task"), json!({ "kind": "agent", "url": url(&agent) })));
	task["task"] = json!(text(args, "task"));
	task["status"] = json!("working");
	task["current"] = if steps.is_empty() { Value::Null } else { json!(1) };
	task["steps"] = Value::Array(steps);
	task["inferred"] = json!(false);
	task["by"] = json!("agent");
	write(core, &mut task);
	Ok(task)
}

/// Changes a task's report step by step. Each change is an object with one key: `setTask`,
/// `setTitle`, `setFinding`, `setStatus`, `addStep`, `setStep` (with the step's id), `setCurrent`, `addMade`,
/// `setQuestion`, `setPicture` (a step's, or the task's own with no step), `relate`, `setRange`.
fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let mut task = match (maybe(args, "task"), maybe(args, "agent")) {
		(Some(id), _) => task(core, id).ok_or_else(|| ApiError::not_found(format!("the task {id}")))?,
		(None, Some(agent)) => {
			let agent = existing(core, agent)?;
			story(core, &agent).unwrap_or_else(|| start(core, &agent, "", json!({ "kind": "message" })))
		}
		(None, None) => return Err(ApiError::bad_args("name the task by its id, or the agent whose task it is now")),
	};
	for key in ["steps", "made", "relations", "agents"] {
		if !task[key].is_array() {
			task[key] = json!([]);
		}
	}
	let lead = task["agent"].clone();
	for change in args["changes"].as_array().into_iter().flatten() {
		let (kind, value) = change
			.as_object()
			.and_then(|fields| fields.iter().next())
			.ok_or_else(|| ApiError::bad_args("each change is an object with one key, like { \"addStep\": { \"title\": \"…\" } }"))?;
		match kind.as_str() {
			"setTask" => task["task"] = json!(value.as_str().ok_or_else(|| ApiError::bad_args("setTask takes what was asked"))?),
			"setTitle" => {
				let named = value.as_str().ok_or_else(|| ApiError::bad_args("setTitle takes the task's name: what it is for, in a few words"))?;
				task["title"] = json!(title(named));
			}
			"setFinding" => {
				let finding = value.as_str().ok_or_else(|| ApiError::bad_args("setFinding takes one sentence: what the work found or did"))?;
				task["finding"] = json!(first_line(finding));
			}
			"setStatus" => {
				if !matches!(value.as_str(), Some("working" | "done" | "stuck" | "dropped")) {
					return Err(ApiError::bad_args("a task's status is \"working\", \"done\", \"stuck\" or \"dropped\""));
				}
				task["status"] = value.clone();
			}
			"addStep" => {
				check_step(value)?;
				let id = task["steps"].as_array().into_iter().flatten().filter_map(|step| step["id"].as_u64()).max().unwrap_or(0) + 1;
				let mut step = json!({ "id": id, "title": value["title"].as_str().ok_or_else(|| ApiError::bad_args("a step needs a title"))?, "result": null, "verdict": null, "status": "todo", "agent": lead });
				for field in STEP_FIELDS.iter().filter(|field| value.get(**field).is_some()) {
					step[*field] = value[*field].clone();
				}
				if let Some(steps) = task["steps"].as_array_mut() {
					steps.push(step);
				}
			}
			"setStep" => {
				check_step(value)?;
				let id = &value["id"];
				let step = task["steps"]
					.as_array_mut()
					.and_then(|steps| steps.iter_mut().find(|step| step["id"] == *id))
					.ok_or_else(|| ApiError::not_found(format!("the step {id}")))?;
				for field in STEP_FIELDS.iter().filter(|field| value.get(**field).is_some()) {
					step[*field] = value[*field].clone();
				}
			}
			"setPicture" => {
				let picture = value.get("picture").cloned().unwrap_or(Value::Null);
				if !picture.is_null() {
					check_picture(&picture)?;
				}
				match value.get("step").filter(|step| !step.is_null()) {
					Some(id) => {
						let step = task["steps"]
							.as_array_mut()
							.and_then(|steps| steps.iter_mut().find(|step| step["id"] == *id))
							.ok_or_else(|| ApiError::not_found(format!("the step {id}")))?;
						step["picture"] = picture;
					}
					None => task["hero"] = picture,
				}
			}
			"setCurrent" => {
				if !value.is_null() && !task["steps"].as_array().is_some_and(|steps| steps.iter().any(|step| step["id"] == *value)) {
					return Err(ApiError::not_found(format!("the step {value}")));
				}
				task["current"] = value.clone();
				// the current step is the active one; those before it that were active are done
				for step in task["steps"].as_array_mut().into_iter().flatten() {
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
				if let Some(made) = task["made"].as_array_mut().filter(|made| !made.iter().any(|one| one["url"] == made_url)) {
					made.push(json!({ "url": made_url, "title": title }));
				}
			}
			"setQuestion" => task["question"] = value.clone(),
			"relate" => {
				let other = url(&id_of(value["agent"].as_str().ok_or_else(|| ApiError::bad_args("relate takes { agent, relation }"))?));
				if let Some(relations) = task["relations"].as_array_mut() {
					relations.retain(|relation| relation["agent"] != other.as_str());
					if let Some(relation) = value["relation"].as_str().filter(|r| !r.is_empty()) {
						relations.push(json!({ "agent": other, "relation": relation }));
					}
				}
			}
			"setRange" => task["range"] = value.clone(),
			other => {
				return Err(ApiError::bad_args(format!(
					"{other} is not a change: setTask, setFinding, setStatus, addStep, setStep, setCurrent, addMade, setQuestion, setPicture and relate are"
				)));
			}
		}
	}
	// someone has now told this report: it is no longer the core's own guess
	task["inferred"] = json!(false);
	task["by"] = json!(match (caller.kind, caller.id.as_deref()) {
		(Who::Agent, Some(NARRATOR)) => "narrator",
		(Who::Agent, _) => "agent",
		_ => "person",
	});
	write(core, &mut task);
	Ok(task)
}

#[cfg(test)]
mod title_tests {
	use super::title;

	#[test]
	fn a_title_is_cut_on_a_word_past_its_length() {
		assert_eq!(title("Grade 5 class deck, cartoon style"), "Grade 5 class deck, cartoon style");
		let long = title("The grade 5 deck is now cartoon stickers; about 7 of 18 pages are checked");
		assert!(long.chars().count() <= 41 && long.ends_with('…') && !long.contains(";…"), "{long}");
		assert_eq!(title("First line\nand more"), "First line");
	}
}
