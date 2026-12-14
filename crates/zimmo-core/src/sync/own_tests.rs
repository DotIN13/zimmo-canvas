//! The person's own on the line, from end to end: settings, the workspace, notifications, an
//! app's state, and the review asked for when a card's code merged from two machines.

use crate::Caller;
use crate::sync::tests::{cloud, machine, until};
use crate::testing::call;
use serde_json::{Value, json};
use std::time::Duration;

/// Signs a core that already holds things in to the cloud, to join a deck there.
async fn join(run: &crate::sync::tests::Running, scratch: &crate::testing::Scratch, name: &str, deck: &str) {
	crate::sync::line::start(scratch.core.clone());
	call(&scratch.core, "sync.set", json!({ "deck": deck })).await;
	let status = call(&scratch.core, "sync.signin", json!({ "cloud": run.address, "name": name })).await;
	let code = status["code"]["code"].as_str().expect("a code").to_string();
	run.cloud.accounts.approve(&run.account, &code, crate::now()).map_err(|p| p.text()).expect("approved");
	let core = scratch.core.clone();
	until("the machine is signed in and caught up", || core.sync.status(&core)["state"] == "in-sync").await;
}

fn notifications(core: &crate::Core) -> Vec<Value> {
	crate::notifications::all(core).into_iter().map(Value::Object).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_persons_settings_follow_them_and_a_machines_own_stay() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	call(&mac.core, "settings.update", json!({ "set": { "theme": "dark", "quiet": { "from": "22:00", "to": "07:00" }, "shortcuts": { "search": "mod+k" } } }))
		.await;
	call(&mac.core, "filesystem.update", json!({ "url": "file:///Users/ada/Documents" })).await;

	// the laptop had a theme of its own: joining the deck, the person's settings in the cloud stand
	let laptop = crate::testing::core();
	call(&laptop.core, "settings.update", json!({ "set": { "theme": "light", "language": "fr" } })).await;
	join(&run, &laptop, "Laptop", &mac.core.deck.id).await;
	let core = laptop.core.clone();
	until("the settings arrive", || crate::settings::read(&core)["theme"] == "dark").await;
	let settings = crate::settings::read(&laptop.core);
	assert_eq!(settings["quiet"], json!({ "from": "22:00", "to": "07:00" }));
	assert_eq!(settings["shortcuts"]["search"], "mod+k");
	assert_eq!(settings["filesystem"], json!([]), "a folder of the Mac's is not the laptop's");

	// each adds a shortcut and one changes the accent: both machines end with all of it
	call(&laptop.core, "settings.update", json!({ "set": { "shortcuts": { "home": "mod+h" }, "accent": "#3366ff" } })).await;
	call(&mac.core, "settings.update", json!({ "set": { "shortcuts": { "new": "mod+n" } } })).await;
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("both hold every shortcut", || {
		let (one, other) = (crate::settings::read(&a), crate::settings::read(&b));
		one["shortcuts"] == other["shortcuts"]
			&& one["shortcuts"] == json!({ "search": "mod+k", "home": "mod+h", "new": "mod+n" })
			&& one["accent"] == "#3366ff"
	})
	.await;
	assert_eq!(crate::settings::read(&mac.core)["filesystem"], json!(["file:///Users/ada/Documents"]));
	// level, with nothing going back and forth
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("nothing is left to send", || a.sync.status(&a)["state"] == "in-sync" && b.sync.status(&b)["state"] == "in-sync").await;
	let number = mac.core.sync.ledger.lock().number;
	tokio::time::sleep(Duration::from_millis(900)).await;
	assert_eq!(mac.core.sync.ledger.lock().number, number, "settings at rest send nothing");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_workspace_is_where_the_person_left_it_on_the_other_machine() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	call(&mac.core, "canvas.create", json!({ "title": "Plan" })).await;
	let core = laptop.core.clone();
	until("the canvas arrives", || core.canvases.exists(&core, "plan")).await;

	call(&mac.core, "workspace.update", json!({ "set": { "camera": { "canvas": "plan", "x": 120.0, "y": -40.5, "zoom": 2 } } })).await;
	call(&mac.core, "desktop.show", json!({ "canvas": "plan" })).await;
	mac.core.workspace.write_out(&mac.core, true);
	let core = laptop.core.clone();
	until("the camera and the desktop in front arrive", || {
		let workspace = core.workspace.read(&core);
		workspace["desktop"] == "#canvas/plan" && workspace["desktops"]["#canvas/plan"]["camera"] == json!({ "x": 120, "y": -40.5, "zoom": 2 })
	})
	.await;

	// the laptop moves the camera of another desktop: the Mac keeps its own and gains that one
	call(&laptop.core, "workspace.update", json!({ "set": { "camera": { "canvas": "home", "x": 5, "y": 6, "zoom": 1 } } })).await;
	laptop.core.workspace.write_out(&laptop.core, true);
	let core = mac.core.clone();
	until("the Mac gains the laptop's camera", || {
		let desktops = core.workspace.read(&core)["desktops"].clone();
		desktops["#canvas/home"]["camera"] == json!({ "x": 5, "y": 6, "zoom": 1 }) && desktops["#canvas/plan"]["camera"]["zoom"] == 2
	})
	.await;
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("nothing is left to send", || a.sync.status(&a)["state"] == "in-sync" && b.sync.status(&b)["state"] == "in-sync").await;
	a.workspace.write_out(&a, true);
	b.workspace.write_out(&b, true);
	let number = mac.core.sync.ledger.lock().number;
	tokio::time::sleep(Duration::from_millis(900)).await;
	assert_eq!(mac.core.sync.ledger.lock().number, number, "a workspace at rest sends nothing");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_notification_is_in_the_center_of_every_machine_and_answered_once() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	// the laptop had something waiting before it joined: it is still there after, and reaches the Mac
	let laptop = crate::testing::core();
	let early = json!({ "kind": "info", "title": "Written on the laptop", "where": "#canvas/home" });
	laptop.core.call("notify.send", early, Caller::agent("bo", None)).await.expect("sent");
	let asked = json!({
		"kind": "ask", "title": "Warm or cool?", "where": "#canvas/home", "key": "hero",
		"answers": [{ "id": "warm", "label": "Warm", "main": true }, { "id": "cool", "label": "Cool" }]
	});
	let sent = mac.core.call("notify.send", asked, Caller::app("#app/budget", None)).await.expect("sent");
	let id = sent["id"].as_str().expect("its id").to_string();
	assert_eq!(crate::notifications::get(&mac.core, &id).expect("kept")["machine"], json!(mac.core.sync.machine_id()));

	join(&run, &laptop, "Laptop", &mac.core.deck.id).await;
	let core = laptop.core.clone();
	let there = id.clone();
	until("the question is in the laptop's center", || crate::notifications::get(&core, &there).is_some()).await;
	assert!(notifications(&laptop.core).iter().any(|one| one["title"] == "Written on the laptop"), "what waited on the laptop is kept");
	let core = mac.core.clone();
	until("the laptop's own reaches the Mac", || notifications(&core).iter().any(|one| one["title"] == "Written on the laptop")).await;

	// answered on the laptop: it stops waiting on the Mac, with the answer and who gave it
	call(&laptop.core, "notify.answer", json!({ "id": id, "answer": "cool" })).await;
	let core = mac.core.clone();
	let there = id.clone();
	until("the answer reaches the Mac", || crate::notifications::get(&core, &there).is_some_and(|one| one["state"] == "answered")).await;
	let one = crate::notifications::get(&mac.core, &id).expect("kept");
	assert_eq!((one["answer"]["id"].as_str(), one["answer"]["label"].as_str()), (Some("cool"), Some("Cool")));
	// and it cannot be answered a second time there
	let again = mac.core.call("notify.answer", json!({ "id": id, "answer": "warm" }), mac.core.person()).await;
	assert_eq!(again.expect_err("answered already").code, "conflict");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_apps_state_goes_across_and_waits_for_an_app_that_is_not_there_yet() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	let manifest = json!({ "title": "Todo", "kind": "static", "root": "." }).to_string();
	std::fs::create_dir_all(mac.root.join("apps/todo")).expect("the app's folder");
	std::fs::write(mac.root.join("apps/todo/app.json"), &manifest).expect("its manifest");
	call(&mac.core, "state.set", json!({ "url": "#app/todo", "key": "list", "value": ["milk"] })).await;
	call(&mac.core, "state.set", json!({ "url": "#app/todo?open=%23asset/shared/a.txt", "key": "scroll", "value": 40 })).await;

	// the app is not on the laptop: its state is kept as a file for when it comes
	let file = laptop.root.join(".zc/apps/todo.loro");
	let there = file.clone();
	until("the state arrives as a file", || there.is_file()).await;
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("nothing is left to send", || a.sync.status(&a)["state"] == "in-sync" && b.sync.status(&b)["state"] == "in-sync").await;
	// the app comes (by git, D.15; by hand here), and finds its state
	std::fs::create_dir_all(laptop.root.join("apps/todo")).expect("the app's folder");
	std::fs::write(laptop.root.join("apps/todo/app.json"), &manifest).expect("its manifest");
	let core = laptop.core.clone();
	until("the state is the Mac's", || {
		futures_util::FutureExt::now_or_never(core.call("state.read", json!({ "url": "#app/todo" }), core.person()))
			.and_then(Result::ok)
			.is_some_and(|state| state.to_string().contains("milk"))
	})
	.await;
	let instance = call(&laptop.core, "state.read", json!({ "url": "#app/todo?open=%23asset/shared/a.txt" })).await;
	assert!(instance.to_string().contains("40"), "{instance}");

	// changed on the laptop, it changes on the Mac
	call(&laptop.core, "state.set", json!({ "url": "#app/todo", "key": "list", "value": ["milk", "bread"] })).await;
	let core = mac.core.clone();
	until("the Mac's state follows", || {
		futures_util::FutureExt::now_or_never(core.call("state.read", json!({ "url": "#app/todo" }), core.person()))
			.and_then(Result::ok)
			.is_some_and(|state| state.to_string().contains("bread"))
	})
	.await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cards_code_changed_on_two_machines_apart_asks_the_person_to_look() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	call(&mac.core, "card.create", json!({ "title": "Pricing" })).await;
	let core = laptop.core.clone();
	until("the card arrives", || core.cards.exists(&core, "pricing")).await;
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("nothing is left to send", || a.sync.status(&a)["state"] == "in-sync" && b.sync.status(&b)["state"] == "in-sync").await;

	// the laptop goes off line; both change the card's page
	call(&laptop.core, "sync.set", json!({ "on": false })).await;
	for (machine, word) in [(&mac, "Mac"), (&laptop, "Laptop")] {
		let file = machine.root.join("cards/pricing/index.html");
		let html = std::fs::read_to_string(&file).expect("its page");
		std::fs::write(&file, format!("{html}\n<!-- changed on the {word} -->\n")).expect("written");
		machine.core.cards.files_changed(&machine.core, "pricing", &Caller::agent("ada", Some("t1".into()))).expect("taken in");
	}
	let core = mac.core.clone();
	until("the Mac's change is sent", || core.sync.status(&core)["state"] == "in-sync").await;
	call(&laptop.core, "sync.set", json!({ "on": true })).await;

	// both changes are kept, on both machines, and the person is asked to look, where the card is
	let (a, b) = (mac.root.clone(), laptop.root.clone());
	until("both hold both changes", || {
		let (one, other) = (std::fs::read_to_string(a.join("cards/pricing/index.html")), std::fs::read_to_string(b.join("cards/pricing/index.html")));
		one.is_ok() && one.as_ref().ok() == other.as_ref().ok() && one.is_ok_and(|html| html.contains("on the Mac") && html.contains("on the Laptop"))
	})
	.await;
	let review = |core: &crate::Core| notifications(core).into_iter().find(|one| one["kind"] == "review" && one["where"] == "#card/pricing");
	let core = laptop.core.clone();
	until("the laptop asks for a look", || review(&core).is_some()).await;
	let asked = review(&laptop.core).expect("asked");
	assert_eq!((asked["state"].as_str(), asked["from"]["kind"].as_str()), (Some("waiting"), Some("core")));
	assert!(asked["text"].as_str().is_some_and(|text| text.contains("index.html")), "{asked}");
	// the same question is in the Mac's center, once
	let core = mac.core.clone();
	until("the Mac's center has it", || review(&core).is_some()).await;
	assert_eq!(notifications(&mac.core).iter().filter(|one| one["kind"] == "review").count(), 1);
}

/// A stand-in runtime: it asks a question at every turn, and ends the turn when it is answered.
const ASKS: &str = r#"
while IFS= read -r line; do
	case "$line" in
		*'"type":"turn"'*)
			held=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/')
			printf '{"type":"ask","ask":"a1","turn":"%s","question":"Warm or cool?","choices":["Warm","Cool"]}\n' "$held" ;;
		*'"type":"answer"'*)
			printf '{"type":"done","turn":"%s","usage":{"tokens":1,"ms":1}}\n' "$held" ;;
	esac
done
"#;

#[tokio::test(flavor = "multi_thread")]
async fn an_agents_question_answered_on_another_machine_answers_the_agent_where_it_runs() {
	let run = cloud().await;
	let mac = crate::testing::core_with(Some(vec!["sh".into(), "-c".into(), ASKS.into(), "stand-in".into()]));
	join(&run, &mac, "Mac", &mac.core.deck.id.clone()).await;
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	let ada = call(&mac.core, "agent.create", json!({ "name": "Ada", "brief": "x" })).await["id"].as_str().expect("its id").to_string();
	call(&mac.core, "agent.send", json!({ "agent": ada, "message": "pick a colour" })).await;

	// the question waits in the laptop's center too
	let core = laptop.core.clone();
	until("the question reaches the laptop", || notifications(&core).iter().any(|one| one["kind"] == "ask" && one["state"] == "waiting")).await;
	let ask = notifications(&laptop.core).into_iter().find(|one| one["kind"] == "ask").expect("the question");
	assert_eq!(ask["title"], "Warm or cool?");
	call(&laptop.core, "notify.answer", json!({ "id": ask["id"], "answer": ask["answers"][0]["id"] })).await;

	// the agent runs on the Mac: there the runtime hears the answer and its turn ends
	let (core, agent) = (mac.core.clone(), ada.clone());
	until("the answer is in the agent's conversation on the Mac", || {
		crate::agents::conversations::events(&core, &agent, None, false).iter().any(|event| event["kind"] == "answer" && event["data"]["value"] == "Warm")
	})
	.await;
	let (core, agent) = (mac.core.clone(), ada.clone());
	until("the turn ended", || crate::agents::agent_json(&core, &agent).is_some_and(|agent| agent["status"] == "idle")).await;
	// the laptop, where no such agent runs, started nothing
	assert!(crate::agents::agent_json(&laptop.core, &ada).is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn what_a_machine_holds_is_compared_with_the_cloud_and_a_copy_that_differs_is_replaced() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	// one of every kind of history: a canvas, a card with state, settings, a notification, a file
	call(&mac.core, "canvas.create", json!({ "title": "Launch plan" })).await;
	call(
		&mac.core,
		"canvas.insert",
		json!({ "canvas": "launch-plan", "item": { "type": "note", "id": "first", "content": "from the Mac", "x": 0.5, "y": 12 } }),
	)
	.await;
	let card = call(&mac.core, "card.create", json!({ "title": "Pricing" })).await;
	call(&mac.core, "state.set", json!({ "url": card["url"], "key": "seats", "value": 12 })).await;
	call(&mac.core, "settings.update", json!({ "set": { "theme": "dark" } })).await;
	mac.core
		.call("notify.send", json!({ "kind": "info", "title": "Look at this", "where": "#canvas/launch-plan" }), Caller::agent("a1", None))
		.await
		.expect("sent");
	std::fs::create_dir_all(mac.root.join("assets/launch")).unwrap();
	std::fs::write(mac.root.join("assets/launch/hero.txt"), b"a file").unwrap();
	mac.core.sync.files.touched("launch");
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	let core = laptop.core.clone();
	until("the laptop has the canvas and the card", || core.canvases.exists(&core, "launch-plan") && core.cards.exists(&core, "pricing")).await;
	let (mac_core, laptop_core) = (mac.core.clone(), laptop.core.clone());
	until("both are level", || mac_core.sync.status(&mac_core)["state"] == "in-sync" && laptop_core.sync.status(&laptop_core)["state"] == "in-sync").await;

	// each machine and the cloud name what they hold the same way: nothing differs
	for one in [&mac, &laptop] {
		call(&one.core, "sync.check", json!({})).await;
		let core = one.core.clone();
		until("the comparison is answered", || core.sync.status(&core)["checked"].is_object()).await;
		let checked = one.core.sync.status(&one.core)["checked"].clone();
		assert!(checked["compared"].as_u64().unwrap() >= 5, "a canvas, Home, a card, settings, notifications and more were compared: {checked}");
		assert_eq!(checked["differed"], json!([]), "{checked}");
	}

	// the cloud says the laptop's canvas is not what it holds: the laptop's copy goes to the trash,
	// the cloud's comes in its place, and the person is told where
	let done = crate::sync::line::differed(&laptop.core, &["canvas/launch-plan".to_string(), "canvas/nowhere".to_string()]);
	assert_eq!(done, ["canvas/launch-plan"]);
	let core = laptop.core.clone();
	until("the cloud's copy is here", || core.canvases.exists(&core, "launch-plan") && core.sync.wants.lock().is_empty()).await;
	let core = laptop.core.clone();
	until("with what it held", || core.canvases.pen(&core, "launch-plan").is_ok_and(|pen| pen["children"][0]["content"] == "from the Mac")).await;
	let told = call(&laptop.core, "notify.list", json!({})).await;
	assert!(told.to_string().contains("did not match the cloud's copy") && told.to_string().contains("#canvas/launch-plan"), "{told}");
	// and it goes on syncing as before
	call(
		&laptop.core,
		"canvas.insert",
		json!({ "canvas": "launch-plan", "item": { "type": "note", "id": "second", "content": "from the laptop", "x": 0, "y": 200 } }),
	)
	.await;
	let core = mac.core.clone();
	until("the Mac has the laptop's note", || core.canvases.pen(&core, "launch-plan").is_ok_and(|pen| pen.to_string().contains("from the laptop"))).await;
}
