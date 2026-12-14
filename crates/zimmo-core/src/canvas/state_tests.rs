use crate::api::Caller;
use crate::testing::{call, core};
use serde_json::json;

#[tokio::test]
async fn state_is_set_read_by_pointer_and_written_out() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Pricing" })).await;
	let set = call(core, "state.set", json!({ "url": "#card/pricing", "key": "plan", "value": { "name": "Team", "seats": 12 } })).await;
	assert!(set["version"].as_str().is_some_and(|v| !v.is_empty()));
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing", "pointer": "plan/seats" })).await, 12);
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing/state/plan/name" })).await, "Team");
	let on_disk: serde_json::Value = serde_json::from_slice(&std::fs::read(scratch.root.join("cards/pricing/state.json")).expect("state.json")).expect("JSON");
	assert_eq!(on_disk["plan"]["seats"], 12);
	call(core, "state.delete", json!({ "url": "#card/pricing", "key": "plan" })).await;
	let error = core.call("state.read", json!({ "url": "#card/pricing", "pointer": "plan" }), core.person()).await.expect_err("gone");
	assert_eq!(error.code, "missing-key");
}

#[tokio::test]
async fn what_a_page_reports_is_laid_over_the_state() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Pricing" })).await;
	call(core, "state.set", json!({ "url": "#card/pricing", "key": "seats", "value": 12 })).await;
	let mut page = core.person();
	page.page = Some(7);
	core.call(
		"exposure.report",
		json!({ "url": "#card/pricing", "exposure": { "title": "Pricing", "computed": { "total": 240 }, "controls": { "rebuild": { "label": "Rebuild" } } } }),
		page,
	)
	.await
	.expect("report");
	let exposure = call(core, "exposure.read", json!({ "url": "#card/pricing" })).await;
	assert_eq!((&exposure["state"]["seats"], &exposure["computed"]["total"]), (&json!(12), &json!(240)));
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing" })).await["total"], 240);
	assert_eq!(call(core, "link.resolve", json!({ "url": "#card/pricing/control/rebuild" })).await["title"], "Rebuild");
	// the page goes away: its controls go with it
	core.exposures.page_gone(core, 7);
	let error = core.call("control.run", json!({ "url": "#card/pricing", "control": "rebuild" }), core.person()).await.expect_err("no page");
	assert_eq!(error.code, "not-open");
}

#[tokio::test]
async fn a_control_runs_in_the_page_that_has_the_card() {
	let scratch = core();
	let core = scratch.core.clone();
	call(&core, "card.create", json!({ "title": "Pricing" })).await;
	let mut page = core.person();
	page.page = Some(3);
	core.call("exposure.report", json!({ "url": "#card/pricing", "exposure": { "controls": { "setPlan": { "label": "Set plan" } } } }), page)
		.await
		.expect("report");
	let mut heard = core.events.listen();
	let running = tokio::spawn({
		let core = core.clone();
		async move {
			core.call("control.run", json!({ "url": "#card/pricing", "control": "setPlan", "args": { "plan": "Team" } }), Caller::agent("ada", None)).await
		}
	});
	let request = loop {
		let event = heard.recv().await.expect("an event");
		if event.name == "control.request" {
			break event;
		}
	};
	assert_eq!((&request.data["page"], &request.data["args"]["plan"]), (&json!(3), &json!("Team")));
	call(&core, "control.done", json!({ "request": request.data["request"], "ok": true, "value": "done" })).await;
	assert_eq!(running.await.expect("joined").expect("answered")["value"], "done");
}

/// What an agent was told, as its conversation keeps it.
async fn told(core: &std::sync::Arc<crate::Core>, agent: &str) -> Vec<String> {
	let events = call(core, "agent.events", json!({ "agent": agent })).await;
	events.as_array().into_iter().flatten().filter(|e| e["kind"] == "message").map(|e| e["data"]["text"].as_str().or(e["data"]["line"].as_str()).unwrap_or_default().to_string()).collect()
}

#[tokio::test]
async fn the_persons_changes_are_told_only_to_agents_that_follow_the_state() {
	let scratch = core();
	let core = &scratch.core;
	let ada = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	let bo = call(core, "agent.create", json!({ "name": "Bo", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	// Ada made the card, so it is its last editor; that alone tells it nothing
	core.call("card.create", json!({ "title": "Pricing" }), Caller::agent(&ada, None)).await.expect("made");
	call(core, "state.set", json!({ "url": "#card/pricing", "key": "seats", "value": 12 })).await;
	tokio::time::sleep(std::time::Duration::from_millis(3200)).await;
	core.states.tell_editors(core);
	tokio::time::sleep(std::time::Duration::from_millis(300)).await;
	assert!(told(core, &ada).await.iter().all(|one| !one.contains("seats")), "nothing is pushed by default");
	// Bo follows it: it starts from the state now, then hears the person's next change
	let followed = core.call("state.subscribe", json!({ "url": "#card/pricing" }), Caller::agent(&bo, None)).await.expect("followed");
	// it is given the version the deltas follow from, not the whole state, unless it asks
	assert_eq!(followed["subscribed"], true);
	assert!(followed["version"].as_str().is_some_and(|v| !v.is_empty()) && followed.get("state").is_none());
	let whole = core.call("state.subscribe", json!({ "url": "#card/pricing", "full": true }), Caller::agent(&bo, None)).await.expect("followed");
	assert_eq!(whole["state"]["seats"], 12);
	assert_eq!(super::followers(core, "#card/pricing"), vec![bo.clone()]);
	call(core, "state.set", json!({ "url": "#card/pricing", "key": "seats", "value": 20 })).await;
	tokio::time::sleep(std::time::Duration::from_millis(3200)).await;
	core.states.tell_editors(core);
	tokio::time::sleep(std::time::Duration::from_millis(300)).await;
	assert!(told(core, &bo).await.iter().any(|one| one.contains("seats 12 → 20")), "{:?}", told(core, &bo).await);
	assert!(told(core, &ada).await.iter().all(|one| !one.contains("seats")));
	// let go, it hears no more
	core.call("state.unsubscribe", json!({ "url": "#card/pricing" }), Caller::agent(&bo, None)).await.expect("let go");
	assert!(super::followers(core, "#card/pricing").is_empty());
	// only an agent follows a state
	assert!(core.call("state.subscribe", json!({ "url": "#card/pricing" }), core.person()).await.is_err());
}

#[tokio::test]
async fn a_state_is_read_as_it_stood_at_a_version_or_a_time() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Pricing" })).await;
	let first = call(core, "state.set", json!({ "url": "#card/pricing", "key": "seats", "value": 12 })).await["version"].as_str().expect("a version").to_string();
	tokio::time::sleep(std::time::Duration::from_millis(20)).await;
	let between = crate::now();
	tokio::time::sleep(std::time::Duration::from_millis(20)).await;
	call(core, "state.set", json!({ "url": "#card/pricing", "key": "seats", "value": 20 })).await;
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing", "pointer": "seats" })).await, 20);
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing", "pointer": "seats", "at": first })).await, 12);
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing", "pointer": "seats", "at": between })).await, 12);
	// before anything was set, there was nothing
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing", "at": 1 })).await, json!({}));
	// or the deltas instead: every change since the start, or since a point and up to another
	let all = call(core, "state.read", json!({ "url": "#card/pricing", "since": 0 })).await;
	let pairs = |read: &serde_json::Value| read["deltas"].as_array().expect("deltas").iter().map(|d| (d["key"].clone(), d["before"].clone(), d["after"].clone())).collect::<Vec<_>>();
	assert_eq!(pairs(&all), vec![(json!("seats"), json!(null), json!(12)), (json!("seats"), json!(12), json!(20))]);
	assert_eq!(pairs(&call(core, "state.read", json!({ "url": "#card/pricing", "since": first })).await), vec![(json!("seats"), json!(12), json!(20))]);
	assert_eq!(pairs(&call(core, "state.read", json!({ "url": "#card/pricing", "since": 0, "until": between })).await), vec![(json!("seats"), json!(null), json!(12))]);
	assert!(all["deltas"][0]["version"].is_string() && all["deltas"][0]["time"].is_u64());
}
