//! Notifications (spec B.9, 3.20): what agents and apps need from the person, and what finished
//! while they were away, in one place, each taking the person to its exact place.
//!
//! They are the person's, not the deck's: one history per person, `.zc/people/<person>/
//! notifications.loro` (zimmo_history::NotificationHistory), each change appended to its file as it
//! is made, read once into memory, where the counts and lists are worked out. A settled notification
//! is kept 30 days, then dropped; the file is written afresh from what remains once it grows long.
//!
//! The core sends most of them itself: an agent's question or permission request, a turn that
//! failed, a task that ended. Agents send only what they want looked at (`info`, `review`), apps and
//! cards send as themselves. A sender's own key names its notification: sent again with the same
//! key, the one already sent is changed and waits again. An answer goes back to whoever asked: an
//! agent's question is answered in its runtime (or, its turn over, in a message), an answer that
//! names a control is run on the app or card that sent it, and every answer is told as
//! `notify.answered`.

use crate::agents::{self, turns};
use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, count, maybe, number, text};
use crate::{Core, deck, new_id, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use zimmo_history::{Meta, NotificationHistory};

const HOUR: u64 = 60 * 60 * 1000;
/// How long a settled notification stays in the center.
const KEPT: u64 = 30 * 24 * HOUR;
const TITLE_MOST: usize = 80;
const TEXT_MOST: usize = 200;
const ANSWERS_MOST: usize = 3;
/// What a sender may send before the rest are folded into one: an agent's in a turn and in an hour, an app's or a card's in an hour.
const AGENT_PER_TURN: usize = 1;
const AGENT_PER_HOUR: usize = 3;
const APP_PER_HOUR: usize = 10;
/// The file is written afresh from what it holds once it is longer than this.
const COMPACT_OVER: u64 = 512 * 1024;
/// The kinds that count on the bell while they wait.
#[cfg(test)]
const NEEDS_YOU: &[&str] = &["ask", "approval", "review", "stopped"];

pub fn bind(table: &mut Table) {
	table.now("notify.send", send);
	table.now("notify.update", update);
	table.now("notify.withdraw", withdraw);
	table.now("notify.list", list);
	table.waits("notify.answer", |core, args, caller| async move { answer(&core, &args, &caller).await });
	table.now("notify.seen", seen);
	table.now("notify.dismiss", dismiss);
}

#[derive(Default)]
pub struct Notifications {
	held: Mutex<Option<Held>>,
}

struct Held {
	history: NotificationHistory,
	/// What each sender sent lately, with when and in which turn, for folding.
	sends: HashMap<String, Vec<(u64, Option<String>)>>,
}

fn file(core: &Core) -> PathBuf {
	core.deck.own().join("people").join(deck::slug(&core.options.person)).join("notifications.loro")
}

fn meta(from: &Value, summary: &str) -> Meta {
	Meta { caller: from.clone(), time: now(), summary: summary.to_string(), ..Meta::default() }
}

impl Notifications {
	/// Runs `change` on the history, read from its file the first time, and appends what it added.
	fn with<R>(&self, core: &Core, change: impl FnOnce(&mut Held) -> ApiResult<R>) -> ApiResult<R> {
		let mut held = self.held.lock();
		if held.is_none() {
			let path = file(core);
			let history = match fs::read(&path) {
				Ok(bytes) => NotificationHistory::load(&bytes).unwrap_or_else(|e| {
					// a broken file is set aside, not lost, and the center starts empty
					let aside = path.with_extension(format!("broken-{}", now()));
					eprintln!("zimmod: the notifications could not be read ({e}); the file is kept as {}", aside.display());
					let _ = fs::rename(&path, &aside);
					NotificationHistory::new()
				}),
				Err(_) => NotificationHistory::new(),
			};
			*held = Some(Held { history, sends: HashMap::new() });
		}
		let state = held.as_mut().expect("read just now");
		let answer = change(state)?;
		if let Some(more) = state.history.save() {
			let path = file(core);
			if let Some(parent) = path.parent() {
				fs::create_dir_all(parent)?;
			}
			fs::OpenOptions::new().create(true).append(true).open(&path)?.write_all(&more)?;
			core.sync.touched(crate::sync::own::NOTIFICATIONS);
		}
		Ok(answer)
	}
}

/// Who a notification is from, as one word to key and count by.
fn sender(from: &Value) -> String {
	match from["kind"].as_str().unwrap_or("core") {
		"agent" => format!("agent:{}", from["id"].as_str().unwrap_or_default()),
		kind @ ("app" | "card") => format!("{kind}:{}", from["url"].as_str().unwrap_or_default()),
		other => other.to_string(),
	}
}

/// The caller as a notification keeps it: who it is, never which page or turn.
fn from_of(caller: &Caller) -> Value {
	match caller.kind {
		Who::Agent => json!({ "kind": "agent", "id": caller.id }),
		Who::App => json!({ "kind": "app", "url": caller.url }),
		Who::Card => json!({ "kind": "card", "url": caller.url }),
		Who::Person => json!({ "kind": "person", "id": caller.id }),
		_ => json!({ "kind": "core" }),
	}
}

fn find_key<'a>(all: &'a [Map<String, Value>], from: &str, key: &str) -> Option<&'a Map<String, Value>> {
	all.iter().find(|one| one.get("key").and_then(Value::as_str) == Some(key) && one.get("from").map(sender).as_deref() == Some(from))
}

fn tell(core: &Core, notification: &Map<String, Value>) {
	core.emit("notify.changed", json!({ "notification": notification }), None);
}

/// One line of words, cut to `most` characters with an ellipsis.
fn line(words: &str, most: usize) -> String {
	let one = words.split_whitespace().collect::<Vec<_>>().join(" ");
	match one.char_indices().nth(most) {
		Some((cut, _)) => format!("{}…", one[..cut].trim_end()),
		None => one,
	}
}

// ---- writing one, for the calls and for the core's own

/// A notification to send: what `notify.send` takes, and what the core sends of its own.
#[derive(Clone, Debug, Default)]
pub(crate) struct Post {
	pub kind: String,
	pub from: Value,
	pub key: Option<String>,
	pub task: Option<String>,
	pub title: String,
	pub text: Option<String>,
	pub picture: Option<String>,
	pub place: String,
	pub answers: Vec<Value>,
	pub expires: Option<u64>,
	/// Fields only the core sets: the agent's question it stands for.
	pub extra: Map<String, Value>,
}

/// Sends a notification, or changes the one its sender sent under the same key, which waits again.
pub(crate) fn post(core: &Core, post: Post) -> ApiResult<Map<String, Value>> {
	let who = sender(&post.from);
	let written = core.notifications.with(core, |held| {
		let all = held.history.all();
		let before = post.key.as_deref().and_then(|key| find_key(&all, &who, key)).cloned();
		let id = before.as_ref().and_then(|one| one.get("id")).and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("n_{}", new_id(10)));
		let mut fields = Map::new();
		fields.insert("id".into(), json!(id));
		fields.insert("kind".into(), json!(post.kind));
		fields.insert("from".into(), post.from.clone());
		fields.insert("key".into(), post.key.clone().map(Value::from).unwrap_or(Value::Null));
		fields.insert("task".into(), post.task.clone().map(Value::from).unwrap_or(Value::Null));
		fields.insert("title".into(), json!(line(&post.title, TITLE_MOST)));
		fields.insert("text".into(), post.text.as_deref().map(|t| json!(line(t, TEXT_MOST))).unwrap_or(Value::Null));
		fields.insert("picture".into(), post.picture.clone().map(Value::from).unwrap_or(Value::Null));
		fields.insert("where".into(), json!(post.place));
		fields.insert("answers".into(), if post.answers.is_empty() { Value::Null } else { Value::Array(post.answers.clone()) });
		fields.insert("expires".into(), post.expires.map(Value::from).unwrap_or(Value::Null));
		fields.insert("state".into(), json!("waiting"));
		fields.insert("answer".into(), Value::Null);
		fields.insert("seen".into(), json!(false));
		fields.insert("dismissed".into(), Value::Null);
		fields.insert("updated".into(), json!(now()));
		if before.is_none() {
			fields.insert("created".into(), json!(now()));
			// which machine it was sent on, so an answer given on another finds its way back here (B.7)
			if let Some(machine) = core.sync.machine_id() {
				fields.insert("machine".into(), json!(machine));
			}
		}
		for (key, value) in &post.extra {
			fields.insert(key.clone(), value.clone());
		}
		held.history.put(&id, &fields, &meta(&post.from, &format!("{} sent", post.kind))).map_err(history_error)?;
		Ok(held.history.get(&id).unwrap_or_default())
	})?;
	tell(core, &written);
	Ok(written)
}

/// Changes fields of one notification; answers it as it now is, or None when there is none of that id.
fn change(core: &Core, id: &str, fields: Map<String, Value>, by: &Value, summary: &str) -> ApiResult<Option<Map<String, Value>>> {
	let written = core.notifications.with(core, |held| {
		if held.history.get(id).is_none() {
			return Ok(None);
		}
		let mut fields = fields;
		fields.insert("updated".into(), json!(now()));
		held.history.put(id, &fields, &meta(by, summary)).map_err(history_error)?;
		Ok(held.history.get(id))
	})?;
	if let Some(one) = &written {
		tell(core, one);
	}
	Ok(written)
}

/// Settles the waiting notification a sender keeps under a key: answered elsewhere, done or withdrawn.
pub(crate) fn settle(core: &Core, from: &Value, key: &str, state: &str, answer: Option<Value>) {
	let who = sender(from);
	let id = core.notifications.with(core, |held| {
		Ok(find_key(&held.history.all(), &who, key)
			.filter(|one| one.get("state") == Some(&json!("waiting")))
			.and_then(|one| one.get("id"))
			.and_then(Value::as_str)
			.map(str::to_string))
	});
	if let Ok(Some(id)) = id {
		let mut fields = Map::new();
		fields.insert("state".into(), json!(state));
		if let Some(answer) = answer {
			fields.insert("answer".into(), answer);
		}
		let _ = change(core, &id, fields, from, state);
	}
}

fn history_error(e: zimmo_history::HistoryError) -> ApiError {
	ApiError::new("history", e.to_string())
}

// ---- the calls

fn check_place(place: &str) -> ApiResult<()> {
	if place.starts_with('#') || place.starts_with("https://") || place.starts_with("http://") {
		Ok(())
	} else {
		Err(ApiError::bad_args("where is a deck URL (#item/<canvas>/<id>, #app/<name>, #agent/<id>, …) or a web address"))
	}
}

fn check_words(args: &Value) -> ApiResult<()> {
	if maybe(args, "title").is_some_and(|title| title.contains('\n') || title.chars().count() > TITLE_MOST) {
		return Err(ApiError::bad_args(format!("a title is one line of up to {TITLE_MOST} characters: the question, or the finding")));
	}
	if maybe(args, "text").is_some_and(|t| t.chars().count() > TEXT_MOST) {
		return Err(ApiError::bad_args(format!("the text is a line of why, up to {TEXT_MOST} characters")));
	}
	Ok(())
}

/// The answers given, checked: up to three, each with an id and words; a control only from an app or a card.
fn answers_of(args: &Value, caller: &Caller) -> ApiResult<Vec<Value>> {
	let given = args["answers"].as_array().cloned().unwrap_or_default();
	if given.len() > ANSWERS_MOST {
		return Err(ApiError::bad_args(format!("at most {ANSWERS_MOST} answers, the likeliest first")));
	}
	let mut ids = vec![];
	for one in &given {
		let id = one["id"].as_str().filter(|id| !id.is_empty()).ok_or_else(|| ApiError::bad_args("each answer has an id"))?;
		if ids.contains(&id) {
			return Err(ApiError::bad_args(format!("two answers share the id {id}")));
		}
		ids.push(id);
		if one["label"].as_str().is_none_or(|label| label.trim().is_empty()) {
			return Err(ApiError::bad_args("each answer has words: its label"));
		}
		if one.get("control").is_some() && !matches!(caller.kind, Who::App | Who::Card) {
			return Err(ApiError::bad_args("only an app or a card can name a control for an answer: an agent asks through its runtime"));
		}
	}
	Ok(given)
}

/// True when a sender has sent more than it may lately; notes this send either way.
fn over(held: &mut Held, caller: &Caller, who: &str) -> bool {
	let sent = held.sends.entry(who.to_string()).or_default();
	sent.retain(|(time, _)| now().saturating_sub(*time) < HOUR);
	let too_many = match caller.kind {
		Who::Agent => sent.len() >= AGENT_PER_HOUR || (caller.turn.is_some() && sent.iter().filter(|(_, turn)| *turn == caller.turn).count() >= AGENT_PER_TURN),
		_ => sent.len() >= APP_PER_HOUR,
	};
	sent.push((now(), caller.turn.clone()));
	too_many
}

fn send(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let kind = text(args, "kind");
	if caller.kind == Who::Agent && !matches!(kind, "info" | "review") {
		return Err(ApiError::refused(
			"an agent sends info or review: a question or a permission is asked through its runtime, so the answer comes back into its turn",
		));
	}
	check_words(args)?;
	let place = text(args, "where");
	check_place(place)?;
	let answers = answers_of(args, caller)?;
	let from = from_of(caller);
	let who = sender(&from);
	let key = maybe(args, "key").map(str::to_string);
	// a send under a key already used is a change, and is never folded
	let known = key.as_deref().is_some_and(|key| core.notifications.with(core, |held| Ok(find_key(&held.history.all(), &who, key).is_some())).unwrap_or(false));
	let folded = !known && core.notifications.with(core, |held| Ok(over(held, caller, &who)))?;
	if folded {
		return fold(core, caller, &from, args);
	}
	let written = post(
		core,
		Post {
			kind: kind.to_string(),
			from,
			key,
			task: maybe(args, "task").map(str::to_string),
			title: text(args, "title").to_string(),
			text: maybe(args, "text").map(str::to_string),
			picture: maybe(args, "picture").map(str::to_string),
			place: place.to_string(),
			answers,
			expires: number(args, "expires").map(|n| n as u64),
			extra: Map::new(),
		},
	)?;
	Ok(json!({ "id": written["id"] }))
}

/// A sender past its share: its sends gather in one notification that says how many more there were.
fn fold(core: &Arc<Core>, caller: &Caller, from: &Value, args: &Value) -> Answer {
	let who = sender(from);
	let before = core.notifications.with(core, |held| Ok(find_key(&held.history.all(), &who, "fold").cloned()))?;
	let more =
		before.as_ref().filter(|one| one.get("state") == Some(&json!("waiting"))).and_then(|one| one.get("folded")).and_then(Value::as_u64).unwrap_or(0) + 1;
	let name = match caller.kind {
		Who::Agent => caller.id.as_deref().and_then(|id| agents::name(core, id)).unwrap_or_else(|| "An agent".into()),
		_ => caller.url.clone().unwrap_or_else(|| "An app".into()),
	};
	let mut extra = Map::new();
	extra.insert("folded".into(), json!(more));
	let written = post(
		core,
		Post {
			kind: "info".into(),
			from: from.clone(),
			key: Some("fold".into()),
			title: format!("{name} sent {more} more"),
			text: Some(format!("The latest: {}", text(args, "title"))),
			place: text(args, "where").to_string(),
			extra,
			..Post::default()
		},
	)?;
	Ok(json!({ "id": written["id"], "folded": true }))
}

/// The notification a call names, by id or by its sender's key, when it is the caller's own (the core may name any).
fn own(core: &Core, args: &Value, caller: &Caller) -> ApiResult<Map<String, Value>> {
	let from = sender(&from_of(caller));
	let found = core.notifications.with(core, |held| {
		let all = held.history.all();
		Ok(match (maybe(args, "id"), maybe(args, "key")) {
			(Some(id), _) => all.into_iter().find(|one| one.get("id").and_then(Value::as_str) == Some(id)),
			(None, Some(key)) => find_key(&all, &from, key).cloned(),
			(None, None) => return Err(ApiError::bad_args("name the notification by its id or by your key")),
		})
	})?;
	let one = found.ok_or_else(|| ApiError::not_found("that notification"))?;
	if caller.kind != Who::Core && one.get("from").map(sender) != Some(from) {
		return Err(ApiError::refused("a notification is changed only by whoever sent it"));
	}
	// what the core asks the person for an app or an agent (an app's commands, a question, a limit)
	// is the core's to change, or the app could relabel its own approval
	if caller.kind != Who::Core && ["appRun", "ask", "limit"].iter().any(|field| one.get(*field).is_some_and(|value| !value.is_null())) {
		return Err(ApiError::refused("this notification is ZimmoCanvas's own to change"));
	}
	Ok(one)
}

fn update(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let one = own(core, args, caller)?;
	check_words(args)?;
	let mut fields = Map::new();
	for key in ["title", "text", "picture"] {
		if let Some(value) = maybe(args, key) {
			fields.insert(key.into(), json!(value));
		}
	}
	if let Some(place) = maybe(args, "where") {
		check_place(place)?;
		fields.insert("where".into(), json!(place));
	}
	if args.get("answers").is_some() {
		fields.insert("answers".into(), Value::Array(answers_of(args, caller)?));
	}
	if let Some(state) = maybe(args, "state") {
		fields.insert("state".into(), json!(state));
	}
	let id = one["id"].as_str().unwrap_or_default().to_string();
	let written = change(core, &id, fields, &from_of(caller), "changed")?.ok_or_else(|| ApiError::not_found("that notification"))?;
	Ok(Value::Object(written))
}

fn withdraw(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let one = own(core, args, caller)?;
	if one.get("state") == Some(&json!("waiting")) {
		let mut fields = Map::new();
		fields.insert("state".into(), json!("withdrawn"));
		change(core, one["id"].as_str().unwrap_or_default(), fields, &from_of(caller), "withdrawn")?;
	}
	Ok(Value::Null)
}

/// Every notification as the person sees them, newest first; for anyone else, only its own.
pub(crate) fn all(core: &Core) -> Vec<Map<String, Value>> {
	let mut out = core.notifications.with(core, |held| Ok(held.history.all())).unwrap_or_default();
	out.sort_by_key(|one| std::cmp::Reverse(one.get("created").and_then(Value::as_u64).unwrap_or(0)));
	out
}

fn list(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let mine = (caller.kind != Who::Person).then(|| sender(&from_of(caller)));
	let since = number(args, "since").unwrap_or(0.0) as u64;
	let out: Vec<Value> = all(core)
		.into_iter()
		.filter(|one| mine.as_ref().is_none_or(|me| one.get("from").map(sender).as_ref() == Some(me)))
		.filter(|one| maybe(args, "state").is_none_or(|state| one.get("state").and_then(Value::as_str) == Some(state)))
		.filter(|one| one.get("updated").and_then(Value::as_u64).unwrap_or(0) > since)
		.take(count(args, "limit").unwrap_or(200))
		.map(Value::Object)
		.collect();
	Ok(Value::Array(out))
}

async fn answer(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let id = text(args, "id");
	let chosen = text(args, "answer");
	let one = core.notifications.with(core, |held| Ok(held.history.get(id)))?.ok_or_else(|| ApiError::not_found(format!("the notification {id}")))?;
	if one.get("state") != Some(&json!("waiting")) {
		return Err(ApiError::new("conflict", "it is not waiting any more: it was answered or settled already"));
	}
	let picked = one
		.get("answers")
		.and_then(Value::as_array)
		.and_then(|answers| answers.iter().find(|a| a["id"] == chosen).cloned())
		.ok_or_else(|| ApiError::bad_args(format!("{chosen} is not one of its answers")))?;
	let label = picked["label"].as_str().unwrap_or(chosen).to_string();
	let given = json!({ "id": chosen, "label": label, "by": caller.to_json(), "at": now(), "on": maybe(args, "on").unwrap_or("center") });
	let mut fields = Map::new();
	fields.insert("state".into(), json!("answered"));
	fields.insert("answer".into(), given.clone());
	fields.insert("seen".into(), json!(true));
	let written = change(core, id, fields, &caller.to_json(), "answered")?.unwrap_or_default();
	core.emit("notify.answered", json!({ "id": id, "key": one.get("key"), "from": one.get("from"), "answer": { "id": chosen, "label": label } }), None);
	back(core, &one, chosen, &label, &picked, caller, true).await?;
	Ok(Value::Object(written))
}

/// True when a notification was sent on this machine: what asked is here to be answered. One
/// that does not say where it was sent is taken for this machine's.
fn sent_here(core: &Core, one: &Map<String, Value>) -> bool {
	match (one.get("machine").and_then(Value::as_str), core.sync.machine_id()) {
		(Some(sent), Some(here)) => sent == here,
		_ => true,
	}
}

/// Takes an answer back to whoever asked. What asked on this machine (an agent's question, an
/// app waiting to be allowed, a reached limit) is answered only here, wherever the person
/// pressed; an answer's control runs where the person pressed (`pressed_here`), in the page
/// they are at.
async fn back(core: &Arc<Core>, one: &Map<String, Value>, chosen: &str, label: &str, picked: &Value, caller: &Caller, pressed_here: bool) -> ApiResult<()> {
	let from = one.get("from").cloned().unwrap_or(Value::Null);
	let ours = sent_here(core, one);
	if let Some(ask) = one.get("ask").filter(|ask| ask.is_object() && ours) {
		let (agent, ask_id) = (ask["agent"].as_str().unwrap_or_default().to_string(), ask["ask"].as_str().unwrap_or_default().to_string());
		if turns::answer(core, &agent, &ask_id, &json!(label), caller).await.is_err() {
			// its turn ended under the question: the answer reaches the agent as a message
			let title = one.get("title").and_then(Value::as_str).unwrap_or_default();
			let message = format!("The person answered your earlier question, \"{title}\": {label}");
			let _ = turns::send(core, &agent, turns::Waiting { message, caller: caller.clone(), ..turns::Waiting::default() });
		}
	} else if let Some(run) = one.get("appRun").filter(|_| chosen == "allow" && ours) {
		// the person allowed an app's commands while agents are sandboxed (3.23): it starts now
		let (app, hash) = (run["app"].as_str().unwrap_or_default().to_string(), run["hash"].as_str().unwrap_or_default().to_string());
		if crate::apps::allow(core, &app, &hash)? {
			let core = core.clone();
			tokio::spawn(async move {
				if let Err(e) = core.apps.port(&core, &app).await {
					eprintln!("zimmod: {app} did not start after it was allowed: {e}");
				}
			});
		}
	} else if let Some(limited) = one.get("limit").and_then(|limit| limit["agent"].as_str()).filter(|_| ours).map(str::to_string) {
		// a reached limit: switching moves the agent to the other account, and it goes on where it stopped
		if let Some(account) = chosen.strip_prefix("account:") {
			let (core, person, account) = (core.clone(), caller.clone(), account.to_string());
			tokio::spawn(async move {
				let set =
					json!({ "agent": limited, "set": { "account": if agents::accounts::is_server(&core, &account) { Value::Null } else { json!(account) } } });
				match core.call("agent.update", set, person.clone()).await {
					Ok(_) => {
						let message = "Your account was switched after a plan limit. Go on where you stopped.".to_string();
						let _ = turns::send(&core, &limited, turns::Waiting { message, caller: person, ..turns::Waiting::default() });
					}
					Err(e) => eprintln!("zimmod: the account was not switched: {e}"),
				}
			});
		}
	} else if let (Some(control), Some(url), true) =
		(picked["control"].as_str(), from["url"].as_str().filter(|_| matches!(from["kind"].as_str(), Some("app" | "card"))), pressed_here)
	{
		let run = json!({ "url": url, "control": control, "args": picked.get("args").cloned().unwrap_or_else(|| json!({})) });
		let (core, person) = (core.clone(), caller.clone());
		tokio::spawn(async move {
			if let Err(e) = core.call("control.run", run, person).await {
				eprintln!("zimmod: an answer's control did not run: {e}");
			}
		});
	}
	Ok(())
}

fn seen(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	for id in args["ids"].as_array().into_iter().flatten().filter_map(Value::as_str) {
		let unseen = core.notifications.with(core, |held| Ok(held.history.get(id).is_some_and(|one| one.get("seen") != Some(&json!(true)))))?;
		if unseen {
			let mut fields = Map::new();
			fields.insert("seen".into(), json!(true));
			change(core, id, fields, &caller.to_json(), "seen")?;
		}
	}
	Ok(Value::Null)
}

fn dismiss(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	for id in args["ids"].as_array().into_iter().flatten().filter_map(Value::as_str) {
		let state = core.notifications.with(core, |held| Ok(held.history.get(id).and_then(|one| one.get("state").cloned())))?;
		let Some(state) = state else { continue };
		let mut fields = Map::new();
		fields.insert("dismissed".into(), json!(true));
		fields.insert("seen".into(), json!(true));
		if state == "waiting" {
			fields.insert("state".into(), json!("withdrawn"));
		}
		change(core, id, fields, &caller.to_json(), "dismissed")?;
	}
	Ok(Value::Null)
}

// ---- what the core sends by itself

fn agent_from(agent: &str) -> Value {
	json!({ "kind": "agent", "id": agent })
}

/// One notification, as it is now.
pub(crate) fn get(core: &Core, id: &str) -> Option<Map<String, Value>> {
	core.notifications.with(core, |held| Ok(held.history.get(id))).ok().flatten()
}

/// An agent's question answered by a personal assistant for the person (3.21): the answer says
/// who gave it and where it came from, and the person may change it.
pub(crate) fn answered_for_person(core: &Core, id: &str, label: &str, by: &Value, source: &str) -> ApiResult<()> {
	let mut fields = Map::new();
	fields.insert("state".into(), json!("answered"));
	fields.insert("answer".into(), json!({ "id": null, "label": label, "by": by, "from": source, "at": now(), "on": "assistant" }));
	change(core, id, fields, by, "answered by the assistant")?.ok_or_else(|| ApiError::not_found(format!("the notification {id}")))?;
	core.emit("notify.answered", json!({ "id": id, "answer": { "id": null, "label": label }, "by": by }), None);
	Ok(())
}

/// The person changed the answer an assistant gave.
pub(crate) fn overruled(core: &Core, id: &str, label: &str, by: &Value) -> ApiResult<()> {
	let before = get(core, id).and_then(|one| one.get("answer").cloned()).unwrap_or(Value::Null);
	let mut fields = Map::new();
	fields.insert("answer".into(), json!({ "id": null, "label": label, "by": by, "at": now(), "on": "center", "overruled": before }));
	fields.insert("seen".into(), json!(true));
	change(core, id, fields, by, "answer changed")?.ok_or_else(|| ApiError::not_found(format!("the notification {id}")))?;
	Ok(())
}

/// An agent's runtime asked a question, or asked to be allowed something. Answers the
/// notification's id when it was put in the center.
pub(crate) fn agent_asked(core: &Core, agent: &str, ask: &str, question: &str, choices: &[String], detail: Option<&Value>) -> Option<String> {
	let approval = detail.is_some_and(|detail| detail.get("tool").is_some());
	let name = agents::name(core, agent).unwrap_or_else(|| "An agent".into());
	// buttons only when they fit: past three choices, Go there opens the conversation to answer
	let answers: Vec<Value> = if choices.len() <= ANSWERS_MOST {
		choices.iter().enumerate().map(|(at, label)| json!({ "id": format!("c{at}"), "label": label, "main": at == 0 })).collect()
	} else {
		vec![]
	};
	let text = if answers.is_empty() && !choices.is_empty() {
		Some(format!("{name} offers {} choices", choices.len()))
	} else {
		Some(format!("{name} is waiting on this"))
	};
	let mut extra = Map::new();
	extra.insert("ask".into(), json!({ "agent": agent, "ask": ask }));
	// the question's own choices, so an answer given for the person can be changed to another
	extra.insert("choices".into(), json!(choices));
	match post(
		core,
		Post {
			kind: if approval { "approval" } else { "ask" }.into(),
			from: agent_from(agent),
			key: Some(format!("ask/{ask}")),
			task: crate::agents::progress::current_task(core, agent),
			title: question.to_string(),
			text,
			place: format!("#agent/{agent}"),
			answers,
			extra,
			..Post::default()
		},
	) {
		Ok(written) => written.get("id").and_then(Value::as_str).map(str::to_string),
		Err(e) => {
			eprintln!("zimmod: an agent's question was not put in the notification center: {e}");
			None
		}
	}
}

/// An agent's question was answered elsewhere (in its conversation), or the runtime took it back.
pub(crate) fn ask_closed(core: &Core, agent: &str, ask: &str, answered: Option<&Value>) {
	let key = format!("ask/{ask}");
	match answered {
		Some(value) => {
			let label = value.as_str().map(str::to_string).unwrap_or_else(|| value.to_string());
			settle(core, &agent_from(agent), &key, "answered", Some(json!({ "id": null, "label": label, "at": now(), "on": "elsewhere" })));
		}
		None => settle(core, &agent_from(agent), &key, "withdrawn", None),
	}
}

/// An agent's turn ended: the questions it still had are not needed any more.
pub(crate) fn asks_ended(core: &Core, agent: &str) {
	let from = sender(&agent_from(agent));
	let open: Vec<String> = all(core)
		.into_iter()
		.filter(|one| {
			one.get("from").map(sender).as_deref() == Some(from.as_str())
				&& one.get("state") == Some(&json!("waiting"))
				&& one.get("ask").is_some_and(Value::is_object)
		})
		.filter_map(|one| one.get("key").and_then(Value::as_str).map(str::to_string))
		.collect();
	for key in open {
		settle(core, &agent_from(agent), &key, "withdrawn", None);
	}
}

/// An agent's turn failed, or its runtime went away under it.
pub(crate) fn agent_stopped(core: &Core, agent: &str, turn: &str, why: &str) {
	let name = agents::name(core, agent).unwrap_or_else(|| "An agent".into());
	if let Err(e) = post(
		core,
		Post {
			kind: "stopped".into(),
			from: agent_from(agent),
			key: Some(format!("stopped/{turn}")),
			task: crate::agents::progress::current_task(core, agent),
			title: format!("{name} stopped"),
			text: Some(why.to_string()),
			place: format!("#agent/{agent}"),
			..Post::default()
		},
	) {
		eprintln!("zimmod: a stopped agent was not put in the notification center: {e}");
	}
}

/// How long until a time, in plain words: "in 2 h 10 min", "in 40 min".
fn until(time: Option<u64>) -> Option<String> {
	let left = time?.saturating_sub(now()) / 60_000;
	Some(match left {
		0 => "now".into(),
		1..=59 => format!("in {left} min"),
		_ if left % 60 == 0 => format!("in {} h", left / 60),
		_ => format!("in {} h {} min", left / 60, left % 60),
	})
}

/// An agent's account ran out of a plan limit (3.22): the person may switch it to another account
/// of its runtime, the conversation kept, or wait for the reset.
pub(crate) fn limit_reached(core: &Core, agent: &str, window: &str, resets: Option<u64>) {
	let Some(record) = agents::record(core, agent) else { return };
	let name = record["name"].as_str().unwrap_or("An agent").to_string();
	let current = record["account"].as_str().unwrap_or(agents::accounts::MACHINE).to_string();
	let mut answers: Vec<Value> = agents::accounts::all(core)
		.into_iter()
		.filter(|account| account["runtime"] == record["runtime"] && account["id"] != current.as_str())
		// the server's own login is the one an agent with no account already uses
		.filter(|account| !(account["kind"] == "machine" && agents::accounts::is_server(core, &current)))
		.map(|account| json!({ "id": format!("account:{}", account["id"].as_str().unwrap_or_default()), "label": format!("Switch to {}", account["title"].as_str().unwrap_or("another account")) }))
		.take(2)
		.collect();
	answers.push(json!({ "id": "wait", "label": "Wait for the reset" }));
	let mut extra = Map::new();
	extra.insert("limit".into(), json!({ "agent": agent }));
	let resets_words = until(resets).map(|when| format!("It resets {when}.")).unwrap_or_default();
	if let Err(e) = post(
		core,
		Post {
			kind: "stopped".into(),
			from: agent_from(agent),
			key: Some(format!("limit/{agent}")),
			task: crate::agents::progress::current_task(core, agent),
			title: format!(
				"{name}'s account reached its {}",
				agents::abilities::window_words(window).to_lowercase().trim_start_matches("the ").trim_start_matches("a ")
			),
			text: Some(format!("{resets_words} Switching keeps the conversation.").trim().to_string()),
			place: format!("#agent/{agent}"),
			answers,
			extra,
			..Post::default()
		},
	) {
		eprintln!("zimmod: a reached limit was not put in the notification center: {e}");
	}
}

/// An agent's account nears a plan limit: one warning a window, settled by itself.
pub(crate) fn limit_near(core: &Core, agent: &str, window: &str, used: f64, resets: Option<u64>) {
	let Some(record) = agents::record(core, agent) else { return };
	let account = record["account"].as_str().unwrap_or(agents::accounts::MACHINE).to_string();
	let resets_words = until(resets).map(|when| format!(" It resets {when}.")).unwrap_or_default();
	if let Err(e) = post(
		core,
		Post {
			kind: "info".into(),
			from: json!({ "kind": "core" }),
			key: Some(format!("near/{account}/{window}")),
			title: format!("{} is {:.0}% used", agents::abilities::window_words(window), used * 100.0),
			text: Some(format!(
				"The account {} pays for {}.{resets_words}",
				agents::accounts::find(core, &account).and_then(|a| a["title"].as_str().map(str::to_string)).unwrap_or(account.clone()),
				record["name"].as_str().unwrap_or("an agent")
			)),
			place: format!("#agent/{agent}"),
			..Post::default()
		},
	) {
		eprintln!("zimmod: a near limit was not put in the notification center: {e}");
	}
}

/// An agent started a new turn: that it stopped before is behind it.
pub(crate) fn agent_resumed(core: &Core, agent: &str) {
	let from = sender(&agent_from(agent));
	let stale: Vec<String> = all(core)
		.into_iter()
		.filter(|one| {
			one.get("from").map(sender).as_deref() == Some(from.as_str())
				&& one.get("kind") == Some(&json!("stopped"))
				&& one.get("state") == Some(&json!("waiting"))
		})
		.filter_map(|one| one.get("key").and_then(Value::as_str).map(str::to_string))
		.collect();
	for key in stale {
		settle(core, &agent_from(agent), &key, "done", None);
	}
}

/// A task ended: its title and finding, and its picture when that is a deck picture, with a way to its report.
pub(crate) fn task_done(core: &Core, task: &Value) {
	let id = task["id"].as_str().unwrap_or_default();
	let lead = task["agent"].as_str().map(agents::id_of).unwrap_or_default();
	let finding = task["finding"].as_str().filter(|f| !f.trim().is_empty());
	let named = task["title"].as_str().filter(|t| !t.trim().is_empty());
	let asked = task["task"].as_str().unwrap_or_default();
	// titled by what the task was for, with what it found under it; else by the finding, with what was asked
	let (title, text) = match (named, finding) {
		(Some(named), finding) => (named, finding.or(Some(asked).filter(|a| !a.is_empty() && *a != named))),
		(None, Some(finding)) => (finding, Some(asked).filter(|a| !a.is_empty())),
		(None, None) => (asked, None),
	};
	let picture = task["hero"]["url"].as_str().filter(|_| matches!(task["hero"]["kind"].as_str(), Some("image" | "item"))).map(str::to_string);
	// what was done needs nothing more of the person: it goes straight to Done
	let mut extra = Map::new();
	extra.insert("state".into(), json!("done"));
	if let Err(e) = post(
		core,
		Post {
			kind: "done".into(),
			from: if lead.is_empty() { json!({ "kind": "core" }) } else { agent_from(&lead) },
			key: Some(format!("done/{id}")),
			task: Some(id.to_string()),
			title: title.to_string(),
			text: text.map(str::to_string),
			picture,
			place: format!("#task/{id}"),
			extra,
			..Post::default()
		},
	) {
		eprintln!("zimmod: a finished task was not put in the notification center: {e}");
	}
}

/// A task that is no task any more: what it was told with leads to its agent's conversation instead,
/// and keeps its time, since nothing in it is news.
pub(crate) fn task_gone(core: &Core, task: &Value) {
	let (Some(id), Some(lead)) = (task["id"].as_str(), task["agent"].as_str()) else { return };
	let told: Vec<Map<String, Value>> = all(core).into_iter().filter(|one| one.get("task").and_then(Value::as_str) == Some(id)).collect();
	for one in told {
		let mut fields = Map::new();
		fields.insert("task".into(), Value::Null);
		if one.get("where").and_then(Value::as_str) == Some(format!("#task/{id}").as_str()) {
			fields.insert("where".into(), json!(lead));
		}
		let key = one.get("id").and_then(Value::as_str).unwrap_or_default();
		let _ =
			core.notifications.with(core, |held| held.history.put(key, &fields, &meta(&json!({ "kind": "core" }), "its task is gone")).map_err(history_error));
	}
}

// ---- the regular work: what expired, what is past keeping, a file grown long

/// Called about once a minute.
pub fn sweep(core: &Core) {
	let time = now();
	let expired: Vec<String> = all(core)
		.into_iter()
		.filter(|one| one.get("state") == Some(&json!("waiting")) && one.get("expires").and_then(Value::as_u64).is_some_and(|at| at <= time))
		.filter_map(|one| one.get("id").and_then(Value::as_str).map(str::to_string))
		.collect();
	for id in expired {
		let mut fields = Map::new();
		fields.insert("state".into(), json!("expired"));
		let _ = change(core, &id, fields, &json!({ "kind": "core" }), "expired");
	}
	let old: Vec<String> = all(core)
		.into_iter()
		.filter(|one| one.get("state") != Some(&json!("waiting")) && time.saturating_sub(one.get("updated").and_then(Value::as_u64).unwrap_or(time)) > KEPT)
		.filter_map(|one| one.get("id").and_then(Value::as_str).map(str::to_string))
		.collect();
	let core_meta = meta(&json!({ "kind": "core" }), "kept 30 days");
	let _ = core.notifications.with(core, |held| {
		if !old.is_empty() {
			held.history.remove(&old, &core_meta).map_err(history_error)?;
		}
		Ok(())
	});
	if fs::metadata(file(core)).is_ok_and(|m| m.len() > COMPACT_OVER) {
		// a history the cloud holds too must stay the one it is, so its file is only written
		// afresh; one that is this machine's alone starts again from what it still holds
		let synced = core.sync.ledger.lock().knows(crate::sync::own::NOTIFICATIONS);
		let _ = core.notifications.with(core, |held| {
			let path = file(core);
			if synced {
				let next = path.with_extension("loro.next");
				fs::write(&next, held.history.snapshot())?;
				fs::rename(&next, &path)?;
				return Ok(());
			}
			let mut fresh = held.history.compacted(&core_meta).map_err(history_error)?;
			let next = path.with_extension("loro.next");
			fs::write(&next, fresh.snapshot())?;
			fs::rename(&next, &path)?;
			held.history = fresh;
			Ok(())
		});
	}
}

/// How many wait on the person: what the bell counts.
#[cfg(test)]
pub fn waiting_count(core: &Core) -> usize {
	all(core)
		.iter()
		.filter(|one| one.get("state") == Some(&json!("waiting")) && one.get("kind").and_then(Value::as_str).is_some_and(|kind| NEEDS_YOU.contains(&kind)))
		.count()
}

#[cfg(test)]
impl Core {
	/// Writes fields as they are, `updated` included, for tests that need a notification from long ago.
	pub(crate) fn notifications_put_for_test(&self, id: &str, fields: Value) {
		let fields = fields.as_object().cloned().unwrap_or_default();
		self.notifications.with(self, |held| held.history.put(id, &fields, &meta(&json!({ "kind": "core" }), "test")).map_err(history_error)).expect("written");
	}
}

#[path = "notifications_sync.rs"]
mod on_line;

#[cfg(test)]
#[path = "notifications_tests.rs"]
mod tests;
