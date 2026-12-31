//! Changes from outside (spec B.5): a person or an agent's own tools edit a file of the deck, the
//! core notices, works out what changed and takes it into the right history with who made it,
//! when it can tell.
//!
//! Many files written at once are one change: a path is acted on 150 ms after it was last
//! written (D.9).

use crate::agents::turns;
use crate::api::Caller;
use crate::canvas::canvases::HOME;
use crate::canvas::cards;
use crate::{Core, now};
use notify::{RecursiveMode, Watcher};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// A path is acted on this long after its last write.
const SETTLES_IN: u64 = 150;

/// Watches the deck's folder until the core stops. The watcher lives as long as the task.
pub fn start(core: Arc<Core>) -> notify::Result<()> {
	let (changed, mut changes) = tokio::sync::mpsc::unbounded_channel::<PathBuf>();
	let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
		if let Ok(event) = event
			&& !matches!(event.kind, notify::EventKind::Access(_))
		{
			for path in event.paths {
				let _ = changed.send(path);
			}
		}
	})?;
	watcher.watch(&core.deck.root, RecursiveMode::Recursive)?;
	tokio::spawn(async move {
		let _watcher = watcher;
		let mut waiting: HashMap<String, u64> = HashMap::new();
		let mut tick = tokio::time::interval(Duration::from_millis(50));
		loop {
			tokio::select! {
				path = changes.recv() => match path {
					Some(path) => {
						if let Some(inside) = core.deck.relative(&path).filter(|inside| watched(inside)) {
							waiting.insert(inside, now());
						}
					}
					None => break,
				},
				_ = tick.tick() => {
					let settled: Vec<String> = waiting.iter().filter(|(_, time)| now().saturating_sub(**time) >= SETTLES_IN).map(|(path, _)| path.clone()).collect();
					for path in &settled {
						waiting.remove(path);
					}
					if !settled.is_empty() {
						act(&core, settled);
					}
				}
			}
		}
	});
	Ok(())
}

/// True for a path whose changes mean something: not the core's own files, not histories.
fn watched(inside: &str) -> bool {
	let parts: Vec<&str> = inside.split('/').collect();
	let name = parts.last().copied().unwrap_or_default();
	!(parts.iter().any(|part| *part == ".zc" || *part == ".git" || *part == "node_modules")
		|| name.ends_with(".loro")
		|| name == ".DS_Store"
		|| name.ends_with('~')
		|| name.starts_with(".#"))
}

/// Acts on the paths that settled, each card and canvas once.
fn act(core: &Arc<Core>, paths: Vec<String>) {
	let mut cards_changed: HashMap<String, Vec<String>> = HashMap::new();
	let mut apps_changed: HashMap<String, Option<Caller>> = HashMap::new();
	let mut told = (false, false);
	for path in &paths {
		let parts: Vec<&str> = path.split('/').collect();
		match parts.as_slice() {
			["home.pen"] => canvas_changed(core, HOME, path),
			["canvases", name, "canvas.pen"] => canvas_changed(core, name, path),
			["canvases", _] | ["canvases", _, ..] => told.0 = true,
			["cards", name] => {
				told.1 = true;
				if !core.cards.exists(core, name) {
					core.cards.forget(&crate::urls::Url::Card { name: name.to_string(), part: None });
				}
			}
			["cards", name, rest @ ..] if !rest.is_empty() => cards_changed.entry(name.to_string()).or_default().push(rest.join("/")),
			["assets", ..] => asset_changed(core, path),
			["apps", _, "app.json"] | ["apps", _] => core.emit("deck.changed", json!({ "what": "apps" }), None),
			// what git keeps of an app is not the app's own files
			["apps", _, ".git", ..] => {}
			// a source of an app that builds: built again once, whoever wrote it remembered (D.14)
			["apps", name, rest @ ..] if !rest.is_empty() => {
				let inside = rest.join("/");
				// and the app has something to commit, when the turn that wrote it ends (D.15)
				if rest[0] != "node_modules" && crate::deck::is_name(name) {
					core.repos.touched(name, turns::wrote_lately(core, path).as_ref());
					// what it names as its data is synced as files (B.7)
					core.sync.files.touched(&crate::sync::files::app_data(name));
				}
				if crate::apps::manifest(core, name).and_then(|m| crate::apps::build_spec(&m)).is_some_and(|spec| crate::apps::builds_from(&spec, &inside)) {
					let writer = turns::wrote_lately(core, path);
					let kept = apps_changed.entry(name.to_string()).or_default();
					if writer.is_some() {
						*kept = writer;
					}
				}
			}
			["agents", id, "agent.json"] => crate::agents::changed(core, id),
			_ => {}
		}
	}
	for (name, writer) in apps_changed {
		core.apps.sources_changed(core, &name, writer.as_ref());
	}
	for (name, files) in cards_changed {
		card_changed(core, &name, &files);
		told.1 |= files.iter().any(|file| file == "index.html" || file == "card.json");
	}
	if told.0 {
		core.emit("deck.changed", json!({ "what": "canvases" }), None);
	}
	if told.1 {
		core.emit("deck.changed", json!({ "what": "cards" }), None);
	}
}

/// Who changed a file: the agent whose runtime said it wrote it in the last two seconds, else
/// nobody the core knows, and the file is named instead.
pub(crate) fn who(core: &Core, path: &str) -> Caller {
	turns::wrote_lately(core, path).unwrap_or_else(|| Caller::file(path))
}

fn canvas_changed(core: &Arc<Core>, name: &str, path: &str) {
	if !core.canvases.exists(core, name) {
		return;
	}
	// an invalid file is not taken: the history stays, and whoever watches is told why
	if let Err(error) = core.canvases.file_changed(core, name, &who(core, path)) {
		core.emit(
			"canvas.changed",
			json!({ "canvas": name, "summary": format!("Not taken in: {}", error.message), "caller": Caller::file(path).to_json() }),
			Some(&format!("#canvas/{name}")),
		);
	}
}

/// Files in a card's folder changed. Its code parts go into its history; a file it lists but does
/// not keep refreshes it; a file of a kind a card's folder does not hold is moved to assets/ (D.3).
fn card_changed(core: &Arc<Core>, name: &str, files: &[String]) {
	let folder = cards::folder(core, name);
	if !core.cards.exists(core, name) {
		return;
	}
	let manifest = cards::manifest(core, name);
	let parts = cards::parts(&manifest);
	let listed = cards::listed(&manifest);
	let mut code = false;
	for file in files {
		if file == "state.json" {
			continue;
		}
		let kind = Path::new(file).extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
		if parts.contains(file) {
			code = true;
		} else if !cards::CODE.contains(&kind.as_str()) && folder.join(file).is_file() {
			move_to_assets(core, name, file);
			code = true;
		} else if listed.contains(file) {
			core.cards.asset_changed(core, name, file);
		}
	}
	if code {
		let by = files
			.iter()
			.find_map(|file| turns::wrote_lately(core, &format!("cards/{name}/{file}")))
			.unwrap_or_else(|| Caller::file(format!("cards/{name}/{}", files.first().map(String::as_str).unwrap_or("index.html"))));
		if let Err(error) = core.cards.files_changed(core, name, &by) {
			eprintln!("zimmod: {name}'s files were not taken in: {}", error.message);
		}
	}
}

/// A picture, a font or another file that is not code was saved into a card's folder: it moves to
/// `assets/<card>/`, and the card's parts that named it now name it there.
fn move_to_assets(core: &Arc<Core>, name: &str, file: &str) {
	let from = cards::folder(core, name).join(file);
	let into = core.deck.assets().join(name).join(file);
	let moved = into.parent().map(std::fs::create_dir_all).unwrap_or(Ok(())).and_then(|_| std::fs::rename(&from, &into));
	if moved.is_err() {
		return;
	}
	let url = crate::urls::Url::Asset(format!("{name}/{file}")).to_string();
	let manifest = cards::manifest(core, name);
	for part in cards::parts(&manifest).iter().filter(|part| part.as_str() != "card.json") {
		let path = cards::folder(core, name).join(part);
		if let Ok(text) = std::fs::read_to_string(&path) {
			// the file as the part wrote it: in quotes or brackets, alone or after "./"
			let mut mended = text.clone();
			for (open, close) in [("\"", "\""), ("'", "'"), ("(", ")")] {
				for written in [file.to_string(), format!("./{file}")] {
					mended = mended.replace(&format!("{open}{written}{close}"), &format!("{open}{url}{close}"));
				}
			}
			if mended != text {
				let _ = std::fs::write(&path, mended);
			}
		}
	}
	// the manifest lists it where it now is
	let mut manifest = manifest;
	if let Some(files) = manifest.get_mut("files").and_then(Value::as_array_mut) {
		files.retain(|listed| listed.as_str().map(|l| l.trim_start_matches("./")) != Some(file));
		files.push(json!(url));
		let _ = std::fs::write(cards::folder(core, name).join("card.json"), crate::deck::pretty(&manifest));
	}
	eprintln!("zimmod: {file} is not a card's own part, so it was moved from cards/{name}/ to assets/{name}/ and the card now names it as {url}");
}

/// A file in assets/ changed: every page is told, for the cards that load it, and the cards that list it refresh (D.9).
fn asset_changed(core: &Arc<Core>, path: &str) {
	// the project's files are looked at again, to sync what changed (B.7)
	if let Some(project) = path.trim_start_matches("assets/").split('/').next() {
		core.sync.files.touched(project);
	}
	let url = crate::urls::Url::Asset(path.trim_start_matches("assets/").to_string()).to_string();
	// first, so a card that starts again asks for the new file
	core.emit("asset.changed", json!({ "url": url }), None);
	for name in core.cards.names(core) {
		if cards::listed(&cards::manifest(core, &name)).contains(&url) {
			core.cards.asset_changed(core, &name, &url);
		}
	}
}
