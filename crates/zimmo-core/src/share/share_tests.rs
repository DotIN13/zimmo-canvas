//! The shared copy from end to end: a canvas with cards, pictures, prompts and links is copied,
//! and the copy is looked through for everything that must not be in it.

use super::*;
use crate::testing::{Scratch, call, core};

fn write_file(scratch: &Scratch, path: &str, bytes: &[u8]) {
	let file = scratch.root.join(path);
	fs::create_dir_all(file.parent().expect("a folder")).expect("its folder");
	fs::write(file, bytes).expect("written");
}

/// A JPEG that says where it was taken.
fn photo() -> Vec<u8> {
	let mut file = vec![0xFF, 0xD8, 0xFF, 0xE1, 0, 24];
	file.extend(b"Exif\0\0GPS 52.37N 4.89E");
	file.extend([0xFF, 0xDA, 0, 2, 1, 2, 3, 0xFF, 0xD9]);
	file
}

/// A canvas as a person and their agents leave one: items, a card that runs scripts, a picture
/// from the deck, a prompt, links to other things in the deck, and an item since deleted.
pub(super) async fn a_canvas(scratch: &Scratch) -> String {
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Launch plan" })).await;
	call(core, "canvas.create", json!({ "title": "Private notes" })).await;
	write_file(scratch, "assets/launch/hero.jpg", &photo());
	let made = call(core, "card.create", json!({ "title": "Pricing" })).await;
	let card = made["url"].as_str().expect("the card's url").to_string();
	write_file(
		scratch,
		"cards/pricing/index.html",
		b"<div class=\"price\" onclick=\"buy()\"><h1>Pricing</h1><a href=\"https://example.org/buy\">Buy</a><img src=\"seal.png\"></div>\n<script>const SECRET_PLAN = 'undercut'; fetch('https://example.org/track')</script>\n",
	);
	write_file(scratch, "cards/pricing/style.css", b".price { color: teal; background: url(https://example.org/pixel.gif) }\n");
	write_file(scratch, "cards/pricing/seal.png", b"\x89PNG\r\n\x1a\n");
	write_file(
		scratch,
		"cards/pricing/card.json",
		json!({ "version": 1, "title": "Pricing", "size": { "width": 400, "height": 300 }, "files": ["index.html", "style.css"] }).to_string().as_bytes(),
	);
	core.cards.files_changed(core, "pricing", &Caller::agent("ada", Some("t1".into()))).expect("taken in");
	call(core, "state.set", json!({ "url": card, "key": "seats", "value": 12 })).await;
	let insert = |item: Value| call(core, "canvas.insert", json!({ "canvas": "launch-plan", "item": item }));
	insert(json!({ "type": "frame", "id": "hero", "name": "Hero", "x": 100, "y": 100, "width": 600, "height": 400, "layout": "none", "children": [
		{ "type": "text", "id": "headline", "content": "Ship [the plan](#canvas/private-notes), see [the site](https://example.org) and [the note](first)", "x": 10, "y": 10, "secretField": "kept by a tool" },
		{ "type": "rectangle", "id": "photo", "x": 10, "y": 60, "width": 200, "height": 120, "fill": { "type": "image", "url": "#asset/launch/hero.jpg", "mode": "fill" } },
		{ "type": "card", "id": "pricing-card", "url": card, "x": 240, "y": 60, "width": 320, "height": 240 },
	] }))
	.await;
	insert(json!({ "type": "note", "id": "first", "content": "Remember the launch", "x": 0, "y": 0, "links": [{ "href": "#canvas/private-notes", "show": "chip", "label": "Notes" }, { "href": "headline", "show": "chip" }] })).await;
	insert(json!({ "type": "prompt", "id": "ask", "content": "Write the launch email. The budget is 40000.", "x": 0, "y": 300 })).await;
	insert(json!({ "type": "link", "id": "to-agent", "href": "#agent/7f3c", "label": "Ada", "x": 0, "y": 500 })).await;
	insert(json!({ "type": "note", "id": "gone", "content": "the old price was 99", "x": 900, "y": 0 })).await;
	call(core, "canvas.delete", json!({ "canvas": "launch-plan", "item": "gone" })).await;
	card
}

fn everything(folder: &Path) -> String {
	let mut all = String::new();
	let mut folders = vec![folder.to_path_buf()];
	while let Some(next) = folders.pop() {
		for entry in fs::read_dir(next).expect("a folder").flatten() {
			if entry.path().is_dir() {
				folders.push(entry.path());
			} else {
				all.push_str(&entry.path().display().to_string());
				all.push('\n');
				all.push_str(&String::from_utf8_lossy(&fs::read(entry.path()).expect("read")));
				all.push('\n');
			}
		}
	}
	all
}

#[tokio::test]
async fn the_copy_holds_what_is_drawn_and_nothing_else() {
	let scratch = core();
	a_canvas(&scratch).await;
	let out = std::env::temp_dir().join(format!("zc-share-{}", crate::new_id(10)));
	let exported = call(&scratch.core, "share.export", json!({ "canvas": "launch-plan", "folder": out.display().to_string() })).await;
	assert!(exported["files"].as_u64().is_some_and(|files| files >= 5), "{exported}");

	let pen: Value = serde_json::from_slice(&fs::read(out.join("canvas.pen")).expect("the pen file")).expect("JSON");
	let share: Value = serde_json::from_slice(&fs::read(out.join("share.json")).expect("share.json")).expect("JSON");
	assert_eq!((pen["name"].as_str(), share["of"].as_str(), share["items"].as_u64()), (Some("Launch plan"), Some("canvas"), Some(6)));
	let ids: Vec<&str> = pen["children"].as_array().expect("items").iter().filter_map(|item| item["id"].as_str()).collect();
	assert_eq!(ids, ["hero", "first", "to-agent"], "the prompt is not there, nor the deleted note");
	let hero = &pen["children"][0];
	// the words stay; a link to the web stays, one to an item of the copy stays, one into the deck does not
	assert_eq!(hero["children"][0]["content"], "Ship [the plan](not-shared:), see [the site](https://example.org) and [the note](first)");
	assert!(hero["children"][0].get("secretField").is_none(), "a field the engine does not draw is not carried");
	assert_eq!(pen["children"][1]["links"], json!([{ "href": "not-shared:", "show": "chip", "label": "Notes" }, { "href": "headline", "show": "chip" }]));
	assert_eq!(pen["children"][2]["href"], "not-shared:");
	// the picture goes by its fingerprint, without where it was taken
	let picture = hero["children"][1]["fill"]["url"].as_str().expect("the picture's path");
	assert!(picture.starts_with("files/") && picture.ends_with(".jpg"), "{picture}");
	let bytes = fs::read(out.join(picture)).expect("the picture");
	assert!(!String::from_utf8_lossy(&bytes).contains("GPS") && bytes.ends_with(&[1, 2, 3, 0xFF, 0xD9]));
	assert_eq!(share["files"][picture]["fingerprint"], copy::fingerprint(&bytes));
	// the card is a place in the pen file, and its still page beside it
	assert_eq!(hero["children"][2]["url"], "share:pricing-card");
	let entry = &share["cards"]["pricing-card"];
	assert_eq!((entry["title"].as_str(), entry["still"].as_str(), entry["live"].is_null()), (Some("Pricing"), Some("still/pricing/index.html"), true));
	let page = fs::read_to_string(out.join("still/pricing/index.html")).expect("the still page");
	assert!(page.contains("<h1>Pricing</h1>") && page.contains("color: teal") && page.contains("<img src=\"seal.png\">"), "{page}");
	assert!(out.join("still/pricing/seal.png").is_file(), "the picture it shows is beside it");
	assert!(share["left"]["scripts, handlers and outward links in cards"].as_u64().is_some_and(|count| count >= 3), "{share}");
	assert_eq!(share["left"]["prompts and what only the deck reads"], 1);

	// nothing of what must not leave is anywhere in the copy
	let all = everything(&out);
	for private in [
		"<script",
		"onclick",
		"SECRET_PLAN",
		"example.org/track",
		"example.org/buy",
		"pixel.gif",
		"the old price",
		"budget is 40000",
		"private-notes",
		"#agent",
		"#asset",
		"#card",
		"GPS",
		"seats",
		"ada",
		"t1",
		"card.loro",
		".zc",
		&scratch.root.display().to_string(),
	] {
		assert!(!all.contains(private), "the copy holds {private:?}");
	}
	// the same again takes the place of the first; a folder holding other things is refused
	call(&scratch.core, "share.export", json!({ "canvas": "launch-plan", "folder": out.display().to_string() })).await;
	fs::write(out.join("share.json"), "x").and_then(|()| fs::remove_file(out.join("canvas.pen"))).expect("changed");
	let refused = scratch.core.call("share.export", json!({ "canvas": "launch-plan", "folder": out.display().to_string() }), scratch.core.person()).await;
	assert_eq!(refused.expect_err("refused").code, "refused");
	let over_deck = scratch.core.call("share.export", json!({ "canvas": "launch-plan", "folder": "cards" }), scratch.core.person()).await;
	assert!(over_deck.is_err());
	let _ = fs::remove_dir_all(out);
}

#[tokio::test]
async fn one_frame_is_shared_alone_and_live_cards_go_only_when_switched_on() {
	let scratch = core();
	a_canvas(&scratch).await;
	// an agent may ask what a share would hold
	let preview = scratch.core.call("share.preview", json!({ "canvas": "launch-plan", "frame": "hero" }), Caller::agent("ada", None)).await.expect("a preview");
	assert_eq!((preview["title"].as_str(), preview["items"].as_u64(), preview["cards"].as_u64()), (Some("Hero"), Some(4), Some(1)));
	let folder = scratch.root.join(preview["folder"].as_str().expect("where it is"));
	let pen: Value = serde_json::from_slice(&fs::read(folder.join("canvas.pen")).expect("the pen file")).expect("JSON");
	assert_eq!(pen["children"].as_array().map(Vec::len), Some(1));
	assert_eq!((pen["children"][0]["id"].as_str(), pen["children"][0]["x"].as_i64()), (Some("hero"), Some(0)));
	// the note is outside the frame: the words that pointed at it say so
	assert!(pen["children"][0]["children"][0]["content"].as_str().is_some_and(|content| content.ends_with("[the note](not-shared:)")));
	assert!(preview["files"].as_array().is_some_and(|files| files.iter().all(|file| !file["path"].as_str().unwrap_or_default().starts_with("live/"))));
	// and may not share
	let agent = scratch.core.call("share.export", json!({ "canvas": "launch-plan", "folder": "out" }), Caller::agent("ada", None)).await;
	assert!(agent.is_err());

	// with live cards on, the card's own files are listed and go along
	let live = call(&scratch.core, "share.preview", json!({ "canvas": "launch-plan", "live": true })).await;
	let paths: Vec<&str> = live["files"].as_array().expect("files").iter().filter_map(|file| file["path"].as_str()).collect();
	assert!(paths.contains(&"live/pricing/index.html") && paths.contains(&"live/pricing/style.css") && paths.contains(&"live/pricing/card.json"), "{paths:?}");
	let folder = scratch.root.join(live["folder"].as_str().expect("where it is"));
	assert!(fs::read_to_string(folder.join("live/pricing/index.html")).expect("its page").contains("SECRET_PLAN"), "live is the card as it is");
	assert!(!folder.join("live/pricing/state.json").exists() && !folder.join("live/pricing/card.loro").exists(), "never its state or its history");
}
