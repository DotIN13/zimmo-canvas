//! The deck's rules over histories (spec C.9): what a machine's core and the cloud must do alike
//! when a canvas is named, made, renamed or put in the trash. Handed histories, they answer
//! histories; nothing here reads a disk or says an event.

use serde_json::Value;

/// The canvas named `home` is Home: the desktop whose items are the deck's canvases.
pub const HOME: &str = "home";

/// The name a canvas's history goes by on the line (spec B.7): `home` for Home, `canvas/<name>`
/// for any other.
pub fn history_of(canvas: &str) -> String {
	if canvas == HOME { HOME.to_string() } else { format!("canvas/{canvas}") }
}

/// The canvas a history is, when it is one's: the turn round of `history_of`.
pub fn canvas_of(history: &str) -> Option<&str> {
	if history == HOME {
		return Some(HOME);
	}
	history.strip_prefix("canvas/").filter(|name| !name.is_empty() && !name.contains('/'))
}

/// What an item is called where a link to it is shown: its name, else its words, its label or
/// its type, as one line of 80 letters at most.
pub fn title_of(item: &Value) -> String {
	let said = |key: &str| item.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
	let words = said("name").or(said("content")).or(said("label")).or(said("type")).unwrap_or("item");
	let line = words.lines().next().unwrap_or(words);
	match line.char_indices().nth(80) {
		Some((cut, _)) => format!("{}…", &line[..cut]),
		None => line.to_string(),
	}
}

/// The item with an id, anywhere in a pen tree.
pub fn find<'a>(pen: &'a Value, id: &str) -> Option<&'a Value> {
	for child in pen.get("children").and_then(Value::as_array).into_iter().flatten() {
		if child.get("id").and_then(Value::as_str) == Some(id) {
			return Some(child);
		}
		if let Some(found) = find(child, id) {
			return Some(found);
		}
	}
	None
}

/// How many items a pen tree holds, at every depth.
pub fn items(pen: &Value) -> u64 {
	pen.get("children").and_then(Value::as_array).map(|children| children.iter().map(|child| 1 + items(child)).sum()).unwrap_or(0)
}

/// A pen tree with only so many levels of children under it: what `canvas.read` answers when it
/// is asked for a depth. An item cut off keeps a count of what it holds, as `childCount`.
pub fn to_depth(item: &Value, depth: u64) -> Value {
	let Some(children) = item.get("children").and_then(Value::as_array) else { return item.clone() };
	let mut out = item.clone();
	if depth == 0 {
		if let Some(fields) = out.as_object_mut() {
			fields.remove("children");
			fields.insert("childCount".into(), Value::from(children.len()));
		}
		return out;
	}
	out["children"] = Value::Array(children.iter().map(|child| to_depth(child, depth - 1)).collect());
	out
}

/// Every deck URL an item's links point at, and its children's: what may be broken (3.9).
pub fn hrefs(item: &Value, into: &mut Vec<String>) {
	let deck_url = |value: Option<&Value>| value.and_then(Value::as_str).filter(|href| href.starts_with('#')).map(str::to_string);
	for link in item.get("links").and_then(Value::as_array).into_iter().flatten() {
		into.extend(deck_url(link.get("href")));
	}
	into.extend(deck_url(item.get("href")));
	for child in item.get("children").and_then(Value::as_array).into_iter().flatten() {
		hrefs(child, into);
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	fn pen() -> Value {
		json!({ "version": "2.26", "children": [
			{ "type": "frame", "id": "f1", "name": "Plan", "children": [
				{ "type": "text", "id": "t1", "content": "First line\nsecond", "links": [{ "href": "#card/pricing" }, { "href": "https://example.com" }] },
				{ "type": "link", "id": "l1", "href": "#canvas/notes" },
			] },
			{ "type": "rectangle", "id": "r1" },
		] })
	}

	#[test]
	fn a_canvas_and_its_history_name_each_other() {
		assert_eq!(history_of("home"), "home");
		assert_eq!(history_of("launch-plan"), "canvas/launch-plan");
		assert_eq!(canvas_of("home"), Some("home"));
		assert_eq!(canvas_of("canvas/launch-plan"), Some("launch-plan"));
		for other in ["card/pricing", "canvas/", "canvas/a/b", "files/plan", "settings"] {
			assert_eq!(canvas_of(other), None, "{other}");
		}
	}

	#[test]
	fn an_item_is_called_by_its_name_then_its_words() {
		assert_eq!(title_of(&json!({ "name": " Plan ", "content": "x" })), "Plan");
		assert_eq!(title_of(&json!({ "content": "First line\nsecond" })), "First line");
		assert_eq!(title_of(&json!({ "type": "rectangle" })), "rectangle");
		assert_eq!(title_of(&json!({})), "item");
		assert_eq!(title_of(&json!({ "name": "a".repeat(90) })).chars().count(), 81);
	}

	#[test]
	fn items_are_found_and_counted_at_every_depth() {
		let pen = pen();
		assert_eq!(items(&pen), 4);
		assert_eq!(find(&pen, "t1").and_then(|item| item["content"].as_str()), Some("First line\nsecond"));
		assert!(find(&pen, "nobody").is_none());
		let top = to_depth(&pen, 1);
		assert_eq!(top["children"][0]["childCount"], 2);
		assert!(top["children"][0].get("children").is_none());
		assert_eq!(to_depth(&pen, 9), pen);
	}

	#[test]
	fn the_deck_urls_a_canvas_links_to_are_gathered() {
		let mut found = vec![];
		hrefs(&pen(), &mut found);
		assert_eq!(found, ["#card/pricing", "#canvas/notes"]);
	}
}
