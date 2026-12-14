//! The tools an agent is given (spec E.2), made from the schema, at `POST /mcp`. An agent's runtime
//! shows the key it was started with, so each call is stamped with that agent and its turn.
//!
//! Few tools, so little goes into every request: the everyday calls whole (and the narrator's or an
//! assistant's own), `skill_read` for the skills, and `zimmo_call`, which makes any other call by
//! name. The api skill lists every call; a call given wrong arguments answers with the ones it takes.
//!
//! This is the streamable HTTP form of MCP with plain JSON answers: `initialize`, `tools/list`
//! and `tools/call`, one JSON-RPC message a request.

use crate::Core;
use crate::api::{self, Caller, Who};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use std::sync::Arc;

/// The version of the protocol this endpoint speaks when the client names none it knows.
const PROTOCOL: &str = "2025-06-18";

/// What the server says of itself at the start: an index, not the references themselves.
const INSTRUCTIONS: &str = "These tools are the deck: canvases, cards, apps, windows, links and agents, named by URL (#canvas/<name>, #card/<name>, #item/<canvas>/<id>, #app/<name>, #asset/<project>/<path>, #agent/<id>). The everyday calls are tools of their own; zimmo_call makes any other by name, and the api skill lists them all. Skills, read with skill_read or at .zc/skills/<name>/SKILL.md: drawing, card-authoring, app-authoring, canvas-items, bridge, api.";

/// The calls every agent is given as tools of their own, whole: what most turns use.
const EVERYDAY: &[&str] = &[
	"canvas.list", "canvas.read", "canvas.insert", "canvas.update", "card.read", "state.read", "control.run", "search.find", "picture.get", "notify.send", "skill.read",
];

/// The narrator's own (E.3): it reads agents' events and writes the stories.
/// It compiles what agents made, of any kind, into reports: it looks at pictures (file.read hands it
/// the picture), reads documents and PDFs, and copies files into assets to show them.
const NARRATING: &[&str] = &[
	"agent.events", "agent.list", "progress.read", "progress.plan", "progress.update", "progress.templates", "file.list", "file.read", "asset.put", "document.read",
	"pdf.extract", "card.history", "canvas.history",
];

/// A personal assistant's own (3.21): it reads the agents and the deck, and routes work.
const ASSISTING: &[&str] = &[
	"agent.roster", "agent.list", "agent.events", "progress.read", "models.list", "document.read", "card.history", "canvas.history", "link.incoming", "assistant.ask",
	"assistant.plan", "assistant.plans", "assistant.reply", "assistant.move", "assistant.stop", "assistant.drop", "assistant.send",
];

/// The tool that makes any other call by name.
const ANY_CALL: &str = "zimmo_call";

/// Whether a call is one of the agent's own tools, rather than reached through zimmo_call.
fn own_tool(core: &Core, caller: &Caller, call: &str) -> bool {
	if EVERYDAY.contains(&call) {
		return true;
	}
	let Some(record) = caller.id.as_deref().filter(|_| caller.kind == Who::Agent).and_then(|id| crate::agents::record(core, id)) else { return false };
	(record["role"].get("narrates").is_some() && NARRATING.contains(&call)) || (record["assistant"].is_object() && ASSISTING.contains(&call))
}

/// zimmo_call, as a tool: a call's name and its arguments.
fn any_call_tool() -> Value {
	json!({
		"name": ANY_CALL,
		"description": "Make any ZimmoCanvas call that is not a tool of its own, by name: { call: \"card.history\", args: { url: \"#card/pricing\" } }. The api skill (skill_read { name: \"api\" }) lists every call with its arguments and answer. A call given wrong arguments answers with the ones it takes.",
		"inputSchema": {
			"type": "object",
			"properties": {
				"call": { "type": "string", "description": "The call's name, as the api skill writes it: noun.verb (\"card.history\")." },
				"args": { "type": "object", "description": "Its arguments." }
			},
			"required": ["call"]
		}
	})
}

pub async fn serve(State(core): State<Arc<Core>>, headers: HeaderMap, Json(message): Json<Value>) -> Response {
	let key = headers
		.get(header::AUTHORIZATION)
		.and_then(|v| v.to_str().ok())
		.and_then(|v| v.strip_prefix("Bearer "))
		.or_else(|| headers.get("x-zimmo-key").and_then(|v| v.to_str().ok()));
	let Some(mut caller) = key.and_then(|key| core.keys.who(key)) else {
		return (StatusCode::UNAUTHORIZED, "The tools are for an agent's runtime, which shows the key it was started with").into_response();
	};
	if caller.kind == Who::Agent {
		caller.turn = core.agents.turn_of(caller.id.as_deref().unwrap_or_default());
	}
	// a notification has no id and gets no answer
	let Some(id) = message.get("id").filter(|id| !id.is_null()).cloned() else { return StatusCode::ACCEPTED.into_response() };
	let result = match message["method"].as_str().unwrap_or_default() {
		"initialize" => Ok(json!({
			"protocolVersion": message["params"]["protocolVersion"].as_str().unwrap_or(PROTOCOL),
			"capabilities": { "tools": { "listChanged": false } },
			"serverInfo": { "name": "zimmocanvas", "title": "ZimmoCanvas", "version": env!("CARGO_PKG_VERSION") },
			"instructions": INSTRUCTIONS,
		})),
		"ping" => Ok(json!({})),
		"tools/list" => {
			let mut tools: Vec<Value> = api::tools()
				.iter()
				.filter(|tool| api::call(tool.call).is_some_and(|info| info.who.contains(&caller.kind)) && given(&core, &caller, tool.call) && own_tool(&core, &caller, tool.call))
				.map(|tool| json!({ "name": tool.name, "description": tool.description, "inputSchema": tool.input }))
				.collect();
			tools.push(any_call_tool());
			Ok(json!({ "tools": tools }))
		}
		"tools/call" => Ok(call(&core, &message["params"], caller).await),
		other => Err(json!({ "code": -32601, "message": format!("{other} is not a method of this endpoint") })),
	};
	let answer = match result {
		Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
		Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error }),
	};
	Json(answer).into_response()
}

/// Runs one tool. A call that fails answers as a tool error with the API's own words, which say
/// what to do instead, so the agent can put it right.
async fn call(core: &Arc<Core>, params: &Value, caller: Caller) -> Value {
	let named = params["name"].as_str().unwrap_or_default();
	let given_args = params.get("arguments").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
	// zimmo_call names the call; a tool of its own is that call
	let (name, args) = if named == ANY_CALL {
		let name = given_args["call"].as_str().unwrap_or_default().trim().to_string();
		(name, given_args.get("args").cloned().filter(Value::is_object).unwrap_or_else(|| json!({})))
	} else {
		(api::tools().into_iter().find(|tool| tool.name == named).map(|tool| tool.call.to_string()).unwrap_or_default(), given_args)
	};
	let Some(info) = api::call(&name).filter(|info| info.who.contains(&caller.kind) && given(core, &caller, info.name)) else {
		let what = if named == ANY_CALL {
			format!("There is no call named \"{name}\" for you: the api skill lists them (skill_read {{ name: \"api\" }})")
		} else {
			format!("There is no tool named {named}")
		};
		return json!({ "content": [{ "type": "text", "text": what }], "isError": true });
	};
	let call_name = info.name;
	match core.call(call_name, args, caller).await {
		Ok(Value::Null) => json!({ "content": [{ "type": "text", "text": "Done." }] }),
		Ok(value) => {
			let value = told_back(call_name, value);
			// compact JSON: an agent reads every answer again on each later step of its turn
			let mut content = vec![json!({ "type": "text", "text": serde_json::to_string(&value).unwrap_or_default() })];
			if let Some(picture) = picture_of(core, call_name, &value) {
				content.push(picture);
			}
			json!({ "content": content })
		}
		Err(error) => {
			// wrong arguments are answered with the ones the call takes, so the agent can put them right
			let takes = (error.code == "bad-arguments")
				.then(|| api::args_of(call_name))
				.flatten()
				.map(|schema| format!(" {call_name} takes: {}", serde_json::to_string(&schema).unwrap_or_default()))
				.unwrap_or_default();
			json!({ "content": [{ "type": "text", "text": format!("{} ({}){takes}", error.message, error.code) }], "isError": true })
		}
	}
}

/// Whether an agent is given a tool. The progress story is the narrator's to keep (E.3): an agent
/// at work does its task, and the narrator writes the plan and the steps from its events, so only
/// the narrator is given the calls that write a story.
/// A personal assistant (3.21) is given its own calls and the deck's reading ones; no other agent
/// is given an assistant's calls.
fn given(core: &Core, caller: &Caller, call: &str) -> bool {
	let Some(id) = caller.id.as_deref().filter(|_| caller.kind == Who::Agent) else { return true };
	if !crate::agents::assistants::given(core, id, call) {
		return false;
	}
	if !matches!(call, "progress.plan" | "progress.update") {
		return true;
	}
	crate::agents::record(core, id).is_some_and(|agent| agent["role"].get("narrates").is_some())
}

/// What an agent is told back. An item it just inserted or changed is its own fields and its
/// children's ids, not the whole tree it wrote a moment ago: the rest is canvas.read away.
fn told_back(call: &str, value: Value) -> Value {
	if !matches!(call, "canvas.insert" | "canvas.update") {
		return value;
	}
	fn ids(item: &Value) -> Vec<Value> {
		item.get("children").and_then(Value::as_array).into_iter().flatten().flat_map(|child| std::iter::once(child["id"].clone()).chain(ids(child))).collect()
	}
	let Value::Object(mut fields) = value else { return value };
	if let Some(children) = fields.get("children").cloned() {
		fields.shift_remove("children");
		fields.insert("inside".to_string(), Value::Array(ids(&json!({ "children": children }))));
	}
	Value::Object(fields)
}

/// The picture itself, for an agent to look at, when the answer is a picture that is drawn, or a
/// picture file it read.
fn picture_of(core: &Core, call: &str, value: &Value) -> Option<Value> {
	use base64::Engine;
	if call == "file.read" {
		let (file, path) = crate::files::located(core, value["picture"].as_str()?).ok()?;
		let kind = crate::files::picture_type(&path)?;
		let bytes = std::fs::read(file).ok().filter(|bytes| bytes.len() as u64 <= crate::files::LARGEST_PICTURE)?;
		return Some(json!({ "type": "image", "mimeType": kind, "data": base64::engine::general_purpose::STANDARD.encode(bytes) }));
	}
	if call != "picture.get" {
		return None;
	}
	let file = value["url"].as_str()?.strip_prefix("/pictures/")?;
	let bytes = std::fs::read(crate::pictures::folder(core).join(file)).ok()?;
	Some(json!({ "type": "image", "mimeType": "image/webp", "data": base64::engine::general_purpose::STANDARD.encode(bytes) }))
}

#[cfg(test)]
mod tests {
	use super::given;
	use crate::api::Caller;
	use crate::testing::{call, core};
	use serde_json::json;

	#[tokio::test]
	async fn only_the_narrator_is_given_the_calls_that_write_a_story() {
		let scratch = core();
		let core = &scratch.core;
		let made = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await;
		let worker = Caller::agent(made["id"].as_str().expect("an id"), None);
		let narrator = Caller::agent("narrator", None);
		for story in ["progress.plan", "progress.update"] {
			assert!(!given(core, &worker, story), "{story} is the narrator's");
			assert!(given(core, &narrator, story), "{story} is the narrator's own");
		}
		assert!(given(core, &worker, "progress.read") && given(core, &worker, "canvas.insert"), "everything else stays");
	}

	/// What the endpoint answers an agent's runtime, as JSON.
	async fn ask(core: &std::sync::Arc<crate::Core>, agent: &str, method: &str, params: serde_json::Value) -> serde_json::Value {
		use axum::body::to_bytes;
		let key = core.keys.issue(Caller::agent(agent, None));
		let mut headers = axum::http::HeaderMap::new();
		headers.insert(axum::http::header::AUTHORIZATION, format!("Bearer {key}").parse().expect("a header"));
		let answer = super::serve(axum::extract::State(core.clone()), headers, axum::Json(json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }))).await;
		let bytes = to_bytes(answer.into_body(), usize::MAX).await.expect("a body");
		serde_json::from_slice(&bytes).expect("JSON")
	}

	#[tokio::test]
	async fn an_agent_is_given_a_few_tools_and_reaches_every_other_call_through_zimmo_call() {
		let scratch = core();
		let core = &scratch.core;
		let ada = call(core, "agent.create", json!({ "name": "Ada", "runtime": "echo" })).await["id"].as_str().expect("an id").to_string();
		let listed = ask(core, &ada, "tools/list", json!({})).await;
		let names: Vec<String> = listed["result"]["tools"].as_array().expect("tools").iter().map(|t| t["name"].as_str().unwrap_or_default().to_string()).collect();
		assert!(names.len() <= 14, "{names:?}");
		for one in ["canvas_read", "canvas_insert", "state_read", "skill_read", "zimmo_call"] {
			assert!(names.iter().any(|n| n == one), "{one} in {names:?}");
		}
		assert!(!names.iter().any(|n| n == "card_history" || n == "progress_update"), "{names:?}");
		let size = serde_json::to_string(&listed["result"]["tools"]).expect("text").len();
		assert!(size < 20_000, "the tools take {size} characters");
		// any other call goes through zimmo_call
		call(core, "card.create", json!({ "title": "Pricing" })).await;
		let history = ask(core, &ada, "tools/call", json!({ "name": "zimmo_call", "arguments": { "call": "card.history", "args": { "url": "#card/pricing" } } })).await;
		assert!(history["result"]["isError"].is_null(), "{history}");
		// wrong arguments are answered with the ones the call takes; an unknown call points at the api skill
		let wrong = ask(core, &ada, "tools/call", json!({ "name": "zimmo_call", "arguments": { "call": "card.history", "args": {} } })).await;
		assert!(wrong["result"]["content"][0]["text"].as_str().is_some_and(|t| t.contains("card.history takes:") && t.contains("\"url\"")), "{wrong}");
		let unknown = ask(core, &ada, "tools/call", json!({ "name": "zimmo_call", "arguments": { "call": "card.nothing" } })).await;
		assert!(unknown["result"]["content"][0]["text"].as_str().is_some_and(|t| t.contains("api skill")), "{unknown}");
		// the narrator's own calls are its tools, and still nobody else's to make
		let narrator = ask(core, "narrator", "tools/list", json!({})).await;
		assert!(narrator["result"]["tools"].as_array().expect("tools").iter().any(|t| t["name"] == "progress_update"));
		let story = ask(core, &ada, "tools/call", json!({ "name": "zimmo_call", "arguments": { "call": "progress.update", "args": {} } })).await;
		assert_eq!(story["result"]["isError"], true);
		// an assistant has its reading tools of its own, and nothing that changes the deck
		let pat = call(core, "agent.create", json!({ "name": "Pat", "runtime": "echo", "assistant": { "send": "ask" } })).await["id"].as_str().expect("an id").to_string();
		let assisting = ask(core, &pat, "tools/list", json!({})).await;
		let names: Vec<&str> = assisting["result"]["tools"].as_array().expect("tools").iter().filter_map(|t| t["name"].as_str()).collect();
		for one in ["agent_roster", "assistant_plan", "document_read", "card_history", "canvas_history", "link_incoming", "agent_list"] {
			assert!(names.contains(&one), "{one} in {names:?}");
		}
		assert!(!names.contains(&"canvas_insert"), "{names:?}");
	}

	#[tokio::test]
	async fn the_narrator_looks_at_a_picture_file_and_copies_a_video_into_assets_for_a_report() {
		let scratch = core();
		let core = &scratch.core;
		let listed = ask(core, "narrator", "tools/list", json!({})).await;
		for one in ["file_read", "file_list", "asset_put", "pdf_extract"] {
			assert!(listed["result"]["tools"].as_array().expect("tools").iter().any(|t| t["name"] == one), "{one}");
		}
		// a picture an agent made, outside the deck: it is handed over to look at
		let made = std::env::temp_dir().join(format!("zc-shot-{}", crate::new_id(6)));
		std::fs::create_dir_all(&made).expect("a folder");
		let png = [137u8, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13];
		std::fs::write(made.join("shot.png"), png).expect("written");
		std::fs::write(made.join("run.mp4"), b"not really a video").expect("written");
		let url = |name: &str| format!("file://{}", made.join(name).display());
		let looked = ask(core, "narrator", "tools/call", json!({ "name": "file_read", "arguments": { "url": url("shot.png") } })).await;
		let content = looked["result"]["content"].as_array().expect("content");
		assert_eq!((&content[1]["type"], &content[1]["mimeType"]), (&json!("image"), &json!("image/png")), "{looked}");
		// a video is not text: it is copied into assets by its address, for a report's <video>
		let read = ask(core, "narrator", "tools/call", json!({ "name": "file_read", "arguments": { "url": url("run.mp4") } })).await;
		assert!(read["result"]["content"][0]["text"].as_str().is_some_and(|t| t.contains("asset.put")), "{read}");
		let put = ask(core, "narrator", "tools/call", json!({ "name": "asset_put", "arguments": { "project": "reports", "from": url("run.mp4") } })).await;
		let text = put["result"]["content"][0]["text"].as_str().expect("an answer");
		assert!(text.contains("#asset/reports/run.mp4"), "{text}");
		assert_eq!(std::fs::read(scratch.root.join("assets/reports/run.mp4")).expect("copied"), b"not really a video");
		let _ = std::fs::remove_dir_all(&made);
	}

	#[test]
	fn the_skills_are_in_every_agents_working_folder() {
		let deck = std::env::temp_dir().join(format!("zc-skills-{}", crate::new_id(8)));
		let install = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
		let options = crate::Options { deck: deck.clone(), install, port: 0, person: "you".into(), sidecar: None, narrate: false, origins: vec![] };
		let core = crate::Core::open(options).expect("a core");
		let read = |name: &str| std::fs::read_to_string(core.deck.own().join("skills").join(name).join("SKILL.md")).unwrap_or_default();
		let found: Vec<(&str, String)> =
			["drawing", "card-authoring", "app-authoring", "canvas-items", "bridge", "api", "narrating", "assisting"].into_iter().map(|name| (name, read(name))).collect();
		let _ = std::fs::remove_dir_all(&deck);
		for (name, text) in &found {
			assert!(text.starts_with(&format!("---\nname: {name}\n")), "{name} is copied, with its header");
		}
		assert!(
			found[3].1.contains("textGrowth") && found[4].1.contains("## card.json") && found[5].1.contains("canvas.insert"),
			"the generated references are whole"
		);
	}
}
