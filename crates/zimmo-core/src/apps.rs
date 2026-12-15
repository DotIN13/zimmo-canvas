//! Apps (spec 9, D.5): the person's own in the deck's `apps/<name>/`, and ZimmoCanvas's built-in
//! ones. A static app is a folder of files; a server app is a program the core starts on the first
//! request, on a port of its own, and reaches through `/app/<name>/`. An app may name a build
//! command (D.14): it runs before the app is first served and again when its sources change, and
//! its output is what is served.

use crate::api::{ApiError, ApiResult, Caller, Who};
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
	/// Each app with a build command: whether one runs, whether another was asked for meanwhile,
	/// and when the last good one finished (D.14).
	builds: Mutex<HashMap<String, Build>>,
}

#[derive(Default, Clone)]
struct Build {
	running: bool,
	again: bool,
	built: Option<u64>,
}

/// What an app's app.json says about building it (D.14).
pub struct BuildSpec {
	pub run: String,
	pub out: String,
	pub watch: Vec<String>,
}

/// An app's build command, its output folder and what it watches, when its app.json names one.
pub fn build_spec(manifest: &Value) -> Option<BuildSpec> {
	let build = manifest.get("build").filter(|b| b.is_object())?;
	let run = build.get("run").and_then(Value::as_str).filter(|r| !r.trim().is_empty())?.to_string();
	let out = build.get("out").and_then(Value::as_str).unwrap_or("dist").trim_matches('/').to_string();
	let watch = build.get("watch").and_then(Value::as_array).map(|w| w.iter().filter_map(Value::as_str).map(|p| p.trim_matches('/').to_string()).collect()).unwrap_or_default();
	Some(BuildSpec { run, out, watch })
}

/// True when a change to this file of an app (a path inside its folder) should build it again.
pub fn builds_from(spec: &BuildSpec, inside: &str) -> bool {
	let under = |folder: &str| inside == folder || inside.starts_with(&format!("{folder}/"));
	if under(&spec.out) || under("node_modules") || inside == "app.json" {
		return false;
	}
	spec.watch.is_empty() || spec.watch.iter().any(|w| under(w))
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

/// The page an app draws in front of the canvas and its windows (D.16), as its app.json names it
/// under `layer`: a page of the app's own folder, never a path out of it.
pub fn layer(manifest: &Value) -> Option<String> {
	let page = manifest.get("layer").and_then(Value::as_str)?.trim_start_matches("./");
	let own = !page.is_empty() && !page.starts_with('/') && !page.contains('\\') && !page.split('/').any(|part| part == ".." || part.is_empty());
	(own && (page.ends_with(".html") || page.ends_with(".htm"))).then(|| page.to_string())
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
	// an app with a build command and no root of its own is served from what it builds
	let built = build_spec(&manifest).map(|spec| spec.out);
	let root = manifest.get("root").and_then(Value::as_str).map(str::to_string).or(built).unwrap_or_else(|| ".".to_string());
	core.deck.within(&format!("apps/{name}/{root}")).ok()
}

/// A server app's folder of page files the core serves itself (D.14), when its app.json names one.
pub fn serve_root(core: &Core, name: &str) -> Option<PathBuf> {
	let manifest = manifest(core, name).filter(|m| m["kind"] == "server" && m["builtin"] != true)?;
	let serve = manifest.get("serve").and_then(Value::as_str)?.trim_matches('/').to_string();
	core.deck.within(&format!("apps/{name}/{serve}")).ok()
}

/// One app as `app.list` answers it.
pub(crate) fn app_json(core: &Core, name: &str) -> Value {
	let manifest = manifest(core, name).unwrap_or_else(|| json!({}));
	let mut out = json!({ "name": name, "title": title(core, name), "kind": manifest.get("kind").and_then(Value::as_str).unwrap_or("static"), "builtin": manifest["builtin"] == true });
	for key in ["icon", "color", "window"] {
		if let Some(value) = manifest.get(key) {
			out[key] = value.clone();
		}
	}
	if let Some(page) = layer(&manifest) {
		out["layer"] = json!(page);
	}
	// its repository: where it is kept, the commit it is at, whether that is the pinned one (D.15)
	if manifest["builtin"] != true
		&& let Some(git) = crate::apps_git::status(core, name)
	{
		out["git"] = git;
	}
	let builds = build_spec(&manifest).is_some();
	if builds && let Some(built) = core.apps.builds.lock().get(name).and_then(|b| b.built) {
		out["built"] = json!(built);
	}
	if out["kind"] == "server" || builds {
		let idle = if out["kind"] == "server" { "stopped" } else { "ready" };
		let (status, error) = core.apps.states.lock().get(name).cloned().unwrap_or_else(|| (idle.to_string(), None));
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
		let install = manifest.get("install").and_then(Value::as_str);
		// with the agents' sandbox on, a server app runs unconfined, so its commands run only once the
		// person allowed them, and again after they change (3.23)
		// and someone else's app runs nothing until the person said yes to exactly these commands (D.15)
		if asks_first(core, name) && !allowed(core, name, &manifest) {
			ask_to_run(core, name, &manifest);
			self.set_state(core, name, "waiting", Some("Waits for your yes in the notification center".into()));
			return Err(ApiError::refused(format!("{name} runs a command on the server: it waits for the person's yes in the notification center")));
		}
		// an app that builds is started on its first good build (D.14)
		if build_spec(&manifest).is_some() && self.builds.lock().get(name).and_then(|b| b.built).is_none() {
			drop(running);
			self.build(core, name).await.map_err(ApiError::failed)?;
			running = self.running.lock().await;
			if let Some(app) = running.get_mut(name)
				&& matches!(app.child.try_wait(), Ok(None))
			{
				return Ok(app.port);
			}
		}
		self.set_state(core, name, "starting", None);
		let started = self.start(core, name, start, install).await;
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
		install_once(core, name, install).await?;
		// a free port: ask the system for one, then hand it over
		let port = std::net::TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port();
		let key = core.keys.issue(Caller::app(format!("#app/{name}"), Some(core.options.person.clone())));
		let child = shell(start)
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

	/// Builds an app now (D.14), or, while a build runs, once more after it; answers how the build
	/// this call waited for ended.
	pub async fn build(&self, core: &Arc<Core>, name: &str) -> Result<(), String> {
		{
			let mut builds = self.builds.lock();
			let build = builds.entry(name.to_string()).or_default();
			if build.running {
				build.again = true;
			}
		}
		// one build at a time for each app: wait for one that runs, then run ours unless it ran meanwhile
		loop {
			let mine = {
				let mut builds = self.builds.lock();
				let build = builds.entry(name.to_string()).or_default();
				if build.running {
					false
				} else {
					build.running = true;
					build.again = false;
					true
				}
			};
			if mine {
				break;
			}
			tokio::time::sleep(Duration::from_millis(150)).await;
			let state = self.states.lock().get(name).cloned();
			let again = self.builds.lock().get(name).is_some_and(|b| b.again);
			if !again && !self.builds.lock().get(name).is_some_and(|b| b.running) {
				return match state {
					Some((status, Some(error))) if status == "failed" => Err(error),
					_ => Ok(()),
				};
			}
		}
		// a change during a build builds once more after it, in this same call
		loop {
			let ended = self.run_build(core, name).await;
			let again = {
				let mut builds = self.builds.lock();
				let build = builds.entry(name.to_string()).or_default();
				if ended.is_ok() {
					build.built = Some(now());
				}
				let again = std::mem::take(&mut build.again);
				if !again {
					build.running = false;
				}
				again
			};
			let server = is_server(core, name);
			match &ended {
				Ok(()) => {
					// a server app runs what was just built: the next request starts it again
					let was_running = self.running.lock().await.contains_key(name);
					if server && was_running {
						self.stop(core, name).await;
					}
					self.set_state(core, name, if server { "stopped" } else { "ready" }, None);
				}
				// waiting for the person's yes is not a failed build: its state says so already
				Err(_) if self.states.lock().get(name).is_some_and(|(status, _)| status == "waiting") => {}
				Err(error) => {
					self.set_state(core, name, "failed", Some(error.clone()));
					tell_failed_build(core, name, error);
				}
			}
			if !again {
				return ended;
			}
		}
	}

	async fn run_build(&self, core: &Arc<Core>, name: &str) -> Result<(), String> {
		let manifest = manifest(core, name).ok_or_else(|| format!("{name} is not an app"))?;
		let spec = build_spec(&manifest).ok_or_else(|| format!("{name}'s app.json names no build command"))?;
		if asks_first(core, name) && !allowed(core, name, &manifest) {
			ask_to_run(core, name, &manifest);
			self.set_state(core, name, "waiting", Some("Waits for your yes in the notification center".into()));
			return Err(format!("{name} runs a command on the server: it waits for the person's yes in the notification center"));
		}
		self.set_state(core, name, "building", None);
		let log = log_file(core, name);
		if let Some(parent) = log.parent() {
			fs::create_dir_all(parent).map_err(|e| e.to_string())?;
		}
		install_once(core, name, manifest.get("install").and_then(Value::as_str)).await.map_err(|e| e.message)?;
		let out = || fs::OpenOptions::new().create(true).append(true).open(&log);
		let (Ok(mut stdout), Ok(stderr)) = (out(), out()) else { return Err(format!("{name}'s log could not be written")) };
		// added at the end, as the app's own lines are, so nothing written meanwhile is lost
		let _ = std::io::Write::write_all(&mut stdout, format!("\n-- build: {}\n", spec.run).as_bytes());
		let done = shell(&spec.run).current_dir(folder(core, name)).stdin(Stdio::null()).stdout(stdout).stderr(stderr).kill_on_drop(true).status().await.map_err(|e| e.to_string())?;
		if done.success() {
			return Ok(());
		}
		let whole = fs::read_to_string(&log).unwrap_or_default();
		let since = whole.rfind("-- build: ").map(|at| &whole[at..]).unwrap_or(&whole);
		let last: Vec<&str> = since.lines().skip(1).filter(|l| !l.trim().is_empty()).collect();
		Err(format!("The build failed ({done}): {}", last[last.len().saturating_sub(6)..].join("
")))
	}

	/// The app's sources changed: build it again (D.14). Settled changes arrive from the watcher.
	pub fn sources_changed(&self, core: &Arc<Core>, name: &str, writer: Option<&Caller>) {
		if let Some(Caller { kind: Who::Agent, id: Some(agent), .. }) = writer {
			core.db.keep(&format!("editor:#app/{name}"), agent);
		}
		let core = core.clone();
		let name = name.to_string();
		tokio::spawn(async move {
			let _ = core.apps.build(&core, &name).await;
		});
	}

	/// Before an app that builds is served: its first build, when nothing was built yet.
	pub async fn ready_to_serve(&self, core: &Arc<Core>, name: &str) -> Result<(), String> {
		let Some(manifest) = manifest(core, name) else { return Ok(()) };
		let Some(spec) = build_spec(&manifest) else { return Ok(()) };
		let out = folder(core, name).join(&spec.out);
		let built = self.builds.lock().get(name).and_then(|b| b.built).is_some();
		if built || out.is_dir() {
			return Ok(());
		}
		self.build(core, name).await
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
	table.waits("app.build", build_now);
}

async fn build_now(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let name = text(&args, "app").to_string();
	let Some(manifest) = manifest(&core, &name) else { return Err(ApiError::not_found(format!("the app {name}"))) };
	if build_spec(&manifest).is_none() {
		return Err(ApiError::bad_args(format!("{name}'s app.json names no build command (D.14): add \"build\": {{ \"run\": …, \"out\": … }}")));
	}
	Ok(match core.apps.build(&core, &name).await {
		Ok(()) => json!({ "ok": true }),
		Err(error) => json!({ "ok": false, "error": error }),
	})
}

/// An app's install command, run once before its first start or build.
async fn install_once(core: &Core, name: &str, install: Option<&str>) -> ApiResult<()> {
	let installed = core.deck.own().join("apps").join(format!("{name}.installed"));
	let Some(install) = install.filter(|i| !i.trim().is_empty() && !installed.exists()) else { return Ok(()) };
	let log = log_file(core, name);
	if let Some(parent) = log.parent() {
		fs::create_dir_all(parent)?;
	}
	let out = || fs::OpenOptions::new().create(true).append(true).open(&log);
	let done = shell(install).current_dir(folder(core, name)).stdin(Stdio::null()).stdout(out()?).stderr(out()?).status().await?;
	if !done.success() {
		return Err(ApiError::failed(format!("{name}'s install command failed: see its log")));
	}
	if let Some(parent) = installed.parent() {
		fs::create_dir_all(parent)?;
	}
	fs::write(&installed, "")?;
	Ok(())
}

/// A failed build is told once to the agent that last wrote the app's files (D.14).
fn tell_failed_build(core: &Arc<Core>, name: &str, error: &str) {
	let url = format!("#app/{name}");
	let Some(agent) = core.db.kept(&format!("editor:{url}")) else { return };
	let told = format!("built-failed:{url}");
	if core.db.kept(&told).as_deref() == Some(error) {
		return;
	}
	core.db.keep(&told, error);
	crate::agents::send(core, &agent, &format!("You edited the app {name}, and its build failed. {error}"), Some(&url), &Caller::core());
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

// ---- running a server app's commands while agents are sandboxed (3.23)

fn allowed_file(core: &Core) -> PathBuf {
	core.deck.own().join("apps").join("allowed.json")
}

/// The commands an app runs on the server, in the order they run: install, build, start.
fn commands(manifest: &Value) -> Vec<String> {
	let mut said = vec![];
	if let Some(install) = manifest.get("install").and_then(Value::as_str).filter(|c| !c.trim().is_empty()) {
		said.push(install.to_string());
	}
	if let Some(spec) = build_spec(manifest) {
		said.push(spec.run);
	}
	if manifest["kind"] == "server"
		&& let Some(start) = manifest.get("start").and_then(Value::as_str).filter(|c| !c.trim().is_empty())
	{
		said.push(start.to_string());
	}
	said
}

/// What an app's commands are, as one hash: allowing them allows exactly these. An app with no
/// build command hashes as it did before builds were added, so its yes still holds.
fn commands_hash(manifest: &Value) -> String {
	let install = manifest.get("install").and_then(Value::as_str).unwrap_or_default();
	let start = manifest.get("start").and_then(Value::as_str).unwrap_or_default();
	match build_spec(manifest) {
		None => deck::hash(format!("{install}\n{start}").as_bytes()),
		Some(spec) => deck::hash(format!("{install}\n{}\n{start}", spec.run).as_bytes()),
	}
}

/// True when an app's commands wait for the person's yes: while agents are sandboxed (3.23), and
/// always for an app that came from someone else (D.15).
fn asks_first(core: &Core, name: &str) -> bool {
	crate::sandbox::rules(core).is_some() || crate::apps_git::is_theirs(core, name)
}

/// Whether the person allowed an app's commands as they are now.
fn allowed(core: &Core, name: &str, manifest: &Value) -> bool {
	let kept = fs::read(allowed_file(core)).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).unwrap_or_else(|| json!({}));
	kept[name] == commands_hash(manifest)
}

/// Keeps the person's yes to an app's commands; answers false when they changed since it was asked.
pub(crate) fn allow(core: &Core, name: &str, hash: &str) -> ApiResult<bool> {
	let Some(manifest) = manifest(core, name) else { return Ok(false) };
	if commands_hash(&manifest) != hash {
		return Ok(false);
	}
	let file = allowed_file(core);
	let mut kept = fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}));
	kept[name] = json!(hash);
	if let Some(parent) = file.parent() {
		fs::create_dir_all(parent)?;
	}
	fs::write(&file, deck::pretty(&kept))?;
	Ok(true)
}

/// Asks the person, in the notification center, to let an app run its commands.
fn ask_to_run(core: &Core, name: &str, manifest: &Value) {
	let commands = commands(manifest).join(", then ");
	let mut extra = serde_json::Map::new();
	extra.insert("appRun".into(), json!({ "app": name, "hash": commands_hash(manifest) }));
	let posted = crate::notifications::post(
		core,
		crate::notifications::Post {
			kind: "approval".into(),
			from: json!({ "kind": "app", "url": format!("#app/{name}") }),
			key: Some(format!("app-run/{name}")),
			title: format!("Allow {name} to run on the server?"),
			text: Some(match crate::apps_git::repo_of(core, name).filter(|_| crate::apps_git::is_theirs(core, name)) {
				Some(repo) => format!("It came from {repo}, and would run: {commands}"),
				None => format!("Agents are sandboxed, and this app's server runs outside it: {commands}"),
			}),
			place: format!("#app/{name}"),
			answers: vec![json!({ "id": "allow", "label": "Allow", "main": true }), json!({ "id": "deny", "label": "Don't allow" })],
			extra,
			..Default::default()
		},
	);
	if let Err(e) = posted {
		eprintln!("zimmod: asking to run {name} was not put in the notification center: {e}");
	}
}

/// An app's install or start command, run by the server's own shell: `sh -c` on macOS and Linux,
/// `cmd /C` on Windows.
fn shell(line: &str) -> Command {
	if cfg!(windows) {
		let mut command = Command::new("cmd");
		command.arg("/C").arg(line);
		command
	} else {
		let mut command = Command::new("sh");
		command.arg("-c").arg(line);
		command
	}
}

#[cfg(test)]
#[path = "apps_tests.rs"]
mod tests;
