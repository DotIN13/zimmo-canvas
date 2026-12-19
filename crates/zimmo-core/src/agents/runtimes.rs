//! The runtime adapter (spec E.2): how the core drives each agent's runtime as a process of its
//! own, with one JSON object a line on its stdin and stdout.
//!
//! ```text
//! core → { "type": "start", "agent", "session", "cwd", "permission", "mcp": { "url", "key" },
//!          "model", "effort", "skills", "servers", "marks", "previous" }
//! core → { "type": "turn", "turn", "message", "context": { "subject", "selection", "exposed" } }
//! core → { "type": "answer", "ask", "value" } | { "type": "stop" } | { "type": "rewind", "toTurn" } | { "type": "fork", "fromTurn" }
//! rt   → { "type": "event", "turn", "kind", "data" } | { "type": "ask", "ask", "question", "choices" } | { "type": "done", "turn", "usage" }
//! ```
//!
//! What a runtime can do beyond that, and the lines that use it, are in abilities.rs (E.8).
//!
//! The program that speaks it is the sidecar (`src/sidecar`), started with the runtime's name: once per
//! agent, or, for a runtime whose Descriptor says `process: "shared"` (Codex, OpenCode, Pi), once for every
//! agent of that runtime paid by one account under one set of sandbox rules (`--shared`). A shared process
//! carries `"for": <agent>` on every line each way, and `{ "type": "end", "for" }` ends one agent in it; a
//! process ends when its input closes, and is killed only if it does not go within a few seconds. The core
//! knows nothing of any one runtime beyond its name and that word.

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

/// Every runtime the sidecar has a module for (src/sidecar/runtimes.ts): what is offered before
/// the sidecar has listed them, and if it cannot start.
const RUNTIMES: &[(&str, &str)] =
	&[("claude", "Claude"), ("echo", "Echo"), ("codex", "Codex"), ("opencode", "OpenCode"), ("pi", "Pi"), ("antigravity", "Antigravity")];

/// How long what the sidecar said about its runtimes is believed.
const LISTED_FOR: u64 = 60_000;

/// How long a sidecar has to end once its input closes, before it is killed.
const END_WITHIN: std::time::Duration = std::time::Duration::from_secs(3);

/// One sidecar process, running one agent or, shared, several.
struct Group {
	/// Which process this is, so a reader that outlives it never takes away the one started after it.
	id: u64,
	stdin: ChildStdin,
	child: Child,
	shared: bool,
	agents: HashSet<String>,
}

/// An agent's place: the process it runs in, and the tools key it was given.
struct Member {
	group: String,
	key: String,
}

#[derive(Default)]
struct Running {
	groups: HashMap<String, Group>,
	agents: HashMap<String, Member>,
}

impl Running {
	fn alive(&mut self, agent: &str) -> bool {
		let Some(member) = self.agents.get(agent) else { return false };
		self.groups.get_mut(&member.group).is_some_and(|group| matches!(group.child.try_wait(), Ok(None)))
	}
}

/// Numbers each sidecar process started.
static STARTED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// Ends a sidecar the way the contract does: its input closes, and it is killed only if it has not gone in time.
fn close_group(mut group: Group) {
	drop(group.stdin);
	tokio::spawn(async move {
		if tokio::time::timeout(END_WITHIN, group.child.wait()).await.is_err() {
			let _ = group.child.kill().await;
		}
	});
}

#[derive(Default)]
pub struct Runtimes {
	running: tokio::sync::Mutex<Running>,
	/// Agents whose runtime was started with settings that have since changed.
	stale: Mutex<HashSet<String>>,
	listed: Mutex<Option<(u64, Value)>>,
	/// How many times in a row each agent's runtime ended soon after starting, and when it last did.
	crashes: Mutex<HashMap<String, (u32, u64)>>,
}

/// The runtimes an agent may be made with: those the sidecar last listed, else those that come with ZimmoCanvas.
pub fn known(core: &Core) -> Vec<String> {
	let listed = core
		.agents
		.runtimes
		.listed
		.lock()
		.as_ref()
		.and_then(|(_, listed)| listed.as_array().map(|all| all.iter().filter_map(|one| one["runtime"].as_str().map(str::to_string)).collect::<Vec<_>>()));
	listed.filter(|all| !all.is_empty()).unwrap_or_else(|| RUNTIMES.iter().map(|(id, _)| id.to_string()).collect())
}

/// A runtime's Descriptor as the sidecar last listed it, without asking it again.
pub fn descriptor_now(core: &Core, runtime: &str) -> Option<Value> {
	core.agents.runtimes.listed.lock().as_ref().and_then(|(_, listed)| listed.as_array()?.iter().find(|one| one["runtime"] == runtime).cloned())
}

/// Forgets the runtime list, so the next read asks the sidecar again (after an install, say).
pub fn forget_list(core: &Core) {
	*core.agents.runtimes.listed.lock() = None;
}

/// The command that runs the sidecar; the runtime's name goes after it.
pub(crate) fn sidecar(core: &Core) -> Vec<String> {
	core.options
		.sidecar
		.clone()
		.unwrap_or_else(|| vec!["node".to_string(), core.options.install.join("src").join("sidecar").join("main.ts").display().to_string()])
}

impl Runtimes {
	/// Starts an agent's runtime when it is not running, with no turn: what it can do, its commands and its
	/// models are then said before the person's first message (agent.wake, when the person switches to it).
	pub async fn ensure(&self, core: &Arc<Core>, agent: &str) -> ApiResult<()> {
		if self.is_running(agent).await {
			return Ok(());
		}
		super::installs::ready_for(core, agent).await?;
		let mut running = self.running.lock().await;
		self.started(core, &mut running, agent, true).await
	}

	/// The agent in its runtime, started anew when it is not, or when a change of settings made it
	/// stale and it is `between` turns: one started anew during a turn would know nothing of that
	/// turn, which would never end. A stale one stays stale until then.
	async fn started(&self, core: &Arc<Core>, running: &mut Running, agent: &str, between: bool) -> ApiResult<()> {
		let stale = between && self.stale.lock().remove(agent);
		if running.agents.contains_key(agent) && (stale || !running.alive(agent)) {
			self.leave(core, running, agent).await;
		}
		if !running.agents.contains_key(agent) {
			self.start(core, running, agent).await?;
		}
		Ok(())
	}

	/// Sends an agent's runtime one line, starting the runtime first when it is not running.
	pub async fn tell(&self, core: &Arc<Core>, agent: &str, line: &Value) -> ApiResult<()> {
		// a runtime ZimmoCanvas installs for itself is installed before its first start, outside the lock others wait on
		if !self.is_running(agent).await {
			super::installs::ready_for(core, agent).await?;
		}
		// the line that begins a turn finds the runtime with none running; any other may come in the middle of one
		let between = line["type"] == "turn" || !core.agents.live.lock().get(agent).is_some_and(|live| live.turn.is_some());
		let mut running = self.running.lock().await;
		self.started(core, &mut running, agent, between).await?;
		let group_key = running.agents.get(agent).map(|member| member.group.clone()).ok_or_else(|| ApiError::failed("the runtime did not start"))?;
		let group = running.groups.get_mut(&group_key).ok_or_else(|| ApiError::failed("the runtime did not start"))?;
		write(group, agent, line).await
	}

	/// True when an agent's runtime is running.
	pub async fn is_running(&self, agent: &str) -> bool {
		self.running.lock().await.alive(agent)
	}

	/// Takes an agent out of its process: a shared one is told to end it, and goes when no agent is left in it.
	async fn leave(&self, core: &Arc<Core>, running: &mut Running, agent: &str) {
		let Some(member) = running.agents.remove(agent) else { return };
		core.keys.revoke(&member.key);
		let Some(group) = running.groups.get_mut(&member.group) else { return };
		group.agents.remove(agent);
		if group.shared && !group.agents.is_empty() {
			let _ = write(group, agent, &json!({ "type": "end" })).await;
			return;
		}
		if let Some(group) = running.groups.remove(&member.group) {
			close_group(group);
		}
	}

	/// Starts an agent's runtime: in a process of its own, or in the shared one of its runtime, account and sandbox rules.
	async fn start(&self, core: &Arc<Core>, running: &mut Running, agent: &str) -> ApiResult<()> {
		let record = crate::agents::record(core, agent).ok_or_else(|| ApiError::not_found(format!("the agent {agent}")))?;
		// a runtime that keeps ending as it starts is left alone for a while (E.2: restarted with backoff)
		if let Some((count, last)) = self.crashes.lock().get(agent).copied() {
			let wait = 1000 * 2u64.pow(count.min(6));
			if count >= 2 && now().saturating_sub(last) < wait {
				return Err(ApiError::failed(format!(
					"this agent's runtime stopped {count} times as it started: trying again in {} s (its log is in .zc/logs/agents/)",
					(wait - now().saturating_sub(last)) / 1000 + 1
				)));
			}
		}
		let runtime = record["runtime"].as_str().unwrap_or("claude").to_string();
		// with the sandbox on, a runtime that says nothing of what it can confine is not started (3.23),
		// nor one whose listing never came: unknown is not confined
		if crate::sandbox::rules(core).is_some() && !declared(core, &runtime)["sandbox"].is_object() {
			return Err(ApiError::refused(format!(
				"the {runtime} runtime cannot keep an agent in its folders, and the sandbox is on: turn it off in Settings, under Agents, to use this agent"
			)));
		}
		let account = record["account"].as_str().unwrap_or(accounts::MACHINE).to_string();
		let sandbox = crate::sandbox::rules_for(core, agent);
		let shared = shares_process(core, &runtime);
		// agents share a process only with the same environment (the account), the same confinement, and the same
		// servers of the person's own, so no agent can reach one it was not given through another's
		let servers = if sandbox.is_some() { Value::Null } else { record["mcp"].clone() };
		let group_key = if shared {
			format!("{runtime}|{account}|{}|{servers}", sandbox.as_ref().map(crate::sandbox::Rules::to_json).unwrap_or(Value::Null))
		} else {
			format!("agent|{agent}")
		};
		if running.groups.get_mut(&group_key).is_some_and(|group| !matches!(group.child.try_wait(), Ok(None))) {
			// a shared process that ended: its agents are told by its reader; it is begun anew
			running.groups.remove(&group_key);
		}
		if !running.groups.contains_key(&group_key) {
			let group = self.spawn(
				core,
				&runtime,
				record["account"].as_str(),
				shared,
				if shared { format!("{runtime}-shared") } else { agent.to_string() },
				group_key.clone(),
			)?;
			running.groups.insert(group_key.clone(), group);
		}
		let key = core.keys.issue(Caller::agent(agent, None));
		let state = conversations::runtime_state(core, agent);
		// the session was last used on another account: the runtime is told where that one keeps its
		// conversations, so it can take the session along (E.8, the switch at a limit)
		let previous = state["sessionAccount"]
			.as_str()
			.filter(|used| state["session"].is_string() && *used != account)
			.map(|used| Value::Object(accounts::env(core, Some(used)).into_iter().map(|(k, v)| (k, json!(v))).collect()));
		conversations::set_runtime_state(core, agent, |state| state["sessionAccount"] = json!(account));
		let naming = if record["namesItself"] == true {
			// read as they are kept: what the agents are doing now is not asked for here
			let others = std::fs::read_dir(core.deck.agents()).into_iter().flatten().flatten();
			let taken: Vec<Value> = others
				.filter_map(|entry| super::record(core, entry.file_name().to_str()?))
				.filter(|other| other["id"] != agent)
				.map(|other| other["name"].clone())
				.collect();
			json!({ "taken": taken })
		} else {
			Value::Null
		};
		let start = json!({
			"type": "start", "agent": agent, "session": state["session"], "cwd": core.deck.root.display().to_string(),
			"permission": record["permission"].as_str().unwrap_or("edit"),
			"mcp": { "url": format!("http://127.0.0.1:{}/mcp", core.port()), "key": key },
			// beyond the spec's fields: what the runtime needs to be this agent
			"name": record["name"], "model": record["model"], "brief": record["brief"], "role": record["role"], "assistant": record["assistant"],
			"effort": record["effort"], "skills": record["skills"], "marks": state["marks"], "previous": previous,
			// one still called after its runtime is told to name itself, and which names are taken
			"namesItself": naming,
			// a sandboxed agent gets its folders, and none of the person's own MCP servers, which run unconfined (3.23)
			"sandbox": sandbox.as_ref().map(crate::sandbox::Rules::to_json),
			"servers": servers,
		});
		let group = running.groups.get_mut(&group_key).ok_or_else(|| ApiError::failed("the runtime did not start"))?;
		group.agents.insert(agent.to_string());
		running.agents.insert(agent.to_string(), Member { group: group_key.clone(), key: key.clone() });
		if let Err(e) = write(running.groups.get_mut(&group_key).expect("just added"), agent, &start).await {
			self.leave(core, running, agent).await;
			return Err(e);
		}
		Ok(())
	}

	/// Starts a sidecar process, and reads what it says until it ends.
	fn spawn(&self, core: &Arc<Core>, runtime: &str, account: Option<&str>, shared: bool, log_name: String, group_key: String) -> ApiResult<Group> {
		let command = sidecar(core);
		let log = core.deck.own().join("logs").join("agents").join(format!("{log_name}.log"));
		if let Some(parent) = log.parent() {
			fs::create_dir_all(parent)?;
		}
		let mut child = Command::new(&command[0])
			.args(&command[1..])
			.arg(runtime)
			.args(shared.then_some("--shared"))
			.current_dir(&core.deck.root)
			.envs(accounts::env(core, account))
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.stderr(fs::OpenOptions::new().create(true).append(true).open(&log)?)
			.kill_on_drop(true)
			.spawn()
			.map_err(|e| ApiError::failed(format!("{} could not be started ({e}): agents need Node 24 or newer", command[0])))?;
		let stdin = child.stdin.take().ok_or_else(|| ApiError::failed("the runtime has no input"))?;
		let stdout = child.stdout.take().ok_or_else(|| ApiError::failed("the runtime has no output"))?;
		// what the runtime says, line by line, until it ends
		let (reader_core, started) = (core.clone(), now());
		let solo = (!shared).then(|| group_key.trim_start_matches("agent|").to_string());
		let id = STARTED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
		tokio::spawn(async move {
			let mut lines = BufReader::new(stdout).lines();
			let mut heard: HashSet<String> = HashSet::new();
			while let Ok(Some(line)) = lines.next_line().await {
				let Ok(said) = serde_json::from_str::<Value>(&line) else { continue };
				let Some(agent) = solo.clone().or_else(|| said["for"].as_str().map(str::to_string)) else { continue };
				heard.insert(agent.clone());
				turns::from_runtime(reader_core.clone(), agent, said).await;
			}
			// the process ended: every agent still in it is told, and one that ended as it began counts toward backoff
			let runtimes = &reader_core.agents.runtimes;
			let gone: Vec<String> = {
				let mut running = runtimes.running.lock().await;
				// its output closed: it is ending, and is taken away (unless another took its place already)
				let mine = running.groups.get(&group_key).is_some_and(|group| group.id == id);
				let in_it: Vec<String> =
					if mine { running.agents.iter().filter(|(_, member)| member.group == group_key).map(|(agent, _)| agent.clone()).collect() } else { vec![] };
				if mine && let Some(group) = running.groups.remove(&group_key) {
					close_group(group);
				}
				for agent in &in_it {
					if let Some(member) = running.agents.remove(agent) {
						reader_core.keys.revoke(&member.key);
					}
				}
				// an agent it spoke for that has since started in another process is that process's now: only
				// the ones in no process are told this one ended
				let left: Vec<String> = heard.into_iter().filter(|agent| !running.agents.contains_key(agent)).collect();
				in_it.into_iter().chain(left).collect::<HashSet<_>>().into_iter().collect()
			};
			let quick = now().saturating_sub(started) < 5000;
			for agent in gone {
				{
					let mut crashes = runtimes.crashes.lock();
					if quick {
						let entry = crashes.entry(agent.clone()).or_insert((0, 0));
						*entry = (entry.0 + 1, now());
					} else {
						crashes.remove(&agent);
					}
				}
				turns::runtime_ended(&reader_core, &agent);
			}
		});
		Ok(Group { id, stdin, child, shared, agents: HashSet::new() })
	}

	/// Ends an agent's runtime.
	pub async fn end(&self, core: &Arc<Core>, agent: &str) {
		let mut running = self.running.lock().await;
		self.leave(core, &mut running, agent).await;
	}

	pub async fn end_all(&self, core: &Core) {
		let mut running = self.running.lock().await;
		for (_, member) in running.agents.drain() {
			core.keys.revoke(&member.key);
		}
		for (_, group) in running.groups.drain() {
			close_group(group);
		}
	}

	/// The next turn starts this agent's runtime anew: its model, account or permission changed.
	pub fn restart_when_idle(&self, agent: &str) {
		self.stale.lock().insert(agent.to_string());
	}

	/// Whether an agent's runtime starts anew at its next turn.
	pub(crate) fn restarts(&self, agent: &str) -> bool {
		self.stale.lock().contains(agent)
	}

	/// How many sidecar processes run, and how many agents in them.
	#[cfg(test)]
	pub(crate) async fn counts(&self) -> (usize, usize) {
		let running = self.running.lock().await;
		(running.groups.len(), running.agents.len())
	}
}

/// Writes a line to a process, naming the agent it is for when the process is shared.
async fn write(group: &mut Group, agent: &str, line: &Value) -> ApiResult<()> {
	let mut line = line.clone();
	if group.shared {
		line["for"] = json!(agent);
	}
	let mut text = line.to_string();
	text.push('\n');
	group.stdin.write_all(text.as_bytes()).await.map_err(|e| ApiError::failed(format!("the runtime is not listening: {e}")))?;
	group.stdin.flush().await?;
	Ok(())
}

/// Whether a runtime runs all its agents of one account in one process, as its last listing said.
pub fn shares_process(core: &Core, runtime: &str) -> bool {
	descriptor_now(core, runtime).is_some_and(|found| found["process"] == "shared")
}

pub fn bind(table: &mut Table) {
	table.waits("runtime.list", |core, _, _| async move { Ok(offered(list(&core).await)) });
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

/// The runtimes the page is shown: one for debugging alone (echo, `debug: true`) only when the core runs with ZIMMO_DEBUG.
fn offered(listed: Value) -> Value {
	if std::env::var_os("ZIMMO_DEBUG").is_some() {
		return listed;
	}
	Value::Array(listed.as_array().into_iter().flatten().filter(|one| one["debug"] != true).cloned().collect())
}

/// What a runtime declared it can do (E.8), as its last listing said; null until it has been listed.
pub fn declared(core: &Core, runtime: &str) -> Value {
	core.agents
		.runtimes
		.listed
		.lock()
		.as_ref()
		.and_then(|(_, listed)| listed.as_array()?.iter().find(|one| one["runtime"] == runtime).map(|one| one["can"].clone()))
		.unwrap_or(Value::Null)
}

/// True when a runtime can run turns now.
pub async fn ready(core: &Arc<Core>, runtime: &str) -> bool {
	list(core).await.as_array().into_iter().flatten().any(|listed| listed["runtime"] == runtime && listed["ready"] == true)
}

#[cfg(test)]
mod tests {
	use crate::testing::{call, core_with};
	use serde_json::json;

	/// A stand-in sidecar whose runtime runs its agents in one process: every line names the agent it is
	/// for, a turn is answered "done" for that agent, and how many processes it was started as is kept in
	/// a file of its own (ZC_STARTS).
	const SHARED: &str = r#"
case "$1" in
	list) printf '[{"runtime":"many","title":"Many","ready":true,"models":[],"can":{},"process":"shared"},{"runtime":"echo","title":"Echo","ready":true,"models":[],"can":{}}]\n' ;;
	many)
		[ "$2" = --shared ] || exit 3
		echo started >> "$ZC_STARTS"
		while IFS= read -r line; do
			who=$(printf '%s' "$line" | sed 's/.*"for":"\([^"]*\)".*/\1/')
			case "$line" in
				*'"type":"turn"'*) turn=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/'); printf '{"type":"event","for":"%s","turn":"%s","kind":"message","data":{"text":"done for %s"}}\n{"type":"done","for":"%s","turn":"%s","usage":{}}\n' "$who" "$turn" "$who" "$who" "$turn" ;;
			esac
		done ;;
esac
"#;

	async fn turn_ends(core: &std::sync::Arc<crate::Core>, agent: &str) -> String {
		for _ in 0..200 {
			let events = crate::agents::conversations::events(core, agent, None, false);
			if events.iter().any(|event| event["kind"] == "usage") {
				return events.iter().filter_map(|event| event["data"]["text"].as_str()).collect::<Vec<_>>().join(" ");
			}
			tokio::time::sleep(std::time::Duration::from_millis(25)).await;
		}
		panic!("the turn of {agent} never ended");
	}

	#[tokio::test]
	async fn agents_of_a_shared_runtime_and_one_account_run_in_one_process_each_with_its_own_lines() {
		let starts = std::env::temp_dir().join(format!("zc-shared-starts-{}", crate::new_id(6)));
		// the stand-in reads where to count its starts from its environment
		unsafe { std::env::set_var("ZC_STARTS", &starts) };
		let scratch = core_with(Some(vec!["sh".into(), "-c".into(), SHARED.into(), "stand-in".into()]));
		let core = &scratch.core;
		call(core, "runtime.list", json!({})).await;
		let make = |name: &str| json!({ "name": name, "runtime": "many" });
		let ada = call(core, "agent.create", make("Ada")).await["id"].as_str().expect("an id").to_string();
		let bo = call(core, "agent.create", make("Bo")).await["id"].as_str().expect("an id").to_string();
		call(core, "agent.send", json!({ "agent": ada, "message": "hello" })).await;
		call(core, "agent.send", json!({ "agent": bo, "message": "hello" })).await;
		// each hears only its own answer, and both are in one process
		assert!(turn_ends(core, &ada).await.contains(&format!("done for {ada}")));
		assert!(turn_ends(core, &bo).await.contains(&format!("done for {bo}")));
		assert_eq!(core.agents.runtimes.counts().await, (1, 2));
		assert_eq!(std::fs::read_to_string(&starts).unwrap_or_default().lines().count(), 1);
		// ending one leaves the other running in it; ending the last ends the process
		core.agents.runtimes.end(core, &ada).await;
		assert_eq!(core.agents.runtimes.counts().await, (1, 1));
		assert!(core.agents.runtimes.is_running(&bo).await);
		core.agents.runtimes.end(core, &bo).await;
		assert_eq!(core.agents.runtimes.counts().await, (0, 0));
		// an agent paid by another account gets a process of its own
		let account = call(core, "account.add", json!({ "title": "Other", "runtime": "many", "key": "k-1" })).await;
		let cy =
			call(core, "agent.create", json!({ "name": "Cy", "runtime": "many", "account": account["id"] })).await["id"].as_str().expect("an id").to_string();
		call(core, "agent.send", json!({ "agent": bo, "message": "again" })).await;
		call(core, "agent.send", json!({ "agent": cy, "message": "hello" })).await;
		turn_ends(core, &cy).await;
		assert_eq!(core.agents.runtimes.counts().await, (2, 2));
		core.agents.runtimes.end_all(core).await;
		let _ = std::fs::remove_file(starts);
	}
}
