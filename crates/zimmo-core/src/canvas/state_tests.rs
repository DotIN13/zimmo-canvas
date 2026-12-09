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
