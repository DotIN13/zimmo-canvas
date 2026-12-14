//! Apps in git (spec D.15): each of the person's apps is a git repository of its own, with a
//! commit for every agent's turn that changed it, so an app's code has a history. The code never
//! goes through sync: the deck syncs a pin, `apps.json`, saying which repository and which commit
//! of each app to run, and every machine fetches that commit from where the repository is kept.
//!
//! ```text
//! apps/<name>/.git           the app's repository, made at its first change
//! apps.json                  { <name>: { repo, commit, follows, from } }     the pin, synced (B.7)
//! .zc/apps/held.json         the apps this machine has had, so one deleted here is not fetched again
//! ```
//!
//! Git itself does the work, the one on the machine, run as a program: so whatever lets the
//! person's own git reach a repository (their keys, their sign-in) lets the core reach it.
//! Signing in to GitHub from ZimmoCanvas, and making a repository there, are not built: a
//! repository is published by giving its address.
//!
//! An app's data (the paths `data` names in app.json), `node_modules` and what a build makes are
//! kept out of its repository by the repository's own exclude list, so nothing is added to the
//! app's folder.

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, count, maybe, text};
use crate::{Core, deck, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tokio::process::Command;

static RULES: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../../../rules/apps.json")).expect("rules/apps.json is JSON"));

fn rule(path: &str) -> u64 {
	RULES.pointer(path).and_then(Value::as_u64).unwrap_or_else(|| panic!("rules/apps.json has no {path}"))
}

/// The name the pin goes by on the line.
pub const PIN: &str = "apps";

/// An app whose files changed since its last commit.
struct Dirty {
	/// When they last changed.
	last: u64,
	/// The agent that wrote last, when one did.
	agent: Option<String>,
}

#[derive(Default)]
pub struct Repos {
	dirty: Mutex<HashMap<String, Dirty>>,
	/// One chain of git commands at a time, so a commit and a fetch never cross.
	busy: tokio::sync::Mutex<()>,
	/// What last went wrong with each app's repository, in words for the person.
	problems: Mutex<HashMap<String, String>>,
}

fn folder(core: &Core, app: &str) -> PathBuf {
	core.deck.apps().join(app)
}

fn failed(e: String) -> ApiError {
	ApiError::failed(e)
}

// ---- git, run as a program

/// Runs git in a folder and answers what it printed. It never waits for a password to be typed:
/// a repository it cannot reach is an error, said in git's own words.
async fn git(folder: &Path, args: &[&str]) -> Result<String, String> {
	let mut command = Command::new("git");
	command
		.arg("-C")
		.arg(folder)
		.args(args)
		.env("GIT_TERMINAL_PROMPT", "0")
		.env("GIT_OPTIONAL_LOCKS", "0")
		.stdin(Stdio::null())
		.stdout(Stdio::piped())
		.stderr(Stdio::piped())
		.kill_on_drop(true);
	let run = command.output();
	let output = match tokio::time::timeout(Duration::from_millis(rule("/git/timeout")), run).await {
		Ok(Ok(output)) => output,
		Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => return Err("git is not on this machine: install it to keep apps' versions".into()),
		Ok(Err(e)) => return Err(format!("git could not be run: {e}")),
		Err(_) => return Err(format!("git {} took too long", args.first().copied().unwrap_or_default())),
	};
	if output.status.success() {
		Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
	} else {
		let said = String::from_utf8_lossy(&output.stderr).trim().to_string();
		Err(if said.is_empty() { String::from_utf8_lossy(&output.stdout).trim().to_string() } else { said })
	}
}

/// Git, where only whether it succeeded matters.
async fn git_ok(folder: &Path, args: &[&str]) -> bool {
	git(folder, args).await.is_ok()
}

/// A repository's address as git takes it: one written as "github.com/ada/notes" is fetched
/// over https; a whole address or a folder is used as it is.
fn address(repo: &str) -> ApiResult<String> {
	let repo = repo.trim();
	if repo.is_empty() || repo.starts_with('-') || repo.contains("::") || repo.chars().any(|c| c.is_control() || c == ' ') {
		return Err(ApiError::bad_args("repo is a repository's address, as \"github.com/ada/notes\" or a whole git address"));
	}
	if repo.contains("://") || repo.starts_with('/') || repo.starts_with("git@") {
		return Ok(repo.to_string());
	}
	Ok(format!("https://{}{}", repo.trim_end_matches('/'), if repo.ends_with(".git") { "" } else { ".git" }))
}

fn is_commit(commit: &str) -> bool {
	commit.len() == 40 && commit.chars().all(|c| c.is_ascii_hexdigit())
}

/// The commit a repository is at, read from its files without running git.
pub fn head_of(folder: &Path) -> Option<String> {
	let git = folder.join(".git");
	let head = fs::read_to_string(git.join("HEAD")).ok()?;
	let head = head.trim();
	let Some(name) = head.strip_prefix("ref: ") else { return is_commit(head).then(|| head.to_string()) };
	if let Ok(commit) = fs::read_to_string(git.join(name)) {
		return Some(commit.trim().to_string()).filter(|commit| is_commit(commit));
	}
	let packed = fs::read_to_string(git.join("packed-refs")).ok()?;
	packed.lines().find_map(|line| line.strip_suffix(name).map(|commit| commit.trim().to_string())).filter(|commit| is_commit(commit))
}

/// Makes an app's folder a repository if it is not one, and writes what it leaves out: the
/// app's data, what it installs and what it builds.
async fn ensure(core: &Core, app: &str) -> Result<PathBuf, String> {
	let folder = folder(core, app);
	if !folder.is_dir() {
		return Err(format!("{app} is not an app of this deck"));
	}
	if !folder.join(".git").exists() {
		git(&folder, &["init", "-q"]).await?;
		git(&folder, &["symbolic-ref", "HEAD", "refs/heads/main"]).await?;
	}
	let manifest = crate::apps::manifest(core, app).unwrap_or(Value::Null);
	let mut left_out = vec!["node_modules/".to_string(), ".DS_Store".to_string()];
	if let Some(spec) = crate::apps::build_spec(&manifest) {
		left_out.push(format!("/{}/", spec.out));
	}
	for path in data_paths(&manifest) {
		left_out.push(format!("/{path}"));
	}
	let exclude = folder.join(".git").join("info").join("exclude");
	let lines = left_out.join("\n") + "\n";
	if fs::read_to_string(&exclude).ok().as_deref() != Some(lines.as_str()) {
		if let Some(parent) = exclude.parent() {
			fs::create_dir_all(parent).map_err(|e| e.to_string())?;
		}
		fs::write(&exclude, lines).map_err(|e| e.to_string())?;
	}
	Ok(folder)
}

/// The paths an app's app.json names as its data: never in git (D.15).
pub fn data_paths(manifest: &Value) -> Vec<String> {
	manifest
		.get("data")
		.and_then(Value::as_array)
		.into_iter()
		.flatten()
		.filter_map(Value::as_str)
		.map(|path| path.trim_matches('/').to_string())
		.filter(|path| !path.is_empty() && !path.split('/').any(|part| part == ".." || part == ".git"))
		.collect()
}

// ---- the pin

fn pin_file(core: &Core) -> PathBuf {
	core.deck.root.join("apps.json")
}

/// Every app's pin, as apps.json holds them.
pub fn pins(core: &Core) -> Map<String, Value> {
	fs::read(pin_file(core)).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

/// The pins as the line carries them.
pub(crate) fn shared(core: &Core) -> Value {
	Value::Object(pins(core))
}

fn write_pins(core: &Core, pins: &Map<String, Value>) -> ApiResult<()> {
	let file = pin_file(core);
	if pins.is_empty() && !file.exists() {
		return Ok(());
	}
	let text = deck::pretty(&Value::Object(pins.clone()));
	if fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
		fs::write(&file, text)?;
		core.sync.touched(PIN);
		core.emit("deck.changed", json!({ "what": "apps" }), None);
	}
	Ok(())
}

/// Changes one app's pin; None takes it out.
fn set_pin(core: &Core, app: &str, pin: Option<Value>) -> ApiResult<()> {
	let mut all = pins(core);
	match pin {
		Some(pin) => all.insert(app.to_string(), pin),
		None => all.shift_remove(app),
	};
	write_pins(core, &all)
}

/// The pins as they came from another machine: written, and then followed.
pub(crate) fn take_shared(core: &Arc<Core>, came: &Value) -> ApiResult<()> {
	let Some(came) = came.as_object() else { return Ok(()) };
	let file = pin_file(core);
	let text = deck::pretty(&Value::Object(came.clone()));
	if fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
		fs::write(&file, text)?;
		core.emit("deck.changed", json!({ "what": "apps" }), None);
	}
	follow_soon(core);
	Ok(())
}

/// True for an app that came from someone else: its commands run only once the person allowed them.
pub fn is_theirs(core: &Core, app: &str) -> bool {
	pins(core).get(app).is_some_and(|pin| pin["from"] == "theirs")
}

/// Where an app of someone else's came from, to say when asking.
pub fn repo_of(core: &Core, app: &str) -> Option<String> {
	pins(core).get(app).and_then(|pin| pin["repo"].as_str().map(str::to_string))
}

/// What `app.list` says of an app's repository: where it is kept, the commit it is at, whether
/// that is the pinned one, and what last went wrong.
pub fn status(core: &Core, app: &str) -> Option<Value> {
	let head = head_of(&folder(core, app));
	let pin = pins(core).get(app).cloned();
	if head.is_none() && pin.is_none() {
		return None;
	}
	let mut out = json!({ "commit": head });
	if let Some(pin) = &pin {
		out["repo"] = pin["repo"].clone();
		out["from"] = pin["from"].clone();
		out["pinned"] = json!(pin["commit"].as_str().is_some_and(|commit| Some(commit) == head.as_deref()));
	}
	if let Some(problem) = core.repos.problems.lock().get(app) {
		out["problem"] = json!(problem);
	}
	Some(out)
}

fn held_file(core: &Core) -> PathBuf {
	core.deck.own().join("apps").join("held.json")
}

/// The apps this machine has had by their pin.
fn held(core: &Core) -> Vec<String> {
	fs::read(held_file(core)).ok().and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok()).unwrap_or_default()
}

fn set_held(core: &Core, app: &str, is: bool) {
	let mut all = held(core);
	let was = all.contains(&app.to_string());
	if was == is {
		return;
	}
	all.retain(|one| one != app);
	if is {
		all.push(app.to_string());
	}
	let file = held_file(core);
	if let Some(parent) = file.parent() {
		let _ = fs::create_dir_all(parent);
	}
	let _ = fs::write(file, deck::pretty(&json!(all)));
}

impl Repos {
	fn problem(&self, core: &Core, app: &str, problem: Option<String>) {
		let changed = {
			let mut problems = self.problems.lock();
			match &problem {
				Some(text) => problems.insert(app.to_string(), text.clone()).as_ref() != Some(text),
				None => problems.remove(app).is_some(),
			}
		};
		if changed {
			if let Some(text) = &problem {
				eprintln!("zimmod: the app {app}: {text}");
			}
			core.emit("deck.changed", json!({ "what": "apps" }), None);
		}
	}

	/// A file of an app changed: it is committed when the turn that wrote it ends, or once the
	/// person's own edits have rested.
	pub fn touched(&self, app: &str, writer: Option<&Caller>) {
		let agent = writer.filter(|caller| caller.kind == crate::api::Who::Agent).and_then(|caller| caller.id.clone());
		let mut dirty = self.dirty.lock();
		let entry = dirty.entry(app.to_string()).or_insert(Dirty { last: 0, agent: None });
		entry.last = now();
		if agent.is_some() {
			entry.agent = agent;
		}
	}
}

// ---- committing

/// An author's address in a commit: made up, and never anyone's real one.
fn author_address(name: &str) -> String {
	let slug = deck::slug(name);
	format!("{}@zimmocanvas.invalid", if slug.is_empty() { "someone".to_string() } else { slug })
}

/// One line for a commit's message.
fn one_line(words: &str) -> String {
	let line = words.split_whitespace().collect::<Vec<_>>().join(" ");
	let most = rule("/commit/messageMost") as usize;
	match line.char_indices().nth(most) {
		Some((cut, _)) => format!("{}…", line[..cut].trim_end()),
		None => line,
	}
}

/// Commits whatever changed in an app. Answers the new commit, or None when nothing had changed.
async fn commit(core: &Core, app: &str, by: &str, message: &str) -> Result<Option<String>, String> {
	let folder = ensure(core, app).await?;
	// a path named as the app's data since it was first committed leaves git, and stays on disk
	for path in data_paths(&crate::apps::manifest(core, app).unwrap_or(Value::Null)) {
		let _ = git(&folder, &["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", &path]).await;
	}
	git(&folder, &["add", "-A"]).await?;
	if git(&folder, &["status", "--porcelain"]).await?.is_empty() {
		return Ok(None);
	}
	let (name, address) = (format!("user.name={by}"), format!("user.email={}", author_address(by)));
	let message = one_line(message);
	git(&folder, &["-c", &name, "-c", &address, "-c", "commit.gpgsign=false", "commit", "-q", "-m", if message.is_empty() { "Changed" } else { &message }])
		.await?;
	Ok(Some(git(&folder, &["rev-parse", "HEAD"]).await?))
}

/// After a commit: the commit is pushed to where the app is kept, when it is kept anywhere, and
/// only then does the pin move, so the pin never names a commit other machines cannot fetch.
async fn settle(core: &Arc<Core>, app: &str) -> Result<(), String> {
	let folder = folder(core, app);
	let Some(head) = head_of(&folder) else { return Ok(()) };
	let pin = pins(core).get(app).cloned().unwrap_or(Value::Null);
	// someone else's app changed here stays pinned where they left it; the changes are this machine's
	if pin["from"] == "theirs" {
		return Ok(());
	}
	let follows = pin["follows"].as_str().unwrap_or("main").to_string();
	if let Some(repo) = pin["repo"].as_str() {
		if pin["commit"] == head.as_str() {
			return Ok(());
		}
		push(core, app, &folder, &follows).await?;
		let head = head_of(&folder).unwrap_or(head);
		set_pin(core, app, Some(json!({ "repo": repo, "commit": head, "follows": follows, "from": "mine" }))).map_err(|e| e.to_string())?;
	} else {
		set_pin(core, app, Some(json!({ "repo": null, "commit": head, "follows": follows, "from": "mine" }))).map_err(|e| e.to_string())?;
	}
	set_held(core, app, true);
	Ok(())
}

/// Pushes an app's branch. When the repository has moved on (another machine pushed first), what
/// it holds is fetched and merged, and the push tried once more. A merge git cannot make is kept
/// as a branch and the person asked to look (`clash`).
async fn push(core: &Arc<Core>, app: &str, folder: &Path, follows: &str) -> Result<(), String> {
	leaving(core, app, folder, follows).await?;
	let branch = format!("HEAD:refs/heads/{follows}");
	if git_ok(folder, &["push", "-q", "origin", &branch]).await {
		return Ok(());
	}
	git(folder, &["fetch", "-q", "origin"]).await?;
	let theirs = format!("origin/{follows}");
	if git_ok(folder, &["rev-parse", "-q", "--verify", &theirs]).await {
		merge(core, app, folder, &theirs).await?;
	}
	git(folder, &["push", "-q", "origin", &branch]).await.map(|_| ())
}

/// Merges a commit into what the app is at here. One git cannot make leaves this machine's work
/// on a branch of its own, puts the app at that commit, and asks the person to look.
async fn merge(core: &Arc<Core>, app: &str, folder: &Path, commit: &str) -> Result<(), String> {
	let (name, address) = (format!("user.name={}", core.options.person), format!("user.email={}", author_address(&core.options.person)));
	if git_ok(folder, &["-c", &name, "-c", &address, "-c", "commit.gpgsign=false", "merge", "-q", "--no-edit", commit]).await {
		return Ok(());
	}
	let _ = git(folder, &["merge", "--abort"]).await;
	let mine = git(folder, &["rev-parse", "HEAD"]).await?;
	let machine = deck::slug(&core.sync.machine_name().unwrap_or_else(|| "this-machine".into()));
	let kept = format!("kept/{machine}-{}", &mine[..7.min(mine.len())]);
	git(folder, &["branch", "-f", &kept, &mine]).await?;
	git(folder, &["reset", "-q", "--hard", commit]).await?;
	// the branch goes where the app is kept too, so it is not on this machine alone
	let _ = git(folder, &["push", "-q", "origin", &format!("{kept}:refs/heads/{kept}")]).await;
	clash(core, app, &kept);
	Err(format!("{app} was changed on two machines and the changes clash: this machine's are kept as the branch {kept}"))
}

fn clash(core: &Core, app: &str, kept: &str) {
	let title = crate::apps::title(core, app);
	let sent = crate::notifications::post(
		core,
		crate::notifications::Post {
			kind: "review".into(),
			from: json!({ "kind": "core" }),
			key: Some(format!("apps/clash/{app}")),
			title: format!("{title} was changed on two machines"),
			text: Some(format!("The changes clash, so the app runs the first. This machine's are kept in its repository as the branch {kept}.")),
			place: format!("#app/{app}"),
			..Default::default()
		},
	);
	if let Err(e) = sent {
		eprintln!("zimmod: the clash in {app} was not put in the notification center: {e}");
	}
}

/// What a line holds that looks like a key or a password (rules/apps.json).
fn looks_secret(line: &str) -> bool {
	let secrets = &RULES["secrets"];
	secrets["marks"].as_array().into_iter().flatten().filter_map(Value::as_str).any(|mark| line.contains(mark))
		|| secrets["prefixes"].as_array().into_iter().flatten().any(|prefix| {
			let (starts, then) = (prefix["starts"].as_str().unwrap_or_default(), prefix["then"].as_u64().unwrap_or(20) as usize);
			!starts.is_empty()
				&& line
					.match_indices(starts)
					.any(|(at, _)| line[at + starts.len()..].chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')).count() >= then)
		})
}

/// True for a file that by its name usually holds keys.
fn named_secret(path: &str) -> bool {
	let file_name = path.rsplit('/').next().unwrap_or(path);
	RULES["secrets"]["names"].as_array().into_iter().flatten().any(|name| name == file_name)
}

/// Looks through what is about to leave the machine for what looks like a key or a password.
/// One in the app's files as they are stops the push and says where. One that is only in
/// commits never sent (it was taken out since, or named as data) must not leave either: those
/// commits are then sent as one, holding the files as they are now.
async fn leaving(core: &Core, app: &str, folder: &Path, follows: &str) -> Result<(), String> {
	let theirs = format!("origin/{follows}");
	let sent_before = git_ok(folder, &["rev-parse", "-q", "--verify", &theirs]).await;
	let listed =
		if sent_before { git(folder, &["diff", "--name-only", "--diff-filter=AM", &theirs, "HEAD"]).await? } else { git(folder, &["ls-files"]).await? };
	let most = RULES["secrets"]["readBytes"].as_u64().unwrap_or(1 << 20);
	for path in listed.lines().filter(|line| !line.is_empty()) {
		if named_secret(path) {
			return Err(found(core, app, path, None, "is a file that usually holds keys"));
		}
		let file = folder.join(path);
		if fs::metadata(&file).map(|m| m.len() > most).unwrap_or(true) {
			continue;
		}
		let Ok(text) = fs::read_to_string(&file) else { continue };
		if let Some(number) = text.lines().position(looks_secret) {
			return Err(found(core, app, path, Some(number + 1), "looks like a key or a password"));
		}
	}
	// every line the unsent commits ever added, in one listing
	let range = if sent_before { format!("{theirs}..HEAD") } else { "HEAD".to_string() };
	let added = git(folder, &["log", "-p", "--no-color", "--no-ext-diff", "--format=", "--diff-filter=AM", &range]).await.unwrap_or_default();
	let in_history = added.lines().any(|line| match line.strip_prefix("+++ b/") {
		Some(path) => named_secret(path),
		None => line.starts_with('+') && looks_secret(line),
	});
	if in_history {
		let tree = git(folder, &["rev-parse", "HEAD^{tree}"]).await?;
		let (name, address) = (format!("user.name={}", core.options.person), format!("user.email={}", author_address(&core.options.person)));
		let mut args =
			vec!["-c", name.as_str(), "-c", address.as_str(), "-c", "commit.gpgsign=false", "commit-tree", tree.as_str(), "-m", "Changes not sent before"];
		if sent_before {
			args.extend(["-p", theirs.as_str()]);
		}
		let one = git(folder, &args).await?;
		git(folder, &["reset", "-q", "--soft", &one]).await?;
	}
	Ok(())
}

fn found(core: &Core, app: &str, path: &str, line: Option<usize>, why: &str) -> String {
	let place = match line {
		Some(line) => format!("apps/{app}/{path}, line {line},"),
		None => format!("apps/{app}/{path}"),
	};
	let text = format!("{place} {why}, so {app} was not sent to its repository. Take it out, or name the file under \"data\" in app.json");
	core.repos.problem(core, app, Some(text.clone()));
	text
}

/// Commits one app now and settles its pin, as one step.
async fn commit_and_settle(core: &Arc<Core>, app: &str, by: &str, message: &str) -> Result<Option<String>, String> {
	let _busy = core.repos.busy.lock().await;
	let made = commit(core, app, by, message).await?;
	settle(core, app).await?;
	core.repos.problem(core, app, None);
	Ok(made)
}

/// An agent's turn ended: the apps it changed are committed, the turn's task as the message and
/// the agent as the author.
pub fn turn_ended(core: &Arc<Core>, agent: &str) {
	let apps: Vec<String> = core.repos.dirty.lock().iter().filter(|(_, dirty)| dirty.agent.as_deref() == Some(agent)).map(|(app, _)| app.clone()).collect();
	if apps.is_empty() {
		return;
	}
	let name = crate::agents::agent_json(core, agent).and_then(|agent| agent["name"].as_str().map(str::to_string)).unwrap_or_else(|| agent.to_string());
	let task = crate::agents::progress::story(core, agent).and_then(|task| task["title"].as_str().map(str::to_string));
	let (core, agent) = (core.clone(), agent.to_string());
	tokio::spawn(async move {
		// what the turn wrote last is still reaching the watcher
		tokio::time::sleep(Duration::from_millis(rule("/commit/agentSettles"))).await;
		for app in apps {
			if core.repos.dirty.lock().get(&app).is_none_or(|dirty| dirty.agent.as_deref() != Some(agent.as_str())) {
				continue;
			}
			core.repos.dirty.lock().remove(&app);
			let message = task.clone().unwrap_or_else(|| format!("Changed by {name}"));
			if let Err(e) = commit_and_settle(&core, &app, &name, &message).await {
				core.repos.problem(&core, &app, Some(e));
			}
		}
	});
}

/// Commits what has rested: the person's own edits a minute after the last, and an agent's
/// whose turn is over. Called every few seconds; `rested` is how long counts as rest.
pub async fn tick(core: &Arc<Core>, rested: Option<u64>) {
	let person = rested.unwrap_or_else(|| rule("/commit/personSettles"));
	let agent_rest = rested.unwrap_or_else(|| rule("/commit/agentSettles"));
	let ready: Vec<(String, Option<String>)> = {
		let dirty = core.repos.dirty.lock();
		let live = core.agents.live.lock();
		dirty
			.iter()
			.filter(|(_, one)| match &one.agent {
				// an agent at work commits when its turn ends
				Some(agent) => live.get(agent).is_none_or(|live| live.turn.is_none()) && now().saturating_sub(one.last) >= agent_rest,
				None => now().saturating_sub(one.last) >= person,
			})
			.map(|(app, one)| (app.clone(), one.agent.clone()))
			.collect()
	};
	for (app, agent) in ready {
		core.repos.dirty.lock().remove(&app);
		if !folder(core, &app).is_dir() {
			continue;
		}
		let by = agent
			.and_then(|id| crate::agents::agent_json(core, &id))
			.and_then(|agent| agent["name"].as_str().map(str::to_string))
			.unwrap_or_else(|| core.options.person.clone());
		if let Err(e) = commit_and_settle(core, &app, &by, &format!("Edited by {by}")).await {
			core.repos.problem(core, &app, Some(e));
		}
	}
}

// ---- following the pin

/// Follows the pins a moment from now, off whatever asked.
pub fn follow_soon(core: &Arc<Core>) {
	let core = core.clone();
	tokio::spawn(async move {
		follow(&core).await;
	});
}

/// Brings every app to the commit its pin names: fetched when it is not here, moved when it is.
/// An app that cannot be fetched or merged stays as it is, running its last good version, and
/// says why in its status.
pub async fn follow(core: &Arc<Core>) {
	let _busy = core.repos.busy.lock().await;
	let was_here = held(core);
	for (app, pin) in pins(core) {
		if !deck::is_name(&app) {
			continue;
		}
		let here = folder(core, &app).is_dir();
		// one this machine had and the person deleted here is not fetched again: its pin goes
		if !here && was_here.contains(&app) {
			set_held(core, &app, false);
			let _ = set_pin(core, &app, None);
			continue;
		}
		match follow_one(core, &app, &pin, here).await {
			Ok(changed) => {
				core.repos.problem(core, &app, None);
				set_held(core, &app, folder(core, &app).is_dir());
				if changed {
					core.emit("deck.changed", json!({ "what": "apps" }), None);
					core.apps.sources_changed(core, &app, None);
					core.emit("app.changed", json!({ "app": crate::apps::app_json(core, &app) }), Some(&format!("#app/{app}")));
				}
			}
			Err(e) => core.repos.problem(core, &app, Some(e)),
		}
	}
	// an app that is gone from the pins on another machine stays here: taking an app away is the person's act on each machine
}

/// True when anything in the app's folder changed.
async fn follow_one(core: &Arc<Core>, app: &str, pin: &Value, here: bool) -> Result<bool, String> {
	let Some(commit) = pin["commit"].as_str().filter(|commit| is_commit(commit)) else { return Ok(false) };
	let folder = folder(core, app);
	let follows = pin["follows"].as_str().unwrap_or("main");
	let Some(repo) = pin["repo"].as_str() else {
		return if here { Ok(false) } else { Err(format!("{app} is on another machine only: it is not kept in a repository this machine can fetch")) };
	};
	let address = address(repo).map_err(|e| e.message)?;
	if !here {
		// fetched beside the apps and moved in whole, so the deck never holds half an app
		let coming = core.deck.own().join("apps").join(format!("{app}.coming"));
		let _ = fs::remove_dir_all(&coming);
		fs::create_dir_all(&coming).map_err(|e| e.to_string())?;
		let fetched = async {
			git(&coming, &["clone", "-q", "--", &address, "."]).await?;
			git(&coming, &["checkout", "-q", "-B", follows, commit]).await
		}
		.await;
		if let Err(e) = fetched {
			let _ = fs::remove_dir_all(&coming);
			return Err(format!("{app} could not be fetched from {repo}: {e}"));
		}
		fs::create_dir_all(core.deck.apps()).map_err(|e| e.to_string())?;
		fs::rename(&coming, &folder).map_err(|e| e.to_string())?;
		ensure(core, app).await?;
		return Ok(true);
	}
	if !folder.join(".git").exists() {
		return Err(format!("{app} is here already and is not the one kept at {repo}: rename one of them"));
	}
	let head = head_of(&folder);
	if head.as_deref() == Some(commit) {
		return Ok(false);
	}
	// nothing made here is lost to what comes: it is committed first
	commit_here(core, app).await?;
	if !git_ok(&folder, &["remote", "get-url", "origin"]).await {
		git(&folder, &["remote", "add", "origin", &address]).await?;
	}
	if !git_ok(&folder, &["cat-file", "-e", &format!("{commit}^{{commit}}")]).await {
		git(&folder, &["fetch", "-q", "origin"]).await.map_err(|e| format!("{app} could not be fetched from {repo}: {e}"))?;
	}
	if git_ok(&folder, &["merge-base", "--is-ancestor", commit, "HEAD"]).await {
		// this machine is ahead of the pin: what it holds goes up, and the pin follows
		if pin["from"] != "theirs" {
			settle(core, app).await?;
		}
		return Ok(false);
	}
	if git_ok(&folder, &["merge-base", "--is-ancestor", "HEAD", commit]).await {
		git(&folder, &["merge", "-q", "--ff-only", commit]).await?;
		return Ok(true);
	}
	merge(core, app, &folder, commit).await?;
	settle(core, app).await?;
	Ok(true)
}

async fn commit_here(core: &Core, app: &str) -> Result<(), String> {
	core.repos.dirty.lock().remove(app);
	let by = core.options.person.clone();
	commit(core, app, &by, &format!("Edited by {by}")).await.map(|_| ())
}

/// At the core's start: the pins are followed once, in case they moved while it was not running.
pub fn start(core: &Arc<Core>) {
	if !pins(core).is_empty() {
		follow_soon(core);
	}
}

// ---- the calls

pub fn bind(table: &mut Table) {
	table.waits("app.versions", versions);
	table.waits("app.restore", restore);
	table.waits("app.publish", publish);
	table.waits("app.add", add);
	table.waits("app.update", update);
}

fn own_app(core: &Core, args: &Value) -> ApiResult<String> {
	let app = text(args, "app").to_string();
	if !deck::is_name(&app) || !folder(core, &app).is_dir() {
		return Err(ApiError::not_found(format!("the app {app} in this deck's apps")));
	}
	Ok(app)
}

/// An app's versions, newest first: its commits.
async fn versions(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let app = own_app(&core, &args)?;
	let folder = folder(&core, &app);
	if !folder.join(".git").exists() {
		return Ok(json!([]));
	}
	let limit = count(&args, "limit").unwrap_or(rule("/versions/most") as usize).clamp(1, 1000).to_string();
	let pinned = pins(&core).get(&app).and_then(|pin| pin["commit"].as_str().map(str::to_string));
	let listed = git(&folder, &["log", "-n", &limit, "--format=%H%x1f%ct%x1f%an%x1f%s"]).await.unwrap_or_default();
	let out: Vec<Value> = listed
		.lines()
		.filter_map(|line| {
			let mut parts = line.split('\u{1f}');
			let (commit, time, by, message) = (parts.next()?, parts.next()?, parts.next()?, parts.next().unwrap_or_default());
			Some(
				json!({ "commit": commit, "time": time.parse::<u64>().unwrap_or(0) * 1000, "by": by, "message": message, "pinned": pinned.as_deref() == Some(commit) }),
			)
		})
		.collect();
	Ok(Value::Array(out))
}

/// Puts an earlier version's files back, as a new commit: nothing after it is lost.
async fn restore(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let app = own_app(&core, &args)?;
	let wanted = text(&args, "commit").to_string();
	if wanted.len() < 7 || !wanted.chars().all(|c| c.is_ascii_hexdigit()) {
		return Err(ApiError::bad_args("commit is one of the app's versions, as app.versions lists them"));
	}
	let folder = folder(&core, &app);
	let by = caller
		.id
		.clone()
		.filter(|_| caller.kind == crate::api::Who::Agent)
		.and_then(|id| crate::agents::agent_json(&core, &id))
		.and_then(|a| a["name"].as_str().map(str::to_string));
	let by = by.unwrap_or_else(|| core.options.person.clone());
	let made = {
		let _busy = core.repos.busy.lock().await;
		commit_here(&core, &app).await.map_err(failed)?;
		let whole = git(&folder, &["rev-parse", "-q", "--verify", &format!("{wanted}^{{commit}}")])
			.await
			.map_err(|_| ApiError::not_found(format!("the version {wanted} of {app}")))?;
		git(&folder, &["restore", "--source", &whole, "--staged", "--worktree", "--", "."]).await.map_err(failed)?;
		let made = commit(&core, &app, &by, &format!("Put back the version {}", &whole[..7])).await.map_err(failed)?;
		settle(&core, &app).await.map_err(failed)?;
		made
	};
	core.apps.sources_changed(&core, &app, Some(&caller));
	Ok(json!({ "commit": made.or_else(|| head_of(&folder)) }))
}

/// Keeps an app in a repository other machines can fetch: what it holds is sent there, and the
/// pin says where it is from then on.
async fn publish(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let app = own_app(&core, &args)?;
	let Some(repo) = maybe(&args, "repo") else {
		return Err(ApiError::bad_args(
			"repo is where the app is kept, as \"github.com/you/notes\": make an empty private repository there first. Signing in to GitHub from ZimmoCanvas, which would make it for you, is not built yet",
		));
	};
	let address = address(repo)?;
	if is_theirs(&core, &app) {
		return Err(ApiError::refused(format!("{app} is someone else's app: it is kept where it came from")));
	}
	let folder = folder(&core, &app);
	let _busy = core.repos.busy.lock().await;
	commit_here(&core, &app).await.map_err(failed)?;
	if git_ok(&folder, &["remote", "get-url", "origin"]).await {
		git(&folder, &["remote", "set-url", "origin", &address]).await.map_err(failed)?;
	} else {
		git(&folder, &["remote", "add", "origin", &address]).await.map_err(failed)?;
	}
	let _ = git(&folder, &["fetch", "-q", "origin"]).await;
	push(&core, &app, &folder, "main").await.map_err(failed)?;
	let head = head_of(&folder).ok_or_else(|| ApiError::failed(format!("{app} has nothing to publish yet")))?;
	set_pin(&core, &app, Some(json!({ "repo": repo, "commit": head, "follows": "main", "from": "mine" })))?;
	set_held(&core, &app, true);
	core.repos.problem(&core, &app, None);
	Ok(json!({ "repo": repo, "commit": head }))
}

/// Adds an app from a repository, at a commit. It is someone else's unless `mine` says the
/// repository is the person's own; someone else's runs no command until the person allows it.
async fn add(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let repo = text(&args, "repo").to_string();
	let address = address(&repo)?;
	let name = match maybe(&args, "name") {
		Some(name) => name.to_string(),
		None => {
			let last = repo.trim_end_matches('/').rsplit(['/', ':']).next().unwrap_or_default().trim_end_matches(".git");
			deck::slug(last.strip_prefix("zimmo-").unwrap_or(last))
		}
	};
	if !deck::is_name(&name) {
		return Err(ApiError::bad_args(format!("{name} is not a name an app may have: give one as name")));
	}
	if crate::apps::exists(&core, &name) {
		return Err(ApiError::new("conflict", format!("there is an app {name} already: give another name")));
	}
	let wanted = maybe(&args, "commit").map(str::to_string);
	let _busy = core.repos.busy.lock().await;
	let coming = core.deck.own().join("apps").join(format!("{name}.coming"));
	let _ = fs::remove_dir_all(&coming);
	fs::create_dir_all(&coming)?;
	let fetched: Result<(String, String), String> = async {
		git(&coming, &["clone", "-q", "--", &address, "."]).await?;
		let follows = git(&coming, &["rev-parse", "--abbrev-ref", "HEAD"]).await.unwrap_or_else(|_| "main".into());
		if let Some(wanted) = &wanted {
			let whole =
				git(&coming, &["rev-parse", "-q", "--verify", &format!("{wanted}^{{commit}}")]).await.map_err(|_| format!("{repo} has no commit {wanted}"))?;
			git(&coming, &["checkout", "-q", "-B", &follows, &whole]).await?;
		}
		Ok((follows, git(&coming, &["rev-parse", "HEAD"]).await?))
	}
	.await;
	let (follows, commit) = match fetched {
		Ok(fetched) => fetched,
		Err(e) => {
			let _ = fs::remove_dir_all(&coming);
			return Err(ApiError::failed(format!("{repo} could not be fetched: {e}")));
		}
	};
	fs::create_dir_all(core.deck.apps())?;
	fs::rename(&coming, folder(&core, &name))?;
	ensure(&core, &name).await.map_err(failed)?;
	let from = if args["mine"] == true { "mine" } else { "theirs" };
	set_pin(&core, &name, Some(json!({ "repo": repo, "commit": commit, "follows": follows, "from": from })))?;
	set_held(&core, &name, true);
	core.emit("deck.changed", json!({ "what": "apps" }), None);
	Ok(json!({ "app": crate::apps::app_json(&core, &name) }))
}

/// Moves an app to a newer commit of its repository: the one given, or the newest of the branch
/// it follows. For someone else's app this is the person taking an update that was offered.
async fn update(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let app = own_app(&core, &args)?;
	let pin = pins(&core).get(&app).cloned().ok_or_else(|| ApiError::bad_args(format!("{app} is not kept in a repository: publish it first")))?;
	let Some(repo) = pin["repo"].as_str() else { return Err(ApiError::bad_args(format!("{app} is not kept in a repository: publish it first"))) };
	let follows = pin["follows"].as_str().unwrap_or("main").to_string();
	let folder = folder(&core, &app);
	let _busy = core.repos.busy.lock().await;
	commit_here(&core, &app).await.map_err(failed)?;
	git(&folder, &["fetch", "-q", "origin"]).await.map_err(|e| ApiError::failed(format!("{app} could not be fetched from {repo}: {e}")))?;
	let target = match maybe(&args, "commit") {
		Some(wanted) => wanted.to_string(),
		None => format!("origin/{follows}"),
	};
	let whole = git(&folder, &["rev-parse", "-q", "--verify", &format!("{target}^{{commit}}")])
		.await
		.map_err(|_| ApiError::not_found(format!("the commit {target} of {app}")))?;
	let before = head_of(&folder);
	if !git_ok(&folder, &["merge-base", "--is-ancestor", &whole, "HEAD"]).await {
		if git_ok(&folder, &["merge-base", "--is-ancestor", "HEAD", &whole]).await {
			git(&folder, &["merge", "-q", "--ff-only", &whole]).await.map_err(failed)?;
		} else {
			merge(&core, &app, &folder, &whole).await.map_err(failed)?;
		}
	}
	let head = head_of(&folder).unwrap_or(whole);
	if pin["from"] == "theirs" {
		set_pin(&core, &app, Some(json!({ "repo": repo, "commit": head, "follows": follows, "from": "theirs" })))?;
	} else {
		settle(&core, &app).await.map_err(failed)?;
	}
	core.repos.problem(&core, &app, None);
	if before.as_deref() != Some(head.as_str()) {
		core.apps.sources_changed(&core, &app, None);
		core.emit("app.changed", json!({ "app": crate::apps::app_json(&core, &app) }), Some(&format!("#app/{app}")));
	}
	Ok(json!({ "commit": head }))
}

#[cfg(test)]
#[path = "apps_git_tests.rs"]
mod tests;
