use crate::api::Caller;
use crate::testing::{call, core, core_with};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

/// A stand-in runtime in shell: it says back each turn's message, asks before a message that
/// starts with "ask", and ends each turn with usage.
const STAND_IN: &str = r#"
while IFS= read -r line; do
	case "$line" in
		*'"type":"turn"'*)
			turn=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/')
			message=$(printf '%s' "$line" | sed 's/.*"message":"\([^"]*\)".*/\1/' | cut -c1-40)
			case "$message" in
				ask*) printf '{"type":"ask","ask":"a1","turn":"%s","question":"Light or dark logo?","choices":["Light","Dark"]}\n' "$turn"; held="$turn" ;;
				*) printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"Done: %s"}}\n' "$turn" "$message"
					printf '{"type":"done","turn":"%s","session":"s-1","usage":{"tokens":12,"ms":3}}\n' "$turn" ;;
			esac ;;
		*'"type":"answer"'*)
			printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"Thanks, going on"}}\n' "$held"
			printf '{"type":"done","turn":"%s","usage":{"tokens":1,"ms":1}}\n' "$held" ;;
		*'"type":"stop"'*) printf '{"type":"done","turn":"%s","stopped":true,"usage":{}}\n' "$held" ;;
	esac
done
"#;

fn with_stand_in() -> crate::testing::Scratch {
	core_with(Some(vec!["sh".into(), "-c".into(), STAND_IN.into(), "stand-in".into()]))
}

async fn make(core: &Arc<crate::Core>, args: Value) -> String {
	call(core, "agent.create", args).await["id"].as_str().expect("an id").to_string()
}

fn as_agent(id: &str) -> Caller {
	Caller::agent(id, None)
}

/// Waits until a condition on the core holds.
async fn until(what: &str, mut holds: impl FnMut() -> bool) {
	for _ in 0..300 {
		if holds() {
			return;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	panic!("{what} never happened");
}

/// The words of every message an agent was sent.
fn sent_to(core: &crate::Core, agent: &str) -> Vec<String> {
	crate::agents::conversations::events(core, agent, None, false)
		.into_iter()
		.filter(|event| event["kind"] == "message" && !event["data"]["from"].is_null())
		.filter_map(|event| event["data"]["text"].as_str().map(str::to_string))
		.collect()
}

#[tokio::test]
async fn an_assistant_is_the_persons_to_make_and_needs_no_permission() {
	let scratch = core();
	let core = &scratch.core;
	let pip = call(core, "agent.create", json!({ "name": "Pip", "assistant": {}, "permission": "ask" })).await;
	assert_eq!(pip["assistant"], json!({ "send": "sure", "answers": true }));
	assert_eq!(pip["permission"], "auto");
	let id = pip["id"].as_str().expect("an id");
	let refused = core.call("agent.create", json!({ "name": "Bo", "assistant": { "send": "always" } }), as_agent(id)).await.expect_err("only the person");
	assert_eq!(refused.code, "refused");
	let wrong = core.call("agent.create", json!({ "name": "Bo", "assistant": { "send": "often" } }), core.person()).await.expect_err("not a rule");
	assert_eq!(wrong.code, "bad-arguments");
	let changed = call(core, "agent.update", json!({ "agent": id, "set": { "assistant": { "send": "ask", "answers": false } } })).await;
	assert_eq!(changed["assistant"], json!({ "send": "ask", "answers": false }));
	let plain = call(core, "agent.update", json!({ "agent": id, "set": { "assistant": null } })).await;
	assert_eq!((&plain["assistant"], &plain["permission"]), (&Value::Null, &json!("edit")));
	let narrator =
		core.call("agent.update", json!({ "agent": "narrator", "set": { "assistant": {} } }), core.person()).await.expect_err("the narrator is not one");
	assert_eq!(narrator.code, "refused");
}

#[tokio::test]
async fn an_assistant_reads_and_routes_and_workers_do_not_route() {
	let scratch = core();
	let core = &scratch.core;
	let pip = make(core, json!({ "name": "Pip", "assistant": {} })).await;
	let ada = make(core, json!({ "name": "Ada", "brief": "Slides", "model": "claude-haiku-5-5" })).await;
	for own in super::ITS_OWN {
		assert!(super::given(core, &pip, own), "{own} is the assistant's");
		assert!(!super::given(core, &ada, own), "{own} is not a worker's");
	}
	for changes in ["canvas.insert", "card.write", "agent.send", "agent.create", "notify.send"] {
		assert!(!super::given(core, &pip, changes), "an assistant changes nothing itself: {changes}");
	}
	assert!(super::given(core, &pip, "canvas.read") && super::given(core, &ada, "canvas.insert"));
	// the roster is the workers: not the narrator, not an assistant
	let roster = core.call("agent.roster", json!({}), as_agent(&pip)).await.expect("the roster");
	let names: Vec<&str> = roster.as_array().expect("a list").iter().filter_map(|one| one["name"].as_str()).collect();
	assert_eq!(names, vec!["Ada"]);
	assert_eq!((&roster[0]["cost"], &roster[0]["waiting"], &roster[0]["working"]), (&json!("low"), &json!(0), &Value::Null));
	// a worker cannot plan, and an assistant cannot send to another assistant
	let worker_plans =
		core.call("assistant.plan", json!({ "tasks": [{ "title": "x", "brief": "y", "to": pip }] }), as_agent(&ada)).await.expect_err("a worker");
	assert_eq!(worker_plans.code, "refused");
	let other = make(core, json!({ "name": "Mo", "assistant": {} })).await;
	let to_assistant =
		core.call("assistant.plan", json!({ "tasks": [{ "title": "x", "brief": "y", "to": other }] }), as_agent(&pip)).await.expect_err("an assistant");
	assert_eq!(to_assistant.code, "refused");
}

#[tokio::test]
async fn separate_tasks_go_at_once_when_sure_and_the_assistant_hears_back() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let pip = make(core, json!({ "name": "Pip", "runtime": "echo", "assistant": { "send": "sure" } })).await;
	let ada = make(core, json!({ "name": "Ada", "runtime": "echo" })).await;
	let bo = make(core, json!({ "name": "Bo", "runtime": "echo" })).await;
	let planned = core
		.call(
			"assistant.plan",
			json!({ "tasks": [
				{ "title": "Pricing slide", "brief": "Add a pricing slide to the launch deck", "to": ada, "why": "made the deck", "sure": true },
				{ "title": "Handout typo", "brief": "Fix the typo in the handout", "to": bo, "why": "found it", "sure": true },
			] }),
			as_agent(&pip),
		)
		.await
		.expect("planned");
	assert_eq!(planned["sent"], true);
	let plan = planned["plan"]["id"].as_str().expect("a plan").to_string();
	// each worker got its task whole, as a task of its own
	until("both tasks reached their agents", || !sent_to(core, &ada).is_empty() && !sent_to(core, &bo).is_empty()).await;
	assert!(sent_to(core, &ada)[0].contains("Pricing slide") && sent_to(core, &ada)[0].contains("yours whole"));
	until("both tasks ended", || {
		let plans = super::read_plans(core, &pip);
		super::over(&plans[&plan])
	})
	.await;
	let kept = &super::read_plans(core, &pip)[&plan];
	assert_eq!((&kept["tasks"][0]["state"], &kept["tasks"][1]["state"]), (&json!("done"), &json!("done")));
	assert!(kept["tasks"][0]["said"].as_str().is_some_and(|said| said.starts_with("Done: Pip")));
	// the work is a task once the narrator reports on it, and says who sent it
	assert_eq!(call(core, "progress.read", json!({ "agent": ada })).await, json!([]));
	let narrator = crate::api::Caller::agent("narrator", None);
	core.call("progress.update", json!({ "agent": ada, "changes": [{ "setTitle": "A pricing slide" }] }), narrator).await.expect("reported");
	let tasks = call(core, "progress.read", json!({ "agent": ada })).await;
	assert_eq!((&tasks[0]["from"]["kind"], &tasks[0]["task"]), (&json!("assistant"), &json!("Pricing slide")));
	assert_eq!(tasks[0]["agents"], json!([format!("#agent/{ada}")]));
	// the assistant heard each ending, and to tell the person once both were over
	until("the assistant heard both", || sent_to(core, &pip).iter().any(|said| said.contains("Every task you sent"))).await;
	let told = sent_to(core, &pip);
	assert!(told.iter().any(|said| said.starts_with("Ada finished \"Pricing slide\"")));
	assert!(told.iter().any(|said| said.starts_with("Bo finished \"Handout typo\"")));
	// an assistant has no tasks of its own in Progress
	assert!(call(core, "progress.read", json!({ "agent": pip })).await.as_array().is_none_or(Vec::is_empty));
}

#[tokio::test]
async fn a_plan_waits_for_the_person_and_a_new_agent_always_does() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let pip = make(core, json!({ "name": "Pip", "runtime": "echo", "assistant": { "send": "always" } })).await;
	let bo = make(core, json!({ "name": "Bo", "runtime": "echo" })).await;
	let planned = core
		.call(
			"assistant.plan",
			json!({ "tasks": [
				{ "title": "Spanish handout", "brief": "Translate the handout into Spanish", "to": { "new": { "name": "Lena", "brief": "Translates documents", "model": "claude-haiku-5-5", "effort": "low" } }, "sure": true },
				{ "title": "Letter", "brief": "Write the letter", "to": bo, "sure": true },
			] }),
			as_agent(&pip),
		)
		.await
		.expect("planned");
	assert_eq!((&planned["sent"], &planned["plan"]["state"], &planned["plan"]["alone"]), (&json!(false), &json!("waiting"), &json!(false)));
	let plan = planned["plan"]["id"].as_str().expect("a plan").to_string();
	// the card is in the assistant's conversation
	let shown = crate::agents::conversations::events(core, &pip, None, false).into_iter().filter(|event| event["kind"] == "plan").count();
	assert_eq!(shown, 1);
	// the assistant may not send it past the person
	let alone = core.call("assistant.send", json!({ "plan": plan }), as_agent(&pip)).await.expect_err("waits for the person");
	assert_eq!(alone.code, "refused");
	// the person drops the letter, renames the new agent and sends
	let sent = call(core, "assistant.send", json!({ "plan": plan, "changes": [{ "task": 1, "drop": true }, { "task": 0, "new": { "name": "Lina" } }] })).await;
	assert_eq!(sent["tasks"].as_array().map(Vec::len), Some(1));
	let lina = sent["tasks"][0]["agent"].as_str().expect("the new agent").to_string();
	let made = crate::agents::record(core, &lina).expect("made");
	assert_eq!((&made["name"], &made["model"], &made["effort"], &made["runtime"]), (&json!("Lina"), &json!("claude-haiku-5-5"), &json!("low"), &json!("echo")));
	assert_eq!(sent["plan"]["tasks"][1]["state"], "dropped");
	assert!(sent_to(core, &bo).is_empty(), "a dropped task is not sent");
	let again = core.call("assistant.send", json!({ "plan": plan }), core.person()).await.expect_err("sent already");
	assert_eq!(again.code, "conflict");
}

#[tokio::test]
async fn the_person_sends_or_drops_a_plan_from_an_app_that_shows_its_card() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let pip = make(core, json!({ "name": "Pip", "runtime": "echo", "assistant": { "send": "ask" } })).await;
	let bo = make(core, json!({ "name": "Bo", "runtime": "echo" })).await;
	let plan_for = |title: &'static str| {
		let (core, pip, bo) = (core.clone(), pip.clone(), bo.clone());
		async move {
			let planned = core
				.call("assistant.plan", json!({ "tasks": [{ "title": title, "brief": "Write it", "to": bo, "sure": true }] }), as_agent(&pip))
				.await
				.expect("planned");
			assert_eq!(planned["plan"]["state"], "waiting");
			planned["plan"]["id"].as_str().expect("a plan").to_string()
		}
	};
	// the chat is the Agents app's: the card's Send is pressed there, and the plan goes as the person's yes
	let chat = crate::api::Caller::app("#app/agents", Some("you".into()));
	let first = plan_for("Letter").await;
	let sent = core.call("assistant.send", json!({ "plan": first }), chat.clone()).await.expect("sent from the app");
	assert_eq!(sent["plan"]["state"], "sent");
	assert_eq!(sent["tasks"].as_array().map(Vec::len), Some(1), "the task went to Bo");
	// dropped from there too, and nothing goes
	let second = plan_for("Poster").await;
	let dropped = core.call("assistant.drop", json!({ "plan": second }), chat).await.expect("dropped from the app");
	assert_eq!(dropped["state"], "dropped");
	// a card is no place for the person's yes
	let third = plan_for("Flyer").await;
	let refused = core.call("assistant.send", json!({ "plan": third }), crate::api::Caller::card("#card/x", Some("you".into()))).await.expect_err("a card");
	assert_eq!(refused.code, "refused");
}

#[tokio::test]
async fn a_busy_worker_is_queued_or_steered_as_its_runtime_allows() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let pip = make(core, json!({ "name": "Pip", "runtime": "echo", "assistant": { "send": "ask" } })).await;
	let ada = make(core, json!({ "name": "Ada", "runtime": "echo" })).await;
	// Ada is at a question, so her turn is running; the stand-in cannot be steered
	call(core, "agent.send", json!({ "agent": ada, "message": "ask about the logo" })).await;
	until("Ada is asking", || crate::agents::agent_json(core, &ada).is_some_and(|agent| agent["status"] == "asking")).await;
	let planned = core
		.call("assistant.plan", json!({ "tasks": [{ "title": "Pricing slide", "brief": "Add one", "to": ada, "how": "steer", "sure": true }] }), as_agent(&pip))
		.await
		.expect("planned");
	assert_eq!((&planned["plan"]["tasks"][0]["how"], &planned["plan"]["tasks"][0]["ahead"]), (&json!("queue"), &json!(1)));
	let plan = planned["plan"]["id"].as_str().expect("a plan").to_string();
	let sent = call(core, "assistant.send", json!({ "plan": plan })).await;
	assert_eq!(sent["tasks"][0]["steered"], false);
	let turn = sent["tasks"][0]["turn"].as_str().expect("a turn").to_string();
	assert!(crate::agents::agent_json(core, &ada).expect("Ada")["queue"].as_array().is_some_and(|queue| queue.iter().any(|one| one["turn"] == turn.as_str())));
	// moved to Bo before it starts: out of Ada's queue, into Bo's, with the task kept
	let bo = make(core, json!({ "name": "Bo", "runtime": "echo" })).await;
	let moved = call(core, "assistant.move", json!({ "agent": ada, "turn": turn, "to": bo })).await;
	assert_eq!(moved["plan"]["tasks"][0]["movedFrom"], json!(ada));
	assert!(crate::agents::agent_json(core, &ada).expect("Ada")["queue"].as_array().is_none_or(Vec::is_empty));
	until("Bo did the moved task", || super::read_plans(core, &pip)[&plan]["tasks"][0]["state"] == "done").await;
	assert!(sent_to(core, &bo)[0].contains("Ada had this task before you"));
}

#[tokio::test]
async fn an_assistant_answers_a_workers_question_and_the_person_can_change_it() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	// a name starting with "ask" makes the stand-in ask a question on the task it is sent
	let pip = make(core, json!({ "name": "askbot", "runtime": "echo", "assistant": { "send": "always" } })).await;
	let ada = make(core, json!({ "name": "Ada", "runtime": "echo" })).await;
	core.call("assistant.plan", json!({ "tasks": [{ "title": "Pricing slide", "brief": "Add one", "to": ada, "sure": true }] }), as_agent(&pip))
		.await
		.expect("planned");
	until("Ada asks", || crate::agents::agent_json(core, &ada).is_some_and(|agent| agent["status"] == "asking")).await;
	let question = crate::notifications::all(core).into_iter().find(|one| one.get("kind") == Some(&json!("ask"))).expect("the question is in the center");
	let id = question["id"].as_str().expect("an id").to_string();
	until("the assistant heard the question", || sent_to(core, &pip).iter().any(|said| said.contains(&id))).await;
	// a worker may not answer for the person; the assistant may, and says where from
	let worker = core.call("assistant.reply", json!({ "id": id, "answer": "Dark", "from": "x" }), as_agent(&ada)).await.expect_err("a worker");
	assert_eq!(worker.code, "refused");
	core.call("assistant.reply", json!({ "id": id, "answer": "Dark", "from": "your message at 10:02" }), as_agent(&pip)).await.expect("answered");
	let answered = crate::notifications::get(core, &id).expect("kept");
	assert_eq!(
		(&answered["state"], &answered["answer"]["label"], &answered["answer"]["from"]),
		(&json!("answered"), &json!("Dark"), &json!("your message at 10:02"))
	);
	assert_eq!(answered["answer"]["by"]["id"], json!(pip));
	until("Ada went on", || crate::agents::agent_json(core, &ada).is_some_and(|agent| agent["status"] == "idle")).await;
	// the person changes it, and Ada is told
	call(core, "assistant.overrule", json!({ "id": id, "answer": "Light" })).await;
	let changed = crate::notifications::get(core, &id).expect("kept");
	assert_eq!((&changed["answer"]["label"], &changed["answer"]["overruled"]["label"]), (&json!("Light"), &json!("Dark")));
	until("Ada heard the change", || {
		crate::agents::conversations::events(core, &ada, None, false)
			.iter()
			.any(|event| event["data"]["text"].as_str().is_some_and(|text| text.starts_with("The person changed the answer")))
	})
	.await;
}

#[tokio::test]
async fn an_assistant_asks_a_worker_and_hears_the_answer() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let pip = make(core, json!({ "name": "Pip", "runtime": "echo", "assistant": {} })).await;
	let ada = make(core, json!({ "name": "Ada", "runtime": "echo" })).await;
	let asked = core.call("assistant.ask", json!({ "agent": ada, "question": "How far is the deck?" }), as_agent(&pip)).await.expect("asked");
	assert_eq!(asked["steered"], false);
	until("the assistant heard the answer", || sent_to(core, &pip).iter().any(|said| said.starts_with("Ada answered your question \"How far is the deck?\"")))
		.await;
	// a question starts no task
	assert!(call(core, "progress.read", json!({ "agent": ada })).await.as_array().is_none_or(Vec::is_empty));
}

#[tokio::test]
async fn sent_tasks_are_followed_again_after_a_restart() {
	let scratch = core();
	let core = &scratch.core;
	let pip = make(core, json!({ "name": "Pip", "assistant": {} })).await;
	let plans = json!({ "p_1": { "id": "p_1", "agent": pip, "at": 1, "state": "sent", "tasks": [{ "title": "x", "brief": "y", "agent": "ada", "turn": "u3", "state": "sent", "how": "start" }] } });
	std::fs::write(super::plans_file(core, &pip), plans.to_string()).expect("written");
	super::restore(core);
	assert_eq!(core.agents.following.of("ada", "u3").len(), 1);
}
