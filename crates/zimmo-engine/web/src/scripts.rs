//! Which font files a canvas's words need beyond the ones the engine starts with.
//!
//! The engine starts with Latin faces. Words in Chinese, and emoji, need files of their own, which
//! are large, so the page fetches one only when a canvas has words it draws (`engine.ts`). This
//! file reads the words the engine draws (texts, notes, labels, chips, the titles made from urls)
//! and says which of those files they call for, by the kind of letter.

use engine_scene::Scene;
use serde_json::Value;
use std::collections::BTreeSet;

/// The scripts a font file is fetched for, by the name the page knows each by.
pub const CHINESE: &str = "chinese";
pub const EMOJI: &str = "emoji";

/// The family a script's font file is known by, whatever name the file itself carries: a text
/// may ask for it by that name, and it is tried for every letter the other faces lack.
pub fn family_of(script: &str) -> Option<&'static str> {
	match script {
		CHINESE => Some("Noto Sans SC"),
		EMOJI => Some("Noto Color Emoji"),
		_ => None,
	}
}

/// Registers a script's font file with the words' engine. False when the script is not one the
/// engine knows, or the file holds no font.
pub fn add_font(text: &mut engine_text::Text, script: &str, bytes: Vec<u8>) -> bool {
	family_of(script).is_some_and(|family| text.add_font(family, bytes, true))
}

/// The script a letter belongs to, when it is one the starting fonts do not draw.
pub fn script_of(letter: char) -> Option<&'static str> {
	match letter as u32 {
		// CJK radicals, punctuation and ideographs, their extensions, and the full-width forms
		0x2E80..=0x2FDF | 0x3000..=0x303F | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0xFE30..=0xFE4F | 0xFF00..=0xFFEF | 0x20000..=0x2FFFF => {
			Some(CHINESE)
		}
		// pictographs, emoticons, transport, flags, and the older symbols drawn as emoji
		0x1F000..=0x1FAFF | 0x2600..=0x27BF | 0x2B00..=0x2BFF | 0x2300..=0x23FF | 0xFE0F | 0x200D => Some(EMOJI),
		_ => None,
	}
}

/// The scripts in some words.
pub fn scripts_in(words: &str, found: &mut BTreeSet<&'static str>) {
	if words.is_ascii() {
		return;
	}
	found.extend(words.chars().filter_map(script_of));
}

/// The scripts in every word the engine draws for a canvas, and in `more` (agents' names, the
/// words the page gave for hosts).
pub fn needed<'a>(scene: &Scene, more: impl Iterator<Item = &'a str>) -> BTreeSet<&'static str> {
	let mut found = BTreeSet::new();
	for item in scene.roots.iter().flat_map(|root| &root.tree.items) {
		for key in ["content", "label", "url", "href", "model"] {
			if let Some(words) = item.get(key).and_then(Value::as_str) {
				scripts_in(words, &mut found);
			}
		}
		for link in item.get("links").and_then(Value::as_array).into_iter().flatten() {
			for key in ["label", "href"] {
				if let Some(words) = link.get(key).and_then(Value::as_str) {
					scripts_in(words, &mut found);
				}
			}
		}
	}
	for words in more {
		scripts_in(words, &mut found);
	}
	found
}

#[cfg(test)]
mod tests {
	use super::*;
	use engine_doc::Document;
	use engine_scene::layout::Estimate;
	use serde_json::json;

	fn of(children: Value) -> Vec<&'static str> {
		let document = Document::from_json(json!({ "children": children })).unwrap();
		needed(&Scene::named("plan", &document, false, &Estimate), std::iter::empty()).into_iter().collect()
	}

	#[test]
	fn latin_words_need_nothing_more() {
		assert!(of(json!([{ "type": "text", "id": "t", "content": "Launch plan, naïve café: 10 × 2 → “done”" }])).is_empty());
	}

	#[test]
	fn chinese_words_and_emoji_each_call_for_their_file() {
		assert_eq!(of(json!([{ "type": "text", "id": "t", "content": "发布计划" }])), [CHINESE]);
		assert_eq!(of(json!([{ "type": "note", "id": "n", "content": "Ship it 🚀" }])), [EMOJI]);
		assert_eq!(of(json!([{ "type": "text", "id": "t", "content": "完成 ✅，下一步" }])), [CHINESE, EMOJI]);
	}

	#[test]
	fn every_word_the_engine_draws_is_read() {
		// a link item's label, a chip's label, a card's title from its url, a prompt's model
		assert_eq!(of(json!([{ "type": "link", "id": "l", "href": "#canvas/plan", "label": "计划" }])), [CHINESE]);
		assert_eq!(of(json!([{ "type": "rectangle", "id": "r", "links": [{ "href": "#card/a", "label": "看这里" }] }])), [CHINESE]);
		assert_eq!(of(json!([{ "type": "card", "id": "c", "url": "#card/价格" }])), [CHINESE]);
		assert_eq!(of(json!([{ "type": "frame", "id": "f", "children": [{ "type": "text", "id": "t", "content": "🎉" }] }])), [EMOJI]);
		// a name is not drawn
		assert!(of(json!([{ "type": "frame", "id": "f", "name": "计划" }])).is_empty());
		// and words from outside the document count: an agent's name
		let document = Document::from_json(json!({ "children": [] })).unwrap();
		let scene = Scene::named("plan", &document, false, &Estimate);
		assert_eq!(needed(&scene, ["小助手"].into_iter()).into_iter().collect::<Vec<_>>(), [CHINESE]);
	}
}
