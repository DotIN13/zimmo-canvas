//! Apps (spec 9, D.5): the person's own in the deck's `apps/<name>/`, and ZimmoCanvas's built-in
//! ones. A static app is a folder of files; a server app is a program the core starts on the first
//! request, on a port of its own, and reaches through `/app/<name>/`.

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, count, text};
use crate::{Core, deck, now};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::process::{Child, Command};

/// How long a server app has to start listening.
const STARTS_WITHIN: Duration = Duration::from_secs(60);

/// A server app the core started.
struct Running {
	child: Child,
	port: u16,
	used: u64,
}

#[derive(Default)]
pub struct Apps {
	running: tokio::sync::Mutex<HashMap<String, Running>>,
	/// Each server app's state as the person sees it: starting, running, stopped, failed with why.
	states: Mutex<HashMap<String, (String, Option<String>)>>,
}

// ---- which apps there are

fn folder(core: &Core, name: &str) -> PathBuf {
	core.deck.apps().join(name)
}

/// Where ZimmoCanvas's own apps are (spec 3.17): built with the page, each a folder with its
/// pages and its app.json, like anyone's app.
fn built_in_folder(core: &Core) -> PathBuf {
	core.options.install.join("shell").join("apps")
}

fn read_manifest(folder: &std::path::Path) -> Option<Value> {
	fs::read(folder.join("app.json")).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object)
}

/// An app's manifest: the deck's own `apps/<name>/app.json`, which also replaces a built-in app of
/// the same name; else the built-in one's.
pub fn manifest(core: &Core, name: &str) -> Option<Value> {
	if !deck::is_name(name) {
		return None;
	}
	if folder(core, name).is_dir() {
		return Some(read_manifest(&folder(core, name)).unwrap_or_else(|| json!({ "title": name.replace('-', " "), "kind": "static", "root": "." })));
	}
	// a built-in app says what it is in its own app.json; the core only adds that it is built in
	let mut manifest = read_manifest(&built_in_folder(core).join(name))?;
	manifest["builtin"] = json!(true);
	Some(manifest)
}

pub fn exists(core: &Core, name: &str) -> bool {
	manifest(core, name).is_some()
}

pub fn title(core: &Core, name: &str) -> String {
	manifest(core, name).and_then(|m| m.get("title").and_then(Value::as_str).map(str::to_string)).unwrap_or_else(|| name.to_string())
}

/// The kinds of file an app opens, as its app.json says (D.10): `[{ kind, extensions }]`.
pub fn opens(core: &Core, name: &str) -> Vec<Value> {
	manifest(core, name).and_then(|m| m.get("opens").and_then(Value::as_array).cloned()).unwrap_or_default()
}

pub fn is_server(core: &Core, name: &str) -> bool {
	manifest(core, name).is_some_and(|m| m["kind"] == "server")
}

/// Where a static app's files are served from.
pub fn root(core: &Core, name: &str) -> Option<PathBuf> {
	let manifest = manifest(core, name)?;
	if manifest["builtin"] == true {
		return Some(built_in_folder(core).join(name));
	}
	let root = manifest.get("root").and_then(Value::as_str).unwrap_or(".");
	core.deck.within(&format!("apps/{name}/{root}")).ok()
}

/// One app as `app.list` answers it.
fn app_json(core: &Core, name: &str) -> Value {
	let manifest = manifest(core, name).unwrap_or_else(|| json!({}));
	let mut out = json!({ "name": name, "title": title(core, name), "kind": manifest.get("kind").and_then(Value::as_str).unwrap_or("static"), "builtin": manifest["builtin"] == true });
	for key in ["icon", "color", "window"] {
		if let Some(value) = manifest.get(key) {
			out[key] = value.clone();
		}
	}
	if out["kind"] == "server" {
		let (status, error) = core.apps.states.lock().get(name).cloned().unwrap_or_else(|| ("stopped".to_string(), None));
		out["status"] = json!(status);
		if let Some(error) = error {
			out["error"] = json!(error);
		}
	}
	out
}

/// Every app: the person's own first, then the built-in ones they have not replaced.
pub fn all(core: &Core) -> Vec<Value> {
	let mut names: Vec<String> = fs::read_dir(core.deck.apps())
		.into_iter()
		.flatten()
		.flatten()
		.filter(|e| e.path().is_dir())
		.filter_map(|e| e.file_name().to_str().map(str::to_string))
		.filter(|n| deck::is_name(n))
		.collect();
	names.sort();
	let mut built_in: Vec<String> = fs::read_dir(built_in_folder(core))
		.into_iter()
		.flatten()
		.flatten()
		.filter(|e| e.path().join("app.json").is_file())
		.filter_map(|e| e.file_name().to_str().map(str::to_string))
		.collect();
	built_in.sort();
	for name in built_in {
		if !names.contains(&name) {
			names.push(name);
		}
	}
	names.iter().map(|name| app_json(core, name)).collect()
}

// ---- server apps

fn log_file(core: &Core, name: &str) -> PathBuf {
	core.deck.own().join("logs").join("apps").join(format!("{name}.log"))
}

impl Apps {
	fn set_state(&self, core: &Core, name: &str, status: &str, error: Option<String>) {
		self.states.lock().insert(name.to_string(), (status.to_string(), error));
		core.emit("app.changed", json!({ "app": app_json(core, name) }), Some(&format!("#app/{name}")));
	}

	/// The port a server app listens on, starting it first when it is not running (D.5).
	pub async fn port(&self, core: &Arc<Core>, name: &str) -> ApiResult<u16> {
		let mut running = self.running.lock().await;
		if let Some(app) = running.get_mut(name) {
			if matches!(app.child.try_wait(), Ok(None)) {
				app.used = now();
				return Ok(app.port);
			}
			running.remove(name);
		}
		let manifest = manifest(core, name).filter(|m| m["kind"] == "server").ok_or_else(|| ApiError::not_found(format!("the server app {name}")))?;
		let start = manifest
			.get("start")
			.and_then(Value::as_str)
			.filter(|s| !s.trim().is_empty())
			.ok_or_else(|| ApiError::failed(format!("{name}'s app.json has no start command")))?;
		self.set_state(core, name, "starting", None);
		let started = self.start(core, name, start, manifest.get("install").and_then(Value::as_str)).await;
		match started {
			Ok(app) => {
				let port = app.port;
				running.insert(name.to_string(), app);
				self.set_state(core, name, "running", None);
				Ok(port)
			}
			Err(error) => {
				self.set_state(core, name, "failed", Some(error.message.clone()));
				Err(error)
			}
		}
	}

	async fn start(&self, core: &Arc<Core>, name: &str, start: &str, install: Option<&str>) -> ApiResult<Running> {
		let folder = folder(core, name);
		let log = log_file(core, name);
		if let Some(parent) = log.parent() {
			fs::create_dir_all(parent)?;
		}
		let out = || fs::OpenOptions::new().create(true).append(true).open(&log);
		// its install command runs once, before the first start
		let installed = core.deck.own().join("apps").join(format!("{name}.installed"));
		if let Some(install) = install.filter(|_| !installed.exists()) {
			let done = Command::new("sh").arg("-c").arg(install).current_dir(&folder).stdin(Stdio::null()).stdout(out()?).stderr(out()?).status().await?;
			if !done.success() {
				return Err(ApiError::failed(format!("{name}'s install command failed: see its log")));
			}
			if let Some(parent) = installed.parent() {
				fs::create_dir_all(parent)?;
			}
			fs::write(&installed, "")?;
		}
		// a free port: ask the system for one, then hand it over
		let port = std::net::TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port();
		let key = core.keys.issue(Caller::app(format!("#app/{name}"), Some(core.options.person.clone())));
		let child = Command::new("sh")
			.arg("-c")
			.arg(start)
			.current_dir(&folder)
			.env("PORT", port.to_string())
			.env("ZIMMO_WS", format!("ws://127.0.0.1:{}/ws", core.port()))
			.env("ZIMMO_KEY", key)
			.stdin(Stdio::null())
			.stdout(out()?)
			.stderr(out()?)
			.kill_on_drop(true)
			.spawn()?;
		let mut app = Running { child, port, used: now() };
		let deadline = tokio::time::Instant::now() + STARTS_WITHIN;
		loop {
			if tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
				return Ok(app);
			}
			if let Ok(Some(status)) = app.child.try_wait() {
				return Err(ApiError::failed(format!("{name} stopped as it started ({status}): see its log")));
			}
			if tokio::time::Instant::now() > deadline {
				let _ = app.child.kill().await;
				return Err(ApiError::failed(format!("{name} did not listen on its port within a minute")));
			}
			tokio::time::sleep(Duration::from_millis(120)).await;
		}
	}

	pub async fn stop(&self, core: &Core, name: &str) {
		if let Some(mut app) = self.running.lock().await.remove(name) {
			let _ = app.child.kill().await;
			self.set_state(core, name, "stopped", None);
		}
	}

	/// Stops the server apps nobody has asked anything of for as long as their manifest allows, and
	/// notices those that stopped by themselves. Called every few seconds.
	pub async fn tidy(&self, core: &Core) {
		let mut ended = vec![];
		{
			let mut running = self.running.lock().await;
			for (name, app) in running.iter_mut() {
				let allowed = manifest(core, name).and_then(|m| m.get("idleMinutes").and_then(Value::as_f64)).unwrap_or(10.0);
				if let Ok(Some(status)) = app.child.try_wait() {
					ended.push((name.clone(), if status.success() { None } else { Some(format!("stopped ({status}): see its log")) }));
				} else if allowed > 0.0 && now().saturating_sub(app.used) as f64 > allowed * 60_000.0 {
					let _ = app.child.kill().await;
					ended.push((name.clone(), None));
				}
			}
			for (name, _) in &ended {
				running.remove(name);
			}
		}
		for (name, error) in ended {
			self.set_state(core, &name, if error.is_some() { "failed" } else { "stopped" }, error);
		}
	}

	pub async fn stop_all(&self) {
		for (_, mut app) in self.running.lock().await.drain() {
			let _ = app.child.kill().await;
		}
	}
}

// ---- the calls

pub fn bind(table: &mut Table) {
	table.now("app.list", |core, _, _| Ok(Value::Array(all(core))));
	table.waits("app.restart", restart);
	table.now("app.logs", logs);
}

async fn restart(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let name = text(&args, "app").to_string();
	if !is_server(&core, &name) {
		return Err(ApiError::bad_args(format!("{name} is not a server app: only a server app is restarted")));
	}
	core.apps.stop(&core, &name).await;
	core.apps.port(&core, &name).await?;
	Ok(Value::Null)
}

fn logs(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let name = text(args, "app");
	if !exists(core, name) {
		return Err(ApiError::not_found(format!("the app {name}")));
	}
	let wanted = count(args, "lines").unwrap_or(200).clamp(1, 5000);
	let whole = fs::read(log_file(core, name)).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
	let lines: Vec<&str> = whole.lines().collect();
	Ok(json!({ "text": lines[lines.len().saturating_sub(wanted)..].join("\n") }))
}
