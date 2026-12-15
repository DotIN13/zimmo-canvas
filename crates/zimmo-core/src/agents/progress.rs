//! Tasks and their reports (spec E.4): what the person asked, the agents that worked on it, what it
//! found, its steps (goal, method, expectation, result) each with one picture, what it made, and its
//! open question. Progress follows tasks, not agents: one task can pass from agent to agent, and the
//! Progress app lists tasks (3.7).
//!
//! Only a report makes a task, and reports are the narrator's to write, with `progress.update`. The
//! core adds none. What it keeps by itself is a note of what an agent was asked and whether that
//! work is over, in `.zc/asked/<id>.json`: never listed, and gone once the agent is asked something
//! else. The first report on it makes it a task, with the same id, in `.zc/tasks/<id>.json`.
//!
//! A message goes on with the agent's work while that is open, and starts a new note once it is
//! over; a message from another agent brings the agent onto that agent's work. Each agent's runtime
//! state names the note or the task it is on. A task that ends is put in the notification center
//! with its finding (B.9).

use crate::agents::{NARRATOR, assistants, changed, conversations, existing, folder, id_of, set_live, shown, turns::Waiting, url};
use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, count, maybe, text};
use crate::{Core, deck, new_id, now};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub fn bind(table: &mut Table) {
	table.now("progress.read", read);
	table.now("progress.plan", plan);
	table.now("progress.update", update);
}

fn tasks_folder(core: &Core) -> PathBuf {
	core.deck.own().join("tasks")
}

fn notes_folder(core: &Core) -> PathBuf {
	core.deck.own().join("asked")
}

/// The file of an id in one of the two folders. An id is "t_" and letters and digits: anything else names no file.
fn file(folder: PathBuf, id: &str) -> Option<PathBuf> {
	(id.len() > 2 && id.starts_with("t_") && id[2..].chars().all(|c| c.is_ascii_alphanumeric())).then(|| folder.join(format!("{id}.json")))
}

fn read_file(path: &Path) -> Option<Value> {
	fs::read(path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object)
}

/// A task, if there is one of that id.
pub fn task(core: &Core, id: &str) -> Option<Value> {
	read_file(&file(tasks_folder(core), id)?)
}

/// What was asked of an agent and is not a task: no report has been written on it.
fn note(core: &Core, id: &str) -> Option<Value> {
	read_file(&file(notes_folder(core), id)?)
}

/// Every task, newest change first.
pub fn all_tasks(core: &Core) -> Vec<Value> {
	let mut out: Vec<Value> = fs::read_dir(tasks_folder(core))
		.into_iter()
		.flatten()
		.flatten()
		.filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
		.filter_map(|entry| read_file(&entry.path()))
		.collect();
	out.sort_by_key(|task| std::cmp::Reverse(task["updated"].as_u64().unwrap_or(0)));
	out
}

fn open(task: &Value) -> bool {
	matches!(task["status"].as_str(), Some("working" | "stuck"))
}

/// The id of the work an agent is on: a task's or a note's.
fn work_id(core: &Core, agent: &str) -> Option<String> {
	conversations::runtime_state(core, agent)["task"].as_str().map(str::to_string)
}

/// What an agent is on now, or did last: its task, else the note of what it was asked.
pub fn at_hand(core: &Core, agent: &str) -> Option<Value> {
	let id = work_id(core, agent)?;
	task(core, &id).or_else(|| note(core, &id))
}

/// The task an agent is on now, if a report has made it one.
pub fn story(core: &Core, agent: &str) -> Option<Value> {
	task(core, &work_id(core, agent)?)
}

pub fn current_task(core: &Core, agent: &str) -> Option<String> {
	story(core, agent).and_then(|task| task["id"].as_str().map(str::to_string))
}

/// What an agent's record tells of its work (E.1): enough for its face to say it is at it, or that
/// it finished, whether or not there is a report to read.
pub(crate) fn work_of(core: &Core, agent: &str) -> Value {
	let Some(work) = at_hand(core, agent) else { return Value::Null };
	json!({ "id": work["id"], "asked": work["task"], "status": work["status"], "started": work["started"], "updated": work["updated"] })
}

/// Puts an agent on a task or a note. The note it leaves goes, unless another agent is still on it.
fn put_on(core: &Core, agent: &str, id: &str) {
	leave(core, agent);
	conversations::set_runtime_state(core, agent, |state| state["task"] = json!(id));
}

/// Takes an agent off what it is on; a note nobody is on any more is deleted.
pub(crate) fn leave(core: &Core, agent: &str) {
	let Some(id) = work_id(core, agent) else { return };
	conversations::set_runtime_state(core, agent, |state| state["task"] = Value::Null);
	if note(core, &id).is_some_and(|note| on_it(core, &note).is_empty())
		&& let Some(path) = file(notes_folder(core), &id)
	{
		let _ = fs::remove_file(path);
	}
}

/// The agents whose work this is now, of those that have been on it.
fn on_it(core: &Core, work: &Value) -> Vec<String> {
	let id = work["id"].as_str();
	work["agents"]
		.as_array()
		.into_iter()
		.flatten()
		.filter_map(Value::as_str)
		.map(id_of)
		.filter(|agent| id.is_some() && work_id(core, agent).as_deref() == id)
		.collect()
}

/// Keeps what changed of an agent's work where it is: in its task, else in the note.
fn keep(core: &Core, work: &mut Value) {
	let id = work["id"].as_str().unwrap_or_default().to_string();
	if task(core, &id).is_some() {
		return write(core, work);
	}
	let Some(path) = file(notes_folder(core), &id) else { return };
	let was = read_file(&path);
	stamp(work);
	let _ = fs::create_dir_all(notes_folder(core));
	let _ = fs::write(&path, deck::pretty(work));
	tell_agents(core, was.as_ref(), work);
}

fn stamp(work: &mut Value) {
	work["version"] = json!(2);
	work["updated"] = json!(now());
	if work["started"].is_null() {
		work["started"] = work["updated"].clone();
	}
	// when it was over, for as long as it is
	if open(work) {
		work["ended"] = Value::Null;
	} else if work["ended"].is_null() {
		work["ended"] = work["updated"].clone();
	}
}

/// The agents on it are told on when what their records say of it differs, and have its current step as their one line.
fn tell_agents(core: &Core, was: Option<&Value>, work: &Value) {
	let differs = was.is_none_or(|was| was["status"] != work["status"] || was["task"] != work["task"]);
	let line = current_title(work);
	for agent in on_it(core, work) {
		if !line.is_empty() {
			set_live(core, &agent, |live| live.line = line.clone());
		}
		if differs {
			changed(core, &agent);
		}
	}
}

/// Writes a task, which makes a note one, tells the pages and its agents, and puts a task that just
/// ended in the notification center.
fn write(core: &Core, task: &mut Value) {
	let id = task["id"].as_str().unwrap_or_default().to_string();
	let (Some(path), Some(noted)) = (file(tasks_folder(core), &id), file(notes_folder(core), &id)) else { return };
	let was = read_file(&path).or_else(|| read_file(&noted));
	let first = !path.exists();
	stamp(task);
	let _ = fs::create_dir_all(tasks_folder(core));
	if fs::write(&path, deck::pretty(task)).is_ok() {
		let _ = fs::remove_file(noted);
	}
	core.emit("progress.changed", json!({ "task": task }), task["agent"].as_str());
	tell_agents(core, was.as_ref(), task);
	// a task that ended is in the notification center, and stays as its report says it now
	let news = first || was.is_some_and(|was| ["status", "title", "finding", "hero", "task"].iter().any(|key| was[*key] != task[*key]));
	if task["status"] == "done" && news {
		crate::notifications::task_done(core, task);
	}
}

fn current_title(task: &Value) -> String {
	let current = &task["current"];
	task["steps"].as_array().into_iter().flatten().find(|step| step["id"] == *current).and_then(|step| step["title"].as_str()).unwrap_or_default().to_string()
}

/// True when the agent's one line comes from its task's report rather than from its last tool.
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
	line_of(message, 90)
}

/// The first line of some words, cut past `most` characters.
fn line_of(message: &str, most: usize) -> String {
	let line = message.lines().find(|line| !line.trim().is_empty()).unwrap_or_default().trim();
	match line.char_indices().nth(most) {
		Some((cut, _)) => format!("{}…", &line[..cut]),
		None => line.to_string(),
	}
}

/// Notes what an agent was asked, as the work it is on now.
fn start(core: &Core, agent: &str, asked: &str, from: Value) -> Value {
	let id = format!("t_{}", new_id(10));
	let mut note = json!({
		"id": id, "task": first_line(asked), "title": null, "finding": null, "hero": null, "status": "working", "agent": url(agent), "agents": [url(agent)],
		"current": null, "steps": [], "made": [], "question": null, "relations": [], "from": from,
	});
	put_on(core, agent, &id);
	keep(core, &mut note);
	note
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

/// A turn started: the agent goes on with its open work, joins the work of the agent that asked it,
/// or what it was asked is noted.
pub fn turn_started(core: &Core, agent: &str, waiting: &Waiting) {
	// the narrator writes reports, and an assistant routes work: neither has tasks of its own (3.21)
	if agent == NARRATOR || assistants::is_assistant(core, agent) {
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
	// a message from another agent brings this one onto that agent's work
	let handed = (waiting.caller.kind == Who::Agent)
		.then(|| waiting.caller.id.clone())
		.flatten()
		.filter(|other| other != NARRATOR && other != agent)
		.and_then(|other| at_hand(core, &other))
		.filter(open);
	if let Some(mut task) = handed {
		let me = url(agent);
		if let Some(agents) = task["agents"].as_array_mut().filter(|agents| !agents.iter().any(|a| a == me.as_str())) {
			agents.push(json!(me));
		}
		task["agent"] = json!(me);
		task["status"] = json!("working");
		if work_id(core, agent).as_deref() != task["id"].as_str() {
			put_on(core, agent, task["id"].as_str().unwrap_or_default());
		}
		keep(core, &mut task);
		changed(core, agent);
		return;
	}
	match at_hand(core, agent).filter(open) {
		Some(mut task) => {
			task["status"] = json!("working");
			task["agent"] = json!(url(agent));
			keep(core, &mut task);
		}
		None if waiting.caller.kind == Who::Core => {}
		None => {
			start(core, agent, &waiting.message, from_of(&waiting.caller));
		}
	}
}

/// A turn ended. What was only noted is over with it; a task is left to its report, except that one
/// whose steps are all done is done, and a failed turn leaves it stuck.
pub fn turn_ended(core: &Core, agent: &str, well: bool) {
	let Some(mut task) = at_hand(core, agent).filter(|_| agent != NARRATOR) else { return };
	let queued = core.agents.live.lock().get(agent).is_some_and(|live| !live.queue.is_empty());
	if queued && well {
		return;
	}
	// another agent on the task is still at it: the task is not over with this one's turn
	let others_at_it = on_it(core, &task)
		.iter()
		.filter(|other| *other != agent)
		.any(|other| core.agents.live.lock().get(other).is_some_and(|live| live.turn.is_some() || !live.queue.is_empty()));
	if others_at_it && well {
		return;
	}
	let before = task["status"].clone();
	if !well {
		task["status"] = json!("stuck");
	} else if note(core, task["id"].as_str().unwrap_or_default()).is_some()
		|| task["steps"].as_array().is_some_and(|steps| !steps.is_empty() && steps.iter().all(|step| step["status"] == "done"))
	{
		task["status"] = json!("done");
	}
	let asked = !task["question"].is_null();
	task["question"] = Value::Null;
	// what the turn made last is in its report, whether or not the narrator comes back to it
	let told = self::task(core, task["id"].as_str().unwrap_or_default()).is_some();
	if told {
		shown::illustrate(core, &mut task);
	}
	if told || task["status"] != before || asked {
		keep(core, &mut task);
	}
}

/// The agent asked something, or its question was answered (empty text).
pub fn asked(core: &Core, agent: &str, question: &str, ask: Option<&str>) {
	let Some(mut task) = at_hand(core, agent).filter(|_| agent != NARRATOR) else { return };
	let wanted = if question.is_empty() { Value::Null } else { json!({ "text": question, "ask": ask, "agent": url(agent) }) };
	if task["question"] != wanted {
		task["question"] = wanted;
		keep(core, &mut task);
	}
}

/// Puts a deck from before only reports made tasks in order, once.
pub fn tidy_once(core: &Core) {
	const VERSION: &str = "1";
	if core.db.kept("tasks.version").as_deref() != Some(VERSION) {
		tidy(core);
		core.db.keep("tasks.version", VERSION);
	}
}

/// The tasks the core wrote by itself become notes for the agents still on them, and the rest go to
/// the trash. A story an agent kept before there were tasks at all becomes its task.
pub(crate) fn tidy(core: &Core) {
	for agent in crate::agents::all(core).iter().filter_map(|agent| agent["id"].as_str()) {
		let old = folder(core, agent).join("progress.json");
		let Some(mut made) = read_file(&old).filter(|_| work_id(core, agent).is_none()) else { continue };
		let id = format!("t_{}", new_id(10));
		made["id"] = json!(id);
		made["agent"] = json!(url(agent));
		made["agents"] = json!([url(agent)]);
		made["started"] = made["updated"].clone();
		if let Some(path) = file(tasks_folder(core), &id).filter(|_| fs::create_dir_all(tasks_folder(core)).is_ok())
			&& fs::write(path, deck::pretty(&made)).is_ok()
		{
			conversations::set_runtime_state(core, agent, |state| state["task"] = json!(id));
			let _ = fs::remove_file(old);
		}
	}
	for made in all_tasks(core).into_iter().filter(|task| task["inferred"] == true) {
		let id = made["id"].as_str().unwrap_or_default();
		let (Some(path), Some(noted)) = (file(tasks_folder(core), id), file(notes_folder(core), id)) else { continue };
		let moved = if on_it(core, &made).is_empty() {
			core.deck.trash(&path)
		} else {
			fs::create_dir_all(notes_folder(core)).and_then(|()| fs::rename(&path, noted)).map_err(Into::into)
		};
		if let Err(e) = moved {
			eprintln!("zimmod: the task {id}, which no report was written on, could not be put away: {}", e.message);
			continue;
		}
		crate::notifications::task_gone(core, &made);
	}
}

/// Gives the reports from before reports had pictures of the work theirs, once: what each task's
/// agents made and looked at is in their events, and when each step was told is in the narrator's.
/// Nothing in them is news, so each keeps its time.
pub fn illustrate_once(core: &Core) {
	const VERSION: &str = "1";
	if core.db.kept("tasks.pictures").as_deref() == Some(VERSION) {
		return;
	}
	let told = shown::steps_told(core);
	for mut task in all_tasks(core) {
		if !open(&task) && task["ended"].is_null() {
			task["ended"] = task["updated"].clone();
		}
		let mut last = task["started"].as_u64().unwrap_or(0);
		for step in task["steps"].as_array_mut().into_iter().flatten() {
			let Some(at) = step["title"].as_str().and_then(|title| told.get(title)).copied().filter(|at| *at >= last && step["at"].is_null()) else { continue };
			step["since"] = json!(last);
			step["at"] = json!(at);
			last = at;
		}
		shown::illustrate(core, &mut task);
		if let Some(path) = task["id"].as_str().and_then(|id| file(tasks_folder(core), id)) {
			let _ = fs::write(path, deck::pretty(&task));
		}
	}
	core.db.keep("tasks.pictures", VERSION);
}

fn read(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	if let Some(id) = maybe(args, "task") {
		return Ok(Value::Array(task(core, id).into_iter().collect()));
	}
	let agent = maybe(args, "agent").map(|agent| existing(core, agent)).transpose()?;
	let limit = count(args, "limit").unwrap_or(100);
	let out: Vec<Value> = all_tasks(core)
		.into_iter()
		.filter(|task| agent.as_ref().is_none_or(|agent| task["agents"].as_array().is_some_and(|agents| agents.iter().any(|a| a == url(agent).as_str()))))
		.take(limit)
		.collect();
	Ok(Value::Array(out))
}

/// The fields a step may carry, as the progress card's progress.json names them.
const STEP_FIELDS: &[&str] = &["title", "goal", "method", "expect", "result", "verdict", "status", "picture", "agent", "events"];

/// The most a step says in each of its words, in characters. A report shows the work: whatever needs
/// more words than this belongs in a picture.
const STEP_WORDS: &[(&str, usize)] = &[("title", 60), ("goal", 160), ("method", 160), ("expect", 160), ("result", 160)];
/// The most words an HTML picture holds, and steps a report does.
pub(crate) const PICTURE_WORDS: usize = 90;
const STEPS: usize = 12;

/// The words a person reads in a piece of HTML: its tags and its styles left out.
pub(crate) fn words_in(html: &str) -> usize {
	let mut words = String::new();
	let mut rest = html;
	while let Some(at) = rest.find('<') {
		words.push_str(&rest[..at]);
		words.push(' ');
		rest = &rest[at..];
		let end = if rest.starts_with("<style") { rest.find("</style>").map(|at| at + 8) } else { rest.find('>').map(|at| at + 1) };
		rest = end.map_or("", |end| &rest[end..]);
	}
	words.push_str(rest);
	words.split_whitespace().count()
}

fn check_step(fields: &Value) -> ApiResult<()> {
	for (field, most) in STEP_WORDS {
		let long = fields[*field].as_str().map_or(0, |words| words.chars().count());
		if long > *most {
			return Err(ApiError::bad_args(format!(
				"a step's {field} is at most {most} characters, and this is {long}: say the one thing that matters, and show the rest in its picture"
			)));
		}
	}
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
		Some("item" | "video" | "audio") => &["url"],
		Some("image") if picture["still"].is_string() => &[],
		Some("image") => &["url"],
		Some("gallery") => &["items"],
		Some("compare") => &["before", "after"],
		Some("progress") => &["done", "of"],
		Some("quote") => &["text"],
		Some("html") => &["html"],
		_ => {
			return Err(ApiError::bad_args(
				"a picture's kind is item, image, compare, gallery, video, audio, chart, checks, diff, sources, progress, quote or html",
			));
		}
	};
	if let Some(missing) = needs.iter().find(|field| picture.get(**field).is_none_or(Value::is_null)) {
		return Err(ApiError::bad_args(format!("a {} picture needs {missing}", picture["kind"].as_str().unwrap_or_default())));
	}
	let inside = match picture["kind"].as_str() {
		Some("gallery") => picture["items"].as_array().cloned().unwrap_or_default(),
		Some("compare") => vec![picture["before"].clone(), picture["after"].clone()],
		_ => vec![],
	};
	for one in &inside {
		if !matches!(one["kind"].as_str(), Some("item" | "image" | "video")) {
			return Err(ApiError::bad_args("what a gallery or a compare holds are pictures of kind item, image or video"));
		}
		check_picture(one)?;
	}
	if picture["kind"] == "gallery" && !(1..=6).contains(&inside.len()) {
		return Err(ApiError::bad_args("a gallery holds one to six pictures"));
	}
	if picture["kind"] == "html" {
		let html = picture["html"].as_str().ok_or_else(|| ApiError::bad_args("an html picture's html is text"))?;
		if html.len() > super::templates::MOST {
			return Err(ApiError::bad_args(format!("an html picture holds at most {} KB", super::templates::MOST / 1000)));
		}
		let words = words_in(html);
		if words > PICTURE_WORDS {
			return Err(ApiError::bad_args(format!(
				"an html picture holds at most {PICTURE_WORDS} words, and this has {words}: show it as numbers, a chart, a drawing or the work itself rather than sentences"
			)));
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

/// An agent says what it is about to do on its work, before it starts. Its plan is on its task, or
/// waits on the note for the report that makes it one.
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
	let mut task =
		at_hand(core, &agent).filter(open).unwrap_or_else(|| start(core, &agent, text(args, "task"), json!({ "kind": "agent", "url": url(&agent) })));
	task["task"] = json!(text(args, "task"));
	task["status"] = json!("working");
	task["current"] = if steps.is_empty() { Value::Null } else { json!(1) };
	task["steps"] = Value::Array(steps);
	task["by"] = json!("agent");
	keep(core, &mut task);
	Ok(task)
}

/// Keeps when each step was worked on, so it can be shown with what was made then: from where the one
/// before it ended to when it was said to be done. Only steps this report changed are given times;
/// `events` on a step says the stretch of the agent's events it was done in, where several are told at once.
fn time_steps(core: &Core, before: &Value, task: &mut Value) {
	let lead = id_of(task["agent"].as_str().unwrap_or_default());
	let started = task["started"].as_u64().unwrap_or_else(now);
	let mut last = started;
	for step in task["steps"].as_array_mut().into_iter().flatten() {
		let was = before["steps"].as_array().into_iter().flatten().find(|was| was["id"] == step["id"]);
		if let Some((first, end)) = step["events"].as_array().and_then(|range| Some((range.first()?.as_u64()?, range.last()?.as_u64()?))) {
			let at = |seq: u64| conversations::events(core, &lead, Some((seq, seq)), false).first().and_then(|event| event["time"].as_u64());
			step["since"] = json!(at(first).unwrap_or(last));
			step["at"] = json!(at(end).unwrap_or_else(now));
		} else if was.is_none_or(|was| was["status"] != step["status"]) && step["status"] != "todo" {
			if step["since"].is_null() {
				step["since"] = json!(last);
			}
			step["at"] = if step["status"] == "done" { json!(now()) } else { Value::Null };
		}
		if let Some(fields) = step.as_object_mut() {
			fields.remove("events");
		}
		last = last.max(step["at"].as_u64().unwrap_or(0));
	}
}

/// Changes a task's report step by step, and makes a task of what an agent was asked when this is
/// the first said of it. Each change is an object with one key: `setTask`,
/// `setTitle`, `setFinding`, `setStatus`, `addStep`, `setStep` (with the step's id), `setCurrent`, `addMade`,
/// `setQuestion`, `setPicture` (a step's, or the task's own with no step), `relate`, `setRange`.
fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let mut task = match (maybe(args, "task"), maybe(args, "agent")) {
		(Some(id), _) => task(core, id).or_else(|| note(core, id)).ok_or_else(|| ApiError::not_found(format!("the task {id}")))?,
		(None, Some(agent)) => {
			let agent = existing(core, agent)?;
			if assistants::is_assistant(core, &agent) {
				return Err(ApiError::bad_args("a personal assistant routes work and has no task of its own: report on the agent it sent the work to"));
			}
			at_hand(core, &agent).filter(|_| args["new"] != true).unwrap_or_else(|| start(core, &agent, "", json!({ "kind": "message" })))
		}
		(None, None) => return Err(ApiError::bad_args("name the task by its id, or the agent whose task it is now")),
	};
	for key in ["steps", "made", "relations", "agents"] {
		if !task[key].is_array() {
			task[key] = json!([]);
		}
	}
	let lead = task["agent"].clone();
	let was_over = !open(&task);
	let before = task.clone();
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
				task["finding"] = json!(line_of(finding, 140));
			}
			"setStatus" => {
				if !matches!(value.as_str(), Some("working" | "done" | "stuck" | "dropped")) {
					return Err(ApiError::bad_args("a task's status is \"working\", \"done\", \"stuck\" or \"dropped\""));
				}
				task["status"] = value.clone();
			}
			"addStep" => {
				check_step(value)?;
				if task["steps"].as_array().is_some_and(|steps| steps.len() >= STEPS) {
					return Err(ApiError::bad_args(format!(
						"a report has at most {STEPS} steps: write it into one there is (setStep), or, when this is other work, set this task done and start its own with new: true"
					)));
				}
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
					"{other} is not a change: setTask, setTitle, setFinding, setStatus, addStep, setStep, setCurrent, addMade, setQuestion, setPicture and relate are"
				)));
			}
		}
	}
	task["by"] = json!(match (caller.kind, caller.id.as_deref()) {
		(Who::Agent, Some(NARRATOR)) => "narrator",
		(Who::Agent, _) => "agent",
		_ => "person",
	});
	time_steps(core, &before, &mut task);
	let whole = task.clone();
	shown::complete(core, &whole, &mut task["hero"]).map_err(ApiError::bad_args)?;
	for step in task["steps"].as_array_mut().into_iter().flatten() {
		shown::complete(core, &whole, &mut step["picture"]).map_err(ApiError::bad_args)?;
	}
	shown::illustrate(core, &mut task);
	// a task taken up again is what its agent was asked since: the agent is on it, and the note goes
	let lead = id_of(lead.as_str().unwrap_or_default());
	if was_over && open(&task) && work_id(core, &lead).is_some_and(|id| note(core, &id).is_some()) {
		put_on(core, &lead, task["id"].as_str().unwrap_or_default());
		changed(core, &lead);
	}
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
