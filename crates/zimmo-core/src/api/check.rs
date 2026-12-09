//! Checks a call's arguments against the schema, with the jsonschema crate (spec 5.2).
//!
//! Each call's arguments are a JSON Schema inside `api/zimmo.api.json`, referring to shared types
//! as `#/types/Name`. A checker is made per call the first time the call is made, with the whole
//! document as its root so those references resolve.

use super::{ApiError, schema};
use jsonschema::Validator;
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

fn checkers() -> &'static Mutex<HashMap<String, Arc<Validator>>> {
	static CHECKERS: OnceLock<Mutex<HashMap<String, Arc<Validator>>>> = OnceLock::new();
	CHECKERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn checker(name: &str) -> Result<Arc<Validator>, ApiError> {
	if let Some(found) = checkers().lock().get(name) {
		return Ok(found.clone());
	}
	if schema()["calls"][name].is_null() {
		return Err(ApiError::new("unknown-call", format!("there is no call named {name}")));
	}
	// the whole document is the root, so "#/types/Item" inside a call's arguments resolves
	let mut root = schema().clone();
	root["$ref"] = json!(format!("#/calls/{}/args", name.replace('~', "~0").replace('/', "~1")));
	let built = jsonschema::validator_for(&root).map_err(|e| ApiError::failed(format!("the schema of {name} could not be read: {e}")))?;
	let built = Arc::new(built);
	checkers().lock().insert(name.to_string(), built.clone());
	Ok(built)
}

/// Checks `args` against the arguments the schema gives the call `name`. An argument given as
/// null is the same as one left out.
pub fn check_args(name: &str, args: &Value) -> Result<(), ApiError> {
	let checker = checker(name)?;
	let args = without_nulls(args);
	let mut problems = checker.iter_errors(&args).map(|e| {
		let place = e.instance_path().to_string();
		if place.is_empty() { format!("arguments: {e}") } else { format!("arguments{place}: {e}") }
	});
	match problems.next() {
		None => Ok(()),
		Some(first) => Err(ApiError::bad_args(first)),
	}
}

fn without_nulls(args: &Value) -> Value {
	match args {
		Value::Object(fields) => Value::Object(fields.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), v.clone())).collect()),
		other => other.clone(),
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_good_call_passes() {
		assert!(check_args("canvas.insert", &json!({ "canvas": "plan", "item": { "type": "text", "content": "hi" } })).is_ok());
		assert!(check_args("canvas.list", &json!({})).is_ok());
		assert!(check_args("canvas.read", &json!({ "canvas": "plan", "item": null })).is_ok());
	}

	#[test]
	fn a_missing_argument_is_named() {
		let error = check_args("canvas.insert", &json!({ "canvas": "plan" })).unwrap_err();
		assert_eq!(error.code, "bad-arguments");
		assert!(error.message.contains("item"), "{}", error.message);
	}

	#[test]
	fn a_wrong_type_says_where() {
		let error = check_args("canvas.insert", &json!({ "canvas": 3, "item": { "type": "text" } })).unwrap_err();
		assert!(error.message.starts_with("arguments/canvas"), "{}", error.message);
		assert!(check_args("window.mode", &json!({ "window": "w1", "mode": "huge" })).is_err());
	}

	#[test]
	fn a_type_behind_a_ref_is_checked() {
		let error = check_args("canvas.insert", &json!({ "canvas": "plan", "item": { "id": "x" } })).unwrap_err();
		assert!(error.message.starts_with("arguments/item"), "{}", error.message);
	}

	#[test]
	fn an_unknown_call_is_its_own_error() {
		assert_eq!(check_args("canvas.explode", &json!({})).unwrap_err().code, "unknown-call");
	}
}
