//! Tests of what a report shows of the work (shown.rs), from events written as a runtime writes them.

use super::*;
use crate::agents::{NARRATOR, conversations, progress};
use crate::api::Caller;
use crate::testing::{call, core};
use std::sync::Arc;

/// A call an agent made and what it was answered, in its conversation.
fn did(core: &Core, agent: &str, tool: &str, input: Value, answer: &str) -> u64 {
	let id = crate::new_id(6);
	let event = conversations::append(core, agent, "u1", "tool.call", "agent", json!({ "id": id, "name": tool, "title": tool, "input": input }));
	conversations::append(core, agent, "u1", "tool.result", "agent", json!({ "use": id, "content": answer, "error": false }));
	std::thread::sleep(std::time::Duration::from_millis(3));
	event["seq"].as_u64().expect("a number")
}

/// A picture the core kept, and how picture.get answered it.
fn kept_picture(core: &Core, name: &str, version: &str) -> String {
	std::fs::create_dir_all(pictures::folder(core)).expect("a folder");
	std::fs::write(pictures::folder(core).join(format!("{name}.webp")), "x".repeat(4000)).expect("written");
	// what a runtime adds after the answer is not read
	format!("{{\"url\":\"/pictures/{name}.webp\",\"version\":\"{version}\",\"stale\":false}}\n[a picture]")
}

async fn working(core: &Arc<Core>) -> String {
	let ada = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	call(core, "card.create", json!({ "title": "Pricing" })).await;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	for (id, name) in [("a", "First"), ("b", "Second")] {
		call(
			core,
			"canvas.insert",
			json!({ "canvas": "plan", "item": { "type": "note", "id": id, "name": name, "x": 0, "y": 0, "width": 100, "height": 100, "content": name } }),
		)
		.await;
	}
	ada
}

async fn report(core: &Arc<Core>, args: Value) -> Value {
	core.call("progress.update", args, Caller::agent(NARRATOR, None)).await.expect("reported")
}

#[tokio::test]
async fn a_step_shows_what_was_made_in_it_before_and_after_with_nobody_describing_it() {
	let scratch = core();
	let core = &scratch.core;
	let ada = working(core).await;
	report(core, json!({ "agent": ada, "changes": [{ "setTask": "Make the pricing card" }, { "addStep": { "title": "Draw the card", "status": "active" } }, { "setCurrent": 1 }] })).await;
	did(core, &ada, "mcp__zimmo__card_create", json!({ "title": "Pricing" }), r##"{"url":"#card/pricing"}"##);
	did(core, &ada, "mcp__zimmo__picture_get", json!({ "url": "#card/pricing", "width": 460 }), &kept_picture(core, "first", "1"));
	did(core, &ada, "zimmo_call", json!({ "call": "picture.get", "args": { "url": "#card/pricing" } }), &kept_picture(core, "second", "2"));
	let task = report(core, json!({ "agent": ada, "changes": [{ "setStep": { "id": 1, "status": "done", "result": "Three plans in one row" } }] })).await;
	let picture = &task["steps"][0]["picture"];
	assert_eq!((&picture["kind"], &picture["auto"]), (&json!("compare"), &json!(true)), "{picture}");
	assert_eq!((&picture["before"]["still"], &picture["after"]["still"]), (&json!("/pictures/first.webp"), &json!("/pictures/second.webp")));
	// the task shows how it ended up, and lists what was made
	assert_eq!((&task["hero"]["url"], &task["hero"]["still"]), (&json!("#card/pricing"), &json!("/pictures/second.webp")));
	assert_eq!(task["made"], json!([{ "url": "#card/pricing", "title": "Pricing", "still": "/pictures/second.webp" }]));
	// the next step shows only its own
	did(core, &ada, "mcp__zimmo__canvas_update", json!({ "canvas": "plan", "item": "a", "set": { "x": 5 } }), "{}");
	did(core, &ada, "mcp__zimmo__canvas_update", json!({ "canvas": "plan", "item": "b", "set": { "x": 5 } }), "{}");
	let task = report(core, json!({ "agent": ada, "changes": [{ "addStep": { "title": "Place the notes", "status": "done" } }] })).await;
	let picture = &task["steps"][1]["picture"];
	let names: Vec<&str> = picture["items"].as_array().expect("a gallery").iter().filter_map(|one| one["title"].as_str()).collect();
	assert_eq!(names, vec!["First", "Second"]);
	// a picture the narrator sets is left alone
	let chart = json!({ "kind": "chart", "labels": ["a", "b"], "values": [1, 2] });
	let task = report(core, json!({ "agent": ada, "changes": [{ "setPicture": { "step": 2, "picture": chart } }, { "setStatus": "done" }] })).await;
	assert_eq!(task["steps"][1]["picture"], chart);
	// and what its agent makes once the task is over is no part of it
	did(core, &ada, "mcp__zimmo__canvas_insert", json!({ "canvas": "plan", "item": { "type": "note", "id": "late" } }), r#"{"id":"late"}"#);
	let task = report(core, json!({ "task": task["id"], "changes": [{ "setFinding": "Three plans" }] })).await;
	assert_eq!(task["made"].as_array().map(Vec::len), Some(3));
}

#[tokio::test]
async fn files_changed_and_pages_read_are_shown_where_there_is_nothing_to_see() {
	let scratch = core();
	let core = &scratch.core;
	let ada = working(core).await;
	did(core, &ada, "WebFetch", json!({ "url": "https://example.com/a" }), "words");
	let all = |core: &Core| frames(core, &ada, 0, u64::MAX);
	assert_eq!(best(core, &all(core)).expect("a picture")["kind"], "sources");
	did(core, &ada, "Edit", json!({ "file_path": "/work/app.ts", "old_string": "a\nb", "new_string": "c" }), "ok");
	did(core, &ada, "Write", json!({ "file_path": "/work/app.ts", "content": "1\n2\n3" }), "ok");
	let changed = best(core, &all(core)).expect("a picture");
	assert_eq!(changed, json!({ "kind": "diff", "files": [{ "path": "/work/app.ts", "added": 4, "removed": 2 }] }));
	// what a command wrote into the deck's assets
	let film = core.deck.root.join("assets").join("film");
	std::fs::create_dir_all(&film).expect("a folder");
	std::fs::write(film.join("cut.mp4"), "x").expect("written");
	did(core, &ada, "Bash", json!({ "command": "ffmpeg -i in.mov \"assets/film/cut.mp4\" && ls assets/film/none.mp4" }), "ok");
	assert_eq!(best(core, &all(core)), Some(json!({ "kind": "video", "url": "#asset/film/cut.mp4", "title": "cut" })));
	std::fs::remove_dir_all(&film).expect("gone");
	// a screenshot it looked at, outside the deck: copied, so it is there when the file is gone
	let shot = scratch.core.deck.root.parent().expect("a folder").join(format!("shot-{}.png", crate::new_id(6)));
	image::RgbaImage::new(4, 4).save(&shot).expect("a picture");
	did(core, &ada, "Read", json!({ "file_path": shot }), "[a picture]");
	let seen = best(core, &all(core)).expect("a picture");
	std::fs::remove_file(&shot).expect("gone");
	assert_eq!(seen["kind"], "image");
	let still = seen["still"].as_str().expect("a copy").trim_start_matches("/pictures/").to_string();
	assert!(pictures::folder(core).join(still).is_file());
}

#[tokio::test]
async fn the_narrator_is_handed_what_there_is_to_show_and_held_to_few_words() {
	let scratch = core();
	let core = &scratch.core;
	let ada = working(core).await;
	let first = did(core, &ada, "mcp__zimmo__canvas_update", json!({ "canvas": "plan", "item": "a", "set": {} }), "{}");
	did(core, &ada, "mcp__zimmo__picture_get", json!({ "url": "#item/plan/a" }), &kept_picture(core, "then", "1"));
	let show = to_show(core, &ada, (first, first + 3));
	assert_eq!(show, vec![json!({ "kind": "item", "url": "#item/plan/a", "title": "First" })]);
	// put in a report as it was handed over, it is shown as it was then
	let task = report(core, json!({ "agent": ada, "changes": [{ "addStep": { "title": "Moved it", "status": "done", "picture": show[0] } }] })).await;
	assert_eq!(task["steps"][0]["picture"]["still"], "/pictures/then.webp");
	let refused = async |changes: Value| {
		core.call("progress.update", json!({ "agent": ada, "changes": changes }), Caller::agent(NARRATOR, None)).await.expect_err("too long").message
	};
	assert!(refused(json!([{ "setStep": { "id": 1, "result": "word ".repeat(60) } }])).await.contains("at most 160 characters"));
	let wall = format!("<style>p {{ color: red }}</style><p>{}</p>", "word ".repeat(91));
	assert!(refused(json!([{ "setPicture": { "step": 1, "picture": { "kind": "html", "html": wall } } }])).await.contains("at most 90 words, and this has 91"));
	assert!(refused(json!(vec![json!({ "addStep": { "title": "One more" } }); 12])).await.contains("at most 12 steps"));
	// other work of the same agent gets a task of its own, though the first is still open
	let other = report(core, json!({ "agent": ada, "new": true, "changes": [{ "setTask": "Check the prices" }] })).await;
	assert_ne!(other["id"], task["id"]);
	assert_eq!(progress::all_tasks(core).len(), 2);
}

#[tokio::test]
async fn reports_from_before_get_the_pictures_of_their_time() {
	let scratch = core();
	let core = &scratch.core;
	let ada = working(core).await;
	let started = crate::now();
	did(core, &ada, "mcp__zimmo__picture_get", json!({ "url": "#card/pricing" }), &kept_picture(core, "one", "1"));
	did(core, NARRATOR, "mcp__zimmo__progress_update", json!({ "agent": ada, "changes": [{ "addStep": { "title": "Look" } }] }), "ok");
	did(core, &ada, "mcp__zimmo__canvas_update", json!({ "canvas": "plan", "item": "a", "set": {} }), "{}");
	did(core, NARRATOR, "mcp__zimmo__progress_update", json!({ "agent": ada, "changes": [{ "addStep": { "title": "Change" } }] }), "ok");
	let step = |id: u64, title: &str| json!({ "id": id, "title": title, "status": "done" });
	let old = json!({ "id": "t_old", "task": "Prices", "status": "done", "agent": format!("#agent/{ada}"), "agents": [format!("#agent/{ada}")], "steps": [step(1, "Look"), step(2, "Change"), step(3, "Never told")], "made": [], "started": started, "updated": crate::now(), "by": "narrator" });
	let tasks = core.deck.own().join("tasks");
	std::fs::create_dir_all(&tasks).expect("a folder");
	std::fs::write(tasks.join("t_old.json"), old.to_string()).expect("written");
	core.db.keep("tasks.pictures", "");
	progress::illustrate_once(core);
	let task = progress::task(core, "t_old").expect("the task");
	assert_eq!(task["steps"][0]["picture"]["still"], "/pictures/one.webp");
	assert_eq!(task["steps"][1]["picture"]["url"], "#item/plan/a");
	assert!(task["steps"][2]["picture"].is_null(), "no time, no picture");
	assert_eq!((&task["updated"], &task["made"][0]["url"]), (&old["updated"], &json!("#item/plan/a")), "its time stays");
}
