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
			message=$(printf '%s' "$line" | sed 's/.*"message":"\([^"]*\)".*/\1/')
			case "$message" in
				ask*) printf '{"type":"ask","ask":"a1","turn":"%s","question":"Go on?","choices":["yes","no"]}\n' "$turn"; held="$turn" ;;
				*) printf '{"type":"event","turn":"%s","kind":"tool.call","data":{"name":"Read","title":"Reading"}}\n' "$turn"
					printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"You said: %s"}}\n' "$turn" "$message"
					printf '{"type":"done","turn":"%s","session":"s-1","usage":{"tokens":12,"ms":3}}\n' "$turn" ;;
			esac ;;
		*'"type":"answer"'*)
			printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"Thanks"}}\n' "$held"
			printf '{"type":"done","turn":"%s","usage":{"tokens":1,"ms":1}}\n' "$held" ;;
		*'"type":"stop"'*) printf '{"type":"done","turn":"%s","stopped":true,"usage":{}}\n' "$held" ;;
	esac
done
"#;

fn with_stand_in() -> crate::testing::Scratch {
	core_with(Some(vec!["sh".into(), "-c".into(), STAND_IN.into(), "stand-in".into()]))
}

/// Waits until an agent's status is what is wanted.
async fn until(core: &Arc<crate::Core>, agent: &str, status: &str) -> Value {
	for _ in 0..200 {
		let found = crate::agents::agent_json(core, agent).expect("the agent");
		if found["status"] == status {
			return found;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	panic!("{agent} never became {status}: {}", crate::agents::agent_json(core, agent).expect("the agent"));
}

/// Waits until an agent's conversation holds the usage that ends a turn, and the agent is idle.
async fn until_turn_ends(core: &Arc<crate::Core>, agent: &str) {
	for _ in 0..200 {
		let ended = crate::agents::conversations::events(core, agent, None, false).iter().any(|event| event["kind"] == "usage");
		if ended && crate::agents::agent_json(core, agent).is_some_and(|found| found["status"] == "idle") {
			return;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	panic!("the turn of {agent} never ended: {:?}", crate::agents::conversations::events(core, agent, None, false));
}

#[tokio::test]
async fn an_agent_is_made_changed_and_removed_and_the_narrator_stays() {
	let scratch = core();
	let core = &scratch.core;
	let ada = call(core, "agent.create", json!({ "name": "Ada", "brief": "Pricing pages" })).await;
	assert_eq!((&ada["status"], &ada["permission"], &ada["runtime"]), (&json!("idle"), &json!("edit"), &json!("claude")));
	let id = ada["id"].as_str().expect("an id");
	let listed = call(core, "agent.list", json!({})).await;
	assert_eq!(listed.as_array().map(Vec::len), Some(2));
	assert_eq!(listed[1]["id"], "narrator");
	assert_eq!(call(core, "agent.update", json!({ "agent": id, "set": { "name": "Ada L", "permission": "ask" } })).await["name"], "Ada L");
	assert_eq!(call(core, "link.resolve", json!({ "url": format!("#agent/{id}") })).await["title"], "Ada L");
	let refused = core.call("agent.remove", json!({ "agent": "narrator" }), core.person()).await.expect_err("the narrator stays");
	assert_eq!(refused.code, "refused");
	call(core, "agent.remove", json!({ "agent": id })).await;
	assert_eq!(call(core, "agent.list", json!({})).await.as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn a_turn_runs_through_the_runtime_and_is_kept() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	let turn = call(core, "agent.send", json!({ "agent": id, "message": "hello there" })).await["turn"].as_str().expect("a turn").to_string();
	assert_eq!(turn, "u1");
	until_turn_ends(core, &id).await;
	let events = call(core, "agent.events", json!({ "agent": id })).await;
	let kinds: Vec<&str> = events.as_array().expect("events").iter().filter_map(|e| e["kind"].as_str()).collect();
	assert_eq!(kinds, vec!["status", "message", "tool.call", "message", "usage"]);
	assert_eq!(events[3]["data"]["text"], "You said: hello there");
	assert_eq!(events[1]["author"], "person");
	// the runtime's session is kept to resume from, and the core's own plain story ended with the turn
	assert_eq!(crate::agents::conversations::runtime_state(core, &id)["session"], "s-1");
	let story = &call(core, "progress.read", json!({ "agent": id })).await[0];
	assert_eq!((&story["task"], &story["status"], &story["inferred"]), (&json!("hello there"), &json!("done"), &json!(true)));
	let brief = call(core, "agent.events", json!({ "agent": id, "range": [3, 4], "brief": true })).await;
	assert_eq!(brief.as_array().map(Vec::len), Some(2));
	assert_eq!(brief[1]["data"]["line"], "You said: hello there");
}

#[tokio::test]
async fn a_question_waits_for_its_answer_and_turns_queue() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.send", json!({ "agent": id, "message": "ask me first" })).await;
	let second = call(core, "agent.send", json!({ "agent": id, "message": "then this" })).await;
	assert_eq!(second["turn"], "u2");
	until(core, &id, "asking").await;
	assert_eq!(call(core, "progress.read", json!({ "agent": id })).await[0]["question"]["text"], "Go on?");
	call(core, "agent.answer", json!({ "agent": id, "ask": "a1", "value": "yes" })).await;
	until(core, &id, "idle").await;
	let events = call(core, "agent.events", json!({ "agent": id })).await;
	let said: Vec<&str> = events
		.as_array()
		.expect("events")
		.iter()
		.filter(|e| e["kind"] == "message" && e["author"] == "agent")
		.filter_map(|e| e["data"]["text"].as_str())
		.collect();
	assert_eq!(said, vec!["Thanks", "You said: then this"]);
	let again = core.call("agent.answer", json!({ "agent": id, "ask": "a1", "value": "yes" }), core.person()).await.expect_err("answered already");
	assert_eq!(again.code, "not-found");
}

#[tokio::test]
async fn a_story_is_planned_and_told_step_by_step() {
	let scratch = core();
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada" })).await["id"].as_str().expect("an id").to_string();
	let ada = crate::api::Caller::agent(id.clone(), Some("u1".into()));
	let story = core
		.call(
			"progress.plan",
			json!({ "task": "Redesign pricing", "steps": [{ "title": "Read the page", "goal": "Know what is there" }, { "title": "Compare three layouts" }] }),
			ada,
		)
		.await
		.expect("planned");
	assert_eq!((&story["current"], &story["steps"][0]["status"], &story["steps"][1]["status"]), (&json!(1), &json!("active"), &json!("todo")));
	let story = call(
		core,
		"progress.update",
		json!({ "agent": id, "changes": [
		{ "setStep": { "id": 1, "result": "Three plans, one table", "verdict": "held" } },
		{ "setCurrent": 2 },
		{ "addStep": { "title": "Write it up" } },
		{ "addMade": { "url": "#canvas/home", "title": "Home" } },
	] }),
	)
	.await;
	assert_eq!((&story["steps"][0]["status"], &story["steps"][1]["status"], &story["steps"][2]["id"]), (&json!("done"), &json!("active"), &json!(3)));
	assert_eq!(story["made"][0]["title"], "Home");
	// the bubble's one line is the current step
	assert_eq!(crate::agents::agent_json(core, &id).expect("the agent")["line"], "Compare three layouts");
	let error = core
		.call("progress.update", json!({ "agent": id, "changes": [{ "setStep": { "id": 9, "result": "x" } }] }), core.person())
		.await
		.expect_err("no such step");
	assert_eq!(error.code, "not-found");
}

#[tokio::test]
async fn every_call_of_the_schema_is_answered_by_code() {
	let scratch = core();
	assert_eq!(scratch.core.table.unbound(), Vec::<&str>::new());
}
