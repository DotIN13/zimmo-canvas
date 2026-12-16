//! Plan limits (spec 3.22): how far each account's plan is used, for the Usage page of Settings,
//! `/usage` and the warnings.
//!
//! What is known of an account is its runtime's last word, kept in the deck's index so a start of
//! the core does not forget it. It comes two ways. An agent's runtime tells it as it works, whole
//! (`limits`) or one window at a time beside its usage (`usage`). And a runtime whose Descriptor
//! says `limits: "asked"` can be asked at any time, with no turn and no cost: `usage.limits` runs
//! the sidecar's `limits <runtime>` as each of its accounts.

use crate::agents::{abilities, accounts, record, runtimes};
use crate::api::Caller;
use crate::calls::{Answer, Table};
use crate::{Core, now};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Default)]
pub struct Limits {
	/// By account id: `{ "account", "plan", "limits", "at" }`, as `usage.read` answers it.
	known: Mutex<HashMap<String, Value>>,
	/// Held while the runtimes are asked, so two pages that open together ask once.
	asking: tokio::sync::Mutex<()>,
}

/// Two times a runtime gives for one reset differ by less than this.
const SAME_RESET: u64 = 5 * 60_000;

pub fn bind(table: &mut Table) {
	table.waits("usage.limits", |core, _, _: Caller| async move { ask_all(&core).await });
}

fn kept_key(account: &str) -> String {
	format!("limits|{account}")
}

/// What is known of one account, from this run or an earlier one.
pub fn of(core: &Core, account: &str) -> Option<Value> {
	if let Some(known) = core.agents.limits.known.lock().get(account) {
		return Some(known.clone());
	}
	let kept = core.db.kept(&kept_key(account)).and_then(|text| serde_json::from_str::<Value>(&text).ok()).filter(Value::is_object)?;
	core.agents.limits.known.lock().insert(account.to_string(), kept.clone());
	Some(kept)
}

/// Every account that can have limits: the listed ones, and a runtime's login on the server that its
/// agents use though it was signed in elsewhere (Codex's, by its own command).
fn accounts_paying(core: &Core) -> Vec<Value> {
	let mut accounts = accounts::all(core);
	for agent in crate::agents::all(core) {
		let id = accounts::payer(core, agent["id"].as_str().unwrap_or_default());
		if !accounts.iter().any(|account| account["id"] == id.as_str()) {
			accounts.push(json!({ "id": id, "runtime": agent["runtime"], "kind": "machine" }));
		}
	}
	accounts
}

/// What is known of every account.
pub fn all(core: &Core) -> Vec<Value> {
	accounts_paying(core).iter().filter_map(|account| of(core, account["id"].as_str()?)).collect()
}

fn keep(core: &Core, account: &str, plan: Value, limits: Vec<Value>) {
	let known = json!({ "account": account, "plan": plan, "limits": limits, "at": now() });
	core.db.keep(&kept_key(account), &known.to_string());
	core.agents.limits.known.lock().insert(account.to_string(), known);
}

/// An account was removed: what was known of it goes too.
pub fn forget(core: &Core, account: &str) {
	core.db.keep(&kept_key(account), "");
	core.agents.limits.known.lock().remove(account);
}

/// Some of an account's windows, told beside an agent's usage: each takes the place of what was
/// known of that window. A runtime may name a window without saying how much of it is used (Claude,
/// until it is nearly spent): what was known stands until that window resets.
pub fn told(core: &Core, agent: &str, limits: &[Value]) {
	// an agent removed as its runtime spoke no longer says whose limits these are
	if record(core, agent).is_none() {
		return;
	}
	let account = accounts::payer(core, agent);
	let had = of(core, &account).unwrap_or_default();
	let mut known: Vec<Value> = had["limits"].as_array().cloned().unwrap_or_default();
	for limit in limits {
		let mut limit = limit.clone();
		if let Some(at) = known.iter().position(|one| one["window"] == limit["window"]) {
			let before = known.remove(at);
			if limit["used"].is_null() && same_reset(&before["resets"], &limit["resets"]) {
				limit["used"] = before["used"].clone();
			}
			if limit["title"].is_null() && before["title"].is_string() {
				limit["title"] = before["title"].clone();
			}
		}
		known.push(limit);
	}
	keep(core, &account, had["plan"].clone(), known);
}

fn same_reset(before: &Value, after: &Value) -> bool {
	match (before.as_u64(), after.as_u64()) {
		(Some(before), Some(after)) => before.abs_diff(after) < SAME_RESET,
		_ => true,
	}
}

/// A whole answer, told by an agent's runtime: it takes the place of everything known of the account.
pub fn told_whole(core: &Core, agent: &str, said: &Value) {
	if record(core, agent).is_some() {
		keep(core, &accounts::payer(core, agent), said["plan"].clone(), windows(said));
	}
}

fn windows(said: &Value) -> Vec<Value> {
	said["limits"].as_array().into_iter().flatten().filter(|limit| limit["window"].is_string()).cloned().collect()
}

/// Asks every runtime that can be asked how far the plan of each of its accounts is used, all at
/// once. An account whose runtime gave no answer keeps what was known, and says so with `failed`.
async fn ask_all(core: &Arc<Core>) -> Answer {
	let came = now();
	let _one = core.agents.limits.asking.lock().await;
	let listed = runtimes::list(core).await;
	let can_ask = |runtime: &Value| listed.as_array().into_iter().flatten().any(|one| one["runtime"] == *runtime && one["limits"] == "asked");
	let mut asked = vec![];
	for account in accounts_paying(core) {
		let Some(id) = account["id"].as_str().map(str::to_string) else { continue };
		// an answer that came while this call waited its turn is new enough
		let fresh = of(core, &id).is_some_and(|known| known["at"].as_u64().unwrap_or(0) >= came);
		if fresh || accounts::by_use(&account) || !can_ask(&account["runtime"]) {
			continue;
		}
		let runtime = account["runtime"].as_str().unwrap_or("claude").to_string();
		let core = core.clone();
		asked.push(tokio::spawn(async move {
			match abilities::ask_runtime(&core, "limits", &runtime, Some(&id)).await {
				Some(said) => {
					keep(&core, &id, said["plan"].clone(), windows(&said));
					None
				}
				None => Some(id),
			}
		}));
	}
	let mut failed = vec![];
	for one in asked {
		failed.extend(one.await.ok().flatten());
	}
	let mut accounts = all(core);
	for id in failed {
		match accounts.iter_mut().find(|known| known["account"] == id.as_str()) {
			Some(known) => known["failed"] = json!(true),
			None => accounts.push(json!({ "account": id, "limits": [], "failed": true })),
		}
	}
	Ok(Value::Array(accounts))
}

/// The limits of the account that pays for an agent, a line each, for `/usage`.
pub fn words(core: &Core, agent: &str) -> Vec<String> {
	let known = of(core, &accounts::payer(core, agent)).unwrap_or_default();
	let words = |limit: &Value| {
		let used = limit["used"].as_f64().map(|used| format!("{:.0}% used", used * 100.0)).unwrap_or_else(|| "use unknown".into());
		format!("{}: {used}.", window_words(limit["window"].as_str().unwrap_or_default()))
	};
	known["limits"].as_array().into_iter().flatten().map(words).collect()
}

/// A plan window in plain words.
pub fn window_words(window: &str) -> String {
	match window {
		"five_hour" => "The five-hour limit".into(),
		"seven_day" => "The weekly limit".into(),
		"monthly" => "The monthly limit".into(),
		"overage" | "seven_day_overage_included" => "Extra usage".into(),
		// one model's own week: seven_day_opus, seven_day_fable
		_ => match window.strip_prefix("seven_day_").and_then(|model| Some((model.chars().next()?, model))) {
			Some((first, model)) => format!("The weekly {}{} limit", first.to_uppercase(), model[first.len_utf8()..].replace('_', " ")),
			None => "A plan limit".into(),
		},
	}
}

#[cfg(test)]
mod tests {
	use crate::testing::{call, core, core_with};
	use serde_json::json;

	#[tokio::test]
	async fn a_window_named_with_no_figure_keeps_the_figure_known_until_it_resets() {
		let scratch = core();
		let core = &scratch.core;
		let id = call(core, "agent.create", json!({ "name": "Ada" })).await["id"].as_str().expect("an id").to_string();
		super::told_whole(
			core,
			&id,
			&json!({ "plan": "max", "limits": [{ "window": "seven_day", "used": 0.43, "resets": 4_102_444_800_000u64, "status": "allowed" }, { "window": "seven_day_fable", "title": "Fable", "used": 0.74, "resets": 4_102_444_800_000u64, "status": "allowed" }] }),
		);
		super::told(core, &id, &[json!({ "window": "seven_day", "used": null, "resets": 4_102_444_801_000u64, "status": "allowed" })]);
		let known = super::of(core, "machine").expect("known");
		assert_eq!((&known["plan"], known["limits"].as_array().map(Vec::len)), (&json!("max"), Some(2)));
		let week = |known: &serde_json::Value| {
			known["limits"].as_array().and_then(|all| all.iter().find(|one| one["window"] == "seven_day").cloned()).expect("the week")
		};
		assert_eq!(week(&known)["used"], 0.43);
		// a new week: how much of it is used is not known
		super::told(core, &id, &[json!({ "window": "seven_day", "used": null, "resets": 4_103_049_600_000u64, "status": "allowed" })]);
		assert!(week(&super::of(core, "machine").expect("known"))["used"].is_null());
		// another start of the core finds it in the index
		core.agents.limits.known.lock().clear();
		assert_eq!(call(core, "usage.read", json!({})).await["accounts"][0]["plan"], "max");
		assert_eq!(
			call(core, "agent.send", json!({ "agent": id, "message": "/usage" })).await["answer"]
				.as_str()
				.map(|words| words.contains("The weekly Fable limit: 74% used.")),
			Some(true)
		);
	}

	/// A stand-in sidecar: Claude can be asked and answers, Codex can be asked and fails.
	const ASKED: &str = r#"
case "$1 $2" in
	"list "*) printf '[{"runtime":"claude","title":"Claude","ready":true,"limits":"asked","auth":{"key":"K"}},{"runtime":"codex","title":"Codex","ready":true,"limits":"asked","auth":{"key":"K"}},{"runtime":"pi","title":"Pi","ready":true}]' ;;
	"limits claude") printf '{"type":"limits","plan":"max","limits":[{"window":"seven_day","used":0.5,"resets":4102444800000,"status":"allowed"}]}\n' ;;
	*) exit 1 ;;
esac
"#;

	#[tokio::test]
	async fn every_account_on_a_plan_is_asked_and_one_that_gives_no_answer_says_so_with_what_was_known() {
		let scratch = core_with(Some(vec!["sh".into(), "-c".into(), ASKED.into(), "asked".into()]));
		let core = &scratch.core;
		let accounts = json!([
			{ "id": "c1", "runtime": "codex", "title": "Codex", "kind": "login", "folder": "/nowhere" },
			{ "id": "c2", "runtime": "codex", "title": "Codex, new", "kind": "login", "folder": "/nowhere" },
			{ "id": "k1", "runtime": "claude", "title": "Key", "kind": "api" },
			{ "id": "p1", "runtime": "pi", "title": "Pi", "kind": "login", "folder": "/nowhere" }
		]);
		std::fs::write(core.deck.own().join("accounts.json"), accounts.to_string()).expect("the accounts");
		super::keep(core, "c1", json!("plus"), vec![json!({ "window": "seven_day", "used": 0.31 })]);
		let said = call(core, "usage.limits", json!({})).await;
		let of = |id: &str| said.as_array().and_then(|all| all.iter().find(|one| one["account"] == id).cloned());
		let claude = of("machine").expect("Claude's");
		assert_eq!((&claude["plan"], &claude["limits"][0]["used"], &claude["failed"]), (&json!("max"), &json!(0.5), &json!(null)));
		let codex = of("c1").expect("Codex's, as it was known");
		assert_eq!((&codex["limits"][0]["used"], &codex["failed"]), (&json!(0.31), &json!(true)));
		assert_eq!(of("c2").expect("the new one")["failed"], json!(true));
		// a key has no plan, and Pi cannot be asked
		assert!(of("k1").is_none() && of("p1").is_none());
		// that it failed once is said once, not kept
		assert!(call(core, "usage.read", json!({})).await["accounts"].as_array().is_some_and(|all| all.iter().all(|one| one["failed"].is_null())));
		// an account that goes takes its limits with it
		call(core, "account.remove", json!({ "account": "c1" })).await;
		assert!(super::of(core, "c1").is_none());
	}
}
