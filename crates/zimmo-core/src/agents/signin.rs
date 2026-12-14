//! Signing in to a runtime from ZimmoCanvas (spec 3.10): the Accounts wizard asks the core to run
//! the runtime's own sign-in (Claude's `claude auth login`, Codex's device code) into a new account
//! folder, or, for a runtime that keeps one sign-in of its own (Google's for Antigravity, through its
//! own ACP terminal sign-in), signs in the server's one login and keeps no folder. It shows the person
//! the sign-in page, hands back the code the browser gives at the end, or, for a device code, shows the code to enter
//! there and waits. The sidecar runs the CLI (`main.ts login <runtime> <method> <folder>`); the
//! ways a runtime signs in are its Descriptor's `auth.login`. The core keeps one sign-in at a time,
//! and the account it made.
//!
//! One call, `account.signin`, with an action: `start` (answers the link), `code` (answers the
//! account), `status` (for a sign-in finished in the browser alone, which the sidecar notices),
//! and `cancel`. Nothing of the credentials passes through here: the runtime writes them into the
//! folder, `.zc/logins/<id>/`, and an agent paid by the account is started with its `auth.folderEnv`
//! pointing there.

use crate::Core;
use crate::agents::accounts;
use crate::api::{ApiError, Caller};
use crate::calls::{Answer, Table, maybe, text};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};

/// How long the runtime has to show its sign-in page (one installed on first use may install first).
const LINK_WITHIN: Duration = Duration::from_secs(45);
/// How long the runtime has to take the code and finish.
const CODE_WITHIN: Duration = Duration::from_secs(70);

/// Where a sign-in is.
#[derive(Clone, Debug, PartialEq)]
enum Phase {
	Starting,
	/// The page to open: `{ url, code?, paste }`, `code` being a device code to enter there and
	/// `paste` false when nothing comes back to paste (the sign-in ends by itself).
	Link(Value),
	Done(Value),
	Failed(String),
}

struct Flow {
	id: String,
	folder: PathBuf,
	child: Child,
	stdin: Option<ChildStdin>,
	phase: Arc<Mutex<Phase>>,
}

/// The one sign-in under way, if any.
#[derive(Default)]
pub struct SignIn {
	flow: tokio::sync::Mutex<Option<Flow>>,
}

pub fn bind(table: &mut Table) {
	table.waits("account.signin", |core, args, caller| async move { signin(&core, &args, &caller).await });
}

async fn signin(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	match text(args, "action") {
		"start" => start(core, maybe(args, "runtime").unwrap_or("claude"), maybe(args, "method").unwrap_or("subscription")).await,
		"code" => code(core, text(args, "code")).await,
		"status" => Ok(status(core).await),
		"cancel" => {
			cancel(core).await;
			Ok(Value::Null)
		}
		other => Err(ApiError::bad_args(format!("{other} is not a sign-in action: start, code, status or cancel"))),
	}
}

/// What a phase answers.
fn answer_of(phase: &Phase) -> Value {
	match phase {
		Phase::Starting => json!({ "phase": "starting" }),
		Phase::Link(link) => link_answer(link),
		Phase::Done(account) => json!({ "phase": "done", "account": account }),
		Phase::Failed(message) => json!({ "phase": "failed", "message": message }),
	}
}

/// A link phase as answered: the page, the device code if there is one, and whether a code is pasted back.
fn link_answer(link: &Value) -> Value {
	let mut out = json!({ "phase": "link", "url": link["url"], "paste": link["paste"] != false });
	if let Some(code) = link["code"].as_str() {
		out["code"] = json!(code);
	}
	out
}

/// The ways a runtime signs in, from its Descriptor's `auth.login`; Claude's two when the
/// runtime list has not said yet. With them, the ones that sign in the runtime's own login on the
/// server (`shared`) rather than an account folder.
async fn methods_of(core: &Arc<Core>, runtime: &str) -> (String, Vec<String>, Vec<String>) {
	let found = crate::agents::runtimes::list(core).await.as_array().and_then(|all| all.iter().find(|one| one["runtime"] == runtime).cloned());
	let title = found.as_ref().and_then(|one| one["title"].as_str()).unwrap_or(runtime).to_string();
	let listed: Vec<String> = found
		.as_ref()
		.and_then(|one| one["auth"]["login"].as_array())
		.map(|ways| ways.iter().filter_map(|way| way["method"].as_str().map(str::to_string)).collect())
		.unwrap_or_default();
	let shared: Vec<String> = found
		.as_ref()
		.and_then(|one| one["auth"]["login"].as_array())
		.map(|ways| ways.iter().filter(|way| way["shared"] == true).filter_map(|way| way["method"].as_str().map(str::to_string)).collect())
		.unwrap_or_default();
	if listed.is_empty() && runtime == "claude" {
		return (title, vec!["subscription".into(), "api".into()], vec![]);
	}
	(title, listed, shared)
}

/// What a sign-in of the runtime's own login on the server answers: no account is kept (agents with
/// no account of their own use that login), and the folder it was given goes.
fn server_signed_in(runtime: &str, title: &str, folder: &std::path::Path, said: &Value) -> Value {
	let _ = std::fs::remove_dir_all(folder);
	let mut account = json!({ "id": "server", "runtime": runtime, "kind": "server", "shared": true, "title": format!("Server's {title} sign-in") });
	if let Some(email) = said["email"].as_str().filter(|email| !email.is_empty()) {
		account["email"] = json!(email);
		account["title"] = json!(email);
	}
	account
}

/// Waits until a sign-in's phase is past `from`, or the time is up.
async fn settled(phase: &Arc<Mutex<Phase>>, from: impl Fn(&Phase) -> bool, within: Duration) -> Phase {
	let deadline = tokio::time::Instant::now() + within;
	loop {
		let now = phase.lock().clone();
		if !from(&now) || tokio::time::Instant::now() >= deadline {
			return now;
		}
		tokio::time::sleep(Duration::from_millis(100)).await;
	}
}

/// Starts a sign-in into a new folder, stopping any other first; answers the page to open.
async fn start(core: &Arc<Core>, runtime: &str, method: &str) -> Answer {
	let (title, methods, shared) = methods_of(core, runtime).await;
	if !crate::agents::runtimes::known(core).iter().any(|one| one == runtime) {
		return Err(ApiError::not_found(format!("the runtime {runtime}")));
	}
	let shared = shared.iter().any(|one| one == method);
	if methods.is_empty() {
		return Err(ApiError::bad_args(format!("{title} is not signed in to from ZimmoCanvas: add an API key for it")));
	}
	if !methods.iter().any(|one| one == method) {
		return Err(ApiError::bad_args(format!("{method} is not a way to sign in to {title}: {}", methods.join(", "))));
	}
	cancel(core).await;
	// a runtime ZimmoCanvas installs for itself is installed before its first sign-in, as before its first agent
	let listed = crate::agents::runtimes::list(core).await;
	if let Some(found) = listed.as_array().and_then(|all| all.iter().find(|one| one["runtime"] == runtime))
		&& found["install"]["managed"] == true
		&& found["install"]["installed"] != true
	{
		crate::agents::installs::install(core, runtime).await?;
	}
	let id = format!("{runtime}-{}", crate::new_id(6));
	let folder = core.deck.own().join("logins").join(&id);
	std::fs::create_dir_all(&folder)?;
	let command = crate::agents::runtimes::sidecar(core);
	let mut child = Command::new(&command[0])
		.args(&command[1..])
		.arg("login")
		.arg(runtime)
		.arg(method)
		.arg(&folder)
		.stdin(Stdio::piped())
		.stdout(Stdio::piped())
		.stderr(Stdio::null())
		.kill_on_drop(true)
		.spawn()
		.map_err(|e| ApiError::failed(format!("{title}'s sign-in could not be started ({e}): agents need Node 24 or newer")))?;
	let stdin = child.stdin.take();
	let stdout = child.stdout.take().ok_or_else(|| ApiError::failed("the sign-in has no output"))?;
	let phase = Arc::new(Mutex::new(Phase::Starting));
	// what the sign-in says, line by line, until it ends
	let (reader_core, reader_phase, reader_id, reader_folder, reader_runtime, reader_method, reader_title) =
		(core.clone(), phase.clone(), id.clone(), folder.clone(), runtime.to_string(), method.to_string(), title.clone());
	tokio::spawn(async move {
		let mut lines = BufReader::new(stdout).lines();
		while let Ok(Some(line)) = lines.next_line().await {
			let Ok(said) = serde_json::from_str::<Value>(&line) else { continue };
			let next = match said["type"].as_str() {
				Some("link") => said["url"].as_str().map(|_| Phase::Link(said.clone())),
				Some("done") if shared => Some(Phase::Done(server_signed_in(&reader_runtime, &reader_title, &reader_folder, &said))),
				Some("done") => Some(match accounts::remember_login(&reader_core, &reader_id, &reader_folder, &reader_runtime, &reader_method, &said) {
					Ok(account) => Phase::Done(account),
					Err(e) => Phase::Failed(e.message),
				}),
				Some("failed") => Some(Phase::Failed(said["message"].as_str().unwrap_or("The sign-in failed.").to_string())),
				_ => None,
			};
			if let Some(next) = next {
				let mut now = reader_phase.lock();
				// an end is final: a later line does not change it
				if !matches!(*now, Phase::Done(_) | Phase::Failed(_)) {
					*now = next;
				}
			}
		}
		let mut now = reader_phase.lock();
		if matches!(*now, Phase::Starting | Phase::Link(_)) {
			*now = Phase::Failed(format!("{reader_title}'s sign-in stopped before it finished."));
		}
	});
	// a sign-in begun meanwhile (a second press) is stopped for this one, the newest
	let mut replaced = core.agents.signin.flow.lock().await.replace(Flow { id: id.clone(), folder, child, stdin, phase: phase.clone() });
	if let Some(old) = replaced.as_mut() {
		end_flow(core, old).await;
	}
	match settled(&phase, |now| *now == Phase::Starting, LINK_WITHIN).await {
		Phase::Link(link) => Ok(link_answer(&link)),
		Phase::Done(account) => Ok(json!({ "phase": "done", "account": account })),
		Phase::Failed(message) => {
			cancel_one(core, &id).await;
			Err(ApiError::failed(message))
		}
		Phase::Starting => {
			cancel_one(core, &id).await;
			Err(ApiError::failed(format!("{title}'s sign-in did not show its page in time. Try again.")))
		}
	}
}

/// Hands the runtime the code the browser showed; answers the account made.
async fn code(core: &Arc<Core>, code: &str) -> Answer {
	let code = code.trim();
	if code.is_empty() {
		return Err(ApiError::bad_args("paste the code the browser showed at the end of the sign-in"));
	}
	let phase = {
		let mut held = core.agents.signin.flow.lock().await;
		let flow = held.as_mut().ok_or_else(|| ApiError::not_found("a sign-in under way: start again"))?;
		match flow.phase.lock().clone() {
			Phase::Done(account) => return Ok(json!({ "phase": "done", "account": account })),
			Phase::Link(link) if link["paste"] == false => return Err(ApiError::bad_args("this sign-in ends in the browser: enter the code shown there, and it finishes by itself")),
			_ => {}
		}
		let stdin = flow.stdin.as_mut().ok_or_else(|| ApiError::failed("the sign-in takes no more input: start again"))?;
		stdin.write_all(format!("{}\n", json!({ "type": "code", "code": code })).as_bytes()).await?;
		stdin.flush().await?;
		flow.phase.clone()
	};
	match settled(&phase, |now| matches!(now, Phase::Starting | Phase::Link(_)), CODE_WITHIN).await {
		Phase::Done(account) => {
			forget(core).await;
			Ok(json!({ "phase": "done", "account": account }))
		}
		Phase::Failed(message) => {
			cancel(core).await;
			Err(ApiError::failed(message))
		}
		_ => {
			cancel(core).await;
			Err(ApiError::failed("The sign-in did not finish in time. Start again."))
		}
	}
}

/// Where the sign-in is; one that finished is let go once it has been told.
async fn status(core: &Arc<Core>) -> Value {
	let phase = core.agents.signin.flow.lock().await.as_ref().map(|flow| flow.phase.lock().clone());
	match phase {
		None => json!({ "phase": "none" }),
		Some(phase) => {
			if matches!(phase, Phase::Done(_)) {
				forget(core).await;
			}
			answer_of(&phase)
		}
	}
}

/// Lets go of a sign-in that made its account: its folder is the account's now.
async fn forget(core: &Arc<Core>) {
	if let Some(mut flow) = core.agents.signin.flow.lock().await.take() {
		stop(&mut flow).await;
	}
}

/// How long the sidecar has to stop the runtime's CLI once told, before it is killed.
const STOP_WITHIN: Duration = Duration::from_secs(3);

/// Ends a sign-in's sidecar the way the contract cancels one: its input closes, and it stops the
/// runtime's CLI and exits. Killing it outright would leave the CLI running on its own.
async fn stop(flow: &mut Flow) {
	drop(flow.stdin.take());
	if tokio::time::timeout(STOP_WITHIN, flow.child.wait()).await.is_err() {
		let _ = flow.child.kill().await;
	}
}

/// Stops a sign-in under way, and takes away the folder it had begun, unless it made an account.
pub async fn cancel(core: &Arc<Core>) {
	let Some(mut flow) = core.agents.signin.flow.lock().await.take() else { return };
	end_flow(core, &mut flow).await;
}

/// Cancels the sign-in `id` only: one that took its place is left alone.
async fn cancel_one(core: &Arc<Core>, id: &str) {
	let taken = {
		let mut held = core.agents.signin.flow.lock().await;
		if held.as_ref().is_some_and(|flow| flow.id == id) { held.take() } else { None }
	};
	if let Some(mut flow) = taken {
		end_flow(core, &mut flow).await;
	}
}

async fn end_flow(core: &Core, flow: &mut Flow) {
	stop(flow).await;
	let made = matches!(*flow.phase.lock(), Phase::Done(_));
	if !made && accounts::find(core, &flow.id).is_none() {
		let _ = std::fs::remove_dir_all(&flow.folder);
	}
}

#[cfg(test)]
#[path = "signin_tests.rs"]
mod tests;
