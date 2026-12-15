//! The person's settings (spec 3.13): theme, language, shortcuts, sync, screen reader support,
//! and experimental features, each off until switched on.
//! One file per person, `.zc/people/<person>/settings.json`.
//!
//! One owner (principle 9): every change is read, made and written as one step under `OWNER`, so
//! two changes close together both stay. A list is changed one entry at a time (`sandbox.update`,
//! `filesystem.update`), never sent whole by a page that read it earlier, and every change answers the
//! settings with their `version`, one more than before, so a page draws only what is newer.

use crate::api::{ApiResult, Caller};
use crate::calls::{Answer, Table, text};
use crate::workspace::merge;
use crate::{Core, deck};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

/// The one owner of the settings: a change holds it from reading the file to writing it.
static OWNER: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

fn file(core: &Core) -> PathBuf {
	core.deck.own().join("people").join(deck::slug(&core.options.person)).join("settings.json")
}

/// The settings, with what the person never set filled in.
pub fn read(core: &Core) -> Value {
	let mut settings = json!({
		"theme": "system",
		// the colour every app, card and the page use, "#rrggbb"; null while each app keeps its own (3.13)
		"accent": null,
		// when no banner comes in, "HH:MM" to "HH:MM" in the person's own time; null for never (3.20)
		"quiet": null,
		"language": "en",
		"shortcuts": {},
		"sync": { "on": false, "server": null },
		"screenReader": false,
		// with the sandbox on, agents work only in the deck, the temporary folders and these (3.23)
		// updates: keep the runtimes ZimmoCanvas installs for itself up to date (E.2)
		"agents": { "sandbox": { "on": false, "folders": [] }, "updates": true },
		"firstRun": { "done": false },
		// features still being tried, each off until the person switches it on (3.13)
		"experimental": { "zoomCrossing": false },
		// which app opens each kind of file, and the folders on the server apps may open files from (3.13, D.10)
		"openWith": {},
		"filesystem": [],
		// which apps' layers show (D.16), by the app's name: true or false once the person has said;
		// an app not named here shows its layer only when it is ZimmoCanvas's own (rules/layers.json)
		"layers": {},
		// one more with each change, so a page tells a newer answer from an older one (3.13)
		"version": 0,
	});
	if let Some(mut found) = fs::read(file(core)).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object) {
		renamed(&mut found);
		merge(&mut settings, &found);
	}
	settings["deck"] = json!({ "folder": core.deck.root.display().to_string(), "name": core.deck.name });
	settings["person"] = json!(core.options.person);
	settings
}

/// Settings written under older names, taken to the current ones (spec 0.54): the agents' sandbox
/// is `agents.sandbox` = { on, folders } (3.23), once a switch `agents.sandbox` beside a list
/// `agents.folders` or `agents.sandboxFolders`; the folders apps may open files from are
/// `filesystem` (3.13), once `places` or `fileAccess`. True when anything was renamed.
fn renamed(settings: &mut Value) -> bool {
	let mut any = false;
	if let Some(agents) = settings.get_mut("agents").and_then(Value::as_object_mut) {
		if let Some(on) = agents.get("sandbox").and_then(Value::as_bool) {
			agents.insert("sandbox".into(), json!({ "on": on }));
			any = true;
		}
		for old in ["folders", "sandboxFolders"] {
			if let Some(list) = agents.shift_remove(old) {
				let sandbox = agents.entry("sandbox").or_insert_with(|| json!({}));
				if let Some(sandbox) = sandbox.as_object_mut() {
					sandbox.entry("folders").or_insert(list);
				}
				any = true;
			}
		}
	}
	if let Some(fields) = settings.as_object_mut() {
		for old in ["places", "fileAccess"] {
			if let Some(list) = fields.shift_remove(old) {
				fields.entry("filesystem").or_insert(list);
				any = true;
			}
		}
	}
	any
}

/// Rewrites the person's settings file under the new names, once, as the core starts.
pub fn convert(core: &Core) {
	let _owner = OWNER.lock();
	let file = file(core);
	let Some(mut found) = fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object) else { return };
	if renamed(&mut found)
		&& let Err(e) = fs::write(&file, deck::pretty(&found))
	{
		eprintln!("zimmod: the settings could not be written under their new names: {e}");
	}
}

/// The settings that are the person's on every machine, which sync carries (B.7). The rest say
/// how one machine is set up: its folders, its sandbox, whether it syncs.
const SHARED: &[&str] = &["theme", "accent", "quiet", "language", "shortcuts", "screenReader", "experimental", "openWith"];

/// The shared settings as the line carries them. Quiet hours go as one value, a list of from
/// and to, so two machines changing them apart never leave a from without its to.
pub(crate) fn shared(core: &Core) -> Value {
	let settings = read(core);
	let mut out = serde_json::Map::new();
	for key in SHARED {
		let value = &settings[*key];
		out.insert((*key).to_string(), if *key == "quiet" && value.is_object() { json!([value["from"], value["to"]]) } else { value.clone() });
	}
	Value::Object(out)
}

/// Writes the shared settings as they came from another machine, as one change like any other.
/// Nothing is written or told when they are what this machine has already.
pub(crate) fn take_shared(core: &Core, came: &Value) -> ApiResult<()> {
	let now = shared(core);
	if SHARED.iter().all(|key| came.get(*key).is_none_or(|value| *value == now[*key])) {
		return Ok(());
	}
	change(core, |settings| {
		for key in SHARED {
			let Some(value) = came.get(*key) else { continue };
			settings[*key] = if *key == "quiet" && value.is_array() { json!({ "from": value[0], "to": value[1] }) } else { value.clone() };
		}
		Ok(())
	})
	.map(|_| ())
}

pub fn bind(table: &mut Table) {
	table.now("settings.read", |core, _, _| Ok(read(core)));
	table.now("settings.update", update);
	table.now("sandbox.update", agent_sandbox);
	table.now("filesystem.update", file_access);
}

/// What agents may reach is the person's alone to say (3.23).
fn persons_own(caller: &Caller) -> ApiResult<()> {
	if matches!(caller.kind, crate::api::Who::Agent | crate::api::Who::Card) {
		return Err(crate::api::ApiError::refused("what agents may reach, the places apps list, and which apps show a layer are the person's to change"));
	}
	Ok(())
}

fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	// a caller still using the old names is understood
	let mut wanted = args["set"].clone();
	renamed(&mut wanted);
	// what agents may reach, the places apps list, and which app may draw over the whole screen
	if wanted.get("agents").is_some() || wanted.get("filesystem").is_some() || wanted.get("layers").is_some() {
		persons_own(caller)?;
	}
	change(core, |settings| {
		merge(settings, &wanted);
		Ok(())
	})
}

/// Two paths name the same folder, written with a trailing separator or without.
fn same_path(a: &str, b: &str) -> bool {
	a.trim_end_matches(['/', '\\']) == b.trim_end_matches(['/', '\\'])
}

/// One folder of the agents' list added, changed or (access null) taken out, on the list as it is
/// now (3.23). The deck is always open, so it is never listed.
fn agent_sandbox(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	persons_own(caller)?;
	let path = text(args, "path").trim().to_string();
	if path.is_empty() {
		return Err(crate::api::ApiError::bad_args("path is the folder's whole path on the server"));
	}
	let access = match &args["access"] {
		Value::Null => None,
		Value::String(access) if matches!(access.as_str(), "read" | "write" | "block") => Some(access.clone()),
		_ => return Err(crate::api::ApiError::bad_args("access is \"read\", \"write\", \"block\", or null to take it out")),
	};
	let deck = core.deck.root.display().to_string();
	change(core, |settings| {
		if same_path(&path, &deck) {
			return Ok(());
		}
		let mut list: Vec<Value> = settings["agents"]["sandbox"]["folders"].as_array().cloned().unwrap_or_default();
		list.retain(|one| !one["path"].as_str().is_some_and(|there| same_path(there, &path)));
		if let Some(access) = access {
			list.push(json!({ "path": path, "access": access }));
		}
		settings["agents"]["sandbox"]["folders"] = Value::Array(list);
		Ok(())
	})
}

/// One folder Documents and Preview list files from (a place) added, or (remove) taken out, on
/// the list as it is now (3.13).
fn file_access(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	persons_own(caller)?;
	let url = text(args, "url").to_string();
	if !url.starts_with("file:///") {
		return Err(crate::api::ApiError::bad_args("url is a folder on the server, as a file:/// URL"));
	}
	let remove = args["remove"].as_bool().unwrap_or(false);
	change(core, |settings| {
		let mut list: Vec<Value> = settings["filesystem"].as_array().cloned().unwrap_or_default();
		list.retain(|one| one.as_str() != Some(url.as_str()));
		if !remove {
			list.push(json!(url));
		}
		settings["filesystem"] = Value::Array(list);
		Ok(())
	})
}

/// Makes one change to the settings as one step: read, changed by `make`, checked, written with the
/// next version, and told. Answers the settings as they now are.
fn change(core: &Core, make: impl FnOnce(&mut Value) -> ApiResult<()>) -> Answer {
	let _owner = OWNER.lock();
	let before = read(core);
	let mut settings = before.clone();
	make(&mut settings)?;
	settings["version"] = json!(before["version"].as_u64().unwrap_or(0) + 1);
	if !matches!(settings["theme"].as_str(), Some("light" | "dark" | "system")) {
		return Err(crate::api::ApiError::bad_args("theme is \"light\", \"dark\" or \"system\""));
	}
	let accent = &settings["accent"];
	if !accent.is_null()
		&& !accent.as_str().is_some_and(|color| color.len() == 7 && color.starts_with('#') && color[1..].chars().all(|c| c.is_ascii_hexdigit()))
	{
		return Err(crate::api::ApiError::bad_args("accent is a colour as \"#rrggbb\", or null for each app's own"));
	}
	let quiet = &settings["quiet"];
	let clock = |value: &Value| {
		value.as_str().is_some_and(|t| {
			t.len() == 5 && t.as_bytes()[2] == b':' && t[..2].parse::<u8>().is_ok_and(|h| h < 24) && t[3..].parse::<u8>().is_ok_and(|m| m < 60)
		})
	};
	if !quiet.is_null() && !(clock(&quiet["from"]) && clock(&quiet["to"])) {
		return Err(crate::api::ApiError::bad_args("quiet is { \"from\": \"HH:MM\", \"to\": \"HH:MM\" }, or null for never"));
	}
	if !settings["agents"]["updates"].is_boolean() {
		return Err(crate::api::ApiError::bad_args("agents.updates is true or false"));
	}
	if !settings["agents"]["sandbox"]["on"].is_boolean() {
		return Err(crate::api::ApiError::bad_args("agents.sandbox.on is true or false"));
	}
	if !settings["layers"].as_object().is_some_and(|layers| layers.iter().all(|(app, on)| deck::is_name(app) && on.is_boolean())) {
		return Err(crate::api::ApiError::bad_args("layers says which apps show their layer: { \"<app>\": true or false }"));
	}
	crate::sandbox::check_folders(&settings["agents"]["sandbox"]["folders"])?;
	// where the deck is belongs to how the core was started, not to the file
	let mut kept = settings.clone();
	if let Some(fields) = kept.as_object_mut() {
		fields.shift_remove("deck");
		fields.shift_remove("person");
	}
	let file = file(core);
	if let Some(parent) = file.parent() {
		fs::create_dir_all(parent)?;
	}
	fs::write(&file, deck::pretty(&kept))?;
	core.emit("settings.changed", json!({ "settings": settings }), None);
	core.sync.touched(crate::sync::own::SETTINGS);
	// a change to what agents may reach reaches each agent when it starts again, between turns
	if before["agents"] != settings["agents"] {
		for agent in crate::agents::all(core) {
			if let Some(id) = agent["id"].as_str() {
				core.agents.runtimes.restart_when_idle(id);
			}
		}
	}
	Ok(settings)
}
