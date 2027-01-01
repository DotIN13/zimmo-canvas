//! An agent's conversations (spec E.1): one event a line in
//! `agents/<id>/conversations/<conversation>.jsonl`, kept until the agent is reset.
//!
//! `agents/<id>/runtime.json` says which conversation is the current one, the runtime's own
//! session to resume, and how many turns and events there have been, so numbers go on after a
//! restart without reading the files.

use crate::agents::{folder, url};
use crate::{Core, now};
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::PathBuf;

/// What the core keeps about an agent's runtime between runs.
pub fn runtime_state(core: &Core, agent: &str) -> Value {
	let found = fs::read(folder(core, agent).join("runtime.json")).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object);
	found.unwrap_or_else(|| json!({ "conversation": "c1", "session": null, "turns": 0, "events": 0, "started": now() }))
}

pub fn set_runtime_state(core: &Core, agent: &str, change: impl FnOnce(&mut Value)) -> Value {
	let mut state = runtime_state(core, agent);
	change(&mut state);
	let _ = fs::create_dir_all(folder(core, agent));
	let _ = crate::deck::put_whole(&folder(core, agent).join("runtime.json"), &state);
	state
}

fn file(core: &Core, agent: &str, conversation: &str) -> PathBuf {
	folder(core, agent).join("conversations").join(format!("{conversation}.jsonl"))
}

/// Writes one more event of an agent's conversation and tells whoever watches the agent.
pub fn append(core: &Core, agent: &str, turn: &str, kind: &str, author: &str, data: Value) -> Value {
	let state = set_runtime_state(core, agent, |state| state["events"] = json!(state["events"].as_u64().unwrap_or(0) + 1));
	let event = json!({ "seq": state["events"], "turn": turn, "time": now(), "kind": kind, "author": author, "data": data });
	let file = file(core, agent, state["conversation"].as_str().unwrap_or("c1"));
	let written = file
		.parent()
		.map(fs::create_dir_all)
		.unwrap_or(Ok(()))
		.and_then(|_| fs::OpenOptions::new().create(true).append(true).open(&file))
		.and_then(|mut out| writeln!(out, "{event}"));
	if let Err(e) = written {
		eprintln!("zimmod: an event of {agent} was not kept: {e}");
	}
	if kind == "message"
		&& agent != crate::agents::NARRATOR
		&& let Some(words) = event["data"]["text"].as_str().filter(|words| !words.trim().is_empty())
	{
		core.db.add_said(agent, state["events"].as_u64().unwrap_or(0), turn, author, words);
	}
	core.emit("agent.event", json!({ "agent": agent, "event": event }), Some(&url(agent)));
	if agent != crate::agents::NARRATOR {
		core.agents.narrator.heard(agent, state["events"].as_u64().unwrap_or(0));
	}
	event
}

/// One event cut to a line, for the narrator and for lists.
fn brief(event: &Value) -> Value {
	let data = &event["data"];
	let said = match event["kind"].as_str().unwrap_or_default() {
		"message" => data["text"].as_str().unwrap_or_default().to_string(),
		"tool.call" => format!("{} {}", data["name"].as_str().unwrap_or("tool"), data["input"]),
		"tool.result" => format!("{}{}", if data["error"] == true { "failed: " } else { "" }, data["content"].as_str().unwrap_or_default()),
		"ask" => data["question"].as_str().unwrap_or_default().to_string(),
		"file.changed" => data["path"].as_str().unwrap_or_default().to_string(),
		_ => data.to_string(),
	};
	let line: String = said.split_whitespace().collect::<Vec<_>>().join(" ");
	// what was said is worth more of its words than what a tool was handed or answered
	let most = if event["kind"] == "message" { 600 } else { 200 };
	let cut = match line.char_indices().nth(most) {
		Some((at, _)) => format!("{}…", &line[..at]),
		None => line,
	};
	json!({ "seq": event["seq"], "turn": event["turn"], "time": event["time"], "kind": event["kind"], "author": event["author"], "data": { "line": cut } })
}

/// The events of an agent's current conversation with numbers in a range (both ends included);
/// the last 200 when no range is given.
pub fn events(core: &Core, agent: &str, range: Option<(u64, u64)>, briefly: bool) -> Vec<Value> {
	let state = runtime_state(core, agent);
	let whole = fs::read_to_string(file(core, agent, state["conversation"].as_str().unwrap_or("c1"))).unwrap_or_default();
	let all = whole.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok());
	let chosen: Vec<Value> = match range {
		Some((first, last)) => all.filter(|event| event["seq"].as_u64().is_some_and(|seq| seq >= first && seq <= last)).collect(),
		None => {
			let all: Vec<Value> = all.collect();
			all[all.len().saturating_sub(200)..].to_vec()
		}
	};
	if briefly { chosen.iter().map(brief).collect() } else { chosen }
}

/// Whether one event of an agent's current conversation names a file, by the last part of its path.
pub fn names_file(core: &Core, agent: &str, seq: u64, path: &str) -> bool {
	let name = path.rsplit('/').next().unwrap_or_default();
	if name.is_empty() || !agent.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
		return false;
	}
	let state = runtime_state(core, agent);
	let Ok(whole) = fs::read_to_string(file(core, agent, state["conversation"].as_str().unwrap_or("c1"))) else { return false };
	// only the lines that may be that event are read as events: a conversation runs to tens of megabytes
	let written = format!("\"seq\":{seq},");
	whole
		.lines()
		.filter(|line| line.contains(&written))
		.filter_map(|line| serde_json::from_str::<Value>(line).ok())
		.any(|event| event["seq"] == seq && event["data"].to_string().contains(name))
}

/// True when the agent's current conversation has nothing in it yet.
pub fn is_empty(core: &Core, agent: &str) -> bool {
	let state = runtime_state(core, agent);
	fs::metadata(file(core, agent, state["conversation"].as_str().unwrap_or("c1"))).map(|meta| meta.len() == 0).unwrap_or(true)
}

/// Starts a fresh conversation for an agent, keeping the old one's file.
pub fn start_fresh(core: &Core, agent: &str) {
	set_runtime_state(core, agent, |state| {
		let n: u64 = state["conversation"].as_str().and_then(|c| c.trim_start_matches('c').parse().ok()).unwrap_or(1);
		state["conversation"] = json!(format!("c{}", n + 1));
		state["session"] = Value::Null;
		state["events"] = json!(0);
		state["started"] = json!(now());
	});
}

/// Fills the search index from the conversations kept, once: decks made before it had none.
pub fn index_once(core: &Core) {
	const VERSION: &str = "1";
	if core.db.kept("said.version").as_deref() == Some(VERSION) {
		return;
	}
	for agent in crate::agents::all(core) {
		let Some(id) = agent["id"].as_str().filter(|id| *id != crate::agents::NARRATOR) else { continue };
		core.db.forget_said(id);
		for event in events(core, id, Some((1, u64::MAX)), false) {
			if event["kind"] == "message"
				&& let Some(words) = event["data"]["text"].as_str().filter(|words| !words.trim().is_empty())
			{
				core.db.add_said(
					id,
					event["seq"].as_u64().unwrap_or(0),
					event["turn"].as_str().unwrap_or_default(),
					event["author"].as_str().unwrap_or("agent"),
					words,
				);
			}
		}
	}
	core.db.keep("said.version", VERSION);
}
