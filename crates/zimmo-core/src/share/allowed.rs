//! What a shared copy of a canvas may hold: the allowlist, which is the engine's own schema, and an
//! item's fields cut down to it. The machine that makes a copy (copy.rs) and the one that takes it in
//! (intake.rs) both go by it, so what a copy should not hold is refused at both ends.

use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::sync::LazyLock;

/// The items and fields the engine draws: the allowlist.
pub(super) static SCHEMA: LazyLock<Value> =
	LazyLock::new(|| serde_json::from_str(include_str!("../../../../api/canvas.schema.json")).expect("api/canvas.schema.json is JSON"));

/// Item types that are never shared: words meant for a model, and what only the deck's own
/// programs read.
pub(super) const NEVER: &[&str] = &["prompt", "context", "script", "connection"];

/// What a link that leads to something outside the copy becomes.
pub const NOT_SHARED: &str = "not-shared:";

/// Words with the target of each of their [links](like this) as `href` answers it.
pub(super) fn words(content: &str, mut href: impl FnMut(&str) -> String) -> String {
	let mut out = String::with_capacity(content.len());
	let mut rest = content;
	while let Some(at) = rest.find("](") {
		let Some(end) = rest[at + 2..].find(')') else { break };
		out.push_str(&rest[..at + 2]);
		out.push_str(&href(&rest[at + 2..at + 2 + end]));
		rest = &rest[at + 2 + end..];
	}
	out.push_str(rest);
	out
}

/// An item's links, each with its target as `href` answers it, and nothing but how it shows and its words.
pub(super) fn links(value: &Value, mut href: impl FnMut(&str) -> String) -> Value {
	let link = |link: &Map<String, Value>| {
		let mut kept = Map::new();
		kept.insert("href".into(), json!(href(link.get("href").and_then(Value::as_str).unwrap_or_default())));
		for key in ["show", "label"] {
			if let Some(value) = link.get(key).filter(|value| value.is_string()) {
				kept.insert(key.into(), value.clone());
			}
		}
		Value::Object(kept)
	};
	Value::Array(value.as_array().into_iter().flatten().filter_map(Value::as_object).map(link).collect())
}

/// A fill that is a picture, at its address in the copy or in the deck that takes it in.
pub(super) fn picture(fill: &Map<String, Value>, url: String) -> Value {
	let mut kept = Map::new();
	kept.insert("type".into(), json!("image"));
	kept.insert("url".into(), json!(url));
	for key in ["mode", "opacity", "enabled"] {
		if let Some(value) = fill.get(key) {
			kept.insert(key.into(), value.clone());
		}
	}
	Value::Object(kept)
}

/// True for a field the engine draws on an item of this kind.
pub(super) fn is_drawn(kind: &str, field: &str) -> bool {
	SCHEMA["common"].get(field).is_some() || SCHEMA["types"][kind]["fields"].get(field).is_some()
}

/// An arrow's metadata as a copy may hold it: what it joins and how it runs, and nothing else
/// that may sit there. None for metadata of any other kind.
pub(super) fn arrow(value: &Value) -> Option<Value> {
	(value["type"] == "arrow").then(|| {
		let end = |end: &Value| {
			Value::Object(["item", "side", "along", "x", "y"].iter().filter_map(|key| Some(((*key).to_string(), end.get(*key)?.clone()))).collect())
		};
		let mut kept = Map::new();
		kept.insert("type".into(), json!("arrow"));
		kept.insert("start".into(), end(&value["start"]));
		kept.insert("end".into(), end(&value["end"]));
		for key in ["route", "bend", "heads", "label"] {
			if let Some(value) = value.get(key) {
				kept.insert(key.into(), value.clone());
			}
		}
		Value::Object(kept)
	})
}

/// Changes to the insides of a reusable item, as a copy may hold them: fields the engine draws,
/// and none that holds a link, an address or a picture.
pub(super) fn descendants(value: &Value) -> Value {
	Value::Object(
		value
			.as_object()
			.into_iter()
			.flatten()
			.map(|(path, changes)| {
				let changes = changes.as_object().cloned().unwrap_or_default();
				let known = changes.into_iter().filter(|(key, value)| {
					!matches!(key.as_str(), "children" | "links" | "href" | "url" | "metadata" | "descendants")
						&& (SCHEMA["common"].get(key).is_some()
							|| SCHEMA["types"].as_object().is_some_and(|types| types.values().any(|kind| kind["fields"].get(key).is_some())))
						&& !(matches!(key.as_str(), "fill" | "stroke") && value.to_string().contains("\"image\""))
				});
				(path.clone(), Value::Object(known.collect()))
			})
			.collect(),
	)
}

/// The ids of the items that may go in a copy, from one item down; only those `fits` lets through.
pub(super) fn ids_from(node: &Value, fits: fn(&str) -> bool, into: &mut HashSet<String>) {
	let kind = node["type"].as_str().unwrap_or_default();
	if NEVER.contains(&kind) || SCHEMA["types"].get(kind).is_none() {
		return;
	}
	if let Some(id) = node["id"].as_str().filter(|id| fits(id)) {
		into.insert(id.to_string());
	}
	for child in node["children"].as_array().into_iter().flatten() {
		ids_from(child, fits, into);
	}
}
