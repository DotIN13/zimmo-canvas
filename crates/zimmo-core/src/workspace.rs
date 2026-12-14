//! The person's workspace (spec C.4): the desktop in front, each canvas's camera and windows, the
//! windows shown on every desktop, Home's camera, the composer, the agents' bubbles.
//!
//! One file per person, `.zc/people/<person>/workspace.json`, written half a second after a
//! change. The last writer wins across devices: every page is told what the workspace now is.

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, text};
use crate::canvas::canvases::HOME;
use crate::urls::Url;
use crate::{Core, deck, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

/// How long after its last change the workspace is written.
const SETTLE: u64 = 500;

#[derive(Default)]
pub struct Workspace {
	/// The workspace once read, and when it last changed if its file is behind.
	held: Mutex<Option<(Value, Option<u64>)>>,
}

fn file(core: &Core) -> PathBuf {
	core.deck.own().join("people").join(deck::slug(&core.options.person)).join("workspace.json")
}

fn first() -> Value {
	json!({
		"version": 2,
		"desktop": Url::Canvas(HOME.into()).to_string(),
		"desktops": {},
		"everywhere": [],
		"home": {},
		"composer": { "open": false, "agent": null },
		"agents": { "tucked": false },
	})
}

/// A change laid over a value: objects merge key by key, null removes a key, anything else replaces.
pub fn merge(into: &mut Value, change: &Value) {
	match (into, change) {
		(Value::Object(into), Value::Object(change)) => {
			for (key, value) in change {
				if value.is_null() {
					into.shift_remove(key);
				} else {
					merge(into.entry(key.clone()).or_insert(Value::Null), value);
				}
			}
		}
		(into, change) => *into = change.clone(),
	}
}

/// A canvas as the workspace names a desktop: its URL, from a URL or a bare name.
pub fn desktop_url(core: &Core, written: &str) -> ApiResult<String> {
	let name = match Url::parse(written) {
		Url::Canvas(name) => name,
		Url::Relative(name) => name,
		_ => return Err(ApiError::bad_args(format!("{written} is not a canvas"))),
	};
	if !core.canvases.exists(core, &name) {
		return Err(ApiError::not_found(format!("the canvas {name}")));
	}
	Ok(Url::Canvas(name).to_string())
}

impl Workspace {
	/// Reads or changes the workspace. `run` answers whether it changed anything.
	pub fn with<T>(&self, core: &Core, run: impl FnOnce(&mut Value) -> ApiResult<(T, bool)>) -> ApiResult<T> {
		let mut held = self.held.lock();
		let (workspace, unwritten) = held.get_or_insert_with(|| {
			let mut workspace = first();
			if let Some(found) = fs::read(file(core)).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object) {
				merge(&mut workspace, &found);
			}
			(workspace, None)
		});
		let (answer, changed) = run(workspace)?;
		if changed {
			*unwritten = Some(now());
		}
		Ok(answer)
	}

	pub fn read(&self, core: &Core) -> Value {
		self.with(core, |workspace| Ok((workspace.clone(), false))).unwrap_or_else(|_| first())
	}

	/// Writes the workspace once its changes have settled; `all` writes at once, on the way out.
	pub fn write_out(&self, core: &Core, all: bool) {
		let mut held = self.held.lock();
		let Some((workspace, unwritten)) = held.as_mut() else { return };
		if unwritten.is_some_and(|since| all || now().saturating_sub(since) >= SETTLE) {
			let file = file(core);
			let written = file.parent().map(fs::create_dir_all).unwrap_or(Ok(())).and_then(|_| fs::write(&file, deck::pretty(workspace)));
			match written {
				Ok(()) => {
					*unwritten = None;
					core.sync.touched(crate::sync::own::WORKSPACE);
				}
				Err(e) => eprintln!("zimmod: the workspace could not be written: {e}"),
			}
		}
	}

	/// The desktop in front.
	pub fn desktop(&self, core: &Core) -> String {
		self.read(core)["desktop"].as_str().unwrap_or_default().to_string()
	}
}

/// The part of the workspace that is the person's on every machine, which sync carries (B.7):
/// the desktop in front, each desktop's camera and windows, the windows shown everywhere, Home.
const SHARED: &[&str] = &["desktop", "desktops", "everywhere", "home"];

pub(crate) fn shared(core: &Core) -> Value {
	let workspace = core.workspace.read(core);
	Value::Object(SHARED.iter().filter_map(|key| Some(((*key).to_string(), workspace.get(*key)?.clone()))).collect())
}

/// Lays the shared part over the workspace as it came from another machine, and tells the pages.
/// A desktop in front that is not on this machine yet is left for when it is.
pub(crate) fn take_shared(core: &Core, came: &Value) -> ApiResult<()> {
	let front = came["desktop"].as_str().filter(|desktop| desktop_url(core, desktop).is_ok()).map(str::to_string);
	let (workspace, shown) = core.workspace.with(core, |workspace| {
		let before = workspace.clone();
		for key in ["desktops", "home"] {
			if let Some(value) = came.get(key).filter(|value| value.is_object()) {
				workspace[key] = value.clone();
			}
		}
		if let Some(value) = came.get("everywhere").filter(|value| value.is_array()) {
			workspace["everywhere"] = value.clone();
		}
		if let Some(front) = &front {
			workspace["desktop"] = json!(front);
		}
		let changed = *workspace != before;
		let shown = (workspace["desktop"] != before["desktop"]).then(|| workspace["desktop"].as_str().unwrap_or_default().to_string());
		Ok(((changed.then(|| workspace.clone()), shown), changed))
	})?;
	let caller = Caller::core().to_json();
	if let Some(workspace) = workspace {
		core.emit("workspace.changed", json!({ "workspace": workspace, "page": null, "caller": caller }), None);
	}
	if let Some(Url::Canvas(name)) = shown.as_deref().map(Url::parse) {
		core.emit("desktop.changed", json!({ "canvas": name, "caller": caller }), None);
	}
	Ok(())
}

pub fn bind(table: &mut Table) {
	table.now("workspace.read", |core, _, _| Ok(core.workspace.read(core)));
	table.now("workspace.update", update);
	table.now("desktop.show", show);
}

fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let mut set = args["set"].as_object().cloned().unwrap_or_default();
	// `camera: { canvas, x, y, zoom }` (as the schema says) is the camera of that canvas's desktop
	if let Some(camera) = set.shift_remove("camera") {
		let canvas = camera["canvas"].as_str().ok_or_else(|| ApiError::bad_args("camera is { canvas, x, y, zoom }: name the canvas"))?;
		let numbers = ["x", "y", "zoom"].map(|key| camera[key].as_f64());
		let [Some(x), Some(y), Some(zoom)] = numbers else {
			return Err(ApiError::bad_args(
				"camera is { canvas, x, y, zoom }: x and y are the canvas point at the screen's top-left corner, zoom the screen pixels per canvas unit",
			));
		};
		let desktop = desktop_url(core, canvas)?;
		set.entry("desktops").or_insert_with(|| json!({}))[desktop.as_str()] = json!({ "camera": { "x": x, "y": y, "zoom": zoom } });
	}
	// windows are opened, moved and closed by their own calls, so each change is told as what it was
	if let Some(key) = set.keys().find(|key| !matches!(key.as_str(), "desktops" | "home" | "composer" | "agents")) {
		return Err(ApiError::bad_args(format!(
			"{key} is not set here: workspace.update changes cameras ({{ camera: {{ canvas, x, y, zoom }} }}, desktops, home), the composer and agents; desktop.show and the window calls change the rest"
		)));
	}
	if set.get("desktops").and_then(Value::as_object).is_some_and(|desktops| desktops.values().any(|d| d.get("windows").is_some() || d.get("focus").is_some()))
	{
		return Err(ApiError::bad_args("windows are changed with window.open, window.move, window.focus, window.mode and window.close"));
	}
	let workspace = core.workspace.with(core, |workspace| {
		let before = workspace.clone();
		merge(workspace, &Value::Object(set));
		Ok((workspace.clone(), *workspace != before))
	})?;
	// the page that made the change already shows it: the others follow. A card's or an app's
	// change reaches every page, the one it runs in too.
	let page = if caller.kind == crate::api::Who::Person { caller.page } else { None };
	core.emit("workspace.changed", json!({ "workspace": workspace, "page": page, "caller": caller.to_json() }), None);
	Ok(Value::Null)
}

fn show(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let desktop = desktop_url(core, text(args, "canvas"))?;
	let changed = core.workspace.with(core, |workspace| {
		let changed = workspace["desktop"] != desktop;
		workspace["desktop"] = json!(desktop);
		Ok((changed, changed))
	})?;
	if changed {
		let name = match Url::parse(&desktop) {
			Url::Canvas(name) => name,
			_ => String::new(),
		};
		core.emit("desktop.changed", json!({ "canvas": name, "caller": caller.to_json() }), None);
	}
	Ok(Value::Null)
}

/// The windows of one desktop as a list to change in place, made when the desktop has none yet.
pub fn windows_of<'a>(workspace: &'a mut Value, desktop: &str) -> &'a mut Vec<Value> {
	let desktops = workspace["desktops"].as_object_mut().expect("first() gives the workspace its desktops");
	let entry = desktops.entry(desktop.to_string()).or_insert_with(|| json!({}));
	if !entry.is_object() {
		*entry = json!({});
	}
	let fields: &mut Map<String, Value> = entry.as_object_mut().expect("just made an object");
	let windows = fields.entry("windows").or_insert_with(|| json!([]));
	if !windows.is_array() {
		*windows = json!([]);
	}
	windows.as_array_mut().expect("just made an array")
}
