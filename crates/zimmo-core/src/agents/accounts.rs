//! Accounts (spec 3.10): what pays for agents' turns, per runtime. The server's own Claude login is
//! always one; the person may sign in to another Claude account from the Accounts wizard
//! (signin.rs), or add an API key. A signed-in account's folder is made and kept by the core, in
//! `.zc/logins/<id>/`: a folder of the person's choosing is never taken. An account with a folder
//! from before ("folder") still runs its agents there, and can be removed.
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

/// The account every Claude agent uses until told otherwise: whatever `claude` is signed in to on the server.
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

/// Every account, each with the agents it pays for. A runtime's own login on the server ("machine":
/// Claude's always, another's once it was signed in from here) pays for that runtime's agents with
/// no account of their own.
pub fn all(core: &Core) -> Vec<Value> {
	let mut accounts = vec![json!({ "id": MACHINE, "runtime": "claude", "title": "Server's Claude login", "kind": "machine" })];
	accounts.extend(added(core));
	let agents = crate::agents::all(core);
	for account in &mut accounts {
		let id = account["id"].as_str().unwrap_or_default().to_string();
		let server = account["kind"] == "machine";
		let uses: Vec<&Value> = agents
			.iter()
			.filter(|agent| agent["runtime"] == account["runtime"])
			.filter(|agent| match agent["account"].as_str() {
				None | Some(MACHINE) => server,
				Some(own) => own == id,
			})
			.map(|agent| &agent["id"])
			.collect();
		account["agents"] = json!(uses);
	}
	accounts
}

/// The id of a runtime's own login on the server: Claude's is "machine", another's "server-<runtime>".
pub fn server_id(runtime: &str) -> String {
	if runtime == "claude" { MACHINE.to_string() } else { format!("server-{runtime}") }
}

/// Whether the account is a runtime's own login on the server, which an agent uses by having none.
pub fn is_server(core: &Core, id: &str) -> bool {
	id == MACHINE || find(core, id).is_some_and(|account| account["kind"] == "machine")
}

/// Keeps a note that the runtime's own login on the server was signed in from here (signin.rs, a
/// `shared` way), so the Accounts page lists it under its runtime. No folder and no key: agents of
/// that runtime with no account of their own use it. Signing in again takes the note's place.
pub(crate) fn remember_server(core: &Core, runtime: &str, title: &str, said: &Value) -> ApiResult<Value> {
	let id = server_id(runtime);
	let mut account = json!({ "id": id, "runtime": runtime, "title": format!("Server's {title} login"), "kind": "machine" });
	for (key, from) in [("email", "email"), ("plan", "plan")] {
		if let Some(value) = said[from].as_str().filter(|value| !value.is_empty()) {
			account[key] = json!(value);
		}
	}
	if let Some(email) = said["email"].as_str().filter(|email| !email.is_empty()) {
		account["title"] = json!(email);
	}
	let mut accounts = added(core);
	accounts.retain(|one| one["id"] != id.as_str());
	accounts.push(account.clone());
	write(core, &accounts)?;
	core.emit("settings.changed", json!({ "settings": crate::settings::read(core) }), None);
	Ok(account)
}

/// The account that pays for an agent's turns now: its own, else its runtime's login on the server.
pub fn payer(core: &Core, agent: &str) -> String {
	let found = crate::agents::record(core, agent).unwrap_or_default();
	match found["account"].as_str() {
		Some(own) if own != MACHINE => own.to_string(),
		_ => server_id(found["runtime"].as_str().unwrap_or("claude")),
	}
}

/// Whether the account is billed by what it uses, with no plan to run out: a key, or a sign-in to a console.
pub fn by_use(account: &Value) -> bool {
	account["kind"] == "api" || account["method"] == "api"
}

pub fn find(core: &Core, id: &str) -> Option<Value> {
	all(core).into_iter().find(|account| account["id"] == id)
}

/// What an agent's runtime is started with so that this account pays.
pub fn env(core: &Core, account: Option<&str>) -> Vec<(String, String)> {
	let Some(account) = account.and_then(|id| find(core, id)) else { return vec![] };
	match account["kind"].as_str() {
		// a key goes in the variable its runtime reads, as its Descriptor says (E.2); Claude's when it says none
		Some("api") => {
			let variable = key_variable(core, account["runtime"].as_str().unwrap_or("claude"));
			fs::read_to_string(key_file(core, account["id"].as_str().unwrap_or_default()))
				.map(|key| vec![(variable, key.trim().to_string())])
				.unwrap_or_default()
		}
		Some("folder") => account["folder"].as_str().map(|folder| vec![("CLAUDE_CONFIG_DIR".to_string(), folder.to_string())]).unwrap_or_default(),
		// a login made here: its folder is where the runtime reads its sign-in from, in each variable
		// its Descriptor names (`auth.folderEnv`); Claude's two (its folder, and what names its keychain entry) when it names none
		Some("login") => account["folder"]
			.as_str()
			.map(|folder| folder_variables(core, account["runtime"].as_str().unwrap_or("claude")).into_iter().map(|name| (name, folder.to_string())).collect())
			.unwrap_or_default(),
		_ => vec![],
	}
}

/// The environment variables a runtime reads its sign-in folder from (its Descriptor's `auth.folderEnv`).
pub fn folder_variables(core: &Core, runtime: &str) -> Vec<String> {
	let named: Vec<String> = crate::agents::runtimes::descriptor_now(core, runtime)
		.and_then(|found| found["auth"]["folderEnv"].as_array().map(|names| names.iter().filter_map(|name| name.as_str().map(str::to_string)).collect()))
		.unwrap_or_default();
	if named.is_empty() && runtime == "claude" {
		return vec!["CLAUDE_CONFIG_DIR".into(), "CLAUDE_SECURESTORAGE_CONFIG_DIR".into()];
	}
	named
}

/// The environment variable a runtime reads an API key from (its Descriptor's `auth.key`).
pub fn key_variable(core: &Core, runtime: &str) -> String {
	crate::agents::runtimes::descriptor_now(core, runtime)
		.and_then(|found| found["auth"]["key"].as_str().map(str::to_string))
		.unwrap_or_else(|| "ANTHROPIC_API_KEY".to_string())
}

pub fn bind(table: &mut Table) {
	table.now("account.list", |core, _, _| Ok(Value::Array(all(core))));
	table.now("account.add", add);
	table.now("account.remove", remove);
}

/// Keeps the account a sign-in made (signin.rs), named by who signed in. Signing in again as the
/// same person, the same way, takes the place of the account made before rather than adding one.
pub(crate) fn remember_login(core: &Core, id: &str, folder: &std::path::Path, runtime: &str, method: &str, said: &Value) -> ApiResult<Value> {
	let email = said["email"].as_str().filter(|email| !email.is_empty());
	let kind_of = said["kind"].as_str().unwrap_or(method);
	// with no address, the account is named by the way it signed in, as the runtime calls it
	let way = crate::agents::runtimes::descriptor_now(core, runtime).and_then(|found| {
		found["auth"]["login"].as_array()?.iter().find(|one| one["method"] == method).and_then(|one| one["title"].as_str().map(str::to_string))
	});
	let title = email.map(str::to_string).or(way).unwrap_or_else(|| match (runtime, kind_of) {
		("claude", "api") => "Anthropic Console".into(),
		("claude", _) => "Claude account".into(),
		_ => format!("{runtime} account"),
	});
	let mut account = json!({ "id": id, "runtime": runtime, "title": title, "kind": "login", "method": kind_of, "folder": folder.display().to_string() });
	for (key, from) in [("email", "email"), ("org", "org"), ("plan", "plan")] {
		if let Some(value) = said[from].as_str().filter(|value| !value.is_empty()) {
			account[key] = json!(value);
		}
	}
	let mut accounts = added(core);
	let same = accounts.iter().position(|one| {
		one["kind"] == "login"
			&& one["runtime"].as_str().unwrap_or("claude") == runtime
			&& email.is_some()
			&& one["email"].as_str() == email
			&& one["method"].as_str() == Some(kind_of)
	});
	match same {
		Some(at) => {
			// the account keeps its id, so the agents it pays for stay with it; the old folder goes
			let before = accounts[at].clone();
			account["id"] = before["id"].clone();
			if let Some(old) = before["folder"].as_str().filter(|old| *old != account["folder"].as_str().unwrap_or_default()) {
				if std::path::Path::new(old).starts_with(core.deck.own().join("logins")) {
					let _ = fs::remove_dir_all(old);
				}
				// its agents' runtimes were started on the old folder: the next turn starts them on the new one
				for agent in crate::agents::all(core).iter().filter(|agent| agent["account"] == before["id"]) {
					core.agents.runtimes.restart_when_idle(agent["id"].as_str().unwrap_or_default());
				}
			}
			account["replaced"] = json!(true);
			accounts[at] = account.clone();
			accounts[at].as_object_mut().map(|fields| fields.remove("replaced"));
		}
		None => accounts.push(account.clone()),
	}
	write(core, &accounts)?;
	core.emit("settings.changed", json!({ "settings": crate::settings::read(core) }), None);
	Ok(account)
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
	while id.is_empty() || id == MACHINE || id.starts_with("server-") || accounts.iter().any(|account| account["id"] == id.as_str()) {
		id = format!("{}-{}", deck::slug(title), crate::new_id(3)).trim_start_matches('-').to_string();
	}
	if args.get("folder").is_some() {
		return Err(ApiError::refused("a Claude login's folder is made and kept by ZimmoCanvas: sign in with account.signin instead"));
	}
	let account = match maybe(args, "key").filter(|key| !key.trim().is_empty()) {
		Some(key) => {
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
		None => return Err(ApiError::bad_args("an account is added with an API key (key); a Claude account is signed in with account.signin")),
	};
	accounts.push(account.clone());
	write(core, &accounts)?;
	core.emit("settings.changed", json!({ "settings": crate::settings::read(core) }), None);
	Ok(account)
}

fn remove(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let id = text(args, "account");
	if id == MACHINE {
		return Err(ApiError::refused("the server's own Claude login is not removed here: sign out with the claude command on the server"));
	}
	let mut accounts = added(core);
	let gone = accounts.iter().find(|account| account["id"] == id).cloned().ok_or_else(|| ApiError::not_found(format!("the account {id}")))?;
	accounts.retain(|account| account["id"] != id);
	write(core, &accounts)?;
	let _ = fs::remove_file(key_file(core, id));
	crate::agents::limits::forget(core, id);
	// a login made here goes with its folder; another Claude Code login's folder is not ours to remove
	if gone["kind"] == "login"
		&& let Some(folder) = gone["folder"].as_str().filter(|folder| std::path::Path::new(folder).starts_with(core.deck.own().join("logins")))
	{
		let _ = fs::remove_dir_all(folder);
	}
	// agents it paid for go back to the server's Claude login
	for agent in crate::agents::all(core).iter().filter(|agent| agent["account"] == id) {
		if let Some(mut record) = crate::agents::record(core, agent["id"].as_str().unwrap_or_default()) {
			record["account"] = Value::Null;
			let folder = crate::agents::folder(core, record["id"].as_str().unwrap_or_default());
			deck::put_whole(&folder.join("agent.json"), &record)?;
			core.agents.runtimes.restart_when_idle(record["id"].as_str().unwrap_or_default());
			crate::agents::changed(core, record["id"].as_str().unwrap_or_default());
		}
	}
	core.emit("settings.changed", json!({ "settings": crate::settings::read(core) }), None);
	Ok(Value::Null)
}
