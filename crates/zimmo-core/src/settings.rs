//! The person's settings (spec 3.13): theme, language, shortcuts, sync, screen reader support,
//! and experimental features, each off until switched on.
//! One file per person, `.zc/people/<person>/settings.json`; the last writer wins.

use crate::api::Caller;
use crate::calls::{Answer, Table};
use crate::workspace::merge;
use crate::{Core, deck};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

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
		"agents": { "sandbox": false, "folders": [], "updates": true },
		"firstRun": { "done": false },
		// features still being tried, each off until the person switches it on (3.13)
		"experimental": { "zoomCrossing": false },
		// which app opens each kind of file, and the folders on the server apps list files from (3.13, D.10)
		"openWith": {},
		"places": [],
	});
	if let Some(found) = fs::read(file(core)).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object) {
		merge(&mut settings, &found);
	}
	settings["deck"] = json!({ "folder": core.deck.root.display().to_string(), "name": core.deck.name });
	settings["person"] = json!(core.options.person);
	settings
}

pub fn bind(table: &mut Table) {
	table.now("settings.read", |core, _, _| Ok(read(core)));
	table.now("settings.update", update);
}

fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	// what agents may reach is the person's alone to say (3.23)
	if matches!(caller.kind, crate::api::Who::Agent | crate::api::Who::Card) && (args["set"].get("agents").is_some() || args["set"].get("places").is_some()) {
		return Err(crate::api::ApiError::refused("what agents may reach, and the places apps list, are the person's to change"));
	}
	let before = read(core);
	let mut settings = before.clone();
	merge(&mut settings, &args["set"]);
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
	if !settings["agents"]["sandbox"].is_boolean() {
		return Err(crate::api::ApiError::bad_args("agents.sandbox is true or false"));
	}
	crate::sandbox::check_folders(&settings["agents"]["folders"])?;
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
	// a change to what agents may reach reaches each agent when it starts again, between turns
	if before["agents"] != settings["agents"] {
		for agent in crate::agents::all(core) {
			if let Some(id) = agent["id"].as_str() {
				core.agents.runtimes.restart_when_idle(id);
			}
		}
	}
	Ok(Value::Null)
}
