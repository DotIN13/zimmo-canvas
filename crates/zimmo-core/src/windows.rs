//! Windows (spec C.5): opening, moving, stacking and closing the windows of each desktop, for the
//! person, agents and links alike. Where they are is part of the workspace (workspace.rs).
//!
//! A window belongs to the desktop it was opened on, or to "everywhere" and shows on all of them.

use crate::Core;
use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, maybe, number, text};
use crate::canvas::{cards, links};
use crate::urls::Url;
use crate::workspace::{desktop_url, windows_of};
use serde_json::{Value, json};
use std::sync::Arc;

/// The desktop name of windows that show on every desktop.
const EVERYWHERE: &str = "everywhere";

pub fn bind(table: &mut Table) {
	table.now("window.open", open);
	table.now("window.close", close);
	table.now("window.move", place);
	table.now("window.focus", focus);
	table.now("window.mode", mode);
	table.now("window.list", list);
}

/// A window as the API answers it: the workspace's own fields, with its desktop and its title.
fn window_json(core: &Core, stored: &Value, desktop: &str) -> Value {
	let url = stored["url"].as_str().unwrap_or_default();
	let resolved = links::resolve(core, url);
	// an instance's title is what its page exposes (D.10), else its app's or card's
	let exposed = core.exposures.reported(url).and_then(|e| e["title"].as_str().map(str::to_string));
	let mut out = json!({
		"window": stored["id"], "url": url, "desktop": desktop,
		"title": exposed.as_deref().or(resolved["title"].as_str()).or(resolved["lastTitle"].as_str()).unwrap_or(url),
		"x": stored["x"], "y": stored["y"], "width": stored["width"], "height": stored["height"],
		"z": stored["z"], "mode": stored["mode"],
	});
	if resolved["exists"] != true {
		out["broken"] = json!(true);
	}
	out
}

/// Where a window is: its desktop, and its place in that desktop's list.
fn find(workspace: &Value, id: &str) -> Option<(String, usize)> {
	let has = |list: &Value| list.as_array().and_then(|windows| windows.iter().position(|w| w["id"] == id));
	if let Some(at) = has(&workspace[EVERYWHERE]) {
		return Some((EVERYWHERE.to_string(), at));
	}
	workspace["desktops"].as_object()?.iter().find_map(|(desktop, fields)| has(&fields["windows"]).map(|at| (desktop.clone(), at)))
}

fn list_of<'a>(workspace: &'a mut Value, desktop: &str) -> &'a mut Vec<Value> {
	if desktop == EVERYWHERE {
		if !workspace[EVERYWHERE].is_array() {
			workspace[EVERYWHERE] = json!([]);
		}
		return workspace[EVERYWHERE].as_array_mut().expect("just made an array");
	}
	windows_of(workspace, desktop)
}

/// One more than the highest window on a desktop, counting those shown everywhere.
fn top(workspace: &Value, desktop: &str) -> i64 {
	let highest = |list: &Value| list.as_array().into_iter().flatten().filter_map(|w| w["z"].as_i64()).max().unwrap_or(0);
	highest(&workspace[EVERYWHERE]).max(highest(&workspace["desktops"][desktop]["windows"])) + 1
}

/// One less than the lowest window on a desktop: a window put there is behind all the others.
fn lowest(workspace: &Value, desktop: &str) -> i64 {
	let least = |list: &Value| list.as_array().into_iter().flatten().filter_map(|w| w["z"].as_i64()).min();
	least(&workspace["desktops"][desktop]["windows"]).map_or(1, |z| z - 1)
}

/// The size a card's or an app's window starts at (its manifest's), before it has a last place.
fn first_size(core: &Core, url: &Url) -> (f64, f64) {
	let (size, fallback) = match url {
		Url::Card { name, .. } => (cards::manifest(core, name).get("size").cloned(), (1000.0, 625.0)),
		Url::App { name, .. } => (crate::apps::manifest(core, name).and_then(|m| m.get("window").cloned()), (420.0, 560.0)),
		_ => (None, (640.0, 480.0)),
	};
	let read = |key: &str, fallback: f64| size.as_ref().and_then(|s| s.get(key)).and_then(Value::as_f64).filter(|n| *n >= 120.0).unwrap_or(fallback);
	(read("width", fallback.0), read("height", fallback.1))
}

fn changed(core: &Core, window: &Value, change: &str, caller: &Caller) {
	core.emit("window.changed", json!({ "window": window, "change": change, "caller": caller.to_json() }), None);
}

fn open(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let written = text(args, "url");
	// a file opens in the app set for its kind, opened on it (D.10): one window per file
	let opened = if crate::instances::names_file(written) { crate::instances::for_file(core, written)? } else { written.to_string() };
	let Ok(instance) = crate::instances::Instance::of(&opened) else {
		return Err(ApiError::bad_args(format!(
			"{written} does not open in a window: a card (#card/<name>), an app (#app/<name>) or a file an app opens does"
		)));
	};
	let url = instance.holder.clone();
	let key = instance.url();
	if links::resolve(core, &url.to_string())["exists"] != true {
		return Err(ApiError::not_found(&url));
	}
	let desktop = match maybe(args, "desktop") {
		Some(EVERYWHERE) => EVERYWHERE.to_string(),
		Some(desktop) => desktop_url(core, desktop)?,
		None => core.workspace.desktop(core),
	};
	let by_agent = caller.kind == Who::Agent;
	// behind every other window, as control.run opens one for a page to run in (D.13)
	let behind = args["behind"].as_bool() == Some(true);
	let (stored, change) = core.workspace.with(core, |workspace| {
		let z = if behind { lowest(workspace, &desktop) } else { top(workspace, &desktop) };
		// one already open on this desktop comes forward instead of opening twice
		if let Some((there, at)) = find_url(workspace, &desktop, &key) {
			let window = &mut list_of(workspace, &there)[at];
			if behind {
				return Ok(((window.clone(), "found"), false));
			}
			window["z"] = json!(z);
			if window["mode"] == "minimized" {
				window["mode"] = json!("open");
			}
			let window = window.clone();
			if !by_agent && there != EVERYWHERE {
				workspace["desktops"][&there]["focus"] = window["id"].clone();
			}
			return Ok(((window, "focused"), true));
		}
		// its last place on this desktop; else its own first size at ZimmoOS's spot, each new one 36 px
		// right and 30 px down from the one before, starting over after six so none walks off the screen
		let last = workspace["desktops"][&desktop]["last"][&key].clone();
		let (width, height) = first_size(core, &url);
		let step = (list_of(workspace, &desktop).len() % 6) as f64;
		let from = |key: &str, fallback: f64| number(args, key).or(last[key].as_f64()).unwrap_or(fallback);
		let window = json!({
			"id": format!("w{}", crate::new_id(6)), "url": key,
			"x": from("x", 250.0 + step * 36.0), "y": from("y", 64.0 + step * 30.0),
			"width": from("width", width).max(160.0), "height": from("height", height).max(120.0),
			"z": z, "mode": "open",
		});
		list_of(workspace, &desktop).push(window.clone());
		// a window an agent opens appears on top without taking the person's focus
		if !by_agent && !behind && desktop != EVERYWHERE {
			workspace["desktops"][&desktop]["focus"] = window["id"].clone();
		}
		Ok(((window, "opened"), true))
	})?;
	crate::canvas::state::shown(core, &instance);
	let window = window_json(core, &stored, &desktop);
	if change != "found" {
		changed(core, &window, change, caller);
	}
	Ok(window)
}

/// A window showing a URL on a desktop, or on every desktop.
fn find_url(workspace: &Value, desktop: &str, url: &str) -> Option<(String, usize)> {
	let has = |list: &Value| list.as_array().and_then(|windows| windows.iter().position(|w| w["url"] == url));
	has(&workspace["desktops"][desktop]["windows"])
		.map(|at| (desktop.to_string(), at))
		.or_else(|| has(&workspace[EVERYWHERE]).map(|at| (EVERYWHERE.to_string(), at)))
}

fn missing(id: &str) -> ApiError {
	ApiError::not_found(format!("the window {id}"))
}

fn close(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let id = text(args, "window");
	let (stored, desktop) = core.workspace.with(core, |workspace| {
		let (desktop, at) = find(workspace, id).ok_or_else(|| missing(id))?;
		let window = list_of(workspace, &desktop).remove(at);
		if desktop != EVERYWHERE {
			// where it was is where it opens next time on this desktop
			let url = window["url"].as_str().unwrap_or_default().to_string();
			workspace["desktops"][&desktop]["last"][url] = json!({ "x": window["x"], "y": window["y"], "width": window["width"], "height": window["height"] });
			if workspace["desktops"][&desktop]["focus"] == window["id"] {
				let next = list_of(workspace, &desktop)
					.iter()
					.filter(|w| w["mode"] != "minimized")
					.max_by_key(|w| w["z"].as_i64().unwrap_or(0))
					.map(|w| w["id"].clone());
				workspace["desktops"][&desktop]["focus"] = next.unwrap_or(Value::Null);
			}
		}
		Ok(((window, desktop), true))
	})?;
	changed(core, &window_json(core, &stored, &desktop), "closed", caller);
	Ok(Value::Null)
}

/// Changes one window where it is and answers it as it now stands.
fn change(core: &Core, id: &str, run: impl FnOnce(&mut Value, &mut Value, &str) -> ApiResult<()>) -> ApiResult<(Value, String)> {
	core.workspace.with(core, |workspace| {
		let (desktop, at) = find(workspace, id).ok_or_else(|| missing(id))?;
		let mut window = list_of(workspace, &desktop)[at].clone();
		run(workspace, &mut window, &desktop)?;
		// `run` may have moved it to another desktop: write it wherever it now is
		let (desktop, at) = find(workspace, id).ok_or_else(|| missing(id))?;
		list_of(workspace, &desktop)[at] = window.clone();
		Ok(((window, desktop), true))
	})
}

fn place(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let id = text(args, "window");
	let wanted = match (args["everywhere"].as_bool(), maybe(args, "desktop")) {
		(Some(true), _) | (_, Some(EVERYWHERE)) => Some(EVERYWHERE.to_string()),
		(_, Some(desktop)) => Some(desktop_url(core, desktop)?),
		(Some(false), None) => Some(core.workspace.desktop(core)),
		(None, None) => None,
	};
	let (stored, desktop) = change(core, id, |workspace, window, desktop| {
		for (key, least) in [("x", f64::MIN), ("y", 0.0), ("width", 160.0), ("height", 120.0)] {
			if let Some(value) = number(args, key) {
				window[key] = json!(value.max(least));
			}
		}
		if let Some(wanted) = wanted.filter(|wanted| wanted != desktop) {
			let at = list_of(workspace, desktop).iter().position(|w| w["id"] == id).ok_or_else(|| missing(id))?;
			let moved = list_of(workspace, desktop).remove(at);
			window["z"] = json!(top(workspace, &wanted));
			list_of(workspace, &wanted).push(moved);
		}
		Ok(())
	})?;
	let window = window_json(core, &stored, &desktop);
	changed(core, &window, "moved", caller);
	Ok(window)
}

fn focus(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let (stored, desktop) = change(core, text(args, "window"), |workspace, window, desktop| {
		window["z"] = json!(top(workspace, desktop));
		if window["mode"] == "minimized" {
			window["mode"] = json!("open");
		}
		if desktop != EVERYWHERE {
			workspace["desktops"][desktop]["focus"] = window["id"].clone();
		}
		Ok(())
	})?;
	changed(core, &window_json(core, &stored, &desktop), "focused", caller);
	Ok(Value::Null)
}

fn mode(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let wanted = text(args, "mode");
	let (stored, desktop) = change(core, text(args, "window"), |workspace, window, desktop| {
		window["mode"] = json!(wanted);
		if wanted != "minimized" {
			window["z"] = json!(top(workspace, desktop));
		}
		Ok(())
	})?;
	let window = window_json(core, &stored, &desktop);
	changed(core, &window, "mode", caller);
	Ok(window)
}

fn list(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let desktop = match maybe(args, "desktop") {
		Some(EVERYWHERE) => EVERYWHERE.to_string(),
		Some(desktop) => desktop_url(core, desktop)?,
		None => core.workspace.desktop(core),
	};
	let workspace = core.workspace.read(core);
	let mut windows: Vec<Value> = workspace["desktops"][&desktop]["windows"].as_array().into_iter().flatten().map(|w| window_json(core, w, &desktop)).collect();
	if desktop != EVERYWHERE {
		windows.extend(workspace[EVERYWHERE].as_array().into_iter().flatten().map(|w| window_json(core, w, EVERYWHERE)));
	} else {
		windows = workspace[EVERYWHERE].as_array().into_iter().flatten().map(|w| window_json(core, w, EVERYWHERE)).collect();
	}
	windows.sort_by_key(|w| w["z"].as_i64().unwrap_or(0));
	Ok(Value::Array(windows))
}

#[cfg(test)]
#[path = "windows_tests.rs"]
mod tests;
