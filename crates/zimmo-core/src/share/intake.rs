//! Taking a fetched copy into the deck (spec B.10): the copy is read as something a stranger
//! wrote, whoever sent it. Whatever made it may have been honest; this side does not rely on it.
//!
//! The same allowlist the copy is made from is applied again on the way in: only the kinds of
//! item the engine draws, only the fields the schema names, links only to the web or to items
//! of the same copy. A picture is taken only when its bytes are a picture's. A still page is
//! cleaned again here, so no script arrives even from a copy made by other software. A card
//! arrives as its picture, with its still page to look inside: its code is not put where
//! anything runs it (that is trusting it, in `trust`).

use super::copy::{NEVER, NOT_SHARED, SCHEMA, arrow, descendants};
use super::fetch::{Received, is_path};
use super::{still, strip};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashSet};

/// A copy as the deck may hold it.
pub struct Taken {
	pub pen: Value,
	/// The pictures and still pages it shows, by their path under assets/<canvas>/.
	pub assets: BTreeMap<String, Vec<u8>>,
	pub items: usize,
	/// The cards in it, by the id of the item each stands at.
	pub cards: Vec<String>,
}

struct Taking<'a> {
	canvas: &'a str,
	received: &'a Received,
	ids: HashSet<String>,
	seen: HashSet<String>,
	assets: BTreeMap<String, Vec<u8>>,
	items: usize,
	cards: Vec<String>,
}

/// True when bytes are a picture of the kind their ending says.
fn is_picture(bytes: &[u8], ending: &str) -> bool {
	match ending {
		"png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
		"jpg" | "jpeg" => bytes.starts_with(&[0xFF, 0xD8]),
		"webp" => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP",
		"gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
		_ => false,
	}
}

fn is_id(id: &str) -> bool {
	!id.is_empty() && id.len() <= 120 && !id.contains(['/', '#', ':', '"', '\\']) && !id.chars().any(char::is_control)
}

/// The ids of the items that may be taken, from one item down.
fn ids_from(node: &Value, into: &mut HashSet<String>) {
	let kind = node["type"].as_str().unwrap_or_default();
	if NEVER.contains(&kind) || SCHEMA["types"].get(kind).is_none() {
		return;
	}
	if let Some(id) = node["id"].as_str().filter(|id| is_id(id)) {
		into.insert(id.to_string());
	}
	for child in node["children"].as_array().into_iter().flatten() {
		ids_from(child, into);
	}
}

impl Taking<'_> {
	fn asset(&self, path: &str) -> String {
		format!("#asset/{}/shared/{path}", self.canvas)
	}

	/// A picture of the copy, put among the canvas's assets; answers what an item names it as.
	fn picture(&mut self, path: &str) -> Option<String> {
		if !is_path(path) {
			return None;
		}
		let bytes = self.received.files.get(path)?;
		let ending = path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
		let plain = match ending.as_str() {
			// a drawing is words: cleaned as a still page is
			"svg" => still::clean(&String::from_utf8_lossy(bytes)).0.into_bytes(),
			_ if is_picture(bytes, &ending) => strip::plain(bytes),
			_ => return None,
		};
		self.assets.insert(format!("shared/{path}"), plain);
		Some(self.asset(path))
	}

	/// Where a link may go: the web, or an item of the same copy.
	fn href(&self, written: &str) -> String {
		let lower = written.to_ascii_lowercase();
		if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:") || self.ids.contains(written) {
			return written.to_string();
		}
		NOT_SHARED.to_string()
	}

	fn words(&self, content: &str) -> String {
		let mut out = String::with_capacity(content.len());
		let mut rest = content;
		while let Some(at) = rest.find("](") {
			let Some(end) = rest[at + 2..].find(')') else { break };
			out.push_str(&rest[..at + 2]);
			out.push_str(&self.href(&rest[at + 2..at + 2 + end]));
			rest = &rest[at + 2 + end..];
		}
		out.push_str(rest);
		out
	}

	fn fill(&mut self, fill: &Value) -> Option<Value> {
		match fill {
			Value::Array(many) => Some(Value::Array(many.iter().filter_map(|one| self.fill(one)).collect())),
			Value::Object(fields) if fields.get("type").and_then(Value::as_str) == Some("image") => {
				let url = self.picture(fields.get("url").and_then(Value::as_str).unwrap_or_default())?;
				let mut kept = Map::new();
				kept.insert("type".into(), json!("image"));
				kept.insert("url".into(), json!(url));
				for key in ["mode", "opacity", "enabled"] {
					if let Some(value) = fields.get(key) {
						kept.insert(key.into(), value.clone());
					}
				}
				Some(Value::Object(kept))
			}
			Value::Object(fields) if matches!(fields.get("type").and_then(Value::as_str), Some("color" | "gradient")) => Some(fill.clone()),
			Value::String(_) => Some(fill.clone()),
			_ => None,
		}
	}

	fn item(&mut self, node: &Value) -> Option<Value> {
		let fields = node.as_object()?;
		let kind = fields.get("type").and_then(Value::as_str).unwrap_or_default();
		let id = fields.get("id").and_then(Value::as_str).unwrap_or_default();
		// an id twice over is taken once
		if !self.ids.contains(id) || !self.seen.insert(id.to_string()) {
			return None;
		}
		let own = &SCHEMA["types"][kind]["fields"];
		let mut out = Map::new();
		for (key, value) in fields {
			if SCHEMA["common"].get(key).is_none() && own.get(key).is_none() {
				continue;
			}
			let kept = match key.as_str() {
				"children" => Some(Value::Array(value.as_array().into_iter().flatten().filter_map(|child| self.item(child)).collect())),
				"fill" | "stroke" => self.fill(value),
				"links" => Some(Value::Array(
					value
						.as_array()
						.into_iter()
						.flatten()
						.filter_map(Value::as_object)
						.map(|link| {
							let mut kept = Map::new();
							kept.insert("href".into(), json!(self.href(link.get("href").and_then(Value::as_str).unwrap_or_default())));
							for key in ["show", "label"] {
								if let Some(value) = link.get(key).filter(|value| value.is_string()) {
									kept.insert(key.into(), value.clone());
								}
							}
							Value::Object(kept)
						})
						.collect(),
				)),
				"href" => Some(json!(self.href(value.as_str().unwrap_or_default()))),
				"content" => Some(json!(self.words(value.as_str().unwrap_or_default()))),
				"metadata" => arrow(value),
				"descendants" => Some(descendants(value)),
				"ref" => value.as_str().filter(|of| self.ids.contains(*of)).map(|of| json!(of)),
				"url" => None,
				_ => Some(value.clone()),
			};
			if let Some(kept) = kept {
				out.insert(key.clone(), kept);
			}
		}
		match kind {
			"card" => out = self.card(id, out),
			"browser" => {
				let url = fields.get("url").and_then(Value::as_str).unwrap_or_default();
				let on_web = url.starts_with("https://") || url.starts_with("http://");
				out.insert("url".into(), json!(if on_web { url } else { NOT_SHARED }));
			}
			_ => {}
		}
		self.items += 1;
		Some(Value::Object(out))
	}

	/// A card as it arrives: its picture in a box, and a chip that opens its still page.
	fn card(&mut self, id: &str, placed: Map<String, Value>) -> Map<String, Value> {
		let entry = self.received.share["cards"][id].clone();
		let mut out = Map::new();
		for key in ["id", "name", "x", "y", "width", "height", "rotation", "opacity", "layoutPosition"] {
			if let Some(value) = placed.get(key) {
				out.insert(key.into(), value.clone());
			}
		}
		let title = entry["title"].as_str().unwrap_or("A card").chars().take(200).collect::<String>();
		out.entry("name").or_insert_with(|| json!(title));
		match entry["picture"].as_str().and_then(|path| self.picture(path)) {
			Some(url) => {
				out.insert("type".into(), json!("image"));
				out.insert("fill".into(), json!({ "type": "image", "url": url, "mode": "fit" }));
			}
			None => {
				out.insert("type".into(), json!("rectangle"));
				out.insert("fill".into(), json!("#8a8a8a26"));
			}
		}
		out.insert("cornerRadius".into(), json!(12));
		if let Some(page) = entry["still"].as_str().filter(|path| is_path(path) && path.starts_with("still/") && path.ends_with(".html")) {
			if let Some(html) = self.received.files.get(page) {
				// cleaned again here: this side does not rely on how the copy was made
				let (clean, found) = still::page(&title, &String::from_utf8_lossy(html), &[]);
				let beside = page.rsplit_once('/').map(|(folder, _)| folder).unwrap_or_default().to_string();
				for shown in found.pictures {
					let path = format!("{beside}/{shown}");
					let _ = self.picture(&path);
				}
				self.assets.insert(format!("shared/{page}"), clean.into_bytes());
				out.insert("links".into(), json!([{ "href": self.asset(page), "show": "chip", "label": "Look inside" }]));
			}
		}
		self.cards.push(id.to_string());
		out
	}
}

/// A fetched copy as a canvas of this deck may hold it.
pub fn take(canvas: &str, received: &Received) -> Taken {
	let mut ids = HashSet::new();
	for root in received.pen["children"].as_array().into_iter().flatten() {
		ids_from(root, &mut ids);
	}
	let mut taking = Taking { canvas, received, ids, seen: HashSet::new(), assets: BTreeMap::new(), items: 0, cards: vec![] };
	let children: Vec<Value> = received.pen["children"].as_array().into_iter().flatten().filter_map(|root| taking.item(root)).collect();
	let mut pen = Map::new();
	pen.insert("version".into(), received.pen.get("version").filter(|version| version.is_string()).cloned().unwrap_or_else(|| json!("2.26")));
	let title = received.share["title"].as_str().or(received.pen["name"].as_str()).unwrap_or("A shared canvas");
	pen.insert("name".into(), json!(title.chars().take(200).collect::<String>()));
	for key in ["variables", "themes"] {
		if let Some(value) = received.pen.get(key).filter(|value| value.is_object()) {
			pen.insert(key.into(), value.clone());
		}
	}
	pen.insert("children".into(), Value::Array(children));
	Taken { pen: Value::Object(pen), assets: taking.assets, items: taking.items, cards: taking.cards }
}
