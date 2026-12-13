//! Markdown documents (D.11): opening, writing, versions, a write from outside, what is refused.

use crate::testing::{call, core};
use serde_json::json;
use std::time::Duration;

#[tokio::test(flavor = "multi_thread")]
async fn a_document_keeps_versions_as_it_is_written_and_puts_one_back() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "file.write", json!({ "url": "assets/notes/plan.md", "content": "# Plan\n\nWe ship in May.\n" })).await;
	let opened = call(core, "document.open", json!({ "url": "assets/notes/plan.md" })).await;
	assert_eq!((opened["url"].as_str(), opened["title"].as_str(), opened["readOnly"].as_bool()), (Some("#asset/notes/plan.md"), Some("plan.md"), Some(false)));
	assert!(opened.get("before").is_none(), "nothing changed since it was last seen");
	// written twice in a row, then a pause: one version for the pause
	call(core, "document.write", json!({ "url": "#asset/notes/plan.md", "content": "# Plan\n\nWe ship in June.\n" })).await;
	call(core, "document.write", json!({ "url": "#asset/notes/plan.md", "content": "# Plan\n\nWe ship in June, for sure.\n" })).await;
	tokio::time::sleep(Duration::from_millis(1300)).await;
	let history = call(core, "document.history", json!({ "url": "#asset/notes/plan.md" })).await;
	let whys: Vec<&str> = history.as_array().unwrap().iter().map(|v| v["why"].as_str().unwrap()).collect();
	assert_eq!(whys, ["typing paused", "as opened"]);
	assert_eq!((history[0]["added"].as_u64(), history[0]["removed"].as_u64()), (Some(3), Some(1)), "June, for sure. against May.");
	// the file as it is, and unchanged since a hash
	let read = call(core, "document.read", json!({ "url": "#asset/notes/plan.md" })).await;
	assert!(read["content"].as_str().unwrap().contains("for sure"));
	assert_eq!(read["by"]["kind"], "person", "the person wrote it last");
	let same = call(core, "document.read", json!({ "url": "#asset/notes/plan.md", "hash": read["hash"] })).await;
	assert_eq!(same["same"], true);
	// the first version put back
	let first = history[1]["version"].as_u64().unwrap();
	call(core, "document.restore", json!({ "url": "#asset/notes/plan.md", "version": first })).await;
	assert_eq!(call(core, "file.read", json!({ "url": "assets/notes/plan.md" })).await["content"], "# Plan\n\nWe ship in May.\n");
	let whys: Vec<String> = call(core, "document.history", json!({ "url": "#asset/notes/plan.md" }))
		.await
		.as_array()
		.unwrap()
		.iter()
		.map(|v| v["why"].as_str().unwrap().to_string())
		.collect();
	assert_eq!(whys[0], format!("version {first} put back"));
}

use base64::Engine;
use loro::{ExportMode, LoroDoc};

fn b64() -> base64::engine::general_purpose::GeneralPurpose {
	base64::engine::general_purpose::STANDARD
}

/// A page's replica: brought up to date from document.sync's pieces, answering who wrote each.
async fn pull(core: &std::sync::Arc<crate::Core>, url: &str, page: &LoroDoc) -> Vec<serde_json::Value> {
	let answer = call(core, "document.sync", json!({ "url": url, "version": b64().encode(page.oplog_vv().encode()) })).await;
	let mut by = vec![];
	for piece in answer["pieces"].as_array().unwrap() {
		page.import(&b64().decode(piece["update"].as_str().unwrap()).unwrap()).unwrap();
		by.push(piece["by"].clone());
	}
	by
}

/// What a page typed since `from`, sent with document.sync.
async fn push(core: &std::sync::Arc<crate::Core>, url: &str, page: &LoroDoc, from: &loro::VersionVector) {
	let update = page.export(ExportMode::updates(from)).unwrap();
	call(core, "document.sync", json!({ "url": url, "update": b64().encode(update), "version": b64().encode(page.oplog_vv().encode()) })).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_pages_typing_at_once_merge_into_the_file_and_an_outside_write_comes_marked() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "file.write", json!({ "url": "assets/notes/todo.md", "content": "We ship in May.\n" })).await;
	call(core, "document.open", json!({ "url": "assets/notes/todo.md" })).await;
	let url = "#asset/notes/todo.md";
	let (one, two) = (LoroDoc::new(), LoroDoc::new());
	pull(core, url, &one).await;
	pull(core, url, &two).await;
	assert_eq!(one.get_text("text").to_string(), "We ship in May.\n");
	// both type at once, at different places, each from what it had
	let (from_one, from_two) = (one.oplog_vv(), two.oplog_vv());
	one.get_text("text").insert(0, "Plan: ").unwrap();
	one.commit();
	two.get_text("text").insert(14, " for sure").unwrap();
	two.commit();
	push(core, url, &one, &from_one).await;
	push(core, url, &two, &from_two).await;
	assert_eq!(std::fs::read_to_string(scratch.root.join("assets/notes/todo.md")).unwrap(), "Plan: We ship in May for sure.\n", "the file holds both");
	// the first page gets the second's typing, with no writer: it merges quietly
	assert_eq!(pull(core, url, &one).await, vec![serde_json::Value::Null]);
	assert_eq!(one.get_text("text").to_string(), "Plan: We ship in May for sure.\n");
	// another program writes the file while it is open: one piece, marked from another program
	std::fs::write(scratch.root.join("assets/notes/todo.md"), "Plan: We ship in June for sure.\n").unwrap();
	let mut marked = vec![];
	for _ in 0..30 {
		tokio::time::sleep(Duration::from_millis(100)).await;
		marked = pull(core, url, &one).await;
		if !marked.is_empty() {
			break;
		}
	}
	assert_eq!(marked.len(), 1);
	assert_eq!(marked[0]["kind"], "file");
	assert_eq!(one.get_text("text").to_string(), "Plan: We ship in June for sure.\n");
	let history = call(core, "document.history", json!({ "url": url })).await;
	assert_eq!(history[0]["why"], "a write from outside");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_made_while_the_core_was_not_looking_comes_in_marked_at_the_next_read() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "file.write", json!({ "url": "assets/notes/todo.md", "content": "one\n" })).await;
	call(core, "document.open", json!({ "url": "assets/notes/todo.md" })).await;
	let page = LoroDoc::new();
	pull(core, "#asset/notes/todo.md", &page).await;
	// the core stops; another program writes; a core starts again on the same deck
	std::fs::write(scratch.root.join("assets/notes/todo.md"), "one\ntwo\n").unwrap();
	let core2 = crate::testing::reopen(&scratch);
	call(&core2, "document.open", json!({ "url": "assets/notes/todo.md" })).await;
	// the page, which had "one", gets the change marked as another program's
	let by = pull(&core2, "#asset/notes/todo.md", &page).await;
	assert_eq!(by.last().unwrap()["kind"], "file");
	assert_eq!(page.get_text("text").to_string(), "one\ntwo\n");
	// a page opened after that gets the change as part of the text: it was reviewed already
	let fresh = LoroDoc::new();
	let by = pull(&core2, "#asset/notes/todo.md", &fresh).await;
	assert!(by.iter().all(serde_json::Value::is_null), "{by:?}");
	assert_eq!(
		fresh.get_text("text").to_string(),
		"one
two
"
	);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_writing_through_document_write_is_marked_with_its_name() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "file.write", json!({ "url": "assets/notes/a.md", "content": "a\n" })).await;
	call(core, "document.open", json!({ "url": "assets/notes/a.md" })).await;
	let page = LoroDoc::new();
	pull(core, "#asset/notes/a.md", &page).await;
	let agent = crate::api::Caller::agent("ada", Some("u1".into()));
	core.call("document.write", json!({ "url": "assets/notes/a.md", "content": "a\nb\n" }), agent).await.unwrap();
	let by = pull(core, "#asset/notes/a.md", &page).await;
	assert_eq!((by[0]["kind"].as_str(), by[0]["id"].as_str()), (Some("agent"), Some("ada")));
}

#[tokio::test]
async fn what_is_not_a_document_is_refused_and_a_settle_for_no_agent_tells_nobody() {
	let scratch = core();
	let core = &scratch.core;
	std::fs::create_dir_all(scratch.root.join("assets/x")).unwrap();
	std::fs::write(scratch.root.join("assets/x/bin.md"), [0u8, 159, 146, 150]).unwrap();
	let refused = core.call("document.open", json!({ "url": "assets/x/bin.md" }), core.person()).await.expect_err("not text");
	assert!(refused.message.contains("not a text file"), "{}", refused.message);
	let gone = core.call("document.open", json!({ "url": "assets/x/none.md" }), core.person()).await.expect_err("gone");
	assert!(gone.message.contains("gone"), "{}", gone.message);
	let settled = call(core, "document.settle", json!({ "url": "assets/x/a.md", "agent": "nobody", "accept": true })).await;
	assert_eq!(settled["told"], false);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_write_an_agent_said_it_made_is_kept_under_that_agent() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "file.write", json!({ "url": "assets/notes/draft.md", "content": "a\n" })).await;
	call(core, "document.open", json!({ "url": "assets/notes/draft.md" })).await;
	std::fs::write(scratch.root.join("assets/notes/draft.md"), "a\nb\n").unwrap();
	// its runtime says it wrote the file, just after the watcher saw it
	core.agents.wrote.lock().insert("assets/notes/draft.md".into(), ("ada".into(), Some("u3".into()), crate::now()));
	let mut by = serde_json::Value::Null;
	for _ in 0..30 {
		tokio::time::sleep(Duration::from_millis(100)).await;
		let history = call(core, "document.history", json!({ "url": "assets/notes/draft.md" })).await;
		if history[0]["why"] == "a write from outside" {
			by = history[0]["caller"].clone();
			break;
		}
	}
	assert_eq!((by["kind"].as_str(), by["id"].as_str(), by["turn"].as_str()), (Some("agent"), Some("ada"), Some("u3")));
	let read = call(core, "document.read", json!({ "url": "assets/notes/draft.md" })).await;
	assert_eq!(read["by"]["id"], "ada");
}
