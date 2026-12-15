use crate::api::Caller;
use crate::testing::{call, core};
use serde_json::{Value, json};

#[tokio::test]
async fn a_canvas_is_made_listed_and_gets_its_tile_on_home() {
	let scratch = core();
	let core = &scratch.core;
	let made = call(core, "canvas.create", json!({ "title": "Launch plan" })).await;
	assert_eq!(made["name"], "launch-plan");
	assert_eq!(made["title"], "Launch plan");
	assert_eq!(made["group"], "New");
	let listed = call(core, "canvas.list", json!({})).await;
	assert_eq!(listed.as_array().map(Vec::len), Some(1));
	let home = call(core, "home.read", json!({})).await;
	let tiles = home["children"][0]["children"].as_array().expect("the group New");
	assert_eq!(tiles[0]["url"], "#canvas/launch-plan");
}

#[tokio::test]
async fn items_go_in_change_move_and_go_out() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	let frame = call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "frame", "name": "Risks", "x": 0, "y": 0, "width": 400, "height": 300, "children": [{ "type": "text", "name": "Title", "content": "Risks" }] } })).await;
	assert_eq!(frame["id"], "risks");
	assert_eq!(frame["children"][0]["id"], "title");
	let note = call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "Risks", "content": "one" } })).await;
	assert_eq!(note["id"], "risks-2", "a taken id gets a number");
	let changed = call(core, "canvas.update", json!({ "canvas": "plan", "item": "risks-2", "set": { "content": "two", "x": 40 } })).await;
	assert_eq!(changed["content"], "two");
	call(core, "canvas.move", json!({ "canvas": "plan", "item": "risks-2", "parent": "risks", "index": 0 })).await;
	let read = call(core, "canvas.read", json!({ "canvas": "plan", "item": "risks" })).await;
	assert_eq!(read["children"][0]["id"], "risks-2");
	let shallow = call(core, "canvas.read", json!({ "canvas": "plan", "depth": 1 })).await;
	assert_eq!(shallow["children"][0]["childCount"], 2);
	call(core, "canvas.delete", json!({ "canvas": "plan", "item": "risks-2" })).await;
	let read = call(core, "canvas.read", json!({ "canvas": "plan", "item": "risks" })).await;
	assert_eq!(read["children"].as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn what_does_not_fit_is_refused_in_words() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	let error = core.call("canvas.insert", json!({ "canvas": "plan", "item": { "type": "widget" } }), core.person()).await.expect_err("no such type");
	assert_eq!(error.code, "bad-arguments");
	let error = core.call("canvas.read", json!({ "canvas": "nowhere" }), core.person()).await.expect_err("no such canvas");
	assert_eq!(error.code, "not-found");
	let error = core.call("canvas.insert", json!({ "canvas": "plan" }), core.person()).await.expect_err("no item");
	assert_eq!(error.code, "bad-arguments");
}

#[tokio::test]
async fn history_says_who_and_restores() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	let agent = Caller::agent("ada", Some("t1".into()));
	core.call("canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "First", "content": "one" } }), agent.clone())
		.await
		.expect("insert");
	let before = call(core, "canvas.history", json!({ "canvas": "plan" })).await;
	assert_eq!(before[0]["caller"]["kind"], "agent");
	assert_eq!(before[0]["turn"], "t1");
	call(core, "canvas.update", json!({ "canvas": "plan", "item": "first", "set": { "content": "two" } })).await;
	call(core, "canvas.restore", json!({ "canvas": "plan", "version": before[0]["version"] })).await;
	let read = call(core, "canvas.read", json!({ "canvas": "plan", "item": "first" })).await;
	assert_eq!(read["content"], "one");
}

#[tokio::test]
async fn the_pen_file_is_written_out_and_a_hand_edit_is_taken_in() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "First", "content": "one" } })).await;
	core.canvases.write_out(core, true);
	let file = scratch.root.join("canvases/plan/canvas.pen");
	let mut pen: Value = serde_json::from_slice(&std::fs::read(&file).expect("canvas.pen")).expect("JSON");
	assert_eq!(pen["children"][0]["content"], "one");
	assert!(scratch.root.join("canvases/plan/canvas.loro").exists());
	// the core's own write is not taken for a hand edit
	core.canvases.file_changed(core, "plan", &Caller::file("canvases/plan/canvas.pen")).expect("echo");
	let revisions = call(core, "canvas.history", json!({ "canvas": "plan" })).await.as_array().map(Vec::len);
	pen["children"][0]["content"] = json!("by hand");
	pen["children"].as_array_mut().expect("children").push(json!({ "type": "text", "content": "added" }));
	std::fs::write(&file, serde_json::to_vec_pretty(&pen).expect("JSON")).expect("write");
	core.canvases.file_changed(core, "plan", &Caller::file("canvases/plan/canvas.pen")).expect("taken in");
	let read = call(core, "canvas.read", json!({ "canvas": "plan" })).await;
	assert_eq!(read["children"][0]["content"], "by hand");
	assert_eq!(read["children"].as_array().map(Vec::len), Some(2));
	let after = call(core, "canvas.history", json!({ "canvas": "plan" })).await;
	assert_eq!(after.as_array().map(Vec::len), revisions.map(|n| n + 1));
	assert_eq!(after[0]["caller"]["kind"], "file");
}

/// The file on disk as JSON.
fn on_disk(file: &std::path::Path) -> Value {
	serde_json::from_slice(&std::fs::read(file).expect("canvas.pen")).expect("JSON")
}

fn contents(pen: &Value) -> Vec<String> {
	pen["children"].as_array().expect("children").iter().map(|item| item["content"].as_str().unwrap_or("").to_string()).collect()
}

#[tokio::test]
async fn a_hand_edit_from_an_older_file_keeps_what_changed_since() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "First", "content": "one" } })).await;
	core.canvases.write_out(core, true);
	let file = scratch.root.join("canvases/plan/canvas.pen");
	let mut pen = on_disk(&file);
	// an agent adds a note, not saved yet; meanwhile the older file is edited by hand
	core.call("canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "Second", "content": "two" } }), Caller::agent("ada", Some("t1".into()))).await.expect("insert");
	pen["children"][0]["content"] = json!("one, by hand");
	std::fs::write(&file, serde_json::to_vec_pretty(&pen).expect("JSON")).expect("write");
	core.canvases.file_changed(core, "plan", &Caller::file("canvases/plan/canvas.pen")).expect("taken in");
	let read = call(core, "canvas.read", json!({ "canvas": "plan" })).await;
	assert_eq!(contents(&read), ["one, by hand", "two"], "the agent's note stays");
	core.canvases.write_out(core, true);
	assert_eq!(contents(&on_disk(&file)), ["one, by hand", "two"]);
}

#[tokio::test]
async fn a_save_takes_in_an_outside_edit_before_it_writes() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "First", "content": "one" } })).await;
	core.canvases.write_out(core, true);
	let file = scratch.root.join("canvases/plan/canvas.pen");
	// edited by hand, and before the watcher sees it, a change comes in and the save runs
	let mut pen = on_disk(&file);
	pen["children"].as_array_mut().expect("children").push(json!({ "type": "note", "name": "By hand", "content": "hand" }));
	std::fs::write(&file, serde_json::to_vec_pretty(&pen).expect("JSON")).expect("write");
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "Second", "content": "two" } })).await;
	core.canvases.write_out(core, true);
	let mut saved = contents(&on_disk(&file));
	saved.sort();
	assert_eq!(saved, ["hand", "one", "two"], "the hand edit is not written over, and the change made meanwhile stays");
	// the watcher's late look finds the core's own write
	let revisions = call(core, "canvas.history", json!({ "canvas": "plan" })).await.as_array().map(Vec::len);
	core.canvases.file_changed(core, "plan", &Caller::file("canvases/plan/canvas.pen")).expect("echo");
	assert_eq!(call(core, "canvas.history", json!({ "canvas": "plan" })).await.as_array().map(Vec::len), revisions);
}

#[tokio::test]
async fn an_agent_writing_the_file_keeps_what_changed_since_and_the_change_is_its_own() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "First", "content": "one" } })).await;
	core.canvases.write_out(core, true);
	let ada = Caller::agent("ada", Some("t1".into()));
	let read = core.call("file.read", json!({ "url": "canvases/plan/canvas.pen" }), ada.clone()).await.expect("read");
	let mut pen: Value = serde_json::from_str(read["content"].as_str().expect("text")).expect("JSON");
	// the person adds a note while the agent works on the file it read
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "Mine", "content": "person" } })).await;
	pen["children"][0]["content"] = json!("one, by ada");
	core.call("file.write", json!({ "url": "canvases/plan/canvas.pen", "content": serde_json::to_string_pretty(&pen).expect("JSON") }), ada).await.expect("write");
	let read = call(core, "canvas.read", json!({ "canvas": "plan" })).await;
	assert_eq!(contents(&read), ["one, by ada", "person"]);
	let history = call(core, "canvas.history", json!({ "canvas": "plan" })).await;
	assert_eq!(history[0]["caller"]["id"], "ada");
}

#[tokio::test]
async fn a_file_that_is_not_a_canvas_is_never_written_over() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "First", "content": "one" } })).await;
	core.canvases.write_out(core, true);
	let file = scratch.root.join("canvases/plan/canvas.pen");
	let good = on_disk(&file);
	std::fs::write(&file, "{ \"children\": [ half typed").expect("write");
	assert!(core.canvases.file_changed(core, "plan", &Caller::file("canvases/plan/canvas.pen")).is_err(), "refused in words");
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "Second", "content": "two" } })).await;
	core.canvases.write_out(core, true);
	assert!(std::fs::read_to_string(&file).expect("file").contains("half typed"), "left as the person left it");
	// finished by hand: taken in, and saved with what came meanwhile
	let mut done = good.clone();
	done["children"][0]["content"] = json!("one, finished");
	std::fs::write(&file, serde_json::to_vec_pretty(&done).expect("JSON")).expect("write");
	core.canvases.file_changed(core, "plan", &Caller::file("canvases/plan/canvas.pen")).expect("taken in");
	core.canvases.write_out(core, true);
	assert_eq!(contents(&on_disk(&file)), ["one, finished", "two"]);
}

#[tokio::test]
async fn a_page_gets_what_it_is_missing_and_its_own_changes_reach_the_core() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	let (page, mut inbox, _) = core.sockets.add();
	let all = core.canvases.watch(core, "plan", page, None).expect("watch");
	let mut replica = zimmo_history::CanvasHistory::replica(&all).expect("a replica");
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "name": "First", "content": "one" } })).await;
	let zimmo_logic::page::Outgoing::Binary(bytes) = inbox.try_recv().expect("an update for the page") else { panic!("binary") };
	let (kind, name, update) = zimmo_logic::page::unframe(&bytes).expect("a frame");
	assert_eq!((kind, name), (zimmo_logic::page::UPDATE, "plan"));
	replica.import(update).expect("import");
	assert_eq!(replica.pen()["children"][0]["content"], "one");
	// the page's own change
	let me = zimmo_history::Meta { caller: core.person().to_json(), turn: None, time: 5, kind: "canvas".into(), summary: String::new(), details: None };
	replica.edit(&[zimmo_history::Edit::Set { id: "first".into(), key: "content".into(), value: Some(json!("mine")) }], &me).expect("edit");
	let out = replica.take_outgoing().expect("something to send");
	core.canvases.import(core, "plan", &out, Some(page)).expect("the core takes it");
	assert!(inbox.try_recv().is_err(), "a page never gets its own update back");
	let read = call(core, "canvas.read", json!({ "canvas": "plan", "item": "first" })).await;
	assert_eq!(read["content"], "mine");
}

#[tokio::test]
async fn a_frame_inserted_with_placed_children_keeps_their_places() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	let placed = json!({ "type": "frame", "id": "diagram", "width": 400, "height": 300, "children": [{ "type": "text", "id": "title", "x": 20, "y": 20, "content": "Layers" }, { "type": "frame", "id": "row", "layout": "horizontal", "x": 20, "y": 80, "children": [{ "type": "text", "content": "a" }] }] });
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": placed })).await;
	let read = call(core, "canvas.read", json!({ "canvas": "plan", "item": "diagram" })).await;
	assert_eq!(read["layout"], "none", "children that say where they go stay there");
	assert_eq!(read["children"][1]["layout"], "horizontal", "a frame that names its layout keeps it");
	// a frame of children with no places is pen's row, as before
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "frame", "id": "flow", "children": [{ "type": "text", "content": "b" }] } })).await;
	assert_eq!(call(core, "canvas.read", json!({ "canvas": "plan", "item": "flow" })).await.get("layout"), None);
}

#[tokio::test]
async fn a_camera_is_set_as_the_schema_says() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "workspace.update", json!({ "set": { "camera": { "canvas": "plan", "x": 100, "y": -50, "zoom": 0.6 } } })).await;
	let workspace = call(core, "workspace.read", json!({})).await;
	assert_eq!(workspace["desktops"]["#canvas/plan"]["camera"], json!({ "x": 100.0, "y": -50.0, "zoom": 0.6 }));
	let refused = core
		.call("workspace.update", json!({ "set": { "camera": { "canvas": "plan", "x": 1 } } }), core.person())
		.await
		.expect_err("a camera needs x, y and zoom");
	assert!(refused.message.contains("{ canvas, x, y, zoom }"), "{}", refused.message);
}

#[tokio::test]
async fn words_under_another_name_are_refused_with_the_name_pen_reads() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	let said =
		|item: Value| async move { core.call("canvas.insert", json!({ "canvas": "plan", "item": item }), core.person()).await.expect_err("refused").message };
	assert!(said(json!({ "type": "text", "text": "Hello" })).await.contains("content"));
	assert!(said(json!({ "type": "frame", "children": [{ "type": "rectangle", "text": "Box" }] })).await.contains("draws no words"));
	assert!(said(json!({ "type": "rectangle", "radius": 8 })).await.contains("cornerRadius"));
	// a link item's label is its words
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "link", "href": "#canvas/plan", "label": "Back" } })).await;
}

#[tokio::test]
async fn removing_a_canvas_while_naming_an_item_is_refused() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	let refused = core.call("canvas.remove", json!({ "canvas": "plan", "item": "diagram" }), core.person()).await.expect_err("an item is canvas.delete's");
	assert!(refused.message.contains("canvas.delete"), "{}", refused.message);
	assert_eq!(call(core, "canvas.list", json!({})).await.as_array().map(Vec::len), Some(1), "the canvas is still there");
}

#[tokio::test]
async fn a_trashed_canvas_comes_back_with_its_history_and_its_tile_where_it_stood() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "One", "group": "Work" })).await;
	call(core, "canvas.create", json!({ "title": "Plan", "group": "Work" })).await;
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "rectangle", "id": "box", "x": 0, "y": 0, "width": 50, "height": 50 } })).await;
	let tile_of = |home: &Value| {
		home["children"]
			.as_array()
			.unwrap()
			.iter()
			.find(|g| g["name"] == "Work")
			.and_then(|g| g["children"].as_array().unwrap().iter().find(|t| t["url"] == "#canvas/plan"))
			.cloned()
	};
	let before = tile_of(&call(core, "home.read", json!({})).await).expect("a tile in Work");
	call(core, "canvas.remove", json!({ "canvas": "plan" })).await;
	assert_eq!(call(core, "canvas.list", json!({})).await.as_array().map(Vec::len), Some(1));
	assert!(tile_of(&call(core, "home.read", json!({})).await).is_none(), "its tile went with it");
	let back = call(core, "canvas.untrash", json!({ "canvas": "plan" })).await;
	assert_eq!((back["title"].as_str(), back["group"].as_str()), (Some("Plan"), Some("Work")));
	let after = tile_of(&call(core, "home.read", json!({})).await).expect("its tile is back in Work");
	assert_eq!((&after["x"], &after["y"]), (&before["x"], &before["y"]), "where it stood");
	assert!(call(core, "canvas.read", json!({ "canvas": "plan" })).await["children"].as_array().unwrap().iter().any(|item| item["id"] == "box"));
	assert!(!core.deck.canvases().join("plan").join("home-tile.json").exists(), "the note of where it stood is gone");
	// nothing left in the trash under that name, and a name taken again is not overwritten
	assert!(core.call("canvas.untrash", json!({ "canvas": "plan" }), core.person()).await.is_err());
}

#[tokio::test]
async fn an_arrow_is_an_item_the_core_draws_and_a_link_shown_as_an_arrow_is_refused() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 100, "height": 60 } })).await;
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "rectangle", "id": "b", "x": 300, "y": 0, "width": 100, "height": 60 } })).await;
	// an agent writes the ends alone; the core draws the line into the path, in pen's own fields
	let arrow = call(
		core,
		"canvas.insert",
		json!({ "canvas": "plan", "item": { "type": "path", "id": "x", "metadata": { "type": "arrow", "start": { "item": "a" }, "end": { "item": "b" } } } }),
	)
	.await;
	assert_eq!((arrow["x"].clone(), arrow["stroke"].clone()), (json!(98.5), json!("#64748b")));
	assert!(arrow["geometry"].as_str().unwrap().starts_with("M1.5 "));
	// moving what it joins draws it again, with the same change
	call(core, "canvas.update", json!({ "canvas": "plan", "item": "b", "set": { "y": 300 } })).await;
	let moved = call(core, "canvas.read", json!({ "canvas": "plan", "item": "x" })).await;
	assert_ne!(moved["geometry"], arrow["geometry"]);
	// it is a link from the first to the second in the index
	let out = call(core, "link.outgoing", json!({ "item": "#item/plan/a" })).await;
	assert_eq!(out, json!([{ "href": "#item/plan/b", "label": "", "show": "arrow" }]));
	let incoming = call(core, "link.incoming", json!({ "url": "#item/plan/b" })).await;
	assert!(incoming.to_string().contains("#item/plan/a"), "{incoming}");
	// a link shown as an arrow is refused, with the arrow item's shape in the answer
	let refused =
		core.call("canvas.update", json!({ "canvas": "plan", "item": "a", "set": { "links": [{ "href": "b", "show": "arrow" }] } }), core.person()).await;
	let why = format!("{refused:?}");
	assert!(why.contains("\\\"type\\\": \\\"arrow\\\""), "{why}");
}

#[tokio::test]
async fn an_old_file_s_arrow_links_become_arrow_items_when_its_canvas_is_opened() {
	let scratch = core();
	let core = &scratch.core;
	std::fs::create_dir_all(scratch.root.join("canvases/old")).unwrap();
	std::fs::write(
		scratch.root.join("canvases/old/canvas.pen"),
		serde_json::to_vec(&json!({ "version": "2.26", "children": [
			{ "type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 100, "height": 60, "links": [{ "href": "b", "label": "feeds", "show": "arrow" }] },
			{ "type": "rectangle", "id": "b", "x": 300, "y": 0, "width": 100, "height": 60 }
		] }))
		.unwrap(),
	)
	.unwrap();
	let read = core.canvases.pen(core, "old").expect("the old canvas opens");
	let ids: Vec<&str> = read["children"].as_array().unwrap().iter().map(|item| item["id"].as_str().unwrap()).collect();
	assert_eq!(ids, ["a", "a-to-b", "b"], "just above its source");
	assert_eq!(read["children"][0].get("links"), None);
	assert_eq!(read["children"][1]["metadata"]["label"], json!("feeds"));
	assert!(read["children"][1]["geometry"].is_string(), "baked in the same change");
	let revisions = core.canvases.revisions(core, "old", 1).unwrap();
	assert_eq!(revisions[0].summary, "arrows become items");
}
