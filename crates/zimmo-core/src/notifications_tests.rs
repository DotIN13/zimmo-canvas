use crate::api::Caller;
use crate::testing::{call, core, core_with, reopen};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

/// A stand-in runtime: it asks before a message that starts with "ask", says back anything else,
/// and fails a message that starts with "fail".
const STAND_IN: &str = r#"
while IFS= read -r line; do
	case "$line" in
		*'"type":"turn"'*)
			turn=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/')
			message=$(printf '%s' "$line" | sed 's/.*"message":"\([^"]*\)".*/\1/')
			case "$message" in
				ask*) printf '{"type":"ask","ask":"a1","turn":"%s","question":"Warm or cool?","choices":["Warm","Cool"]}\n' "$turn"; held="$turn" ;;
				fail*) printf '{"type":"done","turn":"%s","error":"The site refused it","usage":{}}\n' "$turn" ;;
				*) printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"You said: %s"}}\n' "$turn" "$message"
					printf '{"type":"done","turn":"%s","usage":{"tokens":1,"ms":1}}\n' "$turn" ;;
			esac ;;
		*'"type":"answer"'*)
			printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"Thanks"}}\n' "$held"
			printf '{"type":"done","turn":"%s","usage":{"tokens":1,"ms":1}}\n' "$held" ;;
	esac
done
"#;

fn with_stand_in() -> crate::testing::Scratch {
	core_with(Some(vec!["sh".into(), "-c".into(), STAND_IN.into(), "stand-in".into()]))
}

async fn as_caller(core: &Arc<crate::Core>, name: &str, args: Value, caller: Caller) -> Value {
	core.call(name, args, caller).await.unwrap_or_else(|e| panic!("{name} failed: {e}"))
}

fn app() -> Caller {
	Caller::app("#app/budget", None)
}

async fn eventually(mut check: impl FnMut() -> bool, what: &str) {
	for _ in 0..200 {
		if check() {
			return;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	panic!("{what} never happened");
}

fn list(core: &Arc<crate::Core>) -> Vec<Value> {
	crate::notifications::all(core).into_iter().map(Value::Object).collect()
}

#[tokio::test]
async fn a_send_under_the_same_key_changes_the_one_sent_and_only_its_sender_may_change_it() {
	let scratch = core();
	let core = &scratch.core;
	let sent = as_caller(core, "notify.send", json!({ "key": "q3", "kind": "info", "title": "Q3 is in", "where": "#app/budget" }), app()).await;
	let again = as_caller(core, "notify.send", json!({ "key": "q3", "kind": "info", "title": "Q3 is in, revised", "where": "#app/budget" }), app()).await;
	assert_eq!(sent["id"], again["id"], "one notification, changed");
	assert_eq!(list(core).len(), 1);
	assert_eq!(list(core)[0]["title"], "Q3 is in, revised");
	// another sender cannot touch it, and sees only its own
	let other = Caller::app("#app/notes", None);
	let refused = core.call("notify.update", json!({ "id": sent["id"], "title": "Mine now" }), other.clone()).await.unwrap_err();
	assert_eq!(refused.code, "refused");
	assert_eq!(as_caller(core, "notify.list", json!({}), other).await, json!([]));
	assert_eq!(call(core, "notify.list", json!({})).await.as_array().map(Vec::len), Some(1), "the person sees every one");
	as_caller(core, "notify.withdraw", json!({ "key": "q3" }), app()).await;
	assert_eq!(list(core)[0]["state"], "withdrawn");
}

#[tokio::test]
async fn what_is_sent_is_checked_an_agent_never_asks_by_itself_and_a_flood_is_folded() {
	let scratch = core();
	let core = &scratch.core;
	let ada = call(core, "agent.create", json!({ "name": "Ada", "brief": "x" })).await["id"].as_str().unwrap().to_string();
	let agent = |turn: &str| Caller::agent(ada.clone(), Some(turn.to_string()));
	// an agent asks through its runtime, so its answer comes back into its turn
	let refused = core.call("notify.send", json!({ "kind": "ask", "title": "Which?", "where": "#agent/x" }), agent("u1")).await.unwrap_err();
	assert_eq!(refused.code, "refused");
	for bad in [
		json!({ "kind": "info", "title": "x".repeat(81), "where": "#app/a" }),
		json!({ "kind": "info", "title": "Look", "where": "nowhere" }),
		json!({ "kind": "info", "title": "Look", "where": "#app/a", "answers": [{ "id": "a", "label": "A" }, { "id": "a", "label": "B" }] }),
		json!({ "kind": "info", "title": "Look", "where": "#app/a", "answers": [{ "id": "a", "label": "A", "control": "run" }] }),
	] {
		assert_eq!(core.call("notify.send", bad.clone(), agent("u1")).await.unwrap_err().code, "bad-arguments", "{bad}");
	}
	// one a turn: the second in the same turn is folded into one that counts
	as_caller(core, "notify.send", json!({ "kind": "info", "title": "The list is ready", "where": "#item/plan/list" }), agent("u1")).await;
	let folded = as_caller(core, "notify.send", json!({ "kind": "review", "title": "The copy too", "where": "#item/plan/copy" }), agent("u1")).await;
	assert_eq!(folded["folded"], true);
	as_caller(core, "notify.send", json!({ "kind": "info", "title": "And this", "where": "#item/plan/x" }), agent("u1")).await;
	let fold = list(core).into_iter().find(|one| one["key"] == "fold").expect("the folded one");
	assert_eq!((fold["title"].as_str().unwrap(), fold["folded"].as_u64()), ("Ada sent 2 more", Some(2)));
}

#[tokio::test]
async fn an_answer_is_recorded_once_and_told_to_its_sender() {
	let scratch = core();
	let core = &scratch.core;
	let mut heard = core.events.listen();
	let sent = as_caller(
		core,
		"notify.send",
		json!({ "kind": "approval", "title": "Pay the invoice?", "where": "#app/budget", "answers": [{ "id": "pay", "label": "Pay", "main": true }, { "id": "wait", "label": "Not yet" }] }),
		app(),
	)
	.await;
	let id = sent["id"].as_str().unwrap();
	assert_eq!(crate::notifications::waiting_count(core), 1, "an approval waits on the person");
	assert_eq!(core.call("notify.answer", json!({ "id": id, "answer": "maybe" }), core.person()).await.unwrap_err().code, "bad-arguments");
	let answered = call(core, "notify.answer", json!({ "id": id, "answer": "wait", "on": "banner" })).await;
	assert_eq!(
		(answered["state"].as_str(), answered["answer"]["label"].as_str(), answered["answer"]["on"].as_str()),
		(Some("answered"), Some("Not yet"), Some("banner"))
	);
	assert_eq!(core.call("notify.answer", json!({ "id": id, "answer": "pay" }), core.person()).await.unwrap_err().code, "conflict", "answered once");
	assert_eq!(crate::notifications::waiting_count(core), 0);
	let mut told = false;
	while let Ok(event) = heard.try_recv() {
		told |= event.name == "notify.answered" && event.data["answer"]["id"] == "wait" && event.data["from"]["url"] == "#app/budget";
	}
	assert!(told, "the sender is told");
	// an app cannot answer for the person
	assert_eq!(core.call("notify.answer", json!({ "id": id, "answer": "pay" }), app()).await.unwrap_err().code, "refused");
}

#[tokio::test]
async fn notifications_are_kept_across_a_restart_and_settled_ones_past_their_time_are_dropped() {
	let scratch = core();
	let core = &scratch.core;
	let kept = as_caller(core, "notify.send", json!({ "kind": "info", "title": "Kept", "where": "#app/budget" }), app()).await;
	let soon = as_caller(core, "notify.send", json!({ "kind": "ask", "title": "Soon gone", "where": "#app/budget", "expires": 1 }), app()).await;
	call(core, "notify.seen", json!({ "ids": [kept["id"]] })).await;
	crate::notifications::sweep(core);
	let again = reopen(&scratch);
	let back = crate::notifications::all(&again);
	let by_id = |id: &Value| back.iter().find(|one| one.get("id") == Some(id)).cloned().expect("still there");
	assert_eq!(by_id(&kept["id"])["seen"], true, "what was seen is kept");
	assert_eq!(by_id(&soon["id"])["state"], "expired", "past its time it stops waiting");
	// settled more than 30 days ago: dropped
	let old = (crate::now() - 31 * 24 * 60 * 60 * 1000) as f64;
	let id = soon["id"].as_str().unwrap().to_string();
	again.notifications_put_for_test(&id, json!({ "updated": old }));
	crate::notifications::sweep(&again);
	assert!(crate::notifications::all(&again).iter().all(|one| one.get("id") != Some(&json!(id))));
	// dismissed, a settled one leaves the center but is kept until its time
	call(&again, "notify.dismiss", json!({ "ids": [kept["id"]] })).await;
	assert_eq!(crate::notifications::all(&again)[0]["dismissed"], true);
}

#[tokio::test]
async fn an_agents_question_waits_in_the_center_and_answering_it_there_answers_the_agent() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let ada = call(core, "agent.create", json!({ "name": "Ada", "brief": "x" })).await["id"].as_str().unwrap().to_string();
	call(core, "agent.send", json!({ "agent": ada, "message": "ask me first" })).await;
	eventually(|| list(core).iter().any(|one| one["kind"] == "ask" && one["state"] == "waiting"), "the question in the center").await;
	let ask = list(core).into_iter().find(|one| one["kind"] == "ask").unwrap();
	assert_eq!((ask["title"].as_str(), ask["where"].as_str()), (Some("Warm or cool?"), Some(format!("#agent/{ada}").as_str())));
	assert_eq!(ask["answers"].as_array().map(Vec::len), Some(2));
	assert!(ask["task"].is_null(), "no report has made a task of it");
	let picked = ask["answers"][0]["id"].clone();
	call(core, "notify.answer", json!({ "id": ask["id"], "answer": picked })).await;
	// the runtime heard it and finished its turn
	eventually(
		|| crate::agents::conversations::events(core, &ada, None, false).iter().any(|event| event["kind"] == "answer" && event["data"]["value"] == "Warm"),
		"the answer in the conversation",
	)
	.await;
	eventually(|| crate::agents::agent_json(core, &ada).is_some_and(|agent| agent["status"] == "idle"), "the turn ended").await;
	assert_eq!(list(core).into_iter().find(|one| one["kind"] == "ask").unwrap()["state"], "answered");
}

#[tokio::test]
async fn a_failed_turn_says_the_agent_stopped_until_it_works_again() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let ada = call(core, "agent.create", json!({ "name": "Ada", "brief": "x" })).await["id"].as_str().unwrap().to_string();
	call(core, "agent.send", json!({ "agent": ada, "message": "fail please" })).await;
	eventually(|| list(core).iter().any(|one| one["kind"] == "stopped" && one["state"] == "waiting"), "the agent stopped").await;
	let stopped = list(core).into_iter().find(|one| one["kind"] == "stopped").unwrap();
	assert_eq!((stopped["title"].as_str(), stopped["text"].as_str()), (Some("Ada stopped"), Some("The site refused it")));
	assert_eq!(crate::notifications::waiting_count(core), 1);
	call(core, "agent.send", json!({ "agent": ada, "message": "try again" })).await;
	eventually(|| list(core).iter().all(|one| one["kind"] != "stopped" || one["state"] == "done"), "the stop behind it").await;
}

fn narrator() -> Caller {
	Caller::agent("narrator", None)
}

#[tokio::test]
async fn a_task_is_the_narrators_to_add_passes_between_agents_and_ends_in_the_center() {
	use crate::agents::progress;
	let scratch = with_stand_in();
	let core = &scratch.core;
	let ada = call(core, "agent.create", json!({ "name": "Ada", "brief": "x" })).await["id"].as_str().unwrap().to_string();
	let bo = call(core, "agent.create", json!({ "name": "Bo", "brief": "y" })).await["id"].as_str().unwrap().to_string();
	call(core, "agent.send", json!({ "agent": ada, "message": "ask about the pricing page" })).await;
	eventually(|| progress::at_hand(core, &ada).is_some(), "what Ada was asked").await;
	let asked = progress::at_hand(core, &ada).unwrap();
	assert_eq!((&asked["task"], progress::all_tasks(core).len()), (&json!("ask about the pricing page"), 0), "kept, and no task");
	// Ada hands it to Bo: Bo is on the same work
	core.call("agent.send", json!({ "agent": bo, "message": "check the contrast" }), Caller::agent(ada.clone(), Some("u1".into()))).await.unwrap();
	eventually(|| progress::at_hand(core, &bo).is_some_and(|work| work["id"] == asked["id"]), "Bo on Ada's work").await;
	// the narrator's first report on either makes it a task: what was asked, and everyone who was on it
	let told = as_caller(core, "progress.update", json!({ "agent": bo, "changes": [{ "setFinding": "Looking at the page" }] }), narrator()).await;
	let id = told["id"].as_str().unwrap();
	assert_eq!((&told["id"], &told["task"], &told["by"]), (&asked["id"], &json!("ask about the pricing page"), &json!("narrator")));
	assert_eq!(told["agents"], json!([format!("#agent/{ada}"), format!("#agent/{bo}")]));
	assert_eq!((progress::current_task(core, &ada).as_deref(), progress::current_task(core, &bo).as_deref()), (Some(id), Some(id)));
	assert!(!core.deck.own().join("asked").join(format!("{id}.json")).exists(), "kept in one place");
	// it writes the report, with a picture and a finding, and closes it
	let bad = core
		.call(
			"progress.update",
			json!({ "task": id, "changes": [{ "setPicture": { "picture": { "kind": "chart", "labels": ["a"], "values": [] } } }] }),
			core.person(),
		)
		.await
		.unwrap_err();
	assert_eq!(bad.code, "bad-arguments");
	// an HTML picture past its size is refused; one within it is kept as written
	let huge = "<p>x</p>".repeat(4000);
	let too_big = core
		.call("progress.update", json!({ "task": id, "changes": [{ "setPicture": { "picture": { "kind": "html", "html": huge } } }] }), core.person())
		.await
		.unwrap_err();
	assert_eq!(too_big.code, "bad-arguments");
	let numbers = r#"<div class="t-numbers"><div class="t-num t-key"><b>12 of 12</b><span>contrast checks pass</span></div></div>"#;
	call(
		core,
		"progress.update",
		json!({ "task": id, "changes": [
			{ "addStep": { "title": "Checked the contrast", "picture": { "kind": "html", "html": numbers, "template": "numbers", "caption": "WCAG AA" } } },
			{ "setPicture": { "picture": { "kind": "image", "url": "#asset/launch/page.png" } } },
			{ "setFinding": "The page is laid out in three tiers" },
			{ "setStatus": "done" },
		] }),
	)
	.await;
	let done = list(core).into_iter().find(|one| one["kind"] == "done").expect("the finished task in the center");
	assert_eq!(
		(done["title"].as_str(), done["where"].as_str(), done["state"].as_str()),
		(Some("The page is laid out in three tiers"), Some(format!("#task/{id}").as_str()), Some("done"))
	);
	assert_eq!(done["picture"], "#asset/launch/page.png");
	let step = &crate::agents::progress::task(core, id).unwrap()["steps"][0];
	assert_eq!((step["picture"]["html"].as_str(), step["picture"]["template"].as_str()), (Some(numbers), Some("numbers")));
	let templates = call(core, "progress.templates", json!({})).await;
	assert!(
		templates
			.as_array()
			.is_some_and(|all| all.iter().any(|one| one["name"] == "compare" && one["html"].as_str().is_some_and(|html| html.contains("t-compare"))))
	);
	eventually(|| crate::agents::agent_json(core, &ada).is_some_and(|agent| agent["status"] != "working"), "Ada between turns").await;
	let tasks = call(core, "progress.read", json!({ "agent": bo })).await;
	assert_eq!(tasks.as_array().map(Vec::len), Some(1), "Bo's tasks: the one he joined");
}

#[tokio::test]
async fn small_talk_never_shows_in_progress_and_the_narrator_may_put_it_on_the_task_before() {
	use crate::agents::progress;
	let scratch = with_stand_in();
	let core = &scratch.core;
	let ada = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().unwrap().to_string();
	let say = async |words: &str| {
		let before = progress::at_hand(core, &ada).map(|work| work["id"].clone());
		call(core, "agent.send", json!({ "agent": ada, "message": words })).await;
		eventually(|| progress::at_hand(core, &ada).is_some_and(|work| Some(&work["id"]) != before.as_ref() && work["status"] == "done"), "the turn over")
			.await;
	};
	let kept = || std::fs::read_dir(core.deck.own().join("asked")).map_or(0, Iterator::count);
	say("hello").await;
	say("thanks").await;
	assert_eq!((progress::all_tasks(core).len(), kept()), (0, 1), "no task, and only the last thing asked is kept");
	assert!(list(core).is_empty(), "nothing finished that is worth a notice");
	// reported once it is over: a finished task, told in the center
	let first = as_caller(core, "progress.update", json!({ "agent": ada, "changes": [{ "setTitle": "A greeting" }] }), narrator()).await;
	assert_eq!((&first["status"], kept()), (&json!("done"), 0));
	assert_eq!(list(core).iter().filter(|one| one["kind"] == "done" && one["title"] == "A greeting").count(), 1);
	// a late word on a finished task leaves what was asked since alone
	say("and one more thing").await;
	as_caller(core, "progress.update", json!({ "task": first["id"], "changes": [{ "setFinding": "Said hello" }] }), narrator()).await;
	assert_eq!((progress::current_task(core, &ada), kept()), (None, 1));
	// taken up again, the task is what the agent is on, and what it was asked is part of it
	as_caller(
		core,
		"progress.update",
		json!({ "task": first["id"], "changes": [{ "setStatus": "working" }, { "addStep": { "title": "One more thing" } }] }),
		narrator(),
	)
	.await;
	assert_eq!((progress::current_task(core, &ada).as_deref(), kept()), (first["id"].as_str(), 0));
	assert_eq!(call(core, "progress.read", json!({})).await.as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn tasks_the_core_once_added_by_itself_are_put_away() {
	use crate::agents::{conversations, progress};
	let scratch = core();
	let core = &scratch.core;
	let make = async |name: &str| call(core, "agent.create", json!({ "name": name })).await["id"].as_str().unwrap().to_string();
	let (ada, bo) = (make("Ada").await, make("Bo").await);
	let tasks = core.deck.own().join("tasks");
	std::fs::create_dir_all(&tasks).unwrap();
	for (id, words, inferred) in [("t_old", "yes", true), ("t_now", "what is Difference", true), ("t_told", "Fix the check", false)] {
		let task = json!({ "id": id, "task": words, "status": "done", "agent": format!("#agent/{ada}"), "agents": [format!("#agent/{ada}")], "steps": [], "inferred": inferred, "updated": 5 });
		std::fs::write(tasks.join(format!("{id}.json")), task.to_string()).unwrap();
	}
	conversations::set_runtime_state(core, &ada, |state| state["task"] = json!("t_now"));
	let notice = crate::notifications::Post {
		kind: "done".into(),
		from: json!({ "kind": "core" }),
		key: Some("done/t_old".into()),
		task: Some("t_old".into()),
		title: "yes".into(),
		place: "#task/t_old".into(),
		..Default::default()
	};
	crate::notifications::post(core, notice).unwrap();
	// a story from before there were tasks becomes its agent's task
	let story = json!({ "version": 1, "agent": format!("#agent/{bo}"), "task": "Redesign the pricing page", "status": "done", "steps": [], "updated": 9 });
	std::fs::write(crate::agents::folder(core, &bo).join("progress.json"), story.to_string()).unwrap();
	progress::tidy(core);
	let left: Vec<Value> = progress::all_tasks(core).iter().map(|task| task["task"].clone()).collect();
	assert_eq!(left, vec![json!("Redesign the pricing page"), json!("Fix the check")]);
	assert_eq!(progress::at_hand(core, &ada).unwrap()["task"], "what is Difference", "what an agent was asked last is kept as that");
	assert_eq!(progress::story(core, &bo).unwrap()["task"], "Redesign the pricing page");
	assert!(!crate::agents::folder(core, &bo).join("progress.json").exists());
	let trash: Vec<String> =
		std::fs::read_dir(core.deck.own().join("trash")).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
	assert!(trash.iter().any(|name| name.ends_with("-t_old.json")), "waits in the trash: {trash:?}");
	let notices = list(core);
	assert_eq!((notices.len(), &notices[0]["where"], &notices[0]["task"]), (1, &json!(format!("#agent/{ada}")), &Value::Null), "its notice leads to the agent");
}
