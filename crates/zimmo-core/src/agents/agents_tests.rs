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
	assert!(ada["face"]["color"].as_str().is_some_and(|color| color.starts_with('#')), "one made with no face has a colour: {ada}");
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
async fn an_agent_made_with_only_its_runtime_is_asked_to_name_itself_until_it_has_a_name_or_a_face() {
	let scratch = core();
	let core = &scratch.core;
	let made = call(core, "agent.create", json!({ "name": "Claude", "namesItself": true })).await;
	assert_eq!(made["namesItself"], true);
	let id = made["id"].as_str().expect("an id");
	// something else changed leaves it asked
	assert_eq!(call(core, "agent.update", json!({ "agent": id, "set": { "brief": "Pricing pages" } })).await["namesItself"], true);
	// it names itself, as itself: that is its to change, and it is asked no more
	let set = json!({ "name": "Juno", "face": { "color": "#7c3aed", "emoji": "🪐" } });
	let named = core.call("agent.update", json!({ "agent": id, "set": set }), crate::api::Caller::agent(id, None)).await.expect("an agent names itself");
	assert_eq!((&named["name"], &named["face"]["emoji"], named.get("namesItself")), (&json!("Juno"), &json!("🪐"), None));
	// the person choosing a face ends it as well; one given a name by the person was never asked
	let other = call(core, "agent.create", json!({ "name": "Claude", "namesItself": true })).await;
	let faced = call(
		core,
		"agent.update",
		json!({ "agent": other["id"], "set": { "face": { "color": "#059669", "emoji": null, "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\"/>" } } }),
	)
	.await;
	assert_eq!(faced.get("namesItself"), None);
	assert_eq!(call(core, "agent.create", json!({ "name": "Ada" })).await.get("namesItself"), None);
	// a personal assistant is named by the person who makes it
	let assistant = call(core, "agent.create", json!({ "name": "Pat", "namesItself": true, "assistant": { "send": "ask" } })).await;
	assert_eq!(assistant.get("namesItself"), None);
}

#[tokio::test]
async fn a_face_holds_a_colour_an_emoji_and_a_drawing_and_nothing_else() {
	let scratch = core();
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "face": { "color": "#abc", "emoji": "👩🏽‍🚀" } })).await["id"].as_str().expect("an id").to_string();
	for face in [
		json!({ "color": "red; background: url(//elsewhere)" }),
		json!({ "color": "#12345" }),
		json!({ "emoji": "a whole sentence" }),
		json!({ "svg": "<script>alert(1)</script>" }),
		json!({ "svg": format!("<svg>{}</svg>", "x".repeat(300_000)) }),
		json!({ "color": "#2563eb", "picture": "https://elsewhere/face.png" }),
		json!({ "emoji": 7 }),
		json!("🙂"),
	] {
		let refused = core.call("agent.update", json!({ "agent": id, "set": { "face": face } }), core.person()).await.expect_err("not a face");
		assert_eq!(refused.code, "bad-arguments", "{face}");
		let refused = core.call("agent.create", json!({ "name": "Bo", "face": face }), core.person()).await;
		assert!(refused.is_err_and(|wrong| wrong.code == "bad-arguments"), "{face}");
	}
	// what the page sends for a face with no emoji and no drawing
	let plain = call(core, "agent.update", json!({ "agent": id, "set": { "face": { "color": "#2563EB", "emoji": null, "svg": null } } })).await;
	assert_eq!(plain["face"]["color"], "#2563EB");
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
	// the runtime's session is kept to resume from
	assert_eq!(crate::agents::conversations::runtime_state(core, &id)["session"], "s-1");
	// a turn adds no task: the agent's record says what it was asked, and that it is over
	assert_eq!(call(core, "progress.read", json!({})).await, json!([]));
	let work = &call(core, "agent.list", json!({})).await[0]["work"];
	assert_eq!((&work["asked"], &work["status"]), (&json!("hello there"), &json!("done")));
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
	assert_eq!(crate::agents::progress::at_hand(core, &id).expect("what was asked")["question"]["text"], "Go on?");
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
async fn a_runtime_made_stale_during_a_turn_starts_anew_only_once_the_turn_is_over() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Echo", "runtime": "echo", "namesItself": true })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.send", json!({ "agent": id, "message": "ask me first" })).await;
	until(core, &id, "asking").await;
	// the agent names itself half way through its turn: its runtime takes the name at its next start
	let set = json!({ "name": "Juno", "face": { "color": "#7c3aed", "emoji": "🪐" } });
	core.call("agent.update", json!({ "agent": id, "set": set }), crate::api::Caller::agent(&id, None)).await.expect("an agent names itself");
	assert!(core.agents.runtimes.restarts(&id));
	// what the turn is still told reaches the runtime it runs in: the turn ends, where a new program would know nothing of it
	call(core, "agent.answer", json!({ "agent": id, "ask": "a1", "value": "yes" })).await;
	until(core, &id, "idle").await;
	assert!(core.agents.runtimes.restarts(&id), "it starts anew with its next turn, not in this one");
	call(core, "agent.send", json!({ "agent": id, "message": "next" })).await;
	until_turn_ends(core, &id).await;
	for _ in 0..200 {
		if said_by(core, &id).await.len() == 2 {
			break;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	assert_eq!(said_by(core, &id).await, vec!["Thanks", "You said: next"]);
	assert!(!core.agents.runtimes.restarts(&id));
}

/// What an agent said in its conversation, in order.
async fn said_by(core: &Arc<crate::Core>, agent: &str) -> Vec<String> {
	let events = call(core, "agent.events", json!({ "agent": agent })).await;
	let said = events.as_array().expect("events").iter().filter(|event| event["kind"] == "message" && event["author"] == "agent");
	said.filter_map(|event| event["data"]["text"].as_str().map(str::to_string)).collect()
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
	// the agent's one line is the current step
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

/// A stand-in runtime that declares what E.8 names: it says it is ready and can be steered and
/// rewound, lists one command of its own, holds a turn that starts with "slow" until words are
/// added to it, reports usage with a plan limit, and starts a new session when rewound.
const STEERABLE: &str = r#"
while IFS= read -r line; do
	case "$line" in
		*'"type":"start"'*)
			printf '{"type":"ready","can":{"steer":"next-step","rewind":true,"fork":true,"commands":true,"usage":["tokens","limits"],"live":["model"]}}\n'
			printf '{"type":"commands","commands":[{"name":"compact","about":"Shorten the conversation","args":"notes","from":"runtime"},{"name":"status","about":"shadowed"}]}\n'
			printf '{"type":"session","session":"s-1"}\n' ;;
		*'"type":"turn"'*)
			turn=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/')
			message=$(printf '%s' "$line" | sed 's/.*"message":"\([^"]*\)".*/\1/')
			printf '{"type":"mark","turn":"%s","message":"m-%s"}\n' "$turn" "$turn"
			printf '{"type":"effort","level":"high","model":"default"}\n' 
			case "$message" in
				slow*) held="$turn"
					printf '{"type":"event","turn":"%s","kind":"tool.call","data":{"name":"Think","title":"Thinking"}}\n' "$turn" ;;
				*) printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"You said: %s"}}\n' "$turn" "$message"
					printf '{"type":"usage","turn":"%s","tokens":40,"cost":0.5,"limits":[{"window":"five_hour","used":1,"resets":4102444800000,"status":"rejected"}]}\n' "$turn"
					printf '{"type":"done","turn":"%s","usage":{"tokens":40,"ms":3,"cost":0.5}}\n' "$turn" ;;
			esac ;;
		*'"type":"steer"'*)
			message=$(printf '%s' "$line" | sed 's/.*"message":"\([^"]*\)".*/\1/')
			printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"Heard: %s"}}\n' "$held" "$message"
			printf '{"type":"done","turn":"%s","usage":{"tokens":2,"ms":1}}\n' "$held" ;;
		*'"type":"rewind"'*) printf '{"type":"session","session":"s-2"}\n' ;;
		*'"type":"fork"'*)
			made=$(printf '%s' "$line" | sed 's/.*"agent":"\([^"]*\)".*/\1/')
			printf '{"type":"forked","agent":"%s","session":"s-fork"}\n' "$made" ;;
		*'"type":"stop"'*) printf '{"type":"done","turn":"%s","stopped":true,"usage":{}}\n' "$held" ;;
	esac
done
"#;

async fn until_ready(core: &Arc<crate::Core>, agent: &str) {
	for _ in 0..200 {
		if core.agents.live.lock().get(agent).is_some_and(|live| live.can["steer"].is_string()) {
			return;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	panic!("{agent}'s runtime never said it was ready");
}

#[tokio::test]
async fn words_during_a_turn_are_added_to_it_when_the_runtime_can_be_steered() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), STEERABLE.into(), "steerable".into()]));
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.send", json!({ "agent": id, "message": "slow one" })).await;
	until(core, &id, "working").await;
	until_ready(core, &id).await;
	let added = call(core, "agent.send", json!({ "agent": id, "message": "and this" })).await;
	assert_eq!((&added["turn"], &added["steered"]), (&json!("u1"), &json!(true)));
	until(core, &id, "idle").await;
	let events = call(core, "agent.events", json!({ "agent": id })).await;
	let steered = events.as_array().expect("events").iter().find(|e| e["data"]["steered"] == true).expect("the words added to the turn");
	assert_eq!((&steered["turn"], &steered["author"]), (&json!("u1"), &json!("person")));
	assert!(events.as_array().expect("events").iter().any(|e| e["data"]["text"] == "Heard: and this"));
	// with `when: after` the words wait for the turn instead
	call(core, "agent.send", json!({ "agent": id, "message": "slow two" })).await;
	until(core, &id, "working").await;
	let waits = call(core, "agent.send", json!({ "agent": id, "message": "later", "when": "after" })).await;
	assert_eq!((&waits["turn"], &waits["steered"]), (&json!("u3"), &json!(false)));
	assert_eq!(call(core, "agent.queue", json!({ "agent": id })).await[0]["message"], "later");
	// an app's own words queue too; the person's, typed in its composer, say `when: now` and are added to the turn
	let app = crate::api::Caller::app("#app/agents", Some("you".into()));
	let by_itself = core.call("agent.send", json!({ "agent": id, "message": "from the app" }), app.clone()).await.expect("sent");
	assert_eq!(by_itself["steered"], false);
	let typed = core.call("agent.send", json!({ "agent": id, "message": "typed in it", "when": "now" }), app).await.expect("sent");
	assert_eq!((&typed["turn"], &typed["steered"]), (&json!("u2"), &json!(true)));
}

/// A stand-in runtime that says when it read words added to a turn, and gives them back until it
/// has (E.8 recall): words that start with "read" are read at once, "die" ends the program, "lose"
/// are given back unasked as words it will never read ("lose held": as a stopped turn's are), "end"
/// end the turn, and any others wait unread. A turn that starts with "slow" is held until then.
const RECALLING: &str = r#"
unread=" "
while IFS= read -r line; do
	case "$line" in
		*'"type":"start"'*) printf '{"type":"ready","can":{"steer":"next-step","recall":true}}\n' ;;
		*'"type":"turn"'*)
			turn=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/')
			message=$(printf '%s' "$line" | sed 's/.*"message":"\([^"]*\)".*/\1/')
			case "$message" in
				slow*) held="$turn"
					printf '{"type":"event","turn":"%s","kind":"tool.call","data":{"name":"Think","title":"Thinking"}}\n' "$turn" ;;
				*) printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"You said: %s"}}\n' "$turn" "$message"
					printf '{"type":"done","turn":"%s","usage":{"tokens":4,"ms":3}}\n' "$turn" ;;
			esac ;;
		*'"type":"unsteer"'*)
			steer=$(printf '%s' "$line" | sed 's/.*"steer":"\([^"]*\)".*/\1/')
			ask=$(printf '%s' "$line" | sed 's/.*"ask":"\([^"]*\)".*/\1/')
			case "$unread" in
				*" $steer "*) unread=$(printf '%s' "$unread" | sed "s/ $steer / /")
					printf '{"type":"unsteered","ask":"%s","steer":"%s","done":true}\n' "$ask" "$steer" ;;
				*) printf '{"type":"unsteered","ask":"%s","steer":"%s","done":false}\n' "$ask" "$steer" ;;
			esac ;;
		*'"type":"steer"'*)
			steer=$(printf '%s' "$line" | sed 's/.*"steer":"\([^"]*\)".*/\1/')
			message=$(printf '%s' "$line" | sed 's/.*"message":"\([^"]*\)".*/\1/')
			case "$message" in
				die*) exit 0 ;;
				"lose held"*) printf '{"type":"unsteered","steer":"%s","done":true,"held":true}\n' "$steer" ;;
				lose*) printf '{"type":"unsteered","steer":"%s","done":true}\n' "$steer" ;;
				end*) printf '{"type":"steered","turn":"%s","steer":"%s"}\n' "$held" "$steer"
					printf '{"type":"done","turn":"%s","usage":{"tokens":2,"ms":1}}\n' "$held" ;;
				read*) printf '{"type":"steered","turn":"%s","steer":"%s"}\n' "$held" "$steer"
					printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"Heard: %s"}}\n' "$held" "$message" ;;
				*) unread="$unread$steer " ;;
			esac ;;
		*'"type":"stop"'*) printf '{"type":"done","turn":"%s","stopped":true,"usage":{}}\n' "$held" ;;
	esac
done
"#;

/// The words an agent has not read, and the words waiting in its queue, as they are shown.
fn waiting_words(core: &Arc<crate::Core>, agent: &str) -> (Vec<String>, Vec<String>) {
	let found = crate::agents::agent_json(core, agent).expect("the agent");
	let words = |list: &Value| list.as_array().into_iter().flatten().filter_map(|one| one["message"].as_str().map(str::to_string)).collect::<Vec<_>>();
	(words(&found["steers"]), words(&found["queue"]))
}

#[tokio::test]
async fn words_added_to_a_turn_can_be_taken_back_until_the_agent_has_read_them() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), RECALLING.into(), "recalling".into()]));
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	let person_said = |events: &Value| {
		events
			.as_array()
			.expect("events")
			.iter()
			.filter(|e| e["author"] == "person")
			.filter_map(|e| e["data"]["text"].as_str().map(str::to_string))
			.collect::<Vec<_>>()
	};
	call(core, "agent.send", json!({ "agent": id, "message": "slow one" })).await;
	until(core, &id, "working").await;
	until_ready(core, &id).await;
	// added to the turn, they wait unread: shown with the agent, and in no conversation yet
	let added = call(core, "agent.send", json!({ "agent": id, "message": "and this", "attachments": ["#asset/notes/a.png"] })).await;
	assert_eq!((&added["turn"], &added["steered"]), (&json!("u1"), &json!(true)));
	let unread = crate::agents::agent_json(core, &id).expect("the agent")["steers"].clone();
	assert_eq!((unread.as_array().map(Vec::len), &unread[0]["message"], &unread[0]["turn"]), (Some(1), &json!("and this"), &json!("u1")));
	assert_eq!(person_said(&call(core, "agent.events", json!({ "agent": id })).await), vec!["slow one"]);
	// taken back, the words are answered for the field, and were never said
	let back = call(core, "agent.recall", json!({ "agent": id, "steer": unread[0]["steer"] })).await;
	assert_eq!((&back["message"], &back["attachments"]), (&json!("and this"), &json!(["#asset/notes/a.png"])));
	assert_eq!(waiting_words(core, &id), (vec![], vec![]));
	assert_eq!(person_said(&call(core, "agent.events", json!({ "agent": id })).await), vec!["slow one"]);
	let twice = core.call("agent.recall", json!({ "agent": id, "steer": unread[0]["steer"] }), core.person()).await.expect_err("taken back already");
	assert_eq!(twice.code, "conflict");
	// read by the agent, they are said in the conversation where it read them, and can no longer be taken back
	call(core, "agent.send", json!({ "agent": id, "message": "read this" })).await;
	let mut said = Vec::new();
	for _ in 0..200 {
		said = person_said(&call(core, "agent.events", json!({ "agent": id })).await);
		if said.len() == 2 {
			break;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	assert_eq!(said, vec!["slow one", "read this"]);
	let events = call(core, "agent.events", json!({ "agent": id })).await;
	let read = events.as_array().expect("events").iter().find(|e| e["data"]["text"] == "read this").expect("the words read");
	assert_eq!((&read["turn"], &read["data"]["steered"]), (&json!("u1"), &json!(true)));
	assert_eq!(waiting_words(core, &id), (vec![], vec![]));
	// kept in the runtime state while they wait, so a core that stops does not lose them
	call(core, "agent.send", json!({ "agent": id, "message": "wait here" })).await;
	assert_eq!(crate::agents::conversations::runtime_state(core, &id)["steers"][0]["message"], "wait here");
	// Stop takes back what was not read: it waits first in the queue, held, and is in no conversation
	call(core, "agent.send", json!({ "agent": id, "message": "after it", "when": "after" })).await;
	call(core, "agent.stop", json!({ "agent": id })).await;
	until(core, &id, "stopped").await;
	assert_eq!(waiting_words(core, &id), (vec![], vec!["wait here".to_string(), "after it".to_string()]));
	assert_eq!(crate::agents::agent_json(core, &id).expect("the agent")["held"], true);
	assert_eq!(crate::agents::conversations::runtime_state(core, &id)["steers"], json!([]));
	assert_eq!(person_said(&call(core, "agent.events", json!({ "agent": id })).await), vec!["slow one", "read this"]);
}

#[tokio::test]
async fn words_an_agent_never_read_wait_in_its_queue_when_its_runtime_ends_or_the_core_starts_again() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), RECALLING.into(), "recalling".into()]));
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.send", json!({ "agent": id, "message": "slow one" })).await;
	until(core, &id, "working").await;
	until_ready(core, &id).await;
	call(core, "agent.send", json!({ "agent": id, "message": "keep me" })).await;
	// the core stopped and started: the runtime that held them is gone, so they are the queue's first, held
	core.agents.live.lock().get_mut(&id).expect("live").steers.clear();
	crate::agents::turns::restore_queues(core);
	let found = crate::agents::agent_json(core, &id).expect("the agent");
	assert_eq!((waiting_words(core, &id), &found["held"]), ((vec![], vec!["keep me".to_string()]), &json!(true)));
	call(core, "agent.queue", json!({ "agent": id, "action": "remove", "turn": found["queue"][0]["turn"] })).await;
	// the program ends with words unread: they went with it, and wait in the queue for the person to let go
	call(core, "agent.send", json!({ "agent": id, "message": "and me" })).await;
	assert_eq!(waiting_words(core, &id).0, vec!["and me"]);
	call(core, "agent.send", json!({ "agent": id, "message": "die now" })).await;
	for _ in 0..200 {
		if waiting_words(core, &id).1.len() == 2 {
			break;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	assert_eq!(waiting_words(core, &id), (vec![], vec!["and me".to_string(), "die now".to_string()]));
	assert_eq!(crate::agents::agent_json(core, &id).expect("the agent")["held"], true);
}

#[tokio::test]
async fn words_a_runtime_gives_back_unasked_are_its_next_turn_or_wait_held_when_it_says_so() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), RECALLING.into(), "recalling".into()]));
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.send", json!({ "agent": id, "message": "slow one" })).await;
	until(core, &id, "working").await;
	until_ready(core, &id).await;
	// words the runtime will never read: no longer unread, and first in the queue
	call(core, "agent.send", json!({ "agent": id, "message": "lose me" })).await;
	for _ in 0..200 {
		if waiting_words(core, &id).1.len() == 1 {
			break;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	assert_eq!(waiting_words(core, &id), (vec![], vec!["lose me".to_string()]));
	assert_eq!(crate::agents::agent_json(core, &id).expect("the agent")["held"], false);
	// the turn ends: they are the next turn by themselves, said then as any message is
	call(core, "agent.send", json!({ "agent": id, "message": "end it" })).await;
	for _ in 0..200 {
		if said_by(core, &id).await.iter().any(|said| said == "You said: lose me") {
			break;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	assert_eq!(said_by(core, &id).await, vec!["You said: lose me"]);
	until(core, &id, "idle").await;
	// given back as a stopped turn's words are, they wait held instead
	call(core, "agent.send", json!({ "agent": id, "message": "slow two" })).await;
	until(core, &id, "working").await;
	call(core, "agent.send", json!({ "agent": id, "message": "lose held words" })).await;
	for _ in 0..200 {
		if waiting_words(core, &id).1.len() == 1 {
			break;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	assert_eq!(waiting_words(core, &id), (vec![], vec!["lose held words".to_string()]));
	assert_eq!(crate::agents::agent_json(core, &id).expect("the agent")["held"], true);
}

#[tokio::test]
async fn the_queue_is_kept_changed_held_by_stop_and_let_go() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.send", json!({ "agent": id, "message": "ask me first" })).await;
	until(core, &id, "asking").await;
	// a runtime that never said it can be steered: the person's words queue
	let queued = call(core, "agent.send", json!({ "agent": id, "message": "second" })).await;
	assert_eq!(queued["steered"], false);
	call(core, "agent.send", json!({ "agent": id, "message": "third" })).await;
	let words = |queue: &Value| queue.as_array().expect("a queue").iter().map(|q| q["message"].as_str().unwrap_or_default().to_string()).collect::<Vec<_>>();
	let moved = call(core, "agent.queue", json!({ "agent": id, "action": "move", "turn": "u3", "to": 0 })).await;
	assert_eq!(words(&moved), vec!["third", "second"]);
	let edited = call(core, "agent.queue", json!({ "agent": id, "action": "edit", "turn": "u2", "message": "second, better" })).await;
	assert_eq!(words(&edited), vec!["third", "second, better"]);
	// kept in the runtime state, so a restart of the core finds it
	assert_eq!(crate::agents::conversations::runtime_state(core, &id)["queue"].as_array().map(Vec::len), Some(2));
	call(core, "agent.stop", json!({ "agent": id })).await;
	let held = crate::agents::agent_json(core, &id).expect("the agent");
	assert_eq!((&held["held"], held["queue"].as_array().map(Vec::len)), (&json!(true), Some(2)));
	// put back after a restart, still held
	core.agents.live.lock().remove(&id);
	crate::agents::turns::restore_queues(core);
	assert_eq!(crate::agents::agent_json(core, &id).expect("the agent")["held"], true);
	let removed = call(core, "agent.queue", json!({ "agent": id, "action": "remove", "turn": "u3" })).await;
	assert_eq!(words(&removed), vec!["second, better"]);
	call(core, "agent.queue", json!({ "agent": id, "action": "release" })).await;
	let mut heard = false;
	for _ in 0..200 {
		let said = call(core, "agent.events", json!({ "agent": id })).await;
		if said.as_array().expect("events").iter().any(|e| e["data"]["text"] == "You said: second, better") {
			heard = true;
			break;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	assert!(heard, "the released message never ran");
	let bad =
		core.call("agent.queue", json!({ "agent": id, "action": "edit", "turn": "u9", "message": "x" }), core.person()).await.expect_err("no such message");
	assert_eq!(bad.code, "not-found");
}

#[tokio::test]
async fn own_commands_usage_limits_rewind_fork_export_and_search_work_for_a_runtime_that_says_it_can() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), STEERABLE.into(), "steerable".into()]));
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.send", json!({ "agent": id, "message": "hello there" })).await;
	until_turn_ends(core, &id).await;
	until_ready(core, &id).await;
	// commands: ZimmoCanvas's own first, then the runtime's, one it shadows left out
	let commands = call(core, "agent.commands", json!({ "agent": id })).await;
	let names: Vec<(&str, &str)> =
		commands.as_array().expect("commands").iter().map(|c| (c["name"].as_str().unwrap_or_default(), c["from"].as_str().unwrap_or_default())).collect();
	assert_eq!(names, vec![("status", "zimmo"), ("usage", "zimmo"), ("model", "zimmo"), ("rewind", "zimmo"), ("help", "zimmo"), ("compact", "runtime")]);
	let status = call(core, "agent.send", json!({ "agent": id, "message": "/status" })).await;
	assert!(status["answer"].as_str().is_some_and(|words| words.starts_with("Ada is idle.")), "{status}");
	assert!(
		call(core, "agent.send", json!({ "agent": id, "message": "/help" })).await["answer"].as_str().is_some_and(|words| words.contains("/compact notes"))
	);
	// usage: kept on the agent and by day; the plan limit it ran out of is in the notification center
	assert_eq!(crate::agents::agent_json(core, &id).expect("the agent")["usage"]["tokens"], 40);
	let used = call(core, "usage.read", json!({ "agent": id })).await;
	assert_eq!((&used["days"][0]["turns"], &used["days"][0]["tokens"], &used["days"][0]["cost"]), (&json!(1), &json!(40), &json!(0.5)));
	// the runtime's own login on the server paid, and the limit is that account's, not Claude's
	assert_eq!((&used["days"][0]["account"], &used["accounts"][0]["account"]), (&json!("server-echo"), &json!("server-echo")));
	assert_eq!(used["accounts"][0]["limits"][0]["status"], "rejected");
	let listed = call(core, "notify.list", json!({})).await;
	let limit =
		listed.as_array().expect("notifications").iter().find(|n| n["title"] == "Ada's account reached its five-hour limit").expect("the limit, in the center");
	assert_eq!(limit["answers"].as_array().and_then(|a| a.last()).map(|a| a["id"].clone()), Some(json!("wait")));
	// the level it ran at, with none of its own: kept as its own, and remembered for its model
	assert_eq!(crate::agents::record(core, &id).expect("the agent")["effort"], "high");
	assert_eq!(core.db.kept("effort-default|echo|default").as_deref(), Some("high"));
	// export
	let exported = call(core, "agent.export", json!({ "agent": id })).await;
	assert!(exported["markdown"].as_str().is_some_and(|md| md.contains("**You:** hello there") && md.contains("**Ada:** You said: hello there")));
	// search finds words in the conversation, opened at the message
	let found = call(core, "search.find", json!({ "query": "hello the", "kinds": ["conversation"] })).await;
	assert!(found[0]["url"].as_str().is_some_and(|url| url.starts_with(&format!("#agent/{id}?at="))), "{found}");
	// fork: a second agent with the conversation up to the turn and its own session
	let forked = call(core, "agent.fork", json!({ "agent": id, "turn": "u1" })).await;
	let made = forked["id"].as_str().expect("the fork").to_string();
	assert_eq!(forked["name"], "Ada (fork)");
	for _ in 0..200 {
		if crate::agents::conversations::runtime_state(core, &made)["session"] == "s-fork" {
			break;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	assert_eq!(crate::agents::conversations::runtime_state(core, &made)["session"], "s-fork");
	assert!(call(core, "agent.events", json!({ "agent": made })).await.as_array().expect("events").iter().any(|e| e["data"]["text"] == "hello there"));
	// rewind: the words come back, and the runtime goes on from a new session
	let back = call(core, "agent.rewind", json!({ "agent": id, "turn": "u1" })).await;
	assert_eq!(back["message"], "hello there");
	for _ in 0..200 {
		if crate::agents::conversations::runtime_state(core, &id)["session"] == "s-2" {
			break;
		}
		tokio::time::sleep(Duration::from_millis(25)).await;
	}
	assert_eq!(crate::agents::conversations::runtime_state(core, &id)["session"], "s-2");
}

#[tokio::test]
async fn a_runtime_that_cannot_rewind_is_refused_and_agent_fields_are_checked() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.send", json!({ "agent": id, "message": "hello" })).await;
	until_turn_ends(core, &id).await;
	let refused = core.call("agent.rewind", json!({ "agent": id, "turn": "u1" }), core.person()).await.expect_err("it cannot rewind");
	assert_eq!(refused.code, "refused");
	let set = call(
		core,
		"agent.update",
		json!({ "agent": id, "set": { "effort": "high", "skills": ["own", "user"], "mcp": { "files": { "type": "stdio", "command": "files-mcp" } } } }),
	)
	.await;
	assert_eq!((&set["effort"], &set["skills"][1]), (&json!("high"), &json!("user")));
	for bad in [json!({ "effort": "huge" }), json!({ "skills": ["theirs"] }), json!({ "mcp": { "zimmo": {} } })] {
		let error = core.call("agent.update", json!({ "agent": id, "set": bad }), core.person()).await.expect_err("refused");
		assert_eq!(error.code, "bad-arguments");
	}
	let ada = crate::api::Caller::agent(id.clone(), None);
	let error = core.call("agent.update", json!({ "agent": id, "set": { "skills": ["own"] } }), ada).await.expect_err("an agent does not widen itself");
	assert_eq!(error.code, "refused");
}

#[tokio::test]
async fn a_turn_costs_what_it_added_to_its_sessions_running_cost() {
	let scratch = core();
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada" })).await["id"].as_str().expect("an id").to_string();
	// running costs as a runtime tells them: 1, then 3, then a new session at 0.5
	for (turn, running) in [("u1", 1.0), ("u2", 3.0), ("u3", 0.5)] {
		crate::agents::conversations::append(core, &id, turn, "usage", "agent", json!({ "usage": { "tokens": 10, "cost": running } }));
	}
	let used = call(core, "usage.read", json!({ "agent": id })).await;
	assert_eq!((&used["days"][0]["turns"], &used["days"][0]["cost"]), (&json!(3), &json!(3.5)));
}

/// A stand-in runtime that says it can report its context window, and does.
const CONTEXT_STAND_IN: &str = r#"
while IFS= read -r line; do
	case "$line" in
		*'"type":"start"'*) printf '{"type":"ready","can":{"context":true}}\n' ;;
		*'"type":"context"'*)
			ask=$(printf '%s' "$line" | sed 's/.*"ask":"\([^"]*\)".*/\1/')
			printf '{"type":"context","ask":"%s","breakdown":{"model":"m","used":52000,"max":400000,"parts":[{"id":"system_prompt","name":"System prompt","tokens":4000,"kind":"used"},{"id":"free_space","name":"Free","tokens":348000,"kind":"free"}]}}\n' "$ask" ;;
	esac
done
"#;

#[tokio::test]
async fn what_fills_an_agents_context_window_is_asked_of_its_runtime() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), CONTEXT_STAND_IN.into(), "stand-in".into()]));
	let core = &scratch.core;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
	// until its runtime says it can, it is not asked
	assert_eq!(core.call("agent.context", json!({ "agent": id }), core.person()).await.expect_err("not declared").code, "not-built");
	call(core, "agent.send", json!({ "agent": id, "message": "hello" })).await;
	until(core, &id, "working").await;
	let breakdown = call(core, "agent.context", json!({ "agent": id })).await;
	assert_eq!((&breakdown["used"], &breakdown["max"]), (&json!(52000), &json!(400000)));
	assert_eq!(breakdown["parts"][0]["name"], "System prompt");
	// /context answers the same in words, without a turn
	let said = call(core, "agent.send", json!({ "agent": id, "message": "/context" })).await;
	assert!(said["answer"].as_str().is_some_and(|words| words.starts_with("52k of 400k tokens (13%)") && words.contains("System prompt: 4k")), "{said}");
}

/// A stand-in runtime whose turn starts a helper that goes on after the turn ends; when the helper is
/// done, the runtime begins a turn by itself (E.2 helpers).
const HELPER_STAND_IN: &str = r#"
case "$1" in
	list) printf '[{"runtime":"tool","title":"Tool","ready":true,"models":[],"can":{"helpers":true}}]\n' ;;
	tool)
		while IFS= read -r line; do
			case "$line" in
				*'"type":"turn"'*)
					turn=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/')
					printf '{"type":"event","turn":"%s","kind":"helper","data":{"id":"h1","title":"Look it up","state":"running"}}\n' "$turn"
					printf '{"type":"event","turn":"%s","helper":"h1","kind":"tool.call","data":{"id":"c1","name":"Search","title":"Searching","input":{}}}\n' "$turn"
					printf '{"type":"done","turn":"%s","usage":{}}\n' "$turn"
					sleep 1
					printf '{"type":"event","turn":"%s","helper":"h1","kind":"tool.result","data":{"use":"c1","content":"found","error":false}}\n' "$turn"
					printf '{"type":"event","turn":"%s","kind":"helper","data":{"id":"h1","title":"Look it up","state":"done","summary":"found"}}\n' "$turn"
					printf '{"type":"begun","turn":"r-1","why":"Look it up finished"}\n{"type":"event","turn":"r-1","kind":"message","data":{"text":"It found it."}}\n{"type":"done","turn":"r-1","usage":{}}\n' ;;
			esac
		done ;;
esac
"#;

#[tokio::test]
async fn a_helper_is_tracked_past_its_turn_and_the_turn_the_runtime_begins_itself_is_kept() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), HELPER_STAND_IN.into(), "stand-in".into()]));
	let core = &scratch.core;
	call(core, "runtime.list", json!({})).await;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "tool" })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.send", json!({ "agent": id, "message": "go" })).await;
	// the turn ended, the helper still works, and the agent is free
	let mut seen = Value::Null;
	for _ in 0..80 {
		seen = crate::agents::agent_json(core, &id).expect("Ada");
		if seen["status"] == "idle" && seen["helpers"].as_array().is_some_and(|helpers| helpers.len() == 1) {
			break;
		}
		tokio::time::sleep(Duration::from_millis(10)).await;
	}
	assert_eq!((&seen["status"], &seen["helpers"][0]["title"], &seen["line"]), (&json!("idle"), &json!("Look it up"), &json!("Helper working: Look it up")));
	// then it ends, and the agent goes on by itself in a turn of the runtime's own
	for _ in 0..300 {
		let events = crate::agents::conversations::events(core, &id, None, false);
		if events.iter().any(|event| event["turn"] == "r-1" && event["kind"] == "usage") {
			break;
		}
		tokio::time::sleep(Duration::from_millis(10)).await;
	}
	let events = crate::agents::conversations::events(core, &id, None, false);
	let helper_steps = events.iter().filter(|event| event["data"]["helper"] == "h1").count();
	assert_eq!(helper_steps, 2, "the helper's call and its result, kept under the turn that started it");
	assert!(events.iter().any(|event| event["turn"] == "r-1" && event["data"]["begun"] == "Look it up finished"));
	let after = crate::agents::agent_json(core, &id).expect("Ada");
	assert_eq!((&after["status"], after["helpers"].as_array().map(Vec::len)), (&json!("idle"), Some(0)));
}

/// A stand-in runtime that streams its words, keeps a to-do list, and forks from its newest turn alone.
const ADDITIONS_STAND_IN: &str = r#"
case "$1" in
	list) printf '[{"runtime":"tool","title":"Tool","ready":true,"models":[],"can":{"stream":true,"todo":true,"fork":"latest","resume":true}}]\n' ;;
	tool)
		while IFS= read -r line; do
			case "$line" in
				*'"type":"turn"'*)
					turn=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/')
					printf '{"type":"event","turn":"%s","kind":"todo","data":{"items":[{"text":"Read","state":"done"},{"text":"Write","state":"active"}]}}\n' "$turn"
					printf '{"type":"event","turn":"%s","kind":"delta","data":{"text":"Hel"}}\n{"type":"event","turn":"%s","kind":"delta","data":{"text":"lo"}}\n' "$turn" "$turn"
					printf '{"type":"event","turn":"%s","kind":"message","data":{"text":"Hello"}}\n{"type":"done","turn":"%s","usage":{}}\n' "$turn" "$turn" ;;
				*'"type":"start"'*) printf '{"type":"ready","can":{"stream":true,"todo":true,"fork":"latest","resume":true}}\n' ;;
				*'"type":"fork"'*) printf '{"type":"forked","agent":"x","session":"s2"}\n' ;;
			esac
		done ;;
esac
"#;

#[tokio::test]
async fn streamed_words_are_not_kept_a_todo_list_is_and_a_latest_only_fork_refuses_an_older_message() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), ADDITIONS_STAND_IN.into(), "stand-in".into()]));
	let core = &scratch.core;
	call(core, "runtime.list", json!({})).await;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "tool" })).await["id"].as_str().expect("an id").to_string();
	for message in ["one", "two"] {
		call(core, "agent.send", json!({ "agent": id, "message": message })).await;
		for _ in 0..200 {
			let ended = crate::agents::conversations::events(core, &id, None, false).iter().filter(|event| event["kind"] == "usage").count();
			if ended == if message == "one" { 1 } else { 2 } {
				break;
			}
			tokio::time::sleep(Duration::from_millis(10)).await;
		}
	}
	let events = crate::agents::conversations::events(core, &id, None, false);
	assert!(!events.iter().any(|event| event["kind"] == "delta"), "streamed words are not kept");
	let todo = events.iter().find(|event| event["kind"] == "todo").expect("the to-do list is kept");
	assert_eq!(todo["data"]["items"][1]["state"], "active");
	// the newest message forks; an older one is refused
	let older = core.call("agent.fork", json!({ "agent": id, "turn": "u1" }), core.person()).await.expect_err("older");
	assert_eq!(older.code, "refused");
	let newest = core.call("agent.fork", json!({ "agent": id, "turn": "u2" }), core.person()).await;
	assert!(newest.is_ok(), "{:?}", newest.err().map(|e| e.message));
}

/// A stand-in runtime that lists one model by itself, and, asked an account's models (`models <runtime>`),
/// answers the ones that account can use, saying which folder it was asked for.
const MODELS_STAND_IN: &str = r#"
case "$1" in
	list) printf '[{"runtime":"tool","title":"Tool","ready":true,"models":[{"id":"placeholder","title":"Placeholder"}],"can":{},"auth":{"key":"TOOL_API_KEY"}}]\n' ;;
	models) printf '{"type":"models","models":[{"id":"default","title":"Default"},{"id":"big-%s","title":"Big"},{"id":"small","title":"Small"}]}\n' "${TOOL_API_KEY:-none}" ;;
esac
"#;

#[tokio::test]
async fn an_accounts_models_are_asked_of_its_runtime_before_any_session_and_kept() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), MODELS_STAND_IN.into(), "stand-in".into()]));
	let core = &scratch.core;
	// the runtimes are listed, as at any start, so the key goes in the variable the runtime names
	call(core, "runtime.list", json!({})).await;
	let account = call(core, "account.add", json!({ "title": "Work", "runtime": "tool", "key": "k1" })).await;
	let id = account["id"].as_str().expect("an id").to_string();
	// no agent has run on it, yet the menu is the account's own, not the runtime's placeholder
	let ids = |listed: &Value| listed.as_array().expect("a list").iter().map(|one| one["id"].as_str().unwrap_or_default().to_string()).collect::<Vec<_>>();
	assert_eq!(ids(&call(core, "models.list", json!({ "runtime": "tool", "account": id })).await), vec!["default", "big-k1", "small"]);
	// the server's own login is asked with no account's variables
	assert_eq!(ids(&call(core, "models.list", json!({ "runtime": "tool" })).await), vec!["default", "big-none", "small"]);
	// kept for the next start
	assert!(core.db.kept(&format!("models|tool|{id}")).is_some_and(|kept| kept.contains("big-k1")));
}

/// A stand-in runtime that, started, says what it can do and its own commands, and answers what fills its window.
const WAKE_STAND_IN: &str = r#"
case "$1" in
	list) printf '[{"runtime":"tool","title":"Tool","ready":true,"models":[],"can":{}}]\n' ;;
	tool)
		while IFS= read -r line; do
			case "$line" in
				*'"type":"start"'*)
					printf '{"type":"ready","can":{"commands":true,"compact":"manual","context":true}}\n'
					printf '{"type":"commands","commands":[{"name":"compact","about":"Compact"}]}\n' ;;
				*'"type":"context"'*)
					ask=$(printf '%s' "$line" | sed 's/.*"ask":"\([^"]*\)".*/\1/')
					printf '{"type":"context","ask":"%s","breakdown":{"used":5000,"max":200000,"parts":[]}}\n' "$ask" ;;
			esac
		done ;;
esac
"#;

#[tokio::test]
async fn switching_to_an_agent_wakes_its_runtime_with_no_turn() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), WAKE_STAND_IN.into(), "stand-in".into()]));
	let core = &scratch.core;
	call(core, "runtime.list", json!({})).await;
	let id = call(core, "agent.create", json!({ "name": "Ada", "runtime": "tool" })).await["id"].as_str().expect("an id").to_string();
	assert!(!core.agents.runtimes.is_running(&id).await);
	assert_eq!(call(core, "agent.wake", json!({ "agent": id })).await["running"], true);
	// its own commands and how full its conversation is are known before any message, and nothing was said to it
	let names: Vec<String> = call(core, "agent.commands", json!({ "agent": id }))
		.await
		.as_array()
		.expect("a list")
		.iter()
		.map(|one| one["name"].as_str().unwrap_or_default().to_string())
		.collect();
	assert!(names.contains(&"compact".to_string()), "{names:?}");
	let usage = core.agents.live.lock().get(&id).expect("live").usage.clone();
	assert_eq!((&usage["context"]["used"], &usage["context"]["max"]), (&json!(5000), &json!(200000)));
	assert_eq!(call(core, "agent.events", json!({ "agent": id })).await.as_array().map(Vec::len), Some(0));
	// waking it again changes nothing
	assert_eq!(call(core, "agent.wake", json!({ "agent": id })).await["running"], true);
}

/// A stand-in runtime that says nothing of its window until a turn, as Codex does: then it says it.
const TURN_WINDOW_STAND_IN: &str = r#"
case "$1" in
	list) printf '[{"runtime":"tool","title":"Tool","ready":true,"models":[],"can":{}}]\n' ;;
	tool)
		while IFS= read -r line; do
			case "$line" in
				*'"type":"start"'*) printf '{"type":"ready","can":{"commands":true}}\n' ;;
				*'"type":"turn"'*)
					turn=$(printf '%s' "$line" | sed 's/.*"turn":"\([^"]*\)".*/\1/')
					printf '{"type":"usage","turn":"%s","tokens":10,"context":{"used":900,"max":258400}}\n' "$turn"
					printf '{"type":"done","turn":"%s","usage":{}}\n' "$turn" ;;
			esac
		done ;;
esac
"#;

#[tokio::test]
async fn a_models_window_said_in_a_turn_fills_a_new_agents_ring_on_waking() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), TURN_WINDOW_STAND_IN.into(), "stand-in".into()]));
	let core = &scratch.core;
	call(core, "runtime.list", json!({})).await;
	let first = call(core, "agent.create", json!({ "name": "Ada", "runtime": "tool", "model": "big" })).await["id"].as_str().expect("an id").to_string();
	// before any turn on the model, nothing is known of its window
	call(core, "agent.wake", json!({ "agent": first })).await;
	assert!(core.agents.live.lock().get(&first).expect("live").usage["context"].is_null());
	call(core, "agent.send", json!({ "agent": first, "message": "hello" })).await;
	until_turn_ends(core, &first).await;
	// a new agent on the same model starts empty, in that window
	let second = call(core, "agent.create", json!({ "name": "Bo", "runtime": "tool", "model": "big" })).await["id"].as_str().expect("an id").to_string();
	call(core, "agent.wake", json!({ "agent": second })).await;
	let usage = core.agents.live.lock().get(&second).expect("live").usage.clone();
	assert_eq!((&usage["context"]["used"], &usage["context"]["max"]), (&json!(0), &json!(258400)));
}

#[test]
fn what_a_card_exposes_goes_along_as_an_index_not_its_whole_state() {
	let long = "x".repeat(500);
	let state = serde_json::Map::from_iter([("seats".to_string(), json!(12)), ("notes".to_string(), json!(long))]);
	let index = super::turns::exposed_index("#card/pricing", &json!({ "title": "Pricing", "computed": { "total": 240 }, "controls": { "reset": {} } }), &state);
	assert_eq!((&index["url"], &index["title"]), (&json!("#card/pricing"), &json!("Pricing")));
	assert_eq!((&index["values"]["seats"], &index["values"]["total"]), (&json!(12), &json!(240)));
	assert_eq!(index["larger"]["notes"], json!(502));
	assert_eq!(index["controls"], json!(["reset"]));
	assert!(index.to_string().len() < 300);
}

#[tokio::test]
async fn a_skill_is_read_by_name_and_listed_without_one() {
	let scratch = core();
	let core = &scratch.core;
	let skills = core.deck.own().join("skills").join("narrating");
	std::fs::create_dir_all(&skills).expect("a folder");
	std::fs::write(skills.join("SKILL.md"), "---\nname: narrating\ndescription: For the narrator only\n---\n\n# Narrating\n").expect("written");
	assert!(call(core, "skill.read", json!({ "name": "narrating" })).await.as_str().is_some_and(|text| text.contains("# Narrating")));
	let listed = call(core, "skill.read", json!({})).await;
	assert!(listed.as_array().expect("a list").iter().any(|one| one["name"] == "narrating" && one["about"] == "For the narrator only"));
	assert!(core.call("skill.read", json!({ "name": "../keys" }), core.person()).await.is_err());
}
