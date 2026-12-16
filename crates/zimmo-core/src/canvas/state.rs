//! The state of cards and apps (spec D.4): what the person changes that matters, saved in the
//! card's history and shared by every placement and device.
//!
//! `state.set` is an ordinary call whose id makes a retry safe, so a page that was offline sends
//! what it kept and nothing is set twice. A change is told to no agent by default: an agent chooses
//! to follow a card's or app's state (`state.subscribe`), and hears the person's changes as one
//! message per card for everything changed within three seconds, until it lets go
//! (`state.unsubscribe`). What it hears are deltas, each changed key with before and after, never
//! the whole state. Reading chooses either: the whole state now or as it stood at a version or time
//! (`state.read` with `at`), or the deltas made since a point and up to another (`since`, `until`).

use crate::api::{ApiError, ApiResult, Caller, Who};
use crate::calls::{Answer, Table, maybe, text};
use crate::canvas::cards::{self, Changed};
use crate::instances::{Instance, rule};
use crate::urls::{Part, Url, split_open, with_open};
use crate::{Core, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use zimmo_history::Meta;

/// The most a card's or an app's state may hold, as JSON text (rules/instances.json).
static LARGEST: std::sync::LazyLock<usize> = std::sync::LazyLock::new(|| rule("/limits/appStateBytes") as usize);

/// How long changes are gathered before the agents following them are told.
const GATHERED_FOR: u64 = crate::pause(3000).as_millis() as u64;

/// What the person changed in one state and the agents following it have not been told yet.
struct Untold {
	since: u64,
	/// Each key with what it was before the first change and what it is now.
	keys: Vec<(String, Option<Value>, Option<Value>)>,
}

#[derive(Default)]
pub struct States {
	untold: Mutex<HashMap<String, Untold>>,
}

pub fn bind(table: &mut Table) {
	table.now("state.read", read);
	table.now("state.set", |core, args, caller| {
		let url = text(args, "url");
		match split_open(url).1 {
			Some(_) => set_instance(core, url, text(args, "key"), Some(args["value"].clone()), args["quiet"] == true, caller),
			None => set(core, url, text(args, "key"), Some(args["value"].clone()), caller),
		}
	});
	table.now("state.delete", |core, args, caller| {
		let url = text(args, "url");
		match split_open(url).1 {
			Some(_) => set_instance(core, url, text(args, "key"), None, false, caller),
			None => set(core, url, text(args, "key"), None, caller),
		}
	});
	table.now("state.instances", instances);
	table.now("state.forget", forget);
	table.now("state.subscribe", |core, args, caller| subscribe(core, text(args, "url"), caller, true, args["full"] == true));
	table.now("state.unsubscribe", |core, args, caller| subscribe(core, text(args, "url"), caller, false, false));
}

// ---- who follows a state (D.4)

/// Where the agents following one card's, app's or instance's state are kept.
fn followers_key(url: &str) -> String {
	format!("subscribed|{url}")
}

/// The agents following a state, by its URL (a card, an app, or an instance of one).
pub fn followers(core: &Core, url: &str) -> Vec<String> {
	core.db.kept(&followers_key(url)).and_then(|kept| serde_json::from_str::<Vec<String>>(&kept).ok()).unwrap_or_default()
}

/// The calling agent starts or stops following a state: it hears the person's changes as they come.
/// What it hears are deltas; it is answered the version they follow from, and the whole state too
/// when it asks (`full`).
fn subscribe(core: &Arc<Core>, url: &str, caller: &Caller, on: bool, full: bool) -> Answer {
	let Some(agent) = caller.id.clone().filter(|_| caller.kind == Who::Agent) else {
		return Err(ApiError::refused("an agent follows a state for itself: state.subscribe is an agent's call"));
	};
	let instance = Instance::of(url)?;
	let whole_url = instance.url();
	let mut list = followers(core, &whole_url);
	list.retain(|one| *one != agent);
	if on {
		list.push(agent.clone());
	}
	core.db.keep(&followers_key(&whole_url), &serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()));
	let version = core.cards.with(core, &instance.holder, |o| Ok(o.history.version()))?;
	// deltas follow from this version; the whole state only when asked for
	let mut answer = json!({ "url": whole_url, "subscribed": on, "version": version });
	if full {
		answer["state"] = match &instance.open {
			Some(_) => Value::Object(instance_whole(core, &instance)?),
			None => Value::Object(whole(core, &instance.holder)?),
		};
	}
	Ok(answer)
}

/// Keeps a change by the person for the agents to be told of it, gathered with others to the same state.
fn gather(core: &Core, url: &str, key: &str, before: Option<Value>, after: Option<Value>) {
	let mut untold = core.states.untold.lock();
	let batch = untold.entry(url.to_string()).or_insert_with(|| Untold { since: now(), keys: vec![] });
	match batch.keys.iter_mut().find(|(known, _, _)| known == key) {
		Some(known) => known.2 = after,
		None => batch.keys.push((key.to_string(), before, after)),
	}
}

// ---- an instance's own state (D.12)

/// One instance's own state with the values its page computes laid over it.
pub fn instance_whole(core: &Core, instance: &Instance) -> ApiResult<Map<String, Value>> {
	let open = instance.open.as_deref().unwrap_or_default();
	let mut state = core.cards.with(core, &instance.holder, |o| Ok(o.history.instance_state(open)))?;
	if let Some(computed) = core.exposures.reported(&instance.url()).and_then(|e| e.get("computed").and_then(Value::as_object).cloned()) {
		state.extend(computed);
	}
	Ok(state)
}

fn set_instance(core: &Arc<Core>, url: &str, key: &str, value: Option<Value>, quiet: bool, caller: &Caller) -> Answer {
	let instance = Instance::of(url)?;
	let open = instance.open.clone().unwrap_or_default();
	if key.is_empty() {
		return Err(ApiError::bad_args("a key is a word naming the value"));
	}
	let limit = rule("/limits/instanceStateBytes") as usize;
	let mut keys = vec![];
	let mut before = None;
	let (_, version) = core.cards.change(core, &instance.holder, caller, |history| {
		let state = history.instance_state(&open);
		before = state.get(key).cloned();
		if let Some(value) = &value {
			let size = state.iter().filter(|(k, _)| k.as_str() != key).map(|(k, v)| k.len() + v.to_string().len()).sum::<usize>()
				+ key.len() + value.to_string().len();
			if size > limit {
				return Err(ApiError::refused(format!("an instance's state holds up to {} KB: keep anything larger in a file", limit / 1024)));
			}
		}
		let meta = Meta { caller: caller.to_json(), turn: caller.turn.clone(), time: now(), ..Meta::default() };
		keys = match &value {
			Some(value) => history.set_instance_state(&open, &Map::from_iter([(key.to_string(), value.clone())]), &[], &meta),
			None => history.set_instance_state(&open, &Map::new(), &[key.to_string()], &meta),
		}
		.map_err(|e| ApiError::failed(e.to_string()))?;
		// the app's own state did not change: the event below is this instance's
		Ok(Changed { files: vec![], keys: vec![] })
	})?;
	if !keys.is_empty() && !quiet && caller.kind != Who::Agent && caller.kind != Who::Core {
		gather(core, &instance.url(), key, before.clone(), value.clone());
	}
	if !keys.is_empty() {
		let state = core.cards.with(core, &instance.holder, |o| Ok(o.history.instance_state(&open)))?;
		core.emit(
			"state.changed",
			json!({ "url": instance.url(), "keys": keys, "version": version, "caller": caller.to_json(), "state": state, "quiet": quiet }),
			Some(&instance.url()),
		);
	}
	Ok(json!({ "version": version }))
}

/// Notes that an instance is shown now, so its state is kept from here (D.12).
pub fn shown(core: &Core, instance: &Instance) {
	let Some(open) = &instance.open else { return };
	let _ = core.cards.change(core, &instance.holder, &Caller::core(), |history| {
		history.instance_shown(open, now()).map_err(|e| ApiError::failed(e.to_string()))?;
		Ok(Changed::default())
	});
}

fn instances(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let holder = cards::holder(text(args, "url"))?;
	// dropped 90 days after last shown
	let before = now().saturating_sub(rule("/keep/daysAfterShown") * 24 * 3600 * 1000);
	let _ = core.cards.change(core, &holder, &Caller::core(), |history| {
		history
			.forget_unused(before, &Meta { caller: Caller::core().to_json(), time: now(), ..Meta::default() })
			.map_err(|e| ApiError::failed(e.to_string()))?;
		Ok(Changed::default())
	});
	let listed = core.cards.with(core, &holder, |o| Ok(o.history.instances()))?;
	let workspace = core.workspace.read(core);
	let shown_now = |url: &str| {
		let has = |list: &Value| list.as_array().is_some_and(|ws| ws.iter().any(|w| w["url"] == url));
		has(&workspace["everywhere"]) || workspace["desktops"].as_object().is_some_and(|d| d.values().any(|desk| has(&desk["windows"])))
	};
	let base = holder.to_string();
	Ok(Value::Array(
		listed
			.into_iter()
			.map(|i| {
				let url = with_open(&base, Some(&i.open));
				json!({ "open": i.open, "url": url, "used": i.used, "shown": shown_now(&url) || core.exposures.page_of(&url).is_some() })
			})
			.collect(),
	))
}

fn forget(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let instance = Instance::of(text(args, "url"))?;
	let Some(open) = instance.open.clone() else {
		return Err(ApiError::bad_args("state.forget takes an instance's URL: an app or card opened on something (#app/<name>?open=<URL>)"));
	};
	let mut had = false;
	core.cards.change(core, &instance.holder, caller, |history| {
		had =
			history.forget_instance(&open, &Meta { caller: caller.to_json(), time: now(), ..Meta::default() }).map_err(|e| ApiError::failed(e.to_string()))?;
		Ok(Changed::default())
	})?;
	Ok(json!({ "forgotten": had }))
}

/// A card's or an app's state with its computed values laid over it.
pub fn whole(core: &Core, holder: &Url) -> ApiResult<Map<String, Value>> {
	let mut state = core.cards.with(core, holder, |open| Ok(open.history.state()))?;
	if let Some(computed) = core.exposures.reported(&holder.to_string()).and_then(|e| e.get("computed").and_then(Value::as_object).cloned()) {
		state.extend(computed);
	}
	Ok(state)
}

/// A card's or an app's own state as it stood at a version, or at a time (milliseconds since 1970).
fn state_then(core: &Core, instance: &Instance, at: &Value) -> ApiResult<Value> {
	if instance.open.is_some() {
		return Err(ApiError::bad_args("state.read with at reads a card's or an app's own state; an instance's is read as it is now"));
	}
	core.cards.with(core, &instance.holder, |o| {
		let version = match at {
			Value::Number(time) => match o.history.version_at(time.as_u64().unwrap_or(0)) {
				Some(version) => version,
				None => return Ok(json!({})),
			},
			Value::String(version) => version.clone(),
			_ => return Err(ApiError::bad_args("at is a version (from card.history) or a time in milliseconds")),
		};
		let (_, state) = o.history.state_at(&version).map_err(|e| ApiError::not_found(format!("the version {version} ({e})")))?;
		Ok(Value::Object(state))
	})
}

/// A point in a card's history as a time: a time already, or the time a version was made.
fn time_of(core: &Core, instance: &Instance, point: &Value) -> ApiResult<u64> {
	match point {
		Value::Number(time) => Ok(time.as_u64().unwrap_or(0)),
		Value::String(version) => core
			.cards
			.with(core, &instance.holder, |o| Ok(o.history.time_of(version)))?
			.ok_or_else(|| ApiError::not_found(format!("the version {version}"))),
		_ => Err(ApiError::bad_args("a point is a version (from card.history) or a time in milliseconds")),
	}
}

/// The deltas to a card's or an app's own state after `since` and up to `until`, oldest first.
fn deltas(core: &Core, instance: &Instance, since: Option<&Value>, until: Option<&Value>) -> Answer {
	if instance.open.is_some() {
		return Err(ApiError::bad_args("state.read with since reads a card's or an app's own state; an instance's is read as it is now"));
	}
	let after = since.map(|point| time_of(core, instance, point)).transpose()?;
	let until = until.map(|point| time_of(core, instance, point)).transpose()?;
	let listed = core.cards.with(core, &instance.holder, |o| o.history.state_deltas(after, until).map_err(|e| ApiError::failed(e.to_string())))?;
	Ok(json!({ "deltas": listed }))
}

fn read(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let url = Url::parse(text(args, "url"));
	let instance = Instance::of(text(args, "url"))?;
	let point = |name: &str| args.get(name).filter(|value| !value.is_null());
	if point("since").is_some() || point("until").is_some() && point("at").is_none() {
		return deltas(core, &instance, point("since"), point("until"));
	}
	let at = args.get("at").filter(|at| !at.is_null());
	let state = match &instance.open {
		_ if at.is_some() => state_then(core, &instance, at.expect("given"))?,
		Some(_) => {
			let mut own = instance_whole(core, &instance)?;
			// an agent asked about a window is given the app's own state too (D.12)
			if caller.kind == Who::Agent
				&& maybe(args, "pointer").is_none()
				&& !matches!(&url, Url::App { part: Some(_), .. } | Url::Card { part: Some(_), .. })
			{
				own.insert("app".into(), Value::Object(whole(core, &instance.holder)?));
			}
			Value::Object(own)
		}
		None => Value::Object(whole(core, &instance.holder)?),
	};
	// the pointer is an argument, or the URL's own end: "#card/pricing/state/seats"
	let pointer = match (maybe(args, "pointer"), &url) {
		(Some(pointer), _) => pointer.trim_start_matches('/').to_string(),
		(None, Url::Card { part: Some(Part::State(pointer)), .. } | Url::App { part: Some(Part::State(pointer)), .. }) => pointer.clone(),
		_ => String::new(),
	};
	if pointer.is_empty() {
		return Ok(state);
	}
	state.pointer(&format!("/{pointer}")).cloned().ok_or_else(|| ApiError::new("missing-key", format!("{} has no value at {pointer}", url.whole())))
}

fn set(core: &Arc<Core>, url: &str, key: &str, value: Option<Value>, caller: &Caller) -> Answer {
	let holder = cards::holder(url)?;
	if key.is_empty() {
		return Err(ApiError::bad_args("a key is a word naming the value"));
	}
	let mut before = None;
	let (changed, version) = core.cards.change(core, &holder, caller, |history| {
		let state = history.state();
		before = state.get(key).cloned();
		if let Some(value) = &value {
			let size = state.iter().filter(|(k, _)| k.as_str() != key).map(|(k, v)| k.len() + v.to_string().len()).sum::<usize>()
				+ key.len() + value.to_string().len();
			if size > *LARGEST {
				return Err(ApiError::refused("a card's state holds up to 1 MB: keep anything larger in a file with file.write"));
			}
		}
		let meta = Meta { caller: caller.to_json(), turn: caller.turn.clone(), time: now(), ..Meta::default() };
		let keys = match &value {
			Some(value) => history.set_state(&Map::from_iter([(key.to_string(), value.clone())]), &[], &meta),
			None => history.set_state(&Map::new(), &[key.to_string()], &meta),
		}
		.map_err(|e| ApiError::failed(e.to_string()))?;
		Ok(Changed { files: vec![], keys })
	})?;
	// the person's change is told to the agents following it; an agent's own never is
	if !changed.keys.is_empty() && caller.kind != Who::Agent && caller.kind != Who::Core {
		gather(core, &holder.to_string(), key, before, value);
	}
	Ok(json!({ "version": version }))
}

impl States {
	/// Tells the agents following a state what the person changed, for every state whose changes
	/// have been gathered long enough. Called a few times a second.
	pub fn tell_editors(&self, core: &Arc<Core>) {
		let ready: Vec<(String, Untold)> = {
			let mut untold = self.untold.lock();
			let due: Vec<String> = untold.iter().filter(|(_, batch)| now().saturating_sub(batch.since) >= GATHERED_FOR).map(|(url, _)| url.clone()).collect();
			due.into_iter().filter_map(|url| untold.remove(&url).map(|batch| (url, batch))).collect()
		};
		for (url, batch) in ready {
			let agents = followers(core, &url);
			if agents.is_empty() {
				continue;
			}
			let title = match Url::parse(&url) {
				Url::Card { name, .. } => cards::manifest(core, &name).get("title").and_then(Value::as_str).unwrap_or(&name).to_string(),
				_ => url.clone(),
			};
			let said = |value: &Option<Value>| match value {
				None => "nothing".to_string(),
				Some(Value::String(text)) => text.clone(),
				Some(other) => other.to_string(),
			};
			let changes: Vec<String> = batch
				.keys
				.iter()
				.filter(|(_, before, after)| before != after)
				.map(|(key, before, after)| format!("{key} {} → {}", said(before), said(after)))
				.collect();
			if changes.is_empty() {
				continue;
			}
			let version = Instance::of(&url).ok().and_then(|instance| core.cards.with(core, &instance.holder, |o| Ok(o.history.version())).ok()).unwrap_or_default();
			let message = format!(
				"The person changed the state of {title} ({url}), which you follow: {}. Now at version {version}; state.read with since gives the deltas from a point, with at the whole state.",
				changes.join(", ")
			);
			for agent in &agents {
				crate::agents::send(core, agent, &message, Some(&url), &Caller::core());
			}
		}
	}
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
