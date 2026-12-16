//! Links (spec B.2): what a URL points at, what points at it, and the index that answers both.
//!
//! The index is rows in `.zc/core.sqlite`, one per link, rebuilt for a canvas from each change to
//! it: an item's `links`, a card or app placed on the canvas (its `url`), and a link item's own
//! `href`. "Who points here" is one lookup, with no canvas opened.

use crate::api::{ApiError, Caller};
use crate::calls::{Answer, Table, text};
use crate::canvas::canvases::HOME;
use crate::canvas::{cards, state};
use crate::db::{LinkRow, TextRow};
use crate::urls::{Part, Url};
use crate::{Core, deck};
use serde_json::{Map, Value, json};
use std::fs;
use std::sync::Arc;
use zimmo_history::{Edit, pen};

pub fn bind(table: &mut Table) {
	table.now("link.resolve", |core, args, _| Ok(resolve(core, text(args, "url"))));
	table.now("link.outgoing", outgoing);
	table.now("link.incoming", incoming);
	table.now("link.repair", repair);
}

pub use zimmo_logic::deck::title_of;

/// One canvas indexed at a time, so the index never goes back to an older state of it.
static INDEXING: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

/// Rebuilds the index for a canvas after a change, from the canvas as it is when its turn comes:
/// two changes that land close together each took the canvas as it was, and the older one written
/// last would take away what the newer one added. `said` is used only if the canvas cannot be read.
pub fn reindex_newest(core: &Core, canvas: &str, said: &Value) {
	let _one = INDEXING.lock();
	let now = core.canvases.pen(core, canvas).unwrap_or_else(|_| said.clone());
	reindex(core, canvas, &now);
}

/// Rebuilds what the index holds for one canvas, from the canvas as it now is.
pub fn reindex(core: &Core, canvas: &str, document: &Value) {
	let (mut links, mut texts) = (vec![], vec![]);
	let place = document.get("name").and_then(Value::as_str).unwrap_or(canvas).to_string();
	// an arrow that joins two items is a link from the first to the second, with its label (7.3)
	for (from, to, label) in super::arrows::joins(document) {
		let source = Url::Item { canvas: canvas.to_string(), id: from.clone() }.to_string();
		let href = Url::Item { canvas: canvas.to_string(), id: to }.to_string();
		let title = zimmo_history::pen::find(document, &from).map(title_of).unwrap_or_default();
		links.push(LinkRow { source, href, label, show: "arrow".to_string(), title });
	}
	fn walk(canvas: &str, place: &str, item: &Value, links: &mut Vec<LinkRow>, texts: &mut Vec<TextRow>) {
		for child in item.get("children").and_then(Value::as_array).into_iter().flatten() {
			let Some(id) = child.get("id").and_then(Value::as_str) else { continue };
			let source = Url::Item { canvas: canvas.to_string(), id: id.to_string() }.to_string();
			let kind = child.get("type").and_then(Value::as_str).unwrap_or_default();
			let title = title_of(child);
			let row = |href: &str, label: &str, show: &str| LinkRow {
				source: source.clone(),
				href: href.to_string(),
				label: label.to_string(),
				show: show.to_string(),
				title: title.clone(),
			};
			for link in child.get("links").and_then(Value::as_array).into_iter().flatten() {
				if let Some(href) = link.get("href").and_then(Value::as_str) {
					links.push(row(
						href,
						link.get("label").and_then(Value::as_str).unwrap_or_default(),
						link.get("show").and_then(Value::as_str).unwrap_or("chip"),
					));
				}
			}
			match (kind, child.get("url").and_then(Value::as_str), child.get("href").and_then(Value::as_str)) {
				("card" | "browser", Some(url), _) => links.push(row(url, "", "placed")),
				("link", _, Some(href)) => links.push(row(href, child.get("label").and_then(Value::as_str).unwrap_or_default(), "chip")),
				_ => {}
			}
			if child.get("content").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()) || child.get("name").is_some() {
				texts.push(TextRow { url: source.clone(), kind: kind.to_string(), title: title.clone(), place: place.to_string() });
			}
			walk(canvas, place, child, links, texts);
		}
	}
	walk(canvas, &place, document, &mut links, &mut texts);
	if let Err(e) = core.db.set_links(canvas, &links).and_then(|_| core.db.set_texts(canvas, &texts)) {
		eprintln!("zimmod: the index for {canvas} was not written: {e}");
	}
}

/// Rebuilds the whole index when it was made by an older core, or never.
pub fn rebuild_if_behind(core: &Core) {
	const INDEX: &str = "3";
	if core.db.kept("index-version").as_deref() == Some(INDEX) {
		return;
	}
	let mut names = core.canvases.names(core);
	names.push(HOME.to_string());
	for name in names {
		if let Ok(document) = core.canvases.pen(core, &name) {
			reindex(core, &name, &document);
		}
	}
	core.db.keep("index-version", INDEX);
}

/// Something links may point at is gone: everything pointing at it is told, so it draws as broken.
pub fn target_gone(core: &Core, url: &str, last_title: &str) {
	core.db.keep(&format!("title:{url}"), last_title);
	for row in core.db.links_under(url) {
		core.emit("link.broken", json!({ "item": row.source, "href": row.href, "lastTitle": last_title }), Some(&row.source));
	}
}

/// What a URL points at, and whether it is still there (A.1). A broken one answers
/// `{ exists: false, lastTitle }`.
pub fn resolve(core: &Core, written: &str) -> Value {
	// a card or folder that moved left a line in .zc/moves.json: old URLs still resolve
	let moved = moved_to(core, written);
	let written = moved.as_deref().unwrap_or(written);
	let url = Url::parse(written);
	let gone = |kind: &str, reason: &str| {
		let mut out = json!({ "exists": false, "kind": kind, "reason": reason });
		if let Some(title) = core.db.kept(&format!("title:{}", url.whole())) {
			out["lastTitle"] = json!(title);
		}
		out
	};
	let mut found = match &url {
		Url::Canvas(name) => match core.canvases.pen(core, name) {
			Ok(document) => json!({ "exists": true, "kind": "canvas", "title": document.get("name").and_then(Value::as_str).unwrap_or(name), "canvas": name }),
			Err(_) => gone("canvas", "missing"),
		},
		Url::Item { canvas, id } => match core.canvases.pen(core, canvas).ok().and_then(|document| pen::find(&document, id).cloned()) {
			Some(item) => {
				let mut out = json!({ "exists": true, "kind": "item", "title": title_of(&item), "canvas": canvas, "type": item.get("type") });
				if let Some(outer) = core.canvases.pen(core, canvas).ok().and_then(|document| outermost(&document, id)) {
					out["inside"] = json!(format!("#item/{canvas}/{outer}"));
				}
				if let (Some(x), Some(y)) = (item.get("x").and_then(Value::as_f64), item.get("y").and_then(Value::as_f64)) {
					out["box"] = json!({ "x": x, "y": y, "width": item.get("width").and_then(Value::as_f64).unwrap_or(0.0), "height": item.get("height").and_then(Value::as_f64).unwrap_or(0.0) });
				}
				out
			}
			None => gone("item", "missing"),
		},
		Url::Card { name, part } | Url::App { name, part } => {
			let is_card = matches!(url, Url::Card { .. });
			let kind = if is_card { "card" } else { "app" };
			let present = if is_card { core.cards.exists(core, name) } else { crate::apps::exists(core, name) };
			if !present {
				gone(kind, "missing")
			} else {
				let title = if is_card {
					cards::manifest(core, name).get("title").and_then(Value::as_str).unwrap_or(name).to_string()
				} else {
					crate::apps::title(core, name)
				};
				match part {
					None => json!({ "exists": true, "kind": kind, "title": title }),
					Some(Part::State(pointer)) => {
						match state::whole(core, &url.whole()).ok().and_then(|whole| Value::Object(whole).pointer(&format!("/{pointer}")).cloned()) {
							Some(value) => json!({ "exists": true, "kind": "state", "title": format!("{title}: {pointer}"), "value": value }),
							None => gone("state", "missing-key"),
						}
					}
					Some(Part::Control(control)) => match core.exposures.reported(&url.whole().to_string()).and_then(|e| e["controls"].get(control).cloned()) {
						Some(described) => {
							json!({ "exists": true, "kind": "control", "title": described.get("label").and_then(Value::as_str).unwrap_or(control), "value": described })
						}
						None => gone("control", "missing-key"),
					},
				}
			}
		}
		Url::Asset(path) => match core.deck.within(&format!("assets/{path}")) {
			Ok(file) if file.exists() => json!({ "exists": true, "kind": "asset", "title": file.file_name().and_then(|n| n.to_str()).unwrap_or(path) }),
			_ => gone("asset", "missing"),
		},
		Url::Agent(id) => match crate::agents::name(core, id) {
			Some(name) => json!({ "exists": true, "kind": "agent", "title": name }),
			None => gone("agent", "missing"),
		},
		Url::Outside(address) => match address.strip_prefix("file://") {
			Some(path) if !crate::files::local_path(&crate::urls::decode(path)).exists() => gone("file", "missing"),
			Some(path) => json!({ "exists": true, "kind": "file", "title": path.rsplit('/').next().unwrap_or(path) }),
			None => json!({ "exists": true, "kind": "web", "title": address }),
		},
		Url::Relative(path) => {
			json!({ "exists": false, "kind": "relative", "reason": format!("{path} is relative: it reads against the file it is written in") })
		}
	};
	if found["exists"] == true {
		if let Some(title) = found["title"].as_str() {
			let key = format!("title:{}", url.whole());
			if core.db.kept(&key).as_deref() != Some(title) {
				core.db.keep(&key, title);
			}
		}
		if moved.is_some() {
			found["movedTo"] = json!(written);
		}
	}
	found
}

/// The item lying on the canvas itself that holds this one; none for one that lies there too.
fn outermost(document: &Value, id: &str) -> Option<String> {
	let holder = document.get("children")?.as_array()?.iter().find(|item| pen::find(item, id).is_some())?;
	holder.get("id").and_then(Value::as_str).filter(|outer| *outer != id).map(str::to_string)
}

/// Where `.zc/moves.json` says a URL now is.
fn moved_to(core: &Core, url: &str) -> Option<String> {
	let moves: Map<String, Value> = serde_json::from_slice(&fs::read(core.deck.own().join("moves.json")).ok()?).ok()?;
	let whole = Url::parse(url).whole().to_string();
	let target = moves.get(&whole)?.as_str()?;
	Some(format!("{target}{}", &url[whole.len().min(url.len())..]))
}

/// Writes down that something moved, so URLs written before still resolve.
pub fn record_move(core: &Core, old: &str, new: &str) {
	let file = core.deck.own().join("moves.json");
	let mut moves: Map<String, Value> = fs::read(&file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
	// a chain of moves ends where the last one went
	for target in moves.values_mut().filter(|target| target.as_str() == Some(old)) {
		*target = json!(new);
	}
	moves.insert(old.to_string(), json!(new));
	let _ = fs::write(&file, deck::pretty(&Value::Object(moves)));
}

fn item_of(url: &str) -> Result<(String, String), ApiError> {
	match Url::parse(url) {
		Url::Item { canvas, id } => Ok((canvas, id)),
		_ => Err(ApiError::bad_args(format!("{url} is not an item: an item's URL is #item/<canvas>/<id>"))),
	}
}

fn outgoing(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let (canvas, id) = item_of(text(args, "item"))?;
	let document = core.canvases.pen(core, &canvas)?;
	let item = pen::find(&document, &id).ok_or_else(|| ApiError::not_found(format!("the item {id}")))?;
	let mut links: Vec<Value> = item.get("links").and_then(Value::as_array).cloned().unwrap_or_default();
	if let (Some("link"), Some(href)) = (item.get("type").and_then(Value::as_str), item.get("href").and_then(Value::as_str)) {
		links.push(json!({ "href": href, "label": item.get("label"), "show": "chip" }));
	}
	// an arrow from this item to another is a link out of it, with its label (7.3)
	for (from, to, label) in super::arrows::joins(&document) {
		if from == id {
			links.push(json!({ "href": Url::Item { canvas: canvas.clone(), id: to }.to_string(), "label": label, "show": "arrow" }));
		}
	}
	Ok(Value::Array(links))
}

fn incoming(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let url = text(args, "url");
	Ok(Value::Array(
		core.db
			.links_under(url)
			.into_iter()
			.map(|row| json!({ "item": row.source, "title": row.title, "label": row.label, "show": row.show, "href": row.href }))
			.collect(),
	))
}

/// Points a link somewhere else: in the item's `links`, or the item's own `url` or `href`.
fn repair(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let (canvas, id) = item_of(text(args, "item"))?;
	let (old, new) = (text(args, "href"), text(args, "newHref"));
	let edits = core.canvases.change(core, &canvas, caller, "Link repaired", |document| {
		let item = pen::find(document, &id).ok_or_else(|| ApiError::not_found(format!("the item {id}")))?;
		let mut edits = vec![];
		if let Some(links) = item.get("links").and_then(Value::as_array).filter(|links| links.iter().any(|l| l["href"] == old)) {
			let mended: Vec<Value> = links
				.iter()
				.map(|link| {
					let mut link = link.clone();
					if link["href"] == old {
						link["href"] = json!(new);
					}
					link
				})
				.collect();
			edits.push(Edit::Set { id: id.clone(), key: "links".into(), value: Some(Value::Array(mended)) });
		}
		for key in ["url", "href"] {
			if item.get(key).and_then(Value::as_str) == Some(old) {
				edits.push(Edit::Set { id: id.clone(), key: key.into(), value: Some(json!(new)) });
			}
		}
		Ok(edits)
	})?;
	if edits.is_empty() {
		return Err(ApiError::not_found(format!("a link to {old} on that item")));
	}
	Ok(Value::Null)
}

#[cfg(test)]
#[path = "links_tests.rs"]
mod tests;
