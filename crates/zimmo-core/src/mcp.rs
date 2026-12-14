//! The tools an agent is given (spec E.2): every call of the API as an MCP tool, made from the
//! schema, at `POST /mcp`. An agent's runtime shows the key it was started with, so each call is
//! stamped with that agent and its turn.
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
			"instructions": "These tools are the deck: canvases, cards, apps, windows, links and agents. Things are named by URL (#canvas/<name>, #card/<name>, #item/<canvas>/<id>, #app/<name>, #asset/<project>/<path>, #agent/<id>). A card's code is the files in cards/<name>/: edit them with your own tools and the card refreshes. Skills in the deck, each at .zc/skills/<name>/SKILL.md: drawing (read before drawing), card-authoring and app-authoring (read before making a card or an app), canvas-items (every canvas item and field), bridge (what cards and apps are handed) and api (every call).",
		})),
		"ping" => Ok(json!({})),
		"tools/list" => Ok(
			json!({ "tools": api::tools().iter().filter(|tool| api::call(tool.call).is_some_and(|info| info.who.contains(&caller.kind)) && given(&core, &caller, tool.call)).map(|tool| json!({ "name": tool.name, "description": tool.description, "inputSchema": tool.input })).collect::<Vec<_>>() }),
		),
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
	let Some(tool) = api::tools().into_iter().find(|tool| tool.name == named && given(core, &caller, tool.call)) else {
		return json!({ "content": [{ "type": "text", "text": format!("There is no tool named {named}") }], "isError": true });
	};
	let args = params.get("arguments").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
	match core.call(tool.call, args, caller).await {
		Ok(Value::Null) => json!({ "content": [{ "type": "text", "text": "Done." }] }),
		Ok(value) => {
			let value = told_back(tool.call, value);
			// compact JSON: an agent reads every answer again on each later step of its turn
			let mut content = vec![json!({ "type": "text", "text": serde_json::to_string(&value).unwrap_or_default() })];
			if let Some(picture) = picture_of(core, tool.call, &value) {
				content.push(picture);
			}
			json!({ "content": content })
		}
		Err(error) => json!({ "content": [{ "type": "text", "text": format!("{} ({})", error.message, error.code) }], "isError": true }),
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

/// The picture itself, for an agent to look at, when the answer is a picture that is drawn.
fn picture_of(core: &Core, call: &str, value: &Value) -> Option<Value> {
	use base64::Engine;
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

	#[test]
	fn the_skills_are_in_every_agents_working_folder() {
		let deck = std::env::temp_dir().join(format!("zc-skills-{}", crate::new_id(8)));
		let install = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
		let options = crate::Options { deck: deck.clone(), install, port: 0, person: "you".into(), sidecar: None, narrate: false, origins: vec![] };
		let core = crate::Core::open(options).expect("a core");
		let read = |name: &str| std::fs::read_to_string(core.deck.own().join("skills").join(name).join("SKILL.md")).unwrap_or_default();
		let found: Vec<(&str, String)> =
			["drawing", "card-authoring", "app-authoring", "canvas-items", "bridge", "api"].into_iter().map(|name| (name, read(name))).collect();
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
