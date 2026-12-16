use crate::testing::{call, core};
use serde_json::json;

#[tokio::test]
async fn links_are_indexed_resolved_and_repaired() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "card.create", json!({ "title": "Pricing" })).await;
	call(
		core,
		"canvas.insert",
		json!({ "canvas": "plan", "item": { "type": "card", "name": "Pricing card", "url": "#card/pricing", "x": 0, "y": 0, "width": 400, "height": 250 } }),
	)
	.await;
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "See pricing", "content": "the numbers", "x": 500, "y": 0, "links": [{ "href": "#card/pricing", "label": "numbers", "show": "chip" }, { "href": "#item/plan/gone" }] } })).await;
	// who points at the card: its placement and the note's chip
	let incoming = call(core, "link.incoming", json!({ "url": "#card/pricing" })).await;
	let shows: Vec<&str> = incoming.as_array().expect("a list").iter().filter_map(|link| link["show"].as_str()).collect();
	assert_eq!(shows, vec!["placed", "chip"]);
	assert_eq!(call(core, "card.list", json!({})).await[0]["placements"], 1);
	assert_eq!(call(core, "link.outgoing", json!({ "item": "#item/plan/see-pricing" })).await.as_array().map(Vec::len), Some(2));
	let resolved = call(core, "link.resolve", json!({ "url": "#item/plan/pricing-card" })).await;
	assert_eq!((&resolved["exists"], &resolved["title"], resolved["box"]["width"].as_f64()), (&json!(true), &json!("Pricing card"), Some(400.0)));
	assert_eq!(resolved["inside"], json!(null));
	assert_eq!(call(core, "link.resolve", json!({ "url": "#item/plan/gone" })).await["exists"], false);
	// an item in a frame in a frame is told with the frame that lies on the canvas
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "frame", "id": "board", "x": 0, "y": 400, "children": [{ "type": "frame", "id": "row", "children": [{ "type": "text", "id": "word", "content": "Ship" }] }] } })).await;
	assert_eq!(call(core, "link.resolve", json!({ "url": "#item/plan/word" })).await["inside"], "#item/plan/board");
	call(core, "link.repair", json!({ "item": "#item/plan/see-pricing", "href": "#item/plan/gone", "newHref": "#canvas/plan" })).await;
	// Home's tile points at the canvas too; the mended link is the other one
	let into_plan = call(core, "link.incoming", json!({ "url": "#canvas/plan" })).await;
	let from: Vec<&str> = into_plan.as_array().expect("a list").iter().filter_map(|link| link["item"].as_str()).collect();
	assert_eq!(from, vec!["#item/home/p-plan", "#item/plan/see-pricing"]);
	// a removed target is remembered by its last title
	call(core, "card.remove", json!({ "url": "#card/pricing" })).await;
	let broken = call(core, "link.resolve", json!({ "url": "#card/pricing" })).await;
	assert_eq!((&broken["exists"], &broken["lastTitle"]), (&json!(false), &json!("Pricing")));
}

#[tokio::test]
async fn search_finds_canvases_cards_and_words_on_canvases() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Launch plan" })).await;
	call(core, "card.create", json!({ "title": "Launch costs" })).await;
	call(core, "canvas.insert", json!({ "canvas": "launch-plan", "item": { "type": "text", "content": "Book the launch venue" } })).await;
	let found = call(core, "search.find", json!({ "query": "launch" })).await;
	let kinds: Vec<&str> = found.as_array().expect("a list").iter().filter_map(|f| f["kind"].as_str()).collect();
	assert_eq!(kinds, vec!["canvas", "card", "item"]);
	assert_eq!(found[2]["where"], "Launch plan");
	assert!(call(core, "search.find", json!({ "query": "nothing here" })).await.as_array().is_some_and(Vec::is_empty));
	// with nothing typed: what there is, the narrator included
	let all = call(core, "search.find", json!({})).await;
	let kinds: Vec<&str> = all.as_array().expect("a list").iter().filter_map(|found| found["kind"].as_str()).collect();
	assert_eq!(kinds, vec!["canvas", "agent", "card"]);
}
