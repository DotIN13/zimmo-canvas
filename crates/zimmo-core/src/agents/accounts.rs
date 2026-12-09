//! Accounts (spec 3.10): what pays for agents' turns, per runtime. This Mac's own Claude login is
//! always one; the person may add an API key, or the folder of another Claude Code login.
//!
//! The list is `.zc/accounts.json`. A key is kept apart in `.zc/keys/<id>`, readable only by the
//! person, and is never answered by any call.

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, maybe, text};
use crate::{Core, deck};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

/// The account every Claude agent uses until told otherwise: whatever `claude` is signed in to here.
pub const MACHINE: &str = "machine";

fn file(core: &Core) -> PathBuf {
	core.deck.own().join("accounts.json")
}

fn key_file(core: &Core, id: &str) -> PathBuf {
	core.deck.own().join("keys").join(id)
}

fn added(core: &Core) -> Vec<Value> {
	fs::read(file(core)).ok().and_then(|bytes| serde_json::from_slice::<Vec<Value>>(&bytes).ok()).unwrap_or_default()
}

/// Every account, each with the agents it pays for.
pub fn all(core: &Core) -> Vec<Value> {
	let mut accounts = vec![json!({ "id": MACHINE, "runtime": "claude", "title": "This Mac's Claude login", "kind": "machine" })];
	accounts.extend(added(core));
	let agents = crate::agents::all(core);
	for account in &mut accounts {
		let id = account["id"].as_str().unwrap_or_default().to_string();
		let uses: Vec<&Value> = agents
			.iter()
			.filter(|agent| agent["account"].as_str().unwrap_or(MACHINE) == id && agent["runtime"] == account["runtime"])
			.map(|agent| &agent["id"])
			.collect();
		account["agents"] = json!(uses);
	}
	accounts
}

pub fn find(core: &Core, id: &str) -> Option<Value> {
	all(core).into_iter().find(|account| account["id"] == id)
}

/// What an agent's runtime is started with so that this account pays.
pub fn env(core: &Core, account: Option<&str>) -> Vec<(String, String)> {
	let Some(account) = account.and_then(|id| find(core, id)) else { return vec![] };
	match account["kind"].as_str() {
		Some("api") => fs::read_to_string(key_file(core, account["id"].as_str().unwrap_or_default()))
			.map(|key| vec![("ANTHROPIC_API_KEY".to_string(), key.trim().to_string())])
			.unwrap_or_default(),
		Some("folder") => account["folder"].as_str().map(|folder| vec![("CLAUDE_CONFIG_DIR".to_string(), folder.to_string())]).unwrap_or_default(),
		_ => vec![],
	}
}

pub fn bind(table: &mut Table) {
	table.now("account.list", |core, _, _| Ok(Value::Array(all(core))));
	table.now("account.add", add);
	table.now("account.remove", remove);
}

fn write(core: &Core, accounts: &[Value]) -> ApiResult<()> {
	fs::write(file(core), deck::pretty(&json!(accounts)))?;
	Ok(())
}

fn add(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let title = text(args, "title").trim();
	if title.is_empty() {
		return Err(ApiError::bad_args("an account needs a title to tell it from the others"));
	}
	let mut accounts = added(core);
	let mut id = deck::slug(title);
	while id.is_empty() || id == MACHINE || accounts.iter().any(|account| account["id"] == id.as_str()) {
		id = format!("{}-{}", deck::slug(title), crate::new_id(3)).trim_start_matches('-').to_string();
	}
	let account = match (maybe(args, "key"), maybe(args, "folder")) {
		(Some(key), None) => {
			let file = key_file(core, &id);
			if let Some(parent) = file.parent() {
				fs::create_dir_all(parent)?;
			}
			fs::write(&file, key.trim())?;
			#[cfg(unix)]
			{
				use std::os::unix::fs::PermissionsExt;
				fs::set_permissions(&file, fs::Permissions::from_mode(0o600))?;
			}
			json!({ "id": id, "runtime": maybe(args, "runtime").unwrap_or("claude"), "title": title, "kind": "api" })
		}
		(None, Some(folder)) if std::path::Path::new(folder).is_dir() => {
			json!({ "id": id, "runtime": maybe(args, "runtime").unwrap_or("claude"), "title": title, "kind": "folder", "folder": folder })
		}
		(None, Some(folder)) => return Err(ApiError::not_found(format!("the folder {folder}"))),
		_ => return Err(ApiError::bad_args("an account is added with an API key (key) or the folder of a Claude Code login (folder), one of the two")),
	};
	accounts.push(account.clone());
	write(core, &accounts)?;
	core.emit("settings.changed", json!({ "settings": crate::settings::read(core) }), None);
	Ok(account)
}

fn remove(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let id = text(args, "account");
	if id == MACHINE {
		return Err(ApiError::refused("this Mac's own login is not removed here: sign out with the claude command"));
	}
	let mut accounts = added(core);
	let before = accounts.len();
	accounts.retain(|account| account["id"] != id);
	if accounts.len() == before {
		return Err(ApiError::not_found(format!("the account {id}")));
	}
	write(core, &accounts)?;
	let _ = fs::remove_file(key_file(core, id));
	// agents it paid for go back to this Mac's login
	for agent in crate::agents::all(core).iter().filter(|agent| agent["account"] == id) {
		if let Some(mut record) = crate::agents::record(core, agent["id"].as_str().unwrap_or_default()) {
			record["account"] = Value::Null;
			let folder = crate::agents::folder(core, record["id"].as_str().unwrap_or_default());
			fs::write(folder.join("agent.json"), deck::pretty(&record))?;
			core.agents.runtimes.restart_when_idle(record["id"].as_str().unwrap_or_default());
			crate::agents::changed(core, record["id"].as_str().unwrap_or_default());
		}
	}
	core.emit("settings.changed", json!({ "settings": crate::settings::read(core) }), None);
	Ok(Value::Null)
}
