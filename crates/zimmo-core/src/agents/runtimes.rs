//! The runtime adapter (spec E.2): how the core drives each agent's runtime as a process of its
//! own, with one JSON object a line on its stdin and stdout.
//!
//! ```text
//! core → { "type": "start", "agent", "session", "cwd", "permission", "mcp": { "url", "key" } }
//! core → { "type": "turn", "turn", "message", "context": { "subject", "selection", "exposed" } }
//! core → { "type": "answer", "ask", "value" } | { "type": "stop" } | { "type": "rewind", "toTurn" } | { "type": "fork", "fromTurn" }
//! rt   → { "type": "event", "turn", "kind", "data" } | { "type": "ask", "ask", "question", "choices" } | { "type": "done", "turn", "usage" }
//! ```
//!
//! The program that speaks it is the sidecar (`src/sidecar`), started once per agent with the
//! runtime's name. The core knows nothing of any one runtime beyond that name.

use crate::agents::{accounts, conversations, turns};
use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::Table;
use crate::{Core, now};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};

/// The runtimes the sidecar can run, with the name each goes by.
const RUNTIMES: &[(&str, &str)] = &[("claude", "Claude"), ("echo", "Echo")];

/// How long what the sidecar said about its runtimes is believed.
const LISTED_FOR: u64 = 60_000;

struct Process {
	stdin: ChildStdin,
	child: Child,
	key: String,
}

#[derive(Default)]
pub struct Runtimes {
	running: tokio::sync::Mutex<HashMap<String, Process>>,
	/// Agents whose runtime was started with settings that have since changed.
	stale: Mutex<HashSet<String>>,
	listed: Mutex<Option<(u64, Value)>>,
	/// How many times in a row each agent's runtime ended soon after starting, and when it last did.
	crashes: Mutex<HashMap<String, (u32, u64)>>,
}

pub fn known(_core: &Core) -> Vec<String> {
	RUNTIMES.iter().map(|(id, _)| id.to_string()).collect()
}

/// The command that runs the sidecar; the runtime's name goes after it.
fn sidecar(core: &Core) -> Vec<String> {
	core.options
		.sidecar
		.clone()
		.unwrap_or_else(|| vec!["node".to_string(), core.options.install.join("src").join("sidecar").join("main.ts").display().to_string()])
}

impl Runtimes {
	/// Sends an agent's runtime one line, starting the runtime first when it is not running.
	pub async fn tell(&self, core: &Arc<Core>, agent: &str, line: &Value) -> ApiResult<()> {
		let mut running = self.running.lock().await;
		let stale = self.stale.lock().remove(agent);
		let ended = running.get_mut(agent).is_some_and(|process| !matches!(process.child.try_wait(), Ok(None)));
		if stale || ended {
			if let Some(mut old) = running.remove(agent) {
				core.keys.revoke(&old.key);
				let _ = old.child.kill().await;
			}
		}
		if !running.contains_key(agent) {
			running.insert(agent.to_string(), self.start(core, agent).await?);
		}
		let process = running.get_mut(agent).ok_or_else(|| ApiError::failed("the runtime did not start"))?;
		let mut text = line.to_string();
		text.push('\n');
		process.stdin.write_all(text.as_bytes()).await.map_err(|e| ApiError::failed(format!("the runtime is not listening: {e}")))?;
		process.stdin.flush().await?;
		Ok(())
	}

	/// True when an agent's runtime is running.
	pub async fn is_running(&self, agent: &str) -> bool {
		self.running.lock().await.get_mut(agent).is_some_and(|process| matches!(process.child.try_wait(), Ok(None)))
	}

	async fn start(&self, core: &Arc<Core>, agent: &str) -> ApiResult<Process> {
		let record = crate::agents::record(core, agent).ok_or_else(|| ApiError::not_found(format!("the agent {agent}")))?;
		// a runtime that keeps ending as it starts is left alone for a while (E.2: restarted with backoff)
		if let Some((count, last)) = self.crashes.lock().get(agent).copied() {
			let wait = 1000 * 2u64.pow(count.min(6));
			if count >= 2 && now().saturating_sub(last) < wait {
				return Err(ApiError::failed(format!(
					"this agent's runtime stopped {count} times as it started: trying again in {} s (its log is in .zc/logs/agents/{agent}.log)",
					(wait - now().saturating_sub(last)) / 1000 + 1
				)));
			}
		}
		let runtime = record["runtime"].as_str().unwrap_or("claude");
		let command = sidecar(core);
		let log = core.deck.own().join("logs").join("agents").join(format!("{agent}.log"));
		if let Some(parent) = log.parent() {
			fs::create_dir_all(parent)?;
		}
		let key = core.keys.issue(Caller::agent(agent, None));
		let mut child = Command::new(&command[0])
			.args(&command[1..])
			.arg(runtime)
			.current_dir(&core.deck.root)
			.envs(accounts::env(core, record["account"].as_str()))
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.stderr(fs::OpenOptions::new().create(true).append(true).open(&log)?)
			.kill_on_drop(true)
			.spawn()
			.map_err(|e| ApiError::failed(format!("{} could not be started ({e}): agents need Node 24 or newer", command[0])))?;
		let mut stdin = child.stdin.take().ok_or_else(|| ApiError::failed("the runtime has no input"))?;
		let stdout = child.stdout.take().ok_or_else(|| ApiError::failed("the runtime has no output"))?;
		let state = conversations::runtime_state(core, agent);
		let start = json!({
			"type": "start", "agent": agent, "session": state["session"], "cwd": core.deck.root.display().to_string(),
			"permission": record["permission"].as_str().unwrap_or("edit"),
			"mcp": { "url": format!("http://127.0.0.1:{}/mcp", core.port()), "key": key },
			// beyond the spec's fields: what the runtime needs to be this agent
			"name": record["name"], "model": record["model"], "brief": record["brief"], "role": record["role"],
		});
		stdin.write_all(format!("{start}\n").as_bytes()).await?;
		// what the runtime says, line by line, until it ends
		let (reader_core, reader_agent, started) = (core.clone(), agent.to_string(), now());
		tokio::spawn(async move {
			let mut lines = BufReader::new(stdout).lines();
			while let Ok(Some(line)) = lines.next_line().await {
				if let Ok(said) = serde_json::from_str::<Value>(&line) {
					turns::from_runtime(reader_core.clone(), reader_agent.clone(), said).await;
				}
			}
			let runtimes = &reader_core.agents.runtimes;
			{
				let mut crashes = runtimes.crashes.lock();
				if now().saturating_sub(started) < 5000 {
					let entry = crashes.entry(reader_agent.clone()).or_insert((0, 0));
					*entry = (entry.0 + 1, now());
				} else {
					crashes.remove(&reader_agent);
				}
			}
			turns::runtime_ended(&reader_core, &reader_agent);
		});
		Ok(Process { stdin, child, key })
	}

	/// Ends an agent's runtime.
	pub async fn end(&self, agent: &str) {
		if let Some(mut process) = self.running.lock().await.remove(agent) {
			let _ = process.child.kill().await;
		}
	}

	pub async fn end_all(&self) {
		for (_, mut process) in self.running.lock().await.drain() {
			let _ = process.child.kill().await;
		}
	}

	/// The next turn starts this agent's runtime anew: its model, account or permission changed.
	pub fn restart_when_idle(&self, agent: &str) {
		self.stale.lock().insert(agent.to_string());
	}
}

pub fn bind(table: &mut Table) {
	table.waits("runtime.list", |core, _, _| async move { Ok(list(&core).await) });
}

/// The runtimes this core can run, each with whether it is ready, its models and its accounts.
pub async fn list(core: &Arc<Core>) -> Value {
	let cached = core.agents.runtimes.listed.lock().as_ref().filter(|(time, _)| now().saturating_sub(*time) < LISTED_FOR).map(|(_, value)| value.clone());
	let mut listed = match cached {
		Some(listed) => listed,
		None => {
			let command = sidecar(core);
			let asked = Command::new(&command[0]).args(&command[1..]).arg("list").stdin(Stdio::null()).stderr(Stdio::null()).output();
			let said: Option<Value> = match tokio::time::timeout(std::time::Duration::from_secs(20), asked).await {
				Ok(Ok(output)) => serde_json::from_slice(&output.stdout).ok(),
				_ => None,
			};
			let listed = match said.filter(Value::is_array) {
				Some(listed) => listed,
				None => Value::Array(RUNTIMES.iter().map(|(id, title)| json!({ "runtime": id, "title": title, "ready": false, "why": "The agent sidecar did not start: Node 24 or newer is needed, and npm install in the ZimmoCanvas folder.", "models": [] })).collect()),
			};
			*core.agents.runtimes.listed.lock() = Some((now(), listed.clone()));
			listed
		}
	};
	for runtime in listed.as_array_mut().into_iter().flatten() {
		let id = runtime["runtime"].as_str().unwrap_or_default().to_string();
		runtime["accounts"] = Value::Array(accounts::all(core).into_iter().filter(|account| account["runtime"] == id.as_str()).collect());
	}
	listed
}

/// True when a runtime can run turns now.
pub async fn ready(core: &Arc<Core>, runtime: &str) -> bool {
	list(core).await.as_array().into_iter().flatten().any(|listed| listed["runtime"] == runtime && listed["ready"] == true)
}
