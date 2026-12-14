//! Runtimes ZimmoCanvas installs for itself (spec E.2): a runtime whose Descriptor says
//! `install.managed` is installed by the sidecar (`main.ts install <runtime>`) into a folder of
//! ZimmoCanvas's own on its first use, never by the person, and brought up to date once a day
//! unless the person turned updates off (Settings, Agents: `agents.updates`).
//!
//! One install runs at a time. After one, the runtime list is read again, and the agents of a
//! runtime that changed start anew between turns.

use crate::Core;
use crate::agents::{self, runtimes, set_live};
use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, text};
use serde_json::{Value, json};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

/// How long an install or an update may take.
const INSTALL_WITHIN: Duration = Duration::from_secs(600);
/// How often installed runtimes are brought up to date.
const UPDATE_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// The runtime a new agent starts on, installed as soon as the core starts.
const DEFAULT_RUNTIME: &str = "claude";
/// How long after the core starts the first update check waits, so starting stays quick.
const FIRST_UPDATE_AFTER: Duration = Duration::from_secs(120);

/// One install at a time, for every runtime.
#[derive(Default)]
pub struct Installs {
	busy: tokio::sync::Mutex<()>,
}

pub fn bind(table: &mut Table) {
	table.waits("runtime.install", |core, args, _: Caller| async move { install(&core, text(&args, "runtime")).await });
}

/// A runtime's Descriptor, as the runtime list last said it.
async fn descriptor(core: &Arc<Core>, runtime: &str) -> Option<Value> {
	runtimes::list(core).await.as_array()?.iter().find(|one| one["runtime"] == runtime).cloned()
}

/// Installs a runtime ZimmoCanvas keeps for itself, or brings it up to date; answers the versions now installed.
pub async fn install(core: &Arc<Core>, runtime: &str) -> Answer {
	let found = descriptor(core, runtime).await.ok_or_else(|| ApiError::not_found(format!("the runtime {runtime}")))?;
	if found["install"]["managed"] != true {
		return Err(ApiError::bad_args(format!("{runtime} comes with ZimmoCanvas and is not installed on its own")));
	}
	let _one_at_a_time = core.agents.installs.busy.lock().await;
	let command = runtimes::sidecar(core);
	let mut child = Command::new(&command[0])
		.args(&command[1..])
		.arg("install")
		.arg(runtime)
		.stdin(Stdio::null())
		.stdout(Stdio::piped())
		.stderr(Stdio::null())
		.kill_on_drop(true)
		.spawn()
		.map_err(|e| ApiError::failed(format!("the runtime could not be installed ({e}): agents need Node 24 or newer")))?;
	let stdout = child.stdout.take().ok_or_else(|| ApiError::failed("the installer has no output"))?;
	let read = async {
		let mut lines = BufReader::new(stdout).lines();
		let mut last = Value::Null;
		while let Ok(Some(line)) = lines.next_line().await {
			if let Ok(said) = serde_json::from_str::<Value>(&line) {
				last = said;
			}
		}
		last
	};
	let said = tokio::time::timeout(INSTALL_WITHIN, read).await.map_err(|_| ApiError::failed(format!("installing {runtime} took more than ten minutes")))?;
	let _ = child.wait().await;
	let before = found["install"]["versions"].clone();
	runtimes::forget_list(core);
	match said["type"].as_str() {
		Some("installed") => {
			let versions = said["versions"].clone();
			// what runs it changed: each of its agents starts anew between turns
			if versions != before {
				for agent in agents::all(core).iter().filter(|agent| agent["runtime"] == runtime) {
					if let Some(id) = agent["id"].as_str() {
						core.agents.runtimes.restart_when_idle(id);
					}
				}
			}
			core.emit("runtime.changed", json!({ "runtime": runtime, "versions": versions }), None);
			Ok(json!({ "runtime": runtime, "versions": versions, "updated": versions != before }))
		}
		_ => Err(ApiError::failed(format!("{runtime} could not be installed: {}", said["message"].as_str().unwrap_or("the installer said nothing")))),
	}
}

/// Before an agent's runtime starts: one ZimmoCanvas installs for itself is installed first, and
/// the agent's line says so meanwhile.
pub async fn ready_for(core: &Arc<Core>, agent: &str) -> ApiResult<()> {
	let Some(runtime) = agents::record(core, agent).and_then(|record| record["runtime"].as_str().map(str::to_string)) else { return Ok(()) };
	let Some(found) = descriptor(core, &runtime).await else { return Ok(()) };
	if found["install"]["managed"] != true || found["install"]["installed"] == true {
		return Ok(());
	}
	let title = found["title"].as_str().unwrap_or(&runtime).to_string();
	set_live(core, agent, |live| live.line = format!("Installing {title}, once"));
	install(core, &runtime).await.map(|_| ())
}

/// Brings every installed runtime up to date once a day, while the person lets it (Settings, Agents).
/// ZIMMO_NO_UPDATES turns it off for a core that is only being checked (the live suite), so it never
/// touches the runtimes the person's own core keeps.
pub fn keep_up_to_date(core: &Arc<Core>) {
	if std::env::var_os("ZIMMO_NO_UPDATES").is_some() {
		return;
	}
	let core = core.clone();
	tokio::spawn(async move {
		// Claude, the runtime a new agent starts on, is installed at once when it is not there, so the first agent does not wait for it
		let listed = runtimes::list(&core).await;
		if listed.as_array().into_iter().flatten().any(|one| one["runtime"] == DEFAULT_RUNTIME && one["install"]["managed"] == true && one["install"]["installed"] != true)
			&& let Err(e) = install(&core, DEFAULT_RUNTIME).await
		{
			eprintln!("zimmod: {DEFAULT_RUNTIME} could not be installed: {e}");
		}
		tokio::time::sleep(FIRST_UPDATE_AFTER).await;
		loop {
			if crate::settings::read(&core)["agents"]["updates"] != false {
				let listed = runtimes::list(&core).await;
				for one in listed.as_array().into_iter().flatten().filter(|one| one["install"]["installed"] == true) {
					if let Some(runtime) = one["runtime"].as_str()
						&& let Err(e) = install(&core, runtime).await
					{
						eprintln!("zimmod: {runtime} was not brought up to date: {e}");
					}
				}
			}
			tokio::time::sleep(UPDATE_EVERY).await;
		}
	});
}

#[cfg(test)]
mod tests {
	use crate::testing::{call, core_with};
	use serde_json::json;

	/// A stand-in sidecar: it lists one runtime ZimmoCanvas installs for itself, installs it by
	/// leaving a mark in a folder, and then says it is installed; as that runtime it ends each turn.
	const STAND_IN: &str = r#"
mark="$ZC_MARK"
case "$1" in
	list)
		if [ -f "$mark" ]; then state='"installed":true,"versions":{"tool":"2.0.0"}'; else state='"installed":false,"versions":{}'; fi
		printf '[{"runtime":"tool","title":"Tool","ready":true,"models":[],"can":{},"auth":{"key":"TOOL_API_KEY"},"install":{"managed":true,%s}},{"runtime":"echo","title":"Echo","ready":true,"models":[],"can":{}}]\n' "$state" ;;
	install) printf '{"type":"installing"}\n'; : > "$mark"; printf '{"type":"installed","runtime":"tool","versions":{"tool":"2.0.0"}}\n' ;;
	tool)
		while IFS= read -r line; do
			case "$line" in
				*'"type":"turn"'*) turn=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/'); printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"done"}}\n{"type":"done","turn":"%s","usage":{}}\n' "$turn" "$turn" ;;
			esac
		done ;;
esac
"#;

	#[tokio::test]
	async fn a_runtime_zimmocanvas_keeps_is_installed_on_first_use_and_its_key_goes_in_its_own_variable() {
		let mark = std::env::temp_dir().join(format!("zc-install-mark-{}", crate::new_id(6)));
		// the stand-in reads where to leave its mark from its environment
		unsafe { std::env::set_var("ZC_MARK", &mark) };
		let scratch = core_with(Some(vec!["sh".into(), "-c".into(), STAND_IN.into(), "stand-in".into()]));
		let core = &scratch.core;
		let listed = call(core, "runtime.list", json!({})).await;
		assert_eq!(listed[0]["install"]["installed"], false);
		// an agent of it can be made before it is installed; its first message installs it
		let id = call(core, "agent.create", json!({ "name": "Tooly", "runtime": "tool" })).await["id"].as_str().expect("an id").to_string();
		call(core, "agent.send", json!({ "agent": id, "message": "hello" })).await;
		for _ in 0..200 {
			if crate::agents::conversations::events(core, &id, None, false).iter().any(|event| event["kind"] == "usage") {
				break;
			}
			tokio::time::sleep(std::time::Duration::from_millis(25)).await;
		}
		assert!(mark.exists(), "installed on first use");
		assert_eq!(call(core, "runtime.list", json!({})).await[0]["install"]["installed"], true);
		// installing again is an update; nothing changed
		let again = call(core, "runtime.install", json!({ "runtime": "tool" })).await;
		assert_eq!((&again["versions"]["tool"], &again["updated"]), (&json!("2.0.0"), &json!(false)));
		// a runtime that comes with ZimmoCanvas is not installed on its own
		assert_eq!(core.call("runtime.install", json!({ "runtime": "echo" }), core.person()).await.expect_err("built in").code, "bad-arguments");
		// an API key for it goes in the variable its Descriptor names
		let account = call(core, "account.add", json!({ "title": "Tool key", "runtime": "tool", "key": "k-123" })).await;
		assert_eq!(super::super::accounts::env(core, account["id"].as_str()), vec![("TOOL_API_KEY".to_string(), "k-123".to_string())]);
		let _ = std::fs::remove_file(mark);
	}
}
