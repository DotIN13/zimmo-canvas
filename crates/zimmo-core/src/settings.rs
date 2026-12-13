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
		"language": "en",
		"shortcuts": {},
		"sync": { "on": false, "server": null },
		"screenReader": false,
		"agents": { "sandbox": false },
		"firstRun": { "done": false },
		// features still being tried, each off until the person switches it on (3.13)
		"experimental": { "zoomCrossing": false },
		// which app opens each kind of file, and the folders of this device apps list files from (3.13, D.10)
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

fn update(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let mut settings = read(core);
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
	Ok(Value::Null)
}
