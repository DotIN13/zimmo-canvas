use crate::api::Caller;
use crate::testing::{call, core};
use serde_json::json;

#[tokio::test]
async fn a_card_is_made_with_its_manifest_and_a_history() {
	let scratch = core();
	let core = &scratch.core;
	let card = call(core, "card.create", json!({ "title": "Team pricing" })).await;
	assert_eq!(card["url"], "#card/team-pricing");
	assert!(scratch.root.join("cards/team-pricing/card.json").is_file());
	assert!(scratch.root.join("cards/team-pricing/card.loro").is_file());
	let read = call(core, "card.read", json!({ "url": "#card/team-pricing" })).await;
	assert_eq!(read["manifest"]["title"], "Team pricing");
	assert!(read["files"]["index.html"].as_str().is_some_and(|html| html.contains("Team pricing")));
	assert_eq!(call(core, "card.list", json!({})).await.as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn a_part_written_by_hand_goes_into_the_history_under_who_wrote_it() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Pricing", "html": "<p>one</p>\n" })).await;
	let agent = Caller::agent("ada", Some("u1".into()));
	std::fs::write(scratch.root.join("cards/pricing/index.html"), "<p>one</p>\n<p>two</p>\n").expect("write");
	let changes = core.cards.files_changed(core, "pricing", &agent).expect("taken in");
	assert_eq!((changes[0].path.as_str(), changes[0].added, changes[0].removed), ("index.html", 1, 0));
	// the same bytes again are not a change
	assert!(core.cards.files_changed(core, "pricing", &agent).expect("echo").is_empty());
	let history = call(core, "card.history", json!({ "url": "#card/pricing", "kind": "code" })).await;
	assert_eq!(history[0]["caller"]["id"], "ada");
	assert_eq!(history[0]["turn"], "u1");
	assert_eq!(history[0]["files"][0]["added"], 1);
	// and the agent is now the card's last editor
	assert_eq!(crate::canvas::cards::last_editor(core, "#card/pricing").as_deref(), Some("ada"));
}

#[tokio::test]
async fn versions_compare_and_come_back() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Pricing", "html": "<p>one</p>\n" })).await;
	let first = call(core, "card.read", json!({ "url": "#card/pricing" })).await["version"].as_str().expect("a version").to_string();
	call(core, "file.write", json!({ "url": "/cards/pricing/index.html", "content": "<p>two</p>\n" })).await;
	call(core, "state.set", json!({ "url": "#card/pricing", "key": "plan", "value": "Team" })).await;
	let newest = call(core, "card.history", json!({ "url": "#card/pricing", "kind": "code" })).await[0]["version"].as_str().expect("a version").to_string();
	let diff = call(core, "card.diff", json!({ "url": "#card/pricing", "version": newest })).await;
	assert_eq!(diff["files"][0]["path"], "index.html");
	assert!(diff["files"][0]["lines"].as_str().is_some_and(|lines| lines.contains("-<p>one</p>") && lines.contains("+<p>two</p>")));
	// the code goes back, the state stays
	call(core, "card.restore", json!({ "url": "#card/pricing", "version": first, "include": ["code"] })).await;
	assert_eq!(std::fs::read_to_string(scratch.root.join("cards/pricing/index.html")).expect("read"), "<p>one</p>\n");
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing" })).await["plan"], "Team");
	// an old version reads straight from the history
	let old = call(core, "card.read", json!({ "url": "#card/pricing", "version": newest })).await;
	assert_eq!(old["files"]["index.html"], "<p>two</p>\n");
}

#[tokio::test]
async fn a_copy_has_a_history_of_its_own() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Pricing" })).await;
	call(core, "state.set", json!({ "url": "#card/pricing", "key": "seats", "value": 12 })).await;
	let copy = call(core, "card.duplicate", json!({ "url": "#card/pricing" })).await;
	assert_eq!(copy["name"], "pricing-copy");
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing-copy" })).await["seats"], 12);
	call(core, "state.set", json!({ "url": "#card/pricing-copy", "key": "seats", "value": 3 })).await;
	assert_eq!(call(core, "state.read", json!({ "url": "#card/pricing" })).await["seats"], 12);
	call(core, "card.remove", json!({ "url": "#card/pricing-copy" })).await;
	assert_eq!(call(core, "card.list", json!({})).await.as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn a_failed_start_is_marked_on_its_version() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Pricing" })).await;
	call(core, "card.started", json!({ "url": "#card/pricing", "ok": false, "error": "x is not defined" })).await;
	let history = call(core, "card.history", json!({ "url": "#card/pricing" })).await;
	assert_eq!(history[0]["started"], "failed");
}

#[tokio::test]
async fn undoing_a_turn_takes_back_canvas_code_and_state_together() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "card.create", json!({ "title": "Pricing", "html": "<p>one</p>\n" })).await;
	let agent = Caller::agent("ada", Some("u7".into()));
	core.call("canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "Mine", "content": "by ada" } }), agent.clone())
		.await
		.expect("insert");
	core.call("file.write", json!({ "url": "cards/pricing/index.html", "content": "<p>ada</p>\n" }), agent.clone()).await.expect("write");
	core.call("state.set", json!({ "url": "#card/pricing", "key": "plan", "value": "Business" }), agent.clone()).await.expect("set");
	// someone else's later work
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "Yours", "content": "kept" } })).await;
	let undone = call(core, "turn.undo", json!({ "agent": "ada", "turn": "u7" })).await;
	assert_eq!(undone["canvases"], json!(["plan"]));
	assert_eq!(undone["cards"], json!(["#card/pricing"]));
	let plan = call(core, "canvas.read", json!({ "canvas": "plan" })).await;
	assert_eq!(plan["children"].as_array().map(Vec::len), Some(1));
	assert_eq!(plan["children"][0]["id"], "yours");
	assert_eq!(std::fs::read_to_string(scratch.root.join("cards/pricing/index.html")).expect("read"), "<p>one</p>\n");
	assert!(call(core, "state.read", json!({ "url": "#card/pricing" })).await.get("plan").is_none());
}
