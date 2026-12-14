//! The shared copy of a canvas (spec B.10): everything someone else is given, written from an
//! allowlist. Nothing is taken out of the canvas to make it; the copy is built up from the items
//! as they are now and the fields the engine draws (api/canvas.schema.json), so what the copy
//! does not name was never in it: the history and every earlier version, deleted items, who
//! made what, prompts, agents and their work, state, paths on the machine, and every script.
//!
//! ```text
//! canvas.pen               the items, as a plain pen file
//! share.json               what the copy is and every file in it, by fingerprint and size
//! files/<fingerprint>.<ending>   the pictures the items show, their notes (EXIF) left out
//! still/<card>/index.html  each card as a still page (still.rs), with the pictures it shows
//! live/<card>/…            a card's own files, only when the owner switched live cards on
//! ```
//!
//! share.json names one more picture when there is one: the whole canvas (or the one frame) as
//! it is now, for whoever only looks. An older picture of it is never sent.
//!
//! A card goes as its picture (the one the core last drew of it) and its still page. A link to
//! anything that is not in the copy stays as words that say it is not shared.

use super::{rule, still, strip};
use crate::api::{ApiError, ApiResult};
use crate::canvas::cards;
use crate::urls::Url;
use crate::{Core, now};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::sync::LazyLock;

/// The items and fields the engine draws: the allowlist.
pub(super) static SCHEMA: LazyLock<Value> =
	LazyLock::new(|| serde_json::from_str(include_str!("../../../../api/canvas.schema.json")).expect("api/canvas.schema.json is JSON"));

/// Item types that are never shared: words meant for a model, and what only the deck's own
/// programs read.
pub(super) const NEVER: &[&str] = &["prompt", "context", "script", "connection"];

/// What a link that leads to something outside the copy becomes.
pub const NOT_SHARED: &str = "not-shared:";

/// How the owner wants a copy made.
#[derive(Clone, Debug, Default)]
pub struct Wanted {
	/// One frame of the canvas, by its id, instead of all of it.
	pub frame: Option<String>,
	/// Cards' own files go along, for those who choose to run them.
	pub live: bool,
	/// Whether it may be forked.
	pub fork: bool,
	pub follows: String,
	pub licence: Option<String>,
}

/// A copy, ready to be written or sent.
#[derive(Debug)]
pub struct Copy {
	pub pen: Value,
	/// share.json, without what whoever keeps the share adds: its id, its owner, its version.
	pub share: Value,
	/// Every file of the copy but those two, by its path in the copy.
	pub files: BTreeMap<String, Vec<u8>>,
}

impl Copy {
	/// Every file of the copy, the pen file and share.json among them.
	pub fn all(&self) -> BTreeMap<String, Vec<u8>> {
		let mut all = self.files.clone();
		all.insert("canvas.pen".into(), crate::deck::pretty(&self.pen).into_bytes());
		all.insert("share.json".into(), crate::deck::pretty(&self.share).into_bytes());
		all
	}
}

impl Copy {
	/// One name for all the copy shows: the same canvas copied twice gives the same, so a copy
	/// that changed nothing is not sent again. What only says when it was made is left out.
	pub fn sameness(&self) -> String {
		let mut all = String::new();
		all.push_str(&fingerprint(crate::deck::pretty(&self.pen).as_bytes()));
		for (path, bytes) in &self.files {
			all.push_str(path);
			all.push_str(&fingerprint(bytes));
		}
		for key in ["title", "of", "cards", "licence"] {
			all.push_str(&self.share[key].to_string());
		}
		fingerprint(all.as_bytes())
	}
}

pub fn fingerprint(bytes: &[u8]) -> String {
	Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

struct Making<'a> {
	core: &'a Core,
	canvas: &'a str,
	wanted: &'a Wanted,
	/// The ids of the items that go in the copy.
	ids: HashSet<String>,
	files: BTreeMap<String, Vec<u8>>,
	cards: Map<String, Value>,
	/// What was left out, by kind, counted.
	left: BTreeMap<&'static str, usize>,
	items: usize,
}

impl Making<'_> {
	fn leave(&mut self, what: &'static str) {
		*self.left.entry(what).or_insert(0) += 1;
	}

	fn put(&mut self, path: String, bytes: Vec<u8>) -> ApiResult<()> {
		if bytes.len() as u64 > rule("/copy/fileMost") {
			return Err(ApiError::refused(format!("{path} is larger than a shared copy may hold ({} MB a file)", rule("/copy/fileMost") / 1_048_576)));
		}
		self.files.entry(path).or_insert(bytes);
		if self.files.len() as u64 > rule("/copy/filesMost") || self.files.values().map(|b| b.len() as u64).sum::<u64>() > rule("/copy/bytesMost") {
			return Err(ApiError::refused(format!(
				"the copy would be larger than a share may be ({} MB): share one frame of the canvas",
				rule("/copy/bytesMost") / 1_048_576
			)));
		}
		Ok(())
	}

	/// A picture's bytes into the copy, without its notes; answers its path there. An SVG is
	/// cleaned as a still page is.
	fn picture(&mut self, bytes: &[u8], ending: &str) -> ApiResult<String> {
		let plain = if ending == "svg" { still::clean(&String::from_utf8_lossy(bytes)).0.into_bytes() } else { strip::plain(bytes) };
		let path = format!("files/{}.{ending}", fingerprint(&plain));
		self.put(path.clone(), plain)?;
		Ok(path)
	}

	/// Where a link goes, as the copy may say it: an address on the web as it is, an item of the
	/// copy by its id, and anything else as not shared.
	fn href(&mut self, written: &str) -> String {
		let lower = written.to_ascii_lowercase();
		if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:") {
			return written.to_string();
		}
		let id = match Url::parse(written) {
			Url::Item { canvas, id } if canvas == self.canvas => Some(id),
			Url::Relative(id) if !written.starts_with('#') => Some(id),
			_ => None,
		};
		match id {
			Some(id) if self.ids.contains(&id) => id,
			_ => {
				self.leave("links to what is not shared");
				NOT_SHARED.to_string()
			}
		}
	}

	/// Words with their [links](like this) made to go only where the copy may.
	fn words(&mut self, content: &str) -> String {
		let mut out = String::with_capacity(content.len());
		let mut rest = content;
		while let Some(at) = rest.find("](") {
			let Some(end) = rest[at + 2..].find(')') else { break };
			out.push_str(&rest[..at + 2]);
			let target = &rest[at + 2..at + 2 + end];
			out.push_str(&self.href(target));
			rest = &rest[at + 2 + end..];
		}
		out.push_str(rest);
		out
	}

	/// A fill or a stroke: a colour as it is; a picture's bytes are put in the copy.
	fn fill(&mut self, fill: &Value) -> ApiResult<Option<Value>> {
		match fill {
			Value::Array(many) => {
				let mut out = vec![];
				for one in many {
					if let Some(one) = self.fill(one)? {
						out.push(one);
					}
				}
				Ok(Some(Value::Array(out)))
			}
			Value::Object(fields) if fields.get("type").and_then(Value::as_str) == Some("image") => {
				let address = fields.get("url").and_then(Value::as_str).unwrap_or_default();
				let Url::Asset(path) = Url::parse(address) else {
					// a picture on the web would have the viewer's browser ask a stranger for it
					self.leave("pictures that are not in the deck");
					return Ok(None);
				};
				let ending = path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
				if !matches!(ending.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg") {
					self.leave("pictures of a kind that is not drawn");
					return Ok(None);
				}
				let Ok(bytes) = self.core.deck.within(&format!("assets/{path}")).and_then(|file| Ok(fs::read(file)?)) else {
					self.leave("pictures whose file is missing");
					return Ok(None);
				};
				let mut kept = Map::new();
				kept.insert("type".into(), json!("image"));
				kept.insert("url".into(), json!(self.picture(&bytes, &ending)?));
				for key in ["mode", "opacity", "enabled"] {
					if let Some(value) = fields.get(key) {
						kept.insert(key.into(), value.clone());
					}
				}
				Ok(Some(Value::Object(kept)))
			}
			other => Ok(Some(other.clone())),
		}
	}

	/// One item as the copy holds it, with everything inside it; None for one that is left out.
	fn item(&mut self, node: &Value) -> ApiResult<Option<Value>> {
		let Some(fields) = node.as_object() else { return Ok(None) };
		let kind = fields.get("type").and_then(Value::as_str).unwrap_or_default();
		let id = fields.get("id").and_then(Value::as_str).unwrap_or_default();
		if !self.ids.contains(id) {
			self.leave(if NEVER.contains(&kind) { "prompts and what only the deck reads" } else { "items of a kind the engine does not draw" });
			return Ok(None);
		}
		let own = &SCHEMA["types"][kind]["fields"];
		let mut out = Map::new();
		for (key, value) in fields {
			if SCHEMA["common"].get(key).is_none() && own.get(key).is_none() {
				continue;
			}
			let kept = match key.as_str() {
				"children" => {
					let mut children = vec![];
					for child in value.as_array().into_iter().flatten() {
						if let Some(child) = self.item(child)? {
							children.push(child);
						}
					}
					Some(Value::Array(children))
				}
				"fill" | "stroke" => self.fill(value)?,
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
				// an arrow: what it joins and how it runs, and nothing else that may sit there
				"metadata" => arrow(value),
				// changes to the insides of a reusable item: the same fields, by the same rules
				"descendants" => Some(descendants(value)),
				"url" => None,
				_ => Some(value.clone()),
			};
			if let Some(kept) = kept {
				out.insert(key.clone(), kept);
			}
		}
		match kind {
			"card" => {
				let url = fields.get("url").and_then(Value::as_str).unwrap_or_default();
				let entry = self.card(url)?;
				self.cards.insert(id.to_string(), entry);
				// the item says only that a card stands here: what it shows is in share.json
				out.insert("url".into(), json!(format!("share:{id}")));
			}
			// a page of the web placed on the canvas is named by its address, which the owner put there
			"browser" => {
				let url = fields.get("url").and_then(Value::as_str).unwrap_or_default();
				let on_web = url.starts_with("https://") || url.starts_with("http://");
				if !on_web {
					self.leave("links to what is not shared");
				}
				out.insert("url".into(), json!(if on_web { url } else { NOT_SHARED }));
			}
			_ => {}
		}
		self.items += 1;
		Ok(Some(Value::Object(out)))
	}

	/// What the copy holds of a card or an app placed on the canvas: its title, its picture, its
	/// still page, and its own files when live cards go along.
	fn card(&mut self, url: &str) -> ApiResult<Value> {
		let whole = Url::parse(url).whole();
		let (name, is_card) = match &whole {
			Url::Card { name, .. } => (name.clone(), true),
			Url::App { name, .. } => (name.clone(), false),
			_ => return Ok(json!({ "title": "Not shared", "picture": null, "still": null, "live": null })),
		};
		let title = if is_card {
			cards::manifest(self.core, &name).get("title").and_then(Value::as_str).unwrap_or(&name).to_string()
		} else {
			crate::apps::title(self.core, &name)
		};
		let picture = match crate::pictures::kept(self.core, &whole.to_string()).and_then(|(_, file)| fs::read(file).ok()) {
			Some(bytes) => Some(self.picture(&bytes, "webp")?),
			None => {
				self.leave("cards with no picture drawn yet");
				None
			}
		};
		let mut entry = json!({ "title": title, "picture": picture, "still": null, "live": null });
		if !is_card || !self.core.cards.exists(self.core, &name) {
			return Ok(entry);
		}
		entry["card"] = json!(name);
		let folder = cards::folder(self.core, &name);
		let manifest = cards::manifest(self.core, &name);
		let listed: Vec<String> = manifest["files"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
		// its still page: the page a person looking saved, when the core holds one; else its own
		// HTML with its styles written in
		let kept = fs::read_to_string(self.core.deck.own().join("share").join("stills").join(format!("{name}.html"))).ok();
		let html = kept.or_else(|| fs::read_to_string(folder.join("index.html")).ok()).unwrap_or_default();
		if html.len() as u64 <= rule("/still/bytesMost") {
			let styles: Vec<String> =
				listed.iter().filter(|file| file.ends_with(".css")).filter_map(|file| fs::read_to_string(folder.join(file)).ok()).collect();
			let (page, found) = still::page(&title, &html, &styles);
			*self.left.entry("scripts, handlers and outward links in cards").or_insert(0) += found.removed;
			let base = format!("still/{name}");
			self.put(format!("{base}/index.html"), page.into_bytes())?;
			for shown in found.pictures {
				let ending = shown.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
				let Ok(file) = self.core.deck.within(&format!("cards/{name}/{shown}")) else { continue };
				let (true, Ok(bytes)) = (matches!(ending.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif"), fs::read(file)) else { continue };
				self.put(format!("{base}/{shown}"), strip::plain(&bytes))?;
			}
			entry["still"] = json!(format!("{base}/index.html"));
		} else {
			self.leave("cards too long for a still page");
		}
		if self.wanted.live {
			let base = format!("live/{name}");
			let mut any = false;
			for file in listed.iter().chain(std::iter::once(&"card.json".to_string())) {
				let Ok(path) = self.core.deck.within(&format!("cards/{name}/{file}")) else { continue };
				if let Ok(bytes) = fs::read(path) {
					self.put(format!("{base}/{file}"), bytes)?;
					any = true;
				}
			}
			if any {
				entry["live"] = json!(base);
			}
		}
		Ok(entry)
	}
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

/// The ids of the items that may go in a copy, from one item down.
fn ids_from(node: &Value, into: &mut HashSet<String>) {
	let kind = node["type"].as_str().unwrap_or_default();
	if NEVER.contains(&kind) || SCHEMA["types"].get(kind).is_none() {
		return;
	}
	if let Some(id) = node["id"].as_str() {
		into.insert(id.to_string());
	}
	for child in node["children"].as_array().into_iter().flatten() {
		ids_from(child, into);
	}
}

fn find<'a>(node: &'a Value, id: &str) -> Option<&'a Value> {
	if node["id"] == id {
		return Some(node);
	}
	node["children"].as_array().into_iter().flatten().find_map(|child| find(child, id))
}

/// Makes the copy of a canvas, or of one frame of it, as it is now.
pub fn make(core: &Core, canvas: &str, wanted: &Wanted) -> ApiResult<Copy> {
	let pen = core.canvases.pen(core, canvas)?;
	let title = pen["name"].as_str().unwrap_or(canvas).to_string();
	let (roots, of, title) = match &wanted.frame {
		None => (pen["children"].as_array().cloned().unwrap_or_default(), "canvas", title),
		Some(id) => {
			let frame = find(&pen, id).ok_or_else(|| ApiError::not_found(format!("#item/{canvas}/{id}")))?;
			// alone in its copy, it stands at the copy's corner
			let mut frame = frame.clone();
			frame["x"] = json!(0);
			frame["y"] = json!(0);
			let named = frame["name"].as_str().map(str::to_string);
			(vec![frame], "frame", named.unwrap_or(title))
		}
	};
	let mut ids = HashSet::new();
	for root in &roots {
		ids_from(root, &mut ids);
	}
	let mut making = Making { core, canvas, wanted, ids, files: BTreeMap::new(), cards: Map::new(), left: BTreeMap::new(), items: 0 };
	let mut children = vec![];
	for root in &roots {
		if let Some(item) = making.item(root)? {
			children.push(item);
		}
	}
	let mut copy_pen = Map::new();
	copy_pen.insert("version".into(), pen.get("version").cloned().unwrap_or_else(|| json!("2.26")));
	copy_pen.insert("name".into(), json!(title));
	for key in ["variables", "themes"] {
		if let Some(value) = pen.get(key) {
			copy_pen.insert(key.into(), value.clone());
		}
	}
	copy_pen.insert("children".into(), Value::Array(children));
	// the whole of it as one picture, for whoever only looks: only one drawn of the canvas as it
	// is now, since an older one may show what was taken off before sharing
	let shown = match &wanted.frame {
		None => format!("#canvas/{canvas}"),
		Some(id) => format!("#item/{canvas}/{id}"),
	};
	let picture = match crate::pictures::current(core, &shown).and_then(|file| fs::read(file).ok()) {
		Some(bytes) => Some(making.picture(&bytes, "webp")?),
		None => None,
	};
	let files: Map<String, Value> =
		making.files.iter().map(|(path, bytes)| (path.clone(), json!({ "fingerprint": fingerprint(bytes), "size": bytes.len() }))).collect();
	let left: Map<String, Value> = making.left.iter().map(|(what, count)| ((*what).to_string(), json!(count))).collect();
	let share = json!({
		"title": title,
		"made": now(),
		"of": of,
		"follows": if wanted.follows == "current" { "current" } else { "published" },
		"fork": wanted.fork,
		"live": wanted.live,
		"licence": wanted.licence,
		"picture": picture,
		"items": making.items,
		"cards": making.cards,
		"files": files,
		"left": left,
	});
	Ok(Copy { pen: Value::Object(copy_pen), share, files: making.files })
}
