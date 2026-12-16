use crate::Core;
use crate::api::Caller;
use crate::testing::{call, core};
use serde_json::{Value, json};
use std::sync::Arc;

/// A card that says it is this tall at this width, as the page that takes its picture would.
async fn measured(core: &Arc<Core>, card: &str, width: i64, height: i64) {
	call(core, "card.measured", json!({ "url": format!("#card/{card}"), "width": width, "height": height, "across": width })).await;
}

async fn place(core: &Arc<Core>, id: &str, more: Value) -> Value {
	let mut item = json!({ "type": "card", "id": id, "url": "#card/plan", "x": 0, "y": 0 });
	item.as_object_mut().expect("an item").extend(more.as_object().expect("fields").clone());
	call(core, "canvas.insert", json!({ "canvas": "board", "item": item })).await
}

async fn height(core: &Arc<Core>, id: &str) -> Value {
	call(core, "canvas.read", json!({ "canvas": "board", "item": id })).await["height"].clone()
}

#[tokio::test]
async fn a_card_is_as_tall_as_its_contents_wherever_it_is_placed() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Board" })).await;
	call(core, "card.create", json!({ "title": "Plan", "size": { "width": 600, "height": 400 } })).await;
	// placed before it was measured, at the height it was given
	assert_eq!(place(core, "a", json!({ "width": 600, "height": 300 })).await["height"], 300);
	measured(core, "plan", 600, 912).await;
	assert_eq!(height(core, "a").await, 912);
	// measured already, a guess at its height counts for nothing, and one with no size gets its own
	assert_eq!(place(core, "b", json!({ "width": 600, "height": 300 })).await["height"], 912);
	let own = place(core, "c", json!({})).await;
	assert_eq!((&own["width"], &own["height"]), (&json!(600), &json!(912)));
	assert_eq!(call(core, "card.list", json!({})).await[0]["size"], json!({ "width": 600.0, "height": 912.0 }));
	// at another width it is another height
	call(core, "canvas.update", json!({ "canvas": "board", "item": "a", "set": { "width": 300 } })).await;
	measured(core, "plan", 300, 1500).await;
	assert_eq!((height(core, "a").await, height(core, "b").await), (json!(1500), json!(912)));
	// one that would fill the screen many times over keeps to a limit, and scrolls
	measured(core, "plan", 300, 90_000).await;
	assert_eq!(height(core, "a").await, 4000);
}

#[tokio::test]
async fn one_placement_or_the_whole_card_can_keep_its_height() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Board" })).await;
	call(core, "card.create", json!({ "title": "Plan", "grow": false })).await;
	place(core, "still", json!({ "width": 600, "height": 300 })).await;
	place(core, "asked", json!({ "width": 600, "height": 300 })).await;
	call(core, "card.measured", json!({ "canvas": "board", "item": "asked", "width": 600, "height": 700 })).await;
	assert_eq!(height(core, "asked").await, 300, "the card does not grow");
	// asked to from its menu, it goes by what the page said of it
	call(core, "canvas.update", json!({ "canvas": "board", "item": "asked", "set": { "grow": true } })).await;
	assert_eq!((height(core, "asked").await, height(core, "still").await), (json!(700), json!(300)));
	// what a page shows of a placement stands over the card at rest
	measured(core, "plan", 600, 500).await;
	assert_eq!(height(core, "asked").await, 700);
}

#[tokio::test]
async fn a_card_that_fills_its_box_keeps_the_height_it_was_given() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Board" })).await;
	call(core, "card.create", json!({ "title": "Plan", "size": { "width": 640, "height": 360 } })).await;
	place(core, "a", json!({ "width": 320, "height": 180 })).await;
	for width in [640, 320] {
		call(core, "card.measured", json!({ "url": "#card/plan", "width": width, "height": 360, "across": width, "follows": true })).await;
	}
	assert_eq!(height(core, "a").await, 180);
	assert_eq!(place(core, "b", json!({ "width": 320, "height": 200 })).await["height"], 200);
}

#[tokio::test]
async fn undoing_a_turn_takes_the_card_back_with_the_height_it_was_fitted_to() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Board" })).await;
	call(core, "card.create", json!({ "title": "Plan" })).await;
	let agent = Caller::agent("ada", Some("turn-1".into()));
	let item = json!({ "type": "card", "id": "a", "url": "#card/plan", "x": 0, "y": 0, "width": 600, "height": 300 });
	core.call("canvas.insert", json!({ "canvas": "board", "item": item }), agent).await.expect("placed");
	measured(core, "plan", 600, 912).await;
	assert_eq!(height(core, "a").await, 912);
	let (undone, kept) = core.canvases.undo_turn(core, "board", "ada", "turn-1", &core.person()).expect("undone");
	assert!(undone && kept.is_empty(), "{kept:?}");
	assert_eq!(call(core, "canvas.read", json!({ "canvas": "board" })).await["children"], json!([]));
}

#[tokio::test]
async fn an_agent_is_told_what_does_not_fit() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Plan", "size": { "width": 600, "height": 400 }, "grow": false })).await;
	let told = |across: i64, height: i64| {
		let core = core.clone();
		async move {
			call(&core, "card.measured", json!({ "url": "#card/plan", "width": 600, "height": height, "across": across })).await;
			super::told(&core, "plan").expect("measured").1.unwrap_or_default()
		}
	};
	assert_eq!(told(600, 400).await, "");
	assert!(told(600, 900).await.contains("so it scrolls"));
	assert!(told(700, 400).await.contains("drawn smaller"));
	assert!(told(1800, 400).await.contains("cut off"));
}
