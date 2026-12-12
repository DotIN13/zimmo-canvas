//! Hosts: the items whose box holds something the page puts there (spec 7.2, 7.4, 7.6).
//!
//! A `card` item holds an HTML card, or, when its url names a canvas, a portal into that canvas. A
//! `browser` item whose url names an app holds that app's page. The engine lays a host out and
//! draws its frame and its picture; the page places the live thing over the same box.

use crate::links::title_of;
use crate::tree::Item;
use serde_json::Value;

/// The corner a host has when its item sets none, and the width of its line.
pub const HOST_RADIUS: f64 = 12.0;
pub const HOST_LINE: f64 = 1.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum HostKind {
	Card,
	App,
	/// A card item pointing at a canvas: its tile on Home, and the way into it.
	Portal,
}

/// What a host item holds.
#[derive(Clone, Debug, PartialEq)]
pub struct Host {
	pub kind: HostKind,
	/// `#card/<name>`, `#app/<name>` or `#canvas/<name>`, however the item wrote it.
	pub url: String,
	/// A few words for its placeholder, from the url.
	pub title: String,
}

/// The host an item is, if it is one. A browser item that names no app is not: it is drawn as a
/// framed box with its address, and nothing is placed over it.
pub fn host_of(item: &Item) -> Option<Host> {
	let url = item.get("url").and_then(Value::as_str).unwrap_or("").trim();
	let (kind, url) = match item.kind() {
		"card" => match named(url, "canvas", "canvases") {
			Some(name) => (HostKind::Portal, format!("#canvas/{name}")),
			None => (HostKind::Card, named(url, "card", "cards").map_or_else(|| url.to_owned(), |name| format!("#card/{name}"))),
		},
		"browser" => {
			// an app opened on something keeps what it is opened on (D.10): "#app/preview?open=%23asset/a.pdf"
			let (app, open) = url.split_once("?open=").map_or((url, None), |(app, open)| (app, Some(open)));
			let name = named(app, "app", "apps")?;
			let title = title_of(&format!("#app/{name}"));
			let url = open.map_or_else(|| format!("#app/{name}"), |open| format!("#app/{name}?open={open}"));
			return Some(Host { kind: HostKind::App, url, title });
		}
		_ => return None,
	};
	let title = if url.is_empty() { "Card".to_owned() } else { title_of(&url) };
	Some(Host { kind, url, title })
}

/// The name in `#<kind>/<name>` or in the deck's folder for that kind, `<folder>/<name>/…`.
fn named<'a>(url: &'a str, kind: &str, folder: &str) -> Option<&'a str> {
	let rest = match url.strip_prefix('#') {
		Some(rest) => rest.strip_prefix(kind)?,
		None => url.trim_start_matches("./").strip_prefix(folder)?,
	};
	let name = rest.strip_prefix('/')?.split('/').next()?;
	(!name.is_empty()).then_some(name)
}

/// Whether an item is drawn as a host's frame: every card and every browser item, a host or not.
pub fn is_framed(item: &Item) -> bool {
	matches!(item.kind(), "card" | "browser")
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;
	use std::rc::Rc;

	fn item(fields: Value) -> Item {
		Item { id: "i".into(), props: Rc::new(fields.as_object().unwrap().clone()), parent: None, children: vec![], handle: None }
	}

	#[test]
	fn a_card_item_holds_a_card_or_a_portal() {
		let card = host_of(&item(json!({ "type": "card", "url": "#card/pricing" }))).unwrap();
		assert_eq!((card.kind, card.url.as_str(), card.title.as_str()), (HostKind::Card, "#card/pricing", "Pricing"));
		let by_path = host_of(&item(json!({ "type": "card", "url": "cards/launch-plan/index.html" }))).unwrap();
		assert_eq!((by_path.kind, by_path.url.as_str()), (HostKind::Card, "#card/launch-plan"));
		let portal = host_of(&item(json!({ "type": "card", "url": "#canvas/launch-plan" }))).unwrap();
		assert_eq!((portal.kind, portal.url.as_str(), portal.title.as_str()), (HostKind::Portal, "#canvas/launch-plan", "Launch plan"));
		assert_eq!(host_of(&item(json!({ "type": "card" }))).unwrap().title, "Card");
	}

	#[test]
	fn a_browser_item_holds_an_app_when_its_url_names_one() {
		for url in ["#app/notes", "apps/notes/", "./apps/notes/index.html"] {
			let app = host_of(&item(json!({ "type": "browser", "url": url }))).unwrap();
			assert_eq!((app.kind, app.url.as_str(), app.title.as_str()), (HostKind::App, "#app/notes", "Notes"));
		}
		assert_eq!(host_of(&item(json!({ "type": "browser", "url": "https://pen.dev" }))), None);
		assert_eq!(host_of(&item(json!({ "type": "rectangle", "url": "#app/notes" }))), None);
		// opened on a file, it stays opened on it
		let pdf = host_of(&item(json!({ "type": "browser", "url": "#app/preview?open=%23asset/papers/a.pdf" }))).unwrap();
		assert_eq!((pdf.url.as_str(), pdf.title.as_str()), ("#app/preview?open=%23asset/papers/a.pdf", "Preview"));
	}
}
