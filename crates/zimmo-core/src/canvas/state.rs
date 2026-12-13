//! The state of cards and apps (spec D.4): what the person changes that matters, saved in the
//! card's history, shared by every placement and device, and told to the card's last editor.
//!
//! `state.set` is an ordinary call whose id makes a retry safe, so a page that was offline sends
//! what it kept and nothing is set twice. A change by the person is told to the agent that last
//! wrote the card's code, as one message per card for everything changed within three seconds.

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

/// How long changes are gathered before the last editor is told.
const GATHERED_FOR: u64 = 3000;

/// What the person changed on one card and its last editor has not been told yet.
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
	let (_, version) = core.cards.change(core, &instance.holder, caller, |history| {
		let state = history.instance_state(&open);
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

fn read(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let url = Url::parse(text(args, "url"));
	let instance = Instance::of(text(args, "url"))?;
	let state = match &instance.open {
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
	// the person's change is told to the card's last editor; an agent's own never is
	if !changed.keys.is_empty() && caller.kind != Who::Agent && caller.kind != Who::Core {
		let mut untold = core.states.untold.lock();
		let batch = untold.entry(holder.to_string()).or_insert_with(|| Untold { since: now(), keys: vec![] });
		match batch.keys.iter_mut().find(|(known, _, _)| known == key) {
			Some(known) => known.2 = value,
			None => batch.keys.push((key.to_string(), before, value)),
		}
	}
	Ok(json!({ "version": version }))
}

impl States {
	/// Tells last editors what the person changed, for every card whose changes have been gathered
	/// long enough. Called a few times a second.
	pub fn tell_editors(&self, core: &Arc<Core>) {
		let ready: Vec<(String, Untold)> = {
			let mut untold = self.untold.lock();
			let due: Vec<String> = untold.iter().filter(|(_, batch)| now().saturating_sub(batch.since) >= GATHERED_FOR).map(|(url, _)| url.clone()).collect();
			due.into_iter().filter_map(|url| untold.remove(&url).map(|batch| (url, batch))).collect()
		};
		for (url, batch) in ready {
			let Url::Card { name, .. } = Url::parse(&url) else { continue };
			let manifest = cards::manifest(core, &name);
			let agent = match manifest.get("notify").and_then(Value::as_str).unwrap_or("last-editor") {
				"none" => None,
				"last-editor" => cards::last_editor(core, &url),
				named => match Url::parse(named) {
					Url::Agent(id) => Some(id),
					_ => None,
				},
			};
			let Some(agent) = agent else { continue };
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
			let title = manifest.get("title").and_then(Value::as_str).unwrap_or(&name);
			let message = format!("You made {title}. The person changed its state: {}.", changes.join(", "));
			crate::agents::send(core, &agent, &message, Some(&url), &Caller::core());
		}
	}
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
