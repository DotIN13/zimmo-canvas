//! Changes as JSON: how the page's engine tells the worker that paints its tiles what changed.
//!
//! `[{ "op": "set", "id": "a", "key": "x", "value": 10 }, …]`, with `insert` (`id`, `parent`, `pos`,
//! `props`, `list`), `remove` (`id`), `place` (`id`, `parent`, `pos`) and `meta` (`key`, `value`).
//! A missing `value` deletes the field. Places are the document's own fractional keys, so the
//! worker's copy holds every item exactly where the page's does.

use engine_doc::Change;
use serde_json::{Map, Value, json};

fn text(v: &Value, key: &str) -> Result<String, String> {
	v.get(key).and_then(Value::as_str).map(str::to_owned).ok_or_else(|| format!("a change needs \"{key}\""))
}

fn parent(v: &Value) -> Option<String> {
	v.get("parent").and_then(Value::as_str).map(str::to_owned)
}

pub fn read(list: &[Value]) -> Result<Vec<Change>, String> {
	list.iter()
		.map(|v| {
			Ok(match v.get("op").and_then(Value::as_str).unwrap_or("") {
				"insert" => Change::Insert {
					id: text(v, "id")?,
					parent: parent(v),
					pos: text(v, "pos")?,
					props: v.get("props").and_then(Value::as_object).cloned().unwrap_or_default(),
					list: v.get("list").and_then(Value::as_bool).unwrap_or(false),
				},
				"remove" => Change::Remove { id: text(v, "id")? },
				"set" if v.get("key").and_then(Value::as_str) == Some("children") => Change::List { id: text(v, "id")?, on: v.get("value").is_some() },
				"set" => Change::Set { id: text(v, "id")?, key: text(v, "key")?, value: v.get("value").cloned() },
				"place" => Change::Place { id: text(v, "id")?, parent: parent(v), pos: text(v, "pos")? },
				"meta" => Change::SetMeta { key: text(v, "key")?, value: v.get("value").cloned() },
				other => return Err(format!("no change is called \"{other}\"")),
			})
		})
		.collect()
}

pub fn write(changes: &[Change]) -> Value {
	let with_value = |mut fields: Map<String, Value>, value: &Option<Value>| {
		if let Some(value) = value {
			fields.insert("value".into(), value.clone());
		}
		Value::Object(fields)
	};
	let list: Vec<Value> = changes
		.iter()
		.map(|c| match c {
			Change::Insert { id, parent, pos, props, list } => {
				json!({ "op": "insert", "id": id, "parent": parent, "pos": pos, "props": Value::Object(props.clone()), "list": list })
			}
			Change::Remove { id } => json!({ "op": "remove", "id": id }),
			Change::List { id, on: true } => json!({ "op": "set", "id": id, "key": "children", "value": [] }),
			Change::List { id, on: false } => json!({ "op": "set", "id": id, "key": "children" }),
			Change::Set { id, key, value } => {
				with_value(Map::from_iter([("op".to_owned(), json!("set")), ("id".to_owned(), json!(id)), ("key".to_owned(), json!(key))]), value)
			}
			Change::Place { id, parent, pos } => json!({ "op": "place", "id": id, "parent": parent, "pos": pos }),
			Change::SetMeta { key, value } => with_value(Map::from_iter([("op".to_owned(), json!("meta")), ("key".to_owned(), json!(key))]), value),
		})
		.collect();
	Value::Array(list)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn changes_come_back_as_they_went() {
		let text = r#"[{"op":"set","id":"a","key":"x","value":1},{"op":"set","id":"a","key":"y"},{"op":"set","id":"a","key":"fill","value":null},{"op":"remove","id":"b"},{"op":"place","id":"c","parent":null,"pos":"V"},{"op":"insert","id":"d","parent":"c","pos":"k","props":{"type":"text"},"list":false},{"op":"meta","key":"variables","value":{}}]"#;
		let list: Vec<Value> = serde_json::from_str(text).unwrap();
		let changes = read(&list).unwrap();
		assert_eq!(changes.len(), 7);
		assert_eq!(changes[1], Change::Set { id: "a".into(), key: "y".into(), value: None });
		assert_eq!(read(write(&changes).as_array().unwrap()).unwrap(), changes);
		assert!(read(&[json!({ "op": "nope" })]).is_err());
	}
}
