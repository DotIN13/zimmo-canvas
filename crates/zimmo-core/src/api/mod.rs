//! The API schema, as the core uses it (spec A.2, A.3).
//!
//! `api/zimmo.api.json` is the one list of calls and events. This module carries it into the
//! program: the table of calls (`gen/table.rs`, written by `tools/gen-api.mjs`), who is calling
//! (`Caller`), the error every call answers with (`ApiError`), the check of a call's arguments
//! against the schema (`check`), and the tools an agent is given (`tools`).

mod check;
// written by a tool, as it writes it: not formatted
#[rustfmt::skip]
#[path = "gen/table.rs"]
mod table;

pub use check::check_args;
pub use table::{CALLS, EVENTS, VERSION};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::sync::OnceLock;

/// The schema's own text, as written in `api/zimmo.api.json`.
pub const SCHEMA_JSON: &str = include_str!("../../../../api/zimmo.api.json");

/// The schema, parsed once.
pub fn schema() -> &'static Value {
	static SCHEMA: OnceLock<Value> = OnceLock::new();
	SCHEMA.get_or_init(|| serde_json::from_str(SCHEMA_JSON).expect("api/zimmo.api.json is valid JSON"))
}

/// Who may make a call. For attribution and sense, not a fence.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Who {
	Person,
	Agent,
	Card,
	App,
	File,
	Core,
}

/// What a call changes: a canvas's document, something else in the deck, or nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Changes {
	Document,
	Deck,
	None,
}

/// Who hears an event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Audience {
	/// Whoever watches what it is about.
	Watchers,
	/// The person's own pages.
	Person,
	/// Every connection.
	Everyone,
}

/// One call of the schema.
#[derive(Debug)]
pub struct CallInfo {
	pub name: &'static str,
	pub description: &'static str,
	pub who: &'static [Who],
	pub changes: Changes,
}

/// One event of the schema.
#[derive(Debug)]
pub struct EventInfo {
	pub name: &'static str,
	pub audience: Audience,
}

/// The call of that name, if the schema has it.
pub fn call(name: &str) -> Option<&'static CallInfo> {
	CALLS.iter().find(|c| c.name == name)
}

/// The event of that name, if the schema has it.
pub fn event(name: &str) -> Option<&'static EventInfo> {
	EVENTS.iter().find(|e| e.name == name)
}

/// Who made a call or a change. Every change in a history carries one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Caller {
	pub kind: Who,
	/// The person's or agent's id.
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub id: Option<String>,
	/// The agent's turn.
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub turn: Option<String>,
	/// The card or app that made the call, for the person using it.
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub url: Option<String>,
	/// The file edited by hand.
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub path: Option<String>,
	/// The page the call came from, by its connection's number. Never written anywhere: it only lets
	/// the core answer that page, or ask it to run a control.
	#[serde(skip)]
	pub page: Option<u64>,
}

impl Caller {
	pub fn person(id: impl Into<String>) -> Self {
		Self { kind: Who::Person, id: Some(id.into()), turn: None, url: None, path: None, page: None }
	}
	pub fn agent(id: impl Into<String>, turn: Option<String>) -> Self {
		Self { kind: Who::Agent, id: Some(id.into()), turn, url: None, path: None, page: None }
	}
	pub fn card(url: impl Into<String>, person: Option<String>) -> Self {
		Self { kind: Who::Card, id: person, turn: None, url: Some(url.into()), path: None, page: None }
	}
	pub fn app(url: impl Into<String>, person: Option<String>) -> Self {
		Self { kind: Who::App, id: person, turn: None, url: Some(url.into()), path: None, page: None }
	}
	pub fn file(path: impl Into<String>) -> Self {
		Self { kind: Who::File, id: None, turn: None, url: None, path: Some(path.into()), page: None }
	}
	pub fn core() -> Self {
		Self { kind: Who::Core, id: None, turn: None, url: None, path: None, page: None }
	}
	/// The caller as the JSON a history's change carries.
	pub fn to_json(&self) -> Value {
		serde_json::to_value(self).unwrap_or(Value::Null)
	}
}

/// What a call answers with when it does not succeed: a code a program can act on, and words.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ApiError {
	pub code: String,
	pub message: String,
}

impl ApiError {
	pub fn new(code: &str, message: impl Into<String>) -> Self {
		Self { code: code.to_string(), message: message.into() }
	}
	/// The thing named does not exist.
	pub fn not_found(what: impl std::fmt::Display) -> Self {
		Self::new("not-found", format!("{what} was not found"))
	}
	/// The arguments do not fit the schema.
	pub fn bad_args(message: impl Into<String>) -> Self {
		Self::new("bad-arguments", message)
	}
	/// The call exists but this caller may not make it.
	pub fn refused(message: impl Into<String>) -> Self {
		Self::new("refused", message)
	}
	/// The call was understood and could not be carried out.
	pub fn failed(message: impl Into<String>) -> Self {
		Self::new("failed", message)
	}
	/// Something already has that name.
	pub fn taken(what: impl std::fmt::Display) -> Self {
		Self::new("taken", format!("{what} already exists"))
	}
}

impl std::fmt::Display for ApiError {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		write!(f, "{}: {}", self.code, self.message)
	}
}

impl std::error::Error for ApiError {}

impl From<std::io::Error> for ApiError {
	fn from(e: std::io::Error) -> Self {
		Self::failed(e.to_string())
	}
}

impl From<serde_json::Error> for ApiError {
	fn from(e: serde_json::Error) -> Self {
		Self::bad_args(e.to_string())
	}
}

/// What every call answers.
pub type ApiResult<T = Value> = Result<T, ApiError>;

/// One tool an agent is given: a call it may make, described for a model.
#[derive(Clone, Debug, Serialize)]
pub struct Tool {
	/// The call's name with the dot as an underscore, since tool names may not hold dots.
	pub name: String,
	/// The call it makes.
	pub call: &'static str,
	pub description: &'static str,
	/// Its arguments as one JSON Schema with every `$ref` written out.
	pub input: Value,
}

/// The tools an agent is given: every call an agent may make.
pub fn tools() -> Vec<Tool> {
	let schema = schema();
	CALLS
		.iter()
		.filter(|c| c.who.contains(&Who::Agent))
		.map(|c| Tool { name: c.name.replace('.', "_"), call: c.name, description: c.description, input: inline(&schema["calls"][c.name]["args"], schema, 0) })
		.collect()
}

/// A call's arguments as one JSON Schema with every `$ref` written out; None for a call not in the schema.
pub fn args_of(name: &str) -> Option<Value> {
	call(name)?;
	let schema = schema();
	Some(inline(&schema["calls"][name]["args"], schema, 0))
}

/// A schema with every `$ref` replaced by what it points at, so it stands alone.
fn inline(node: &Value, schema: &Value, depth: usize) -> Value {
	match node {
		Value::Object(map) => {
			if let Some(Value::String(reference)) = map.get("$ref") {
				let name = reference.rsplit('/').next().unwrap_or_default();
				// A type that holds itself (an item's children) stops here.
				if depth > 6 {
					return json!({});
				}
				let mut target = inline(&schema["types"][name], schema, depth + 1);
				if let (Some(description), Some(object)) = (map.get("description"), target.as_object_mut()) {
					object.insert("description".to_string(), description.clone());
				}
				return target;
			}
			let mut out = Map::new();
			for (key, value) in map {
				out.insert(key.clone(), inline(value, schema, depth));
			}
			Value::Object(out)
		}
		Value::Array(list) => Value::Array(list.iter().map(|v| inline(v, schema, depth)).collect()),
		other => other.clone(),
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn the_table_matches_the_schema() {
		let calls = schema()["calls"].as_object().unwrap();
		assert_eq!(calls.len(), CALLS.len(), "run node tools/gen-api.mjs");
		for info in CALLS {
			assert!(calls.contains_key(info.name), "{} is not in the schema", info.name);
		}
		assert_eq!(schema()["events"].as_object().unwrap().len(), EVENTS.len());
		assert_eq!(schema()["version"], VERSION);
	}

	#[test]
	fn every_call_is_named_noun_dot_verb() {
		for info in CALLS {
			let parts: Vec<&str> = info.name.split('.').collect();
			assert_eq!(parts.len(), 2, "{}", info.name);
			assert!(parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_lowercase())), "{}", info.name);
		}
	}

	#[test]
	fn an_agents_tools_stand_alone() {
		let tools = tools();
		assert!(tools.iter().any(|t| t.name == "canvas_insert"));
		assert!(tools.iter().all(|t| !t.input.to_string().contains("$ref")));
		// nothing is refused for who it is, except agents answering asks and changing accounts (A.3)
		assert!(
			!tools.iter().any(|t| t.call == "agent.answer" || t.call.starts_with("account.") && t.call != "account.list"),
			"an agent neither answers asks nor changes accounts"
		);
	}

	#[test]
	fn a_caller_reads_as_the_spec_writes_it() {
		let caller = Caller::agent("7f3c", Some("u9".into()));
		assert_eq!(caller.to_json(), json!({ "kind": "agent", "id": "7f3c", "turn": "u9" }));
	}
}
