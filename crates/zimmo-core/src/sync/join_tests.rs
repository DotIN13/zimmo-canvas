//! A machine that joins brings its deck with it (spec B.7), from end to end: cores with decks of
//! their own signing in to one account, and what every machine and the cloud hold afterwards.
//! Each test pins one row of the spec's table; it fails when that rule is broken.

use crate::Caller;
use crate::sync::tests::{Running, cloud, machine, until};
use crate::testing::{Scratch, call, core, reopen};
use crate::{Core, now};
use serde_json::{Value, json};
use std::sync::Arc;

/// Signs a core that already holds things in to the account, so it joins the account's deck.
async fn join(run: &Running, core: &Arc<Core>, name: &str) {
	crate::sync::line::start(core.clone());
	let status = call(core, "sync.signin", json!({ "cloud": run.address, "name": name })).await;
	let code = status["code"]["code"].as_str().expect("a code").to_string();
	run.cloud.accounts.approve(&run.account, &code, now()).map_err(|p| p.text()).expect("approved");
	let core = core.clone();
	until("the machine is signed in and caught up", || core.sync.status(&core)["state"] == "in-sync").await;
}

async fn note(core: &Arc<Core>, canvas: &str, name: &str, content: &str) {
	call(core, "canvas.insert", json!({ "canvas": canvas, "item": { "type": "note", "name": name, "content": content, "x": 0, "y": 0 } })).await;
}

fn pen(core: &Arc<Core>, canvas: &str) -> Value {
	core.canvases.pen(core, canvas).unwrap_or(Value::Null)
}

/// Waits until both machines are level with the cloud and hold the same Home and the same of
/// each canvas named.
async fn level(a: &Scratch, b: &Scratch, canvases: &[&str]) {
	let (one, other) = (a.core.clone(), b.core.clone());
	let names: Vec<String> = canvases.iter().map(|name| name.to_string()).chain(["home".to_string()]).collect();
	until("both machines hold the same deck", move || {
		let in_sync = |core: &Arc<Core>| core.sync.status(core)["state"] == "in-sync";
		in_sync(&one) && in_sync(&other) && names.iter().all(|name| !pen(&one, name).is_null() && pen(&one, name) == pen(&other, name))
	})
	.await;
}

/// The group each canvas's tile stands in on a machine's Home, by canvas.
fn tiles(core: &Arc<Core>) -> Vec<(String, String)> {
	let home = pen(core, "home");
	let mut found = vec![];
	for group in home["children"].as_array().into_iter().flatten() {
		for tile in group["children"].as_array().into_iter().flatten() {
			if let Some(canvas) = tile["url"].as_str().and_then(|url| url.strip_prefix("#canvas/")) {
				found.push((canvas.to_string(), group["name"].as_str().unwrap_or_default().to_string()));
			}
		}
	}
	found.sort();
	found
}

fn told(core: &Arc<Core>, title: &str) -> Vec<Value> {
	crate::notifications::all(core).into_iter().map(Value::Object).filter(|one| one["title"].as_str().is_some_and(|said| said.contains(title))).collect()
}

fn in_trash(scratch: &Scratch, ends_with: &str) -> bool {
	std::fs::read_dir(scratch.root.join(".zc/trash")).expect("the trash").flatten().any(|entry| entry.file_name().to_string_lossy().ends_with(ends_with))
}

fn kept(scratch: &Scratch) -> Value {
	serde_json::from_slice(&std::fs::read(scratch.root.join(".zc/sync/state.json")).expect("state.json")).expect("as JSON")
}

#[tokio::test(flavor = "multi_thread")]
async fn a_machine_with_canvases_of_its_own_joins_and_every_machine_holds_every_canvas_with_its_tile() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	call(&mac.core, "canvas.create", json!({ "title": "Launch plan" })).await;
	note(&mac.core, "launch-plan", "First", "from the Mac").await;

	// the laptop was used before it was signed in: two canvases of its own, one in a group of its own
	let laptop = core();
	call(&laptop.core, "canvas.create", json!({ "title": "Ideas", "group": "Work" })).await;
	note(&laptop.core, "ideas", "Spark", "from the laptop").await;
	call(&laptop.core, "canvas.create", json!({ "title": "Sketches" })).await;
	note(&laptop.core, "sketches", "Line", "drawn on the laptop").await;
	let before = call(&laptop.core, "sync.status", json!({})).await;
	assert_eq!((before["state"].as_str(), before["name"].as_str()), (Some("off"), None), "no deck of an account before signing in");

	join(&run, &laptop.core, "Laptop").await;
	level(&mac, &laptop, &["launch-plan", "ideas", "sketches"]).await;

	// one deck: the account's is the first machine's, and the laptop says it is in that one
	let status = call(&laptop.core, "sync.status", json!({})).await;
	assert_eq!((status["deck"].as_str(), status["name"].as_str()), (Some(mac.core.deck.id.as_str()), Some(mac.core.deck.name.as_str())));
	assert_ne!(laptop.core.deck.id, mac.core.deck.id, "the laptop's own deck had an id of its own");
	assert_eq!(status["problems"], json!([]), "nothing needs the person");
	// nothing was lost, renamed or put aside on either side
	for one in [&mac, &laptop] {
		assert_eq!(one.core.canvases.names(&one.core), ["ideas", "launch-plan", "sketches"]);
		assert_eq!(pen(&one.core, "ideas")["children"][0]["content"], "from the laptop");
		assert_eq!(pen(&one.core, "launch-plan")["children"][0]["content"], "from the Mac");
		// Home is the account's, with a tile for each canvas the laptop brought, in a group named as it stood
		assert_eq!(
			tiles(&one.core),
			[("ideas".to_string(), "Work".to_string()), ("launch-plan".to_string(), "New".to_string()), ("sketches".to_string(), "New".to_string())]
		);
	}
	assert!(!in_trash(&laptop, "ideas") && !in_trash(&laptop, "sketches"));
	// the cloud holds the same deck, and says so to its owner
	let mine = call(&mac.core, "sync.machines", json!({})).await;
	assert_eq!(mine["machines"].as_array().map(Vec::len), Some(2));
	assert_eq!(
		mine["deck"]["canvases"],
		json!([
			{ "name": "ideas", "title": "Ideas", "items": 1, "group": "Work" },
			{ "name": "launch-plan", "title": "Launch plan", "items": 1, "group": "New" },
			{ "name": "sketches", "title": "Sketches", "items": 1, "group": "New" }
		]),
		"each with the group its tile stands in on Home"
	);
	// the person is told once what the join did, on the machine that joined and on the other
	for one in [&mac, &laptop] {
		let core = one.core.clone();
		until("the join is told", || told(&core, "joined your deck").len() == 1).await;
		let said = told(&one.core, "joined your deck").remove(0);
		assert_eq!(
			(said["title"].as_str(), said["kind"].as_str(), said["where"].as_str()),
			(Some("Laptop joined your deck"), Some("info"), Some("#canvas/home"))
		);
		assert_eq!(said["text"], "2 canvases it held were added.");
	}
	// the join is settled: nothing of it is kept
	assert!(kept(&laptop)["joining"].is_null() && laptop.core.sync.joining.lock().is_none());
	// and from here it is a machine like any other
	note(&mac.core, "ideas", "Reply", "added on the Mac").await;
	let core = laptop.core.clone();
	until("the laptop's canvas takes the Mac's change", || pen(&core, "ideas").to_string().contains("added on the Mac")).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_first_machine_of_an_account_brings_its_deck_and_is_told_nothing() {
	let run = cloud().await;
	let mac = core();
	call(&mac.core, "canvas.create", json!({ "title": "Launch plan" })).await;
	note(&mac.core, "launch-plan", "First", "from the Mac").await;
	join(&run, &mac.core, "Mac").await;
	let core = mac.core.clone();
	until("its canvas is in the cloud", || core.sync.ledger.lock().knows("canvas/launch-plan") && core.sync.status(&core)["state"] == "in-sync").await;
	// its deck became the account's, as it was: nothing merged, nothing to say
	let mine = call(&mac.core, "sync.machines", json!({})).await;
	assert_eq!((mine["deck"]["id"].as_str(), mine["deck"]["canvases"][0]["title"].as_str()), (Some(mac.core.deck.id.as_str()), Some("Launch plan")));
	assert!(told(&mac.core, "joined").is_empty());
	assert!(kept(&mac)["joining"].is_null());
	assert_eq!(tiles(&mac.core), [("launch-plan".to_string(), "New".to_string())]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_canvas_and_a_card_made_apart_under_a_taken_name_are_kept_beside_and_what_showed_them_still_does() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	call(&mac.core, "canvas.create", json!({ "title": "Launch plan" })).await;
	note(&mac.core, "launch-plan", "First", "from the Mac").await;
	call(&mac.core, "card.create", json!({ "title": "Pricing" })).await;
	call(
		&mac.core,
		"canvas.insert",
		json!({ "canvas": "launch-plan", "item": { "type": "card", "name": "Shown", "url": "#card/pricing", "x": 0, "y": 300, "width": 300, "height": 200 } }),
	)
	.await;
	let mac_page = std::fs::read_to_string(mac.root.join("cards/pricing/index.html")).expect("the Mac's card");
	let mac_plan = pen(&mac.core, "launch-plan");

	// the laptop, apart, made a canvas and a card of the same names, and a canvas that points at both
	let laptop = core();
	call(&laptop.core, "canvas.create", json!({ "title": "Launch plan", "group": "Work" })).await;
	note(&laptop.core, "launch-plan", "First", "from the laptop").await;
	call(&laptop.core, "card.create", json!({ "title": "Pricing" })).await;
	let page = laptop.root.join("cards/pricing/index.html");
	std::fs::write(&page, "<!doctype html><title>Pricing</title><p>the laptop's prices</p>\n").expect("written");
	laptop.core.cards.files_changed(&laptop.core, "pricing", &Caller::agent("ada", Some("t1".into()))).expect("taken in");
	call(&laptop.core, "state.set", json!({ "url": "#card/pricing", "key": "seats", "value": 12 })).await;
	call(
		&laptop.core,
		"canvas.insert",
		json!({ "canvas": "launch-plan", "item": { "type": "card", "name": "Shown", "url": "#card/pricing", "x": 0, "y": 300, "width": 300, "height": 200 } }),
	)
	.await;
	call(&laptop.core, "canvas.create", json!({ "title": "Index" })).await;
	call(
		&laptop.core,
		"canvas.insert",
		json!({ "canvas": "index", "item": { "type": "link", "name": "To the plan", "href": "#canvas/launch-plan", "label": "Plan", "x": 0, "y": 0 } }),
	)
	.await;
	call(
		&laptop.core,
		"canvas.insert",
		json!({ "canvas": "index", "item": { "type": "note", "name": "See", "content": "see the first note", "x": 0, "y": 100,
			"links": [{ "href": "#item/launch-plan/first", "label": "the note" }, { "href": "https://example.org", "label": "elsewhere" }] } }),
	)
	.await;
	call(
		&laptop.core,
		"canvas.insert",
		json!({ "canvas": "index", "item": { "type": "card", "name": "State", "url": "#card/pricing/state/seats", "x": 0, "y": 200, "width": 200, "height": 100 } }),
	)
	.await;
	let made = call(&laptop.core, "canvas.history", json!({ "canvas": "launch-plan" })).await.as_array().map(Vec::len).unwrap_or(0);
	assert!(made >= 2, "the laptop's canvas has a history of its own");

	join(&run, &laptop.core, "Laptop").await;
	level(&mac, &laptop, &["launch-plan", "launch-plan-2", "index"]).await;
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("both cards are on both machines", || [&a, &b].iter().all(|core| core.cards.exists(core, "pricing") && core.cards.exists(core, "pricing-2"))).await;

	for one in [&mac, &laptop] {
		let core = &one.core;
		// the account's keep their names, untouched
		assert_eq!(pen(core, "launch-plan"), mac_plan, "the account's canvas is as it was");
		assert_eq!(std::fs::read_to_string(one.root.join("cards/pricing/index.html")).expect("the account's card"), mac_page);
		// the laptop's are kept under the next free names, whole
		let beside = pen(core, "launch-plan-2");
		assert_eq!(beside["name"], "Launch plan (from Laptop)", "its title says where it came from");
		assert_eq!(beside["children"][0]["content"], "from the laptop");
		assert!(std::fs::read_to_string(one.root.join("cards/pricing-2/index.html")).expect("the laptop's card").contains("the laptop's prices"));
		assert!(std::fs::read_to_string(one.root.join("cards/pricing-2/state.json")).expect("its state").contains("12"));
		// what the laptop's canvases showed, they still show: every reference follows the new names
		assert_eq!(beside["children"][1]["url"], "#card/pricing-2");
		let index = pen(core, "index");
		assert_eq!(index["children"][0]["href"], "#canvas/launch-plan-2");
		assert_eq!(
			index["children"][1]["links"],
			json!([{ "href": "#item/launch-plan-2/first", "label": "the note" }, { "href": "https://example.org", "label": "elsewhere" }])
		);
		assert_eq!(index["children"][2]["url"], "#card/pricing-2/state/seats");
		// each has its tile: the account's where it was, the laptop's in the group it stood in
		assert_eq!(
			tiles(core),
			[("index".to_string(), "New".to_string()), ("launch-plan".to_string(), "New".to_string()), ("launch-plan-2".to_string(), "Work".to_string())]
		);
	}
	// its history came with it, and the rename is one more change, by the core
	let history = call(&laptop.core, "canvas.history", json!({ "canvas": "launch-plan-2" })).await;
	let revisions = history.as_array().expect("revisions");
	assert!(revisions.len() > made, "what was done before is still there: {history}");
	assert!(revisions.iter().any(|r| r["summary"] == "Kept beside the account's" && r["caller"]["kind"] == "core"), "{history}");
	assert!(history.to_string().contains("\"you\""), "{history}");
	// nothing went to the trash, and nothing is a problem
	assert!(!in_trash(&laptop, "launch-plan") && !in_trash(&laptop, "pricing"));
	assert_eq!(laptop.core.sync.status(&laptop.core)["problems"], json!([]));
	// the person is told in counts and names, and the notification opens the canvas kept beside
	let said = told(&laptop.core, "joined your deck");
	assert_eq!(said.len(), 1, "{said:?}");
	assert_eq!(said[0]["where"], "#canvas/launch-plan-2");
	assert_eq!(
		said[0]["text"],
		"2 canvases it held were added. Launch plan was already in your deck, so the one it held is kept as Launch plan (from Laptop). 1 more was kept the same way."
	);
	// the cloud lists both, by their titles
	let mine = call(&laptop.core, "sync.machines", json!({})).await;
	let titles: Vec<&str> = mine["deck"]["canvases"].as_array().expect("canvases").iter().filter_map(|one| one["title"].as_str()).collect();
	assert_eq!(titles, ["Index", "Launch plan", "Launch plan (from Laptop)"]);
	assert_eq!(mine["deck"]["cards"], 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_empty_canvas_of_a_taken_name_goes_to_the_trash_and_nobody_is_told() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	call(&mac.core, "canvas.create", json!({ "title": "Notes" })).await;
	note(&mac.core, "notes", "First", "from the Mac").await;
	let laptop = core();
	call(&laptop.core, "canvas.create", json!({ "title": "Notes" })).await;

	join(&run, &laptop.core, "Laptop").await;
	level(&mac, &laptop, &["notes"]).await;
	for one in [&mac, &laptop] {
		assert_eq!(one.core.canvases.names(&one.core), ["notes"], "nothing is kept beside");
		assert_eq!(pen(&one.core, "notes")["children"][0]["content"], "from the Mac");
		assert_eq!(tiles(&one.core), [("notes".to_string(), "New".to_string())]);
		assert!(told(&one.core, "joined").is_empty(), "nobody is told");
	}
	assert!(in_trash(&laptop, "notes"), "the empty one waits in the trash");
	assert_eq!(laptop.core.sync.status(&laptop.core)["problems"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_join_cut_short_by_a_restart_finishes_the_same() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	call(&mac.core, "canvas.create", json!({ "title": "Launch plan" })).await;
	note(&mac.core, "launch-plan", "First", "from the Mac").await;

	// the laptop's join was cut after its own Home gave way to the account's and before the
	// account's arrived: where its tiles stood is in state.json, and its Home is in the trash
	let laptop = core();
	call(&laptop.core, "canvas.create", json!({ "title": "Ideas", "group": "Work" })).await;
	note(&laptop.core, "ideas", "Spark", "from the laptop").await;
	laptop.core.stop().await;
	std::fs::create_dir_all(laptop.root.join(".zc/sync")).expect("its folder");
	let noted = json!({ "on": false, "deck": mac.core.deck.id, "joining": { "met": true, "late": false, "beside": [], "stood": { "ideas": "Work" } } });
	std::fs::write(laptop.root.join(".zc/sync/state.json"), noted.to_string()).expect("written");
	std::fs::remove_file(laptop.root.join("home.pen")).expect("its Home");
	std::fs::remove_file(laptop.root.join(".zc/home.loro")).expect("its Home's history");

	let again = reopen(&laptop);
	assert_eq!(again.sync.joining.lock().as_ref().map(|joining| joining.stood.get("ideas").cloned()), Some(Some("Work".to_string())), "read back");
	join(&run, &again, "Laptop").await;
	let (a, b) = (mac.core.clone(), again.clone());
	until("both hold the same Home, with the tile where it stood", || {
		let expected = [("ideas".to_string(), "Work".to_string()), ("launch-plan".to_string(), "New".to_string())];
		pen(&a, "home") == pen(&b, "home") && tiles(&a) == expected && pen(&a, "ideas") == pen(&b, "ideas") && !pen(&a, "ideas").is_null()
	})
	.await;
	assert_eq!(told(&again, "joined your deck").len(), 1);
	assert!(kept(&laptop)["joining"].is_null() && again.sync.joining.lock().is_none(), "settled, and dropped");
	assert_eq!(again.sync.status(&again)["problems"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_same_name_made_on_two_machines_while_apart_keeps_both() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	let laptop = machine(&run, "Laptop").await;
	call(&laptop.core, "sync.set", json!({ "on": false })).await;
	for (one, word) in [(&mac, "Mac"), (&laptop, "laptop")] {
		call(&one.core, "canvas.create", json!({ "title": "Ideas" })).await;
		note(&one.core, "ideas", "Spark", &format!("from the {word}")).await;
	}
	let core = mac.core.clone();
	until("the Mac's is in the cloud", || core.sync.ledger.lock().knows("canvas/ideas") && core.sync.status(&core)["state"] == "in-sync").await;
	call(&laptop.core, "sync.set", json!({ "on": true })).await;

	level(&mac, &laptop, &["ideas", "ideas-2"]).await;
	for one in [&mac, &laptop] {
		assert_eq!(pen(&one.core, "ideas")["children"][0]["content"], "from the Mac", "the one the cloud had first keeps the name");
		assert_eq!(pen(&one.core, "ideas-2")["children"][0]["content"], "from the laptop");
		assert_eq!(pen(&one.core, "ideas-2")["name"], "Ideas (from Laptop)");
		assert_eq!(tiles(&one.core), [("ideas".to_string(), "New".to_string()), ("ideas-2".to_string(), "New".to_string())], "one tile each");
	}
	let said = told(&laptop.core, "was made on two machines");
	assert_eq!(said.len(), 1, "{said:?}");
	assert_eq!((said[0]["title"].as_str(), said[0]["where"].as_str()), (Some("Ideas was made on two machines"), Some("#canvas/ideas-2")));
	assert_eq!(said[0]["text"], "Both are kept. The one made on Laptop is now Ideas (from Laptop).");
	assert!(!in_trash(&laptop, "ideas"));
	assert_eq!(laptop.core.sync.status(&laptop.core)["problems"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_machine_that_names_another_deck_is_told_and_joins_the_accounts() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	call(&mac.core, "canvas.create", json!({ "title": "Launch plan" })).await;
	let laptop = machine(&run, "Laptop").await;
	let core = laptop.core.clone();
	until("the canvas arrives", || core.canvases.exists(&core, "launch-plan") && core.sync.status(&core)["state"] == "in-sync").await;

	// the laptop's note of which deck is the account's is wrong (kept from another time): the
	// cloud refuses that deck, the laptop asks which is the account's, and joins it by itself
	laptop.core.stop().await;
	let mut state = kept(&laptop);
	state["deck"] = json!("anotherdeck1");
	std::fs::write(laptop.root.join(".zc/sync/state.json"), state.to_string()).expect("written");
	let again = reopen(&laptop);
	assert_eq!(again.sync.status(&again)["deck"], "anotherdeck1");
	crate::sync::line::start(again.clone());
	let core = again.clone();
	until("it is in the account's deck again", || {
		core.sync.status(&core)["state"] == "in-sync" && core.sync.status(&core)["deck"] == mac.core.deck.id.as_str()
	})
	.await;
	assert_eq!(kept(&laptop)["deck"], mac.core.deck.id.as_str());
	assert_eq!(again.sync.status(&again)["problems"], json!([]));
	// the account still has one deck, and what the laptop held of it merged change by change
	assert_eq!(run.cloud.accounts.deck_of(&run.account).map(|deck| deck.id), Some(mac.core.deck.id.clone()));
	assert_eq!(again.canvases.names(&again), ["launch-plan"]);
	assert!(!in_trash(&laptop, "launch-plan") && told(&again, "joined").is_empty());
	note(&again, "launch-plan", "Back", "after rejoining").await;
	let core = mac.core.clone();
	until("the Mac takes its change", || pen(&core, "launch-plan").to_string().contains("after rejoining")).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_showing_a_canvas_that_is_replaced_writes_nothing_into_the_one_that_arrives() {
	use zimmo_history::{CanvasHistory, Edit, Meta};
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	call(&mac.core, "canvas.create", json!({ "title": "Notes" })).await;
	note(&mac.core, "notes", "First", "from the Mac").await;
	let laptop = core();
	call(&laptop.core, "canvas.create", json!({ "title": "Notes" })).await;
	note(&laptop.core, "notes", "Mine", "from the laptop").await;

	// a page on the laptop shows its canvas: it holds a copy of that history, as its engine does
	let page = 7;
	let held = laptop.core.canvases.watch(&laptop.core, "notes", page, None).expect("followed");
	let mut copy = CanvasHistory::replica(&held).expect("the page's copy");
	let by = Meta { caller: json!({ "kind": "person", "id": "you" }), turn: None, time: now(), kind: "canvas".into(), summary: String::new(), details: None };
	let typed = |copy: &mut CanvasHistory, id: &str| {
		let had = copy.have();
		let fields = json!({ "type": "note", "content": "typed in the page" }).as_object().cloned().expect("fields");
		copy.edit(&[Edit::Insert { id: id.into(), parent: None, index: 0, fields }], &by).expect("an edit");
		copy.updates_since(Some(&had)).expect("its update")
	};

	join(&run, &laptop.core, "Laptop").await;
	level(&mac, &laptop, &["notes", "notes-2"]).await;
	let theirs = pen(&laptop.core, "notes");
	assert_eq!(theirs["children"][0]["content"], "from the Mac");

	// the page was told and has not opened the canvas again: what it sends from the copy that left is
	// refused, and the deck's canvas of that name is untouched
	let late = typed(&mut copy, "late");
	let refused = laptop.core.canvases.import(&laptop.core, "notes", &late, Some(page)).expect_err("not taken");
	assert_eq!(refused.code, "replaced");
	assert_eq!(pen(&laptop.core, "notes"), theirs);
	assert!(!pen(&laptop.core, "notes-2").to_string().contains("typed in the page"));

	// opened again, it follows the deck's canvas and changes it as any page does
	let held = laptop.core.canvases.watch(&laptop.core, "notes", page, None).expect("followed again");
	let mut copy = CanvasHistory::replica(&held).expect("a copy of the deck's canvas");
	let update = typed(&mut copy, "after");
	laptop.core.canvases.import(&laptop.core, "notes", &update, Some(page)).expect("taken");
	let core = mac.core.clone();
	until("the Mac takes the page's change", || pen(&core, "notes").to_string().contains("typed in the page")).await;
}

#[test]
fn what_a_join_has_done_is_written_and_read_back_whole() {
	use super::{Beside, Joining};
	let joining = Joining {
		met: true,
		late: false,
		beside: vec![Beside { kind: "canvas".into(), was: "ideas".into(), now: "ideas-2".into(), title: "Ideas (from Laptop)".into(), before: "Ideas".into() }],
		stood: [("ideas-2".to_string(), "Work".to_string())].into(),
	};
	assert_eq!(Joining::from_json(&joining.to_json()), Some(joining));
	assert_eq!(Joining::from_json(&json!(null)), None);
}
