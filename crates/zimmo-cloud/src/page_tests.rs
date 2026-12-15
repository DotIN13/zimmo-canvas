//! A page of the cloud's own from outside (spec C.9): a browser's socket and its requests, beside
//! a machine on its line, over a real server.

use super::*;
use crate::web::tests::{Socket, account, ask, hear, join, machine, say};
use crate::web_shares::tests::raw;
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use std::collections::BTreeMap;
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message as Sent;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use zimmo_history::manifest::{Entry, ManifestHistory};
use zimmo_history::{CanvasHistory, CardHistory, Meta, Synced};
use zimmo_sync::{FromCell, Kind, ToCell};

/// A cloud with the viewer installed: a folder holding a page and one script.
async fn running(name: &str) -> (Arc<Cloud>, u16) {
	let folder = std::env::temp_dir().join(format!("zc-cloud-page-{name}-{}", std::process::id()));
	let _ = std::fs::remove_dir_all(&folder);
	let viewer = folder.join("viewer");
	std::fs::create_dir_all(viewer.join("assets")).unwrap();
	std::fs::write(viewer.join("index.html"), "<!doctype html><title>Zimmo</title><script type=module src=/view/assets/main.js></script>").unwrap();
	std::fs::write(viewer.join("assets/main.js"), "console.log('viewer')").unwrap();
	let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
	let port = listener.local_addr().unwrap().port();
	let opened = crate::Opened { address: format!("http://127.0.0.1:{port}"), viewer: Some(viewer), rounds: Some(1_000), ..Default::default() };
	let cloud = Cloud::open_as(&folder.join("data"), opened).unwrap();
	tokio::spawn(crate::serve(cloud.clone(), listener, std::future::pending()));
	(cloud, port)
}

fn meta(time: u64) -> Meta {
	Meta { time, kind: "canvas".into(), ..Meta::default() }
}

fn pen(words: &[&str]) -> Value {
	let children: Vec<Value> =
		words.iter().enumerate().map(|(at, word)| json!({ "type": "text", "id": format!("t{at}"), "content": word, "x": 0, "y": at * 40 })).collect();
	json!({ "version": "2.26", "children": children })
}

/// A browser's socket: the page's address, with the account's cookie.
async fn open(port: u16, cookie: &str) -> Socket {
	open_at(port, cookie, "/ws").await.expect("the page's socket")
}

/// A page's socket at a path: None when the cloud does not open one there for who asks.
async fn open_at(port: u16, cookie: &str, path: &str) -> Option<Socket> {
	let mut request = format!("ws://127.0.0.1:{port}{path}").into_client_request().unwrap();
	request.headers_mut().insert("cookie", cookie.parse().unwrap());
	tokio_tungstenite::connect_async(request).await.ok().map(|opened| opened.0)
}

/// The next event of a name, passing over whatever else arrives first.
async fn event(socket: &mut Socket, name: &str) -> Value {
	loop {
		match next(socket).await.unwrap_or_else(|| panic!("{name} was to come")) {
			Heard::Words(heard) if heard["type"] == "event" && heard["name"] == name => return heard["data"].clone(),
			_ => {}
		}
	}
}

/// A new account by its address and the name it goes by, signed in: its cookie.
async fn person(port: u16, email: &str, name: &str) -> String {
	let (_, head, _) = ask(port, "POST", "/api/account", &[], Some(json!({ "email": email, "password": "correct horse battery", "name": name }))).await;
	crate::web::tests::cookie_in(&head)
}

/// What a page hears next: words as JSON, or a frame as the canvas it is of and its update.
#[derive(Debug)]
enum Heard {
	Words(Value),
	Update(String, Vec<u8>),
}

async fn next(socket: &mut Socket) -> Option<Heard> {
	loop {
		match tokio::time::timeout(Duration::from_secs(2), socket.next()).await.ok()?? {
			Ok(Sent::Text(text)) => return Some(Heard::Words(serde_json::from_str(text.as_str()).unwrap())),
			Ok(Sent::Binary(bytes)) => {
				let (kind, canvas, update) = unframe(&bytes).expect("a frame of the page's socket");
				assert_eq!(kind, UPDATE);
				return Some(Heard::Update(canvas.to_string(), update.to_vec()));
			}
			Ok(Sent::Close(_)) | Err(_) => return None,
			Ok(_) => continue,
		}
	}
}

async fn words(socket: &mut Socket) -> Value {
	match next(socket).await {
		Some(Heard::Words(words)) => words,
		other => panic!("words were to come, and {other:?} did"),
	}
}

async fn update(socket: &mut Socket) -> (String, Vec<u8>) {
	match next(socket).await {
		Some(Heard::Update(canvas, update)) => (canvas, update),
		other => panic!("an update was to come, and {other:?} did"),
	}
}

async fn tell(socket: &mut Socket, said: Value) {
	socket.send(Sent::Text(said.to_string().into())).await.unwrap();
}

/// Makes a call and waits for its answer: the answer, and whatever else was said before it came.
async fn asked_hearing(socket: &mut Socket, id: &str, name: &str, args: Value) -> (Value, Vec<Heard>) {
	tell(socket, json!({ "type": "call", "id": id, "name": name, "args": args })).await;
	let mut before = vec![];
	loop {
		match next(socket).await.expect("an answer") {
			Heard::Words(heard) if heard["type"] == "answer" && heard["id"] == id => return (heard, before),
			other => before.push(other),
		}
	}
}

/// Makes a call and waits for its answer, past whatever else is said meanwhile.
async fn asked(socket: &mut Socket, id: &str, name: &str, args: Value) -> Value {
	asked_hearing(socket, id, name, args).await.0
}

/// A machine that has said hello and pushed one canvas called launch.
async fn machine_with_a_canvas(port: u16, cookie: &str, launch: &CanvasHistory) -> Socket {
	let key = machine(port, cookie, "Mac").await;
	let mut mac = join(port, &key).await;
	say(&mut mac, &ToCell::Hello { deck: "deck1".into(), name: "Work".into(), generation: None, after: 0 }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Welcome { .. })));
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Caught { .. })));
	say(&mut mac, &ToCell::Push { id: 1, history: "canvas/launch".into(), first: true, update: launch.export_all() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 1, .. })));
	mac
}

/// Spec C.9: the deck in a browser. A page opens a canvas, a change made there reaches a machine
/// and another page, a machine's change reaches the page, and all three end the same.
#[tokio::test]
async fn a_page_and_a_machine_edit_one_canvas_and_end_the_same() {
	let (_cloud, port) = running("edit").await;
	let cookie = account(port, "ada@example.org").await;
	let mut launch = CanvasHistory::create(&pen(&["Plan"]), &meta(1_000)).unwrap();
	let mut mac = machine_with_a_canvas(port, &cookie, &launch).await;

	let mut page = open(port, &cookie).await;
	tell(&mut page, json!({ "type": "hello", "version": 1, "session": "s1" })).await;
	let welcome = words(&mut page).await;
	assert_eq!(
		(welcome["type"].as_str(), welcome["place"].as_str(), welcome["deck"].as_str(), welcome["person"].as_str()),
		(Some("welcome"), Some("cloud-own"), Some("Work"), Some("Ada"))
	);
	assert_eq!(welcome["resumed"], false);

	// the calls the cloud answers, with the answers a machine gives; any other needs a machine
	let listed = asked(&mut page, "c1", "canvas.list", json!({})).await;
	assert_eq!(listed["value"], json!([{ "name": "launch", "title": "launch", "items": 1 }]));
	let read = asked(&mut page, "c2", "canvas.read", json!({ "canvas": "launch" })).await;
	assert_eq!(read["value"]["children"][0]["content"], "Plan");
	let item = asked(&mut page, "c3", "canvas.read", json!({ "canvas": "launch", "item": "t0" })).await;
	assert_eq!(item["value"]["id"], "t0");
	assert_eq!(asked(&mut page, "c4", "canvas.read", json!({ "canvas": "nowhere" })).await["error"]["code"], "not-found");
	let made = asked(&mut page, "c5", "agent.create", json!({ "kind": "claude" })).await;
	assert_eq!(
		(made["ok"].as_bool(), made["error"]["code"].as_str(), made["error"]["message"].as_str()),
		(Some(false), Some("machine-only"), Some("This needs one of your machines"))
	);
	let there = asked(&mut page, "c6", "link.resolve", json!({ "url": "#item/launch/t0" })).await;
	assert_eq!((there["value"]["exists"].as_bool(), there["value"]["title"].as_str()), (Some(true), Some("Plan")));
	assert_eq!(asked(&mut page, "c7", "link.resolve", json!({ "url": "#canvas/gone" })).await["value"]["exists"], false);
	// a call asked twice by one id is answered once, with the same words
	assert_eq!(asked(&mut page, "c1", "canvas.list", json!({})).await, listed);

	// the page opens the canvas: the whole of it comes first, then the answer
	tell(&mut page, json!({ "type": "watch", "id": "w1", "url": "#canvas/launch", "version": "" })).await;
	let (canvas, whole) = update(&mut page).await;
	assert_eq!(canvas, "launch");
	let mut mine = CanvasHistory::replica(&whole).unwrap();
	assert_eq!(mine.pen(), launch.pen());
	assert_eq!(words(&mut page).await, json!({ "type": "answer", "id": "w1", "ok": true, "value": { "seq": 0 } }));
	let cut = asked(&mut page, "w2", "canvas.read", json!({ "canvas": "launch", "depth": 0 })).await;
	assert_eq!(
		(cut["value"]["childCount"].as_u64(), cut["value"]["children"].is_null()),
		(Some(1), true),
		"a depth of none answers a count in place of the children"
	);

	// a second browser on the same account opens it too
	let mut other = open(port, &cookie).await;
	tell(&mut other, json!({ "type": "hello", "version": 1 })).await;
	assert_eq!(words(&mut other).await["type"], "welcome");
	tell(&mut other, json!({ "type": "watch", "id": "w1", "url": "#canvas/launch" })).await;
	let mut theirs = CanvasHistory::replica(&update(&mut other).await.1).unwrap();
	assert_eq!(words(&mut other).await["ok"], true);

	// the page edits: its change reaches the machine as a change of the line, and the other page as a frame
	mine.take_in(&pen(&["Plan", "From the browser"]), &meta(2_000)).unwrap();
	let change = mine.take_outgoing().expect("a change to send");
	page.send(Sent::Binary(frame(UPDATE, "launch", &change).into())).await.unwrap();
	let Some(FromCell::Change(heard)) = hear(&mut mac).await else { panic!("the machine heard nothing") };
	assert_eq!((heard.number, heard.kind, heard.history.as_str()), (2, Kind::Update, "canvas/launch"));
	launch.import(&heard.update).unwrap();
	assert_eq!(launch.pen(), mine.pen());
	let (canvas, passed) = update(&mut other).await;
	assert_eq!(canvas, "launch");
	theirs.import(&passed).unwrap();
	let told = words(&mut other).await;
	assert_eq!((told["type"].as_str(), told["name"].as_str(), told["about"].as_str()), (Some("event"), Some("canvas.changed"), Some("#canvas/launch")));
	// the page that made it is told the canvas changed, and is not sent its own change back
	let told = words(&mut page).await;
	assert_eq!((told["name"].as_str(), told["data"]["canvas"].as_str()), (Some("canvas.changed"), Some("launch")));

	// the machine edits: both pages are sent it
	launch.take_in(&pen(&["Plan", "From the browser", "From the Mac"]), &meta(3_000)).unwrap();
	say(&mut mac, &ToCell::Push { id: 2, history: "canvas/launch".into(), first: false, update: launch.take_outgoing().unwrap() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 2, number: 3, .. })));
	mine.import(&update(&mut page).await.1).unwrap();
	assert_eq!(words(&mut page).await["name"], "canvas.changed");
	theirs.import(&update(&mut other).await.1).unwrap();
	assert_eq!(words(&mut other).await["name"], "canvas.changed");
	assert_eq!((mine.pen(), theirs.pen()), (launch.pen(), launch.pen()), "all three hold the same canvas");
	assert_eq!(mine.pen()["children"].as_array().map(Vec::len), Some(3));

	// a page that comes back says what it holds, and is sent only what it lacks: here, nothing new
	tell(&mut other, json!({ "type": "unwatch", "url": "#canvas/launch" })).await;
	let held = base64::engine::general_purpose::STANDARD.encode(theirs.have());
	tell(&mut other, json!({ "type": "watch", "id": "w3", "url": "#canvas/launch", "version": held })).await;
	let (_, lacking) = update(&mut other).await;
	assert!(lacking.len() < whole.len(), "only what it lacks: {} of {}", lacking.len(), whole.len());
	assert_eq!(words(&mut other).await["id"], "w3");

	// a change to a canvas that is not there is refused, and the socket goes on
	page.send(Sent::Binary(frame(UPDATE, "nowhere", &change).into())).await.unwrap();
	let refused = words(&mut page).await;
	assert_eq!(
		(refused["type"].as_str(), refused["canvas"].as_str(), refused["error"]["code"].as_str()),
		(Some("refused"), Some("nowhere"), Some("not-found"))
	);
	// and so is one that does not read as a change
	page.send(Sent::Binary(frame(UPDATE, "launch", b"not an update").into())).await.unwrap();
	assert_eq!(words(&mut page).await["type"], "refused");
	assert_eq!(asked(&mut page, "c9", "canvas.list", json!({})).await["value"][0]["items"], 3);

	// a canvas renamed on a machine: the page that shows it is told to open it again
	say(&mut mac, &ToCell::Moved { id: 3, history: "canvas/launch".into(), name: "canvas/plan".into() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Done { id: 3, .. })));
	assert_eq!(words(&mut page).await, json!({ "type": "replaced", "canvas": "launch" }));
	let told = words(&mut page).await;
	assert_eq!((told["name"].as_str(), told["data"]["what"].as_str()), (Some("deck.changed"), Some("canvases")));
}

/// Spec C.9: who may open the socket, and what an account with no deck yet is told.
#[tokio::test]
async fn only_the_account_opens_its_deck_and_an_empty_account_holds_nothing() {
	let (_cloud, port) = running("who").await;
	let ada = account(port, "ada@example.org").await;
	let launch = CanvasHistory::create(&pen(&["Plan"]), &meta(1_000)).unwrap();
	let _mac = machine_with_a_canvas(port, &ada, &launch).await;

	// nobody without a cookie
	let request = format!("ws://127.0.0.1:{port}/ws").into_client_request().unwrap();
	assert!(tokio_tungstenite::connect_async(request).await.is_err());
	assert_eq!(raw(port, "GET", "/assets/site/logo.png", &[], b"").await.0, 401);

	// another account sees its own deck: none yet
	let ben = account(port, "ben@example.org").await;
	let mut page = open(port, &ben).await;
	tell(&mut page, json!({ "type": "hello" })).await;
	let welcome = words(&mut page).await;
	assert_eq!((welcome["person"].as_str(), welcome["deck"].is_null()), (Some("Ada"), true));
	assert_eq!(asked(&mut page, "c1", "canvas.list", json!({})).await["value"], json!([]));
	tell(&mut page, json!({ "type": "watch", "id": "w1", "url": "#canvas/launch" })).await;
	let answer = words(&mut page).await;
	assert_eq!((answer["ok"].as_bool(), answer["error"]["code"].as_str()), (Some(false), Some("not-found")));
	// anything that is not a canvas is watched without a word
	tell(&mut page, json!({ "type": "watch", "id": "w2", "url": "#card/pricing" })).await;
	assert_eq!(words(&mut page).await["ok"], true);
	tell(&mut page, json!({ "type": "watch", "id": "w3", "url": "https://example.org" })).await;
	assert_eq!(words(&mut page).await["error"]["code"], "bad-args");
}

/// Spec C.9: the viewer's page and files, and a deck's file by its path.
#[tokio::test]
async fn the_viewer_is_served_to_the_signed_in_and_a_decks_file_goes_out_as_bytes() {
	let (cloud, port) = running("files").await;
	let cookie = account(port, "ada@example.org").await;
	let launch = CanvasHistory::create(&pen(&["Plan"]), &meta(1_000)).unwrap();
	let mut mac = machine_with_a_canvas(port, &cookie, &launch).await;

	// the front door: the viewer for the person signed in; the account page for anyone else, and
	// for a person approving a machine by its code
	let (status, head, body) = raw(port, "GET", "/", &[("Cookie", &cookie)], b"").await;
	assert_eq!(status, 200);
	assert!(String::from_utf8_lossy(&body).contains("/view/assets/main.js"));
	let head = head.to_ascii_lowercase();
	assert!(head.contains("script-src 'self' 'wasm-unsafe-eval'") && head.contains("frame-ancestors 'none'"), "{head}");
	assert!(!head.split("script-src").nth(1).unwrap().split(';').next().unwrap().contains("unsafe-inline"), "no script written into the page runs");
	for (path, cookie) in [("/", ""), ("/?code=ABCD-EFGH", cookie.as_str()), ("/account", cookie.as_str())] {
		let (status, _, body) = raw(port, "GET", path, &[("Cookie", cookie)], b"").await;
		assert_eq!(status, 200, "{path}");
		assert!(!String::from_utf8_lossy(&body).contains("/view/assets/main.js"), "{path} is the account page");
	}
	let (status, head, body) = raw(port, "GET", "/view/assets/main.js", &[], b"").await;
	assert_eq!((status, body.as_slice()), (200, &b"console.log('viewer')"[..]));
	assert!(head.to_ascii_lowercase().contains("content-type: text/javascript"));
	for outside in ["/view/../data/accounts.sqlite", "/view/%2e%2e/data/accounts.sqlite", "/view/nothing.js"] {
		assert_eq!(raw(port, "GET", outside, &[], b"").await.0, 404, "{outside}");
	}
	let (_, _, me) = ask(port, "GET", "/api/me", &[("Cookie", &cookie)], None).await;
	assert_eq!(me["viewer"], true);

	// a project's list names a picture and a page; the machine sent their bytes
	let id = me["account"]["id"].as_str().expect("the account's id").to_string();
	let (picture, script) = (b"\x89PNG not really".to_vec(), b"<script>alert(1)</script>".to_vec());
	let mut files = ManifestHistory::new();
	let mut paths = BTreeMap::new();
	for (path, bytes) in [("logo.png", &picture), ("pages/index.html", &script)] {
		let fingerprint = crate::blobs::fingerprint_of(bytes);
		cloud.blobs.put_part(&id, &fingerprint, 0, bytes).unwrap();
		cloud.blobs.finish(&id, &fingerprint, bytes.len() as u64).unwrap();
		paths.insert(path.to_string(), Some(Entry { fingerprint, size: bytes.len() as u64, time: 1_000, machine: "m1".into() }));
	}
	files.change(&paths, &BTreeMap::new(), &Meta { time: 1_000, kind: "files".into(), ..Meta::default() }).unwrap();
	say(&mut mac, &ToCell::Push { id: 5, history: "files/site".into(), first: true, update: files.updates_since(None).unwrap() }).await;
	let pushed = hear(&mut mac).await;
	assert!(matches!(pushed, Some(FromCell::Pushed { id: 5, .. })), "{pushed:?}");

	let (status, head, body) = raw(port, "GET", "/assets/site/logo.png", &[("Cookie", &cookie)], b"").await;
	assert_eq!((status, &body), (200, &picture));
	assert!(head.to_ascii_lowercase().contains("content-type: image/png") && head.to_ascii_lowercase().contains("nosniff"));
	// a page of the deck's is words, never a page of the cloud's
	let (status, head, body) = raw(port, "GET", "/assets/site/pages/index.html", &[("Cookie", &cookie)], b"").await;
	assert_eq!((status, &body), (200, &script));
	assert!(head.to_ascii_lowercase().contains("content-type: text/plain"), "{head}");
	// what is not named, what climbs out, and another account's
	for path in ["/assets/site/missing.png", "/assets/other/logo.png", "/assets/site/../site/logo.png"] {
		assert_eq!(raw(port, "GET", path, &[("Cookie", &cookie)], b"").await.0, 404, "{path}");
	}
	let ben = account(port, "ben@example.org").await;
	assert_eq!(raw(port, "GET", "/assets/site/logo.png", &[("Cookie", &ben)], b"").await.0, 404);

	// the page asks whether a link's file is there
	let mut page = open(port, &cookie).await;
	assert_eq!(asked(&mut page, "c1", "link.resolve", json!({ "url": "#asset/site/logo.png" })).await["value"]["exists"], true);
	assert_eq!(asked(&mut page, "c2", "link.resolve", json!({ "url": "#asset/site/gone.png" })).await["value"]["exists"], false);
}

/// Spec C.9, 3.24: a canvas is made, renamed and put in the trash from a browser, by the rules a
/// machine keeps, and every machine and page has it.
#[tokio::test]
async fn a_page_makes_renames_and_trashes_a_canvas_and_the_machines_have_it() {
	let (_cloud, port) = running("make").await;
	let cookie = account(port, "ada@example.org").await;
	let launch = CanvasHistory::create(&pen(&["Plan"]), &meta(1_000)).unwrap();
	let mut mac = machine_with_a_canvas(port, &cookie, &launch).await;
	// the machine's Home, with the tile of its one canvas in New
	let mut home = CanvasHistory::create(&json!({ "version": "2.26", "name": "Home", "children": [] }), &meta(1_000)).unwrap();
	home.edit(&zimmo_logic::home::place_tile(home.pen(), "launch", "New"), &meta(1_001)).unwrap();
	say(&mut mac, &ToCell::Push { id: 2, history: "home".into(), first: true, update: home.export_all() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 2, .. })));

	let mut page = open(port, &cookie).await;
	tell(&mut page, json!({ "type": "watch", "id": "w1", "url": "#canvas/home" })).await;
	let mut mine = CanvasHistory::replica(&update(&mut page).await.1).unwrap();
	assert_eq!(words(&mut page).await["ok"], true);

	// made: a history of its own by a name from its title, and its tile on Home in the group asked for
	let (made, before) = asked_hearing(&mut page, "c1", "canvas.create", json!({ "title": "Q3 Numbers", "group": "Work" })).await;
	assert_eq!(made["value"], json!({ "name": "q3-numbers", "title": "Q3 Numbers", "items": 0, "group": "Work" }));
	let Some(FromCell::Change(first)) = hear(&mut mac).await else { panic!("the machine heard no canvas") };
	assert_eq!((first.kind, first.history.as_str()), (Kind::Update, "canvas/q3-numbers"));
	let theirs = CanvasHistory::replica(&first.update).unwrap();
	assert_eq!(theirs.pen(), &json!({ "version": "2.26", "name": "Q3 Numbers", "children": [] }));
	assert_eq!(theirs.revisions(1)[0].caller, json!({ "kind": "person", "id": "Ada" }), "the person made it");
	let Some(FromCell::Change(tile)) = hear(&mut mac).await else { panic!("the machine heard no tile") };
	assert_eq!(tile.history, "home");
	home.import(&tile.update).unwrap();
	assert_eq!(zimmo_logic::home::group_of(home.pen(), "q3-numbers"), "Work");
	// the page that asked shows Home: it was sent the tile too, and told what changed, before its answer
	let mut heard = vec![];
	for one in before {
		match one {
			Heard::Update(canvas, update) => {
				assert_eq!(canvas, "home");
				mine.import(&update).unwrap();
				heard.push("home".to_string());
			}
			Heard::Words(told) => heard.push(told["name"].as_str().unwrap_or_default().to_string()),
		}
	}
	heard.sort();
	assert_eq!(heard, ["canvas.changed", "canvas.changed", "deck.changed", "home"], "the new canvas changed, Home changed, the list changed");
	assert_eq!(mine.pen(), home.pen());

	// the same title again takes the next free name; a title that says nothing is refused
	assert_eq!(asked(&mut page, "c2", "canvas.create", json!({ "title": "Q3 Numbers" })).await["value"]["name"], "q3-numbers-2");
	assert_eq!(asked(&mut page, "c3", "canvas.create", json!({ "title": "   " })).await["error"]["code"], "bad-args");
	assert_eq!(asked(&mut page, "c4", "canvas.create", json!({ "title": "Home" })).await["value"]["name"], "home-2", "home is Home's own name");

	// renamed: its title changes, its name stays
	let renamed = asked(&mut page, "c5", "canvas.rename", json!({ "canvas": "q3-numbers", "title": "Third quarter" })).await;
	assert_eq!((renamed["value"]["name"].as_str(), renamed["value"]["title"].as_str()), (Some("q3-numbers"), Some("Third quarter")));
	assert_eq!(asked(&mut page, "c6", "canvas.rename", json!({ "canvas": "nowhere", "title": "X" })).await["error"]["code"], "not-found");
	assert_eq!(asked(&mut page, "c7", "canvas.rename", json!({ "canvas": "home", "title": "X" })).await["error"]["code"], "not-found");

	// trashed: taken away as a machine takes one away, and its tile leaves Home
	assert_eq!(asked(&mut page, "c8", "canvas.remove", json!({ "canvas": "q3-numbers" })).await["ok"], true);
	assert_eq!(asked(&mut page, "c9", "canvas.remove", json!({ "canvas": "q3-numbers" })).await["error"]["code"], "not-found");
	assert_eq!(asked(&mut page, "c10", "canvas.remove", json!({ "canvas": "launch", "item": "t0" })).await["error"]["code"], "bad-args");
	let mut went = false;
	while let Some(heard) = hear(&mut mac).await {
		if let FromCell::Change(change) = heard {
			if change.history == "home" {
				home.import(&change.update).unwrap();
			}
			went |= change.kind == Kind::Gone && change.history == "canvas/q3-numbers";
		}
	}
	assert!(went, "the machine was told the canvas is gone");
	assert!(zimmo_logic::home::tile_stood(home.pen(), "q3-numbers").is_none());

	// brought back while the cloud still holds it: whole, for the machines that let it go, its tile where it stood
	assert_eq!(
		asked(&mut page, "c12", "canvas.untrash", json!({ "canvas": "launch" })).await["error"]["code"],
		"taken",
		"one that is there is not in the trash"
	);
	assert_eq!(asked(&mut page, "c13", "canvas.untrash", json!({ "canvas": "never" })).await["error"]["code"], "not-found");
	let back = asked(&mut page, "c14", "canvas.untrash", json!({ "canvas": "q3-numbers" })).await;
	assert_eq!((back["value"]["title"].as_str(), back["value"]["group"].as_str()), (Some("Third quarter"), Some("Work")));
	let mut came = false;
	while let Some(heard) = hear(&mut mac).await {
		if let FromCell::Change(change) = heard {
			if change.history == "home" {
				home.import(&change.update).unwrap();
			}
			if change.kind == Kind::Whole && change.history == "canvas/q3-numbers" {
				came = CanvasHistory::replica(&change.update).unwrap().pen()["name"] == "Third quarter";
			}
		}
	}
	assert!(came, "the machine was sent the canvas whole, as it was");
	assert_eq!(zimmo_logic::home::tile_stood(home.pen(), "q3-numbers").unwrap()["groupName"], "Work");
	assert_eq!(asked(&mut page, "c15", "canvas.remove", json!({ "canvas": "q3-numbers" })).await["ok"], true);
	while hear(&mut mac).await.is_some() {}
	let listed = asked(&mut page, "c11", "canvas.list", json!({})).await;
	let names: Vec<&str> = listed["value"].as_array().unwrap().iter().map(|canvas| canvas["name"].as_str().unwrap()).collect();
	assert_eq!(names, ["home-2", "launch", "q3-numbers-2"], "by title: Home, Plan's launch, Q3 Numbers");
}

/// The calls the cloud answers are the ones the API marks as its own, and each of those is one
/// it has an answer for.
/// Spec C.9, D.9: the person's own cards run on the cloud. A page reads a card and its parts at
/// the addresses a machine's core serves them, sets its state by the rule a machine keeps, and is
/// told what a machine changes of it.
#[tokio::test]
async fn a_page_runs_a_card_of_the_deck_sets_its_state_and_hears_what_a_machine_changes() {
	let (_cloud, port) = running("cards").await;
	let cookie = account(port, "ada@example.org").await;
	let launch = CanvasHistory::create(&pen(&["Plan"]), &meta(1_000)).unwrap();
	let mut mac = machine_with_a_canvas(port, &cookie, &launch).await;
	let page_html = "<p id=\"n\">12</p><script type=\"module\">export default () => 1;</script><script type=\"module\" src=\"main.js\"></script>";
	let files: BTreeMap<String, String> = [
		("index.html", page_html),
		("main.js", "export default () => 2;"),
		("look.css", "p { color: red }"),
		("part.jsx", "export default () => <p/>;"),
		(
			"card.json",
			"{\"version\":1,\"title\":\"Seats\",\"size\":{\"width\":360,\"height\":160},\"grow\":false,\"files\":[\"index.html\",\"main.js\",\"look.css\"]}",
		),
	]
	.into_iter()
	.map(|(path, text)| (path.to_string(), text.to_string()))
	.collect();
	let mut seats = CardHistory::create(&files, &serde_json::Map::from_iter([("count".to_string(), json!(12))]), &meta(1_000)).unwrap();
	say(&mut mac, &ToCell::Push { id: 2, history: "card/seats".into(), first: true, update: seats.export_all() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 2, .. })));

	let mut page = open(port, &cookie).await;
	tell(&mut page, json!({ "type": "hello", "version": 1, "session": "s1" })).await;
	assert_eq!(words(&mut page).await["type"], "welcome");

	// the card as a machine's core answers it
	let read = asked(&mut page, "c1", "card.read", json!({ "url": "#card/seats" })).await;
	assert_eq!((read["value"]["manifest"]["title"].as_str(), read["value"]["state"]["count"].as_u64()), (Some("Seats"), Some(12)));
	assert_eq!(read["value"]["codeVersion"].as_str(), Some(seats.code_version().as_str()));
	assert_eq!(asked(&mut page, "c2", "state.read", json!({ "url": "#card/seats", "pointer": "/count" })).await["value"], 12);
	assert_eq!(asked(&mut page, "c3", "card.read", json!({ "url": "#card/nowhere" })).await["error"]["code"], "not-found");
	// an app, an instance and an earlier version are a machine's
	for (id, args) in
		[("c4", json!({ "url": "#app/files" })), ("c5", json!({ "url": "#card/seats/instance/a" })), ("c6", json!({ "url": "#card/seats", "version": "v1" }))]
	{
		assert_eq!(asked(&mut page, id, "card.read", args).await["error"]["code"], "machine-only");
	}
	// what a running card says of itself is heard and kept by nobody here
	assert_eq!(asked(&mut page, "c7", "card.started", json!({ "url": "#card/seats", "version": "v", "ok": true })).await["ok"], true);

	// its parts, at the addresses a machine serves them: the page is text, its scripts are files
	let kind_of = |head: &str| {
		head.lines()
			.find_map(|line| line.to_ascii_lowercase().strip_prefix("content-type: ").map(|kind| kind.split(';').next().unwrap_or_default().to_string()))
			.unwrap_or_default()
	};
	let (status, head, body) = raw(port, "GET", "/cards/seats/index.html?version=abc", &[("Cookie", &cookie)], b"").await;
	assert_eq!((status, kind_of(&head).as_str(), body.as_slice()), (200, "text/plain", page_html.as_bytes()));
	let (status, head, body) = raw(port, "GET", "/cards/seats/index.html.m0.js", &[("Cookie", &cookie)], b"").await;
	assert_eq!((status, kind_of(&head).as_str(), body.as_slice()), (200, "text/javascript", b"export default () => 1;".as_slice()));
	assert!(head.to_ascii_lowercase().contains("x-content-type-options: nosniff"));
	assert_eq!(raw(port, "GET", "/cards/seats/index.html.m1.js", &[("Cookie", &cookie)], b"").await.0, 404, "the second script names a file");
	assert_eq!(kind_of(&raw(port, "GET", "/cards/seats/main.js", &[("Cookie", &cookie)], b"").await.1), "text/javascript");
	assert_eq!(kind_of(&raw(port, "GET", "/cards/seats/look.css", &[("Cookie", &cookie)], b"").await.1), "text/css");
	// a part only a machine makes ready, a part that is not there, and anyone not signed in
	assert_eq!(raw(port, "GET", "/cards/seats/part.jsx", &[("Cookie", &cookie)], b"").await.0, 404);
	assert_eq!(raw(port, "GET", "/cards/seats/none.js", &[("Cookie", &cookie)], b"").await.0, 404);
	assert_eq!(raw(port, "GET", "/cards/seats/..%2F..%2Faccounts.sqlite", &[("Cookie", &cookie)], b"").await.0, 404);
	assert_eq!(raw(port, "GET", "/cards/seats/index.html", &[], b"").await.0, 401);
	let other = account(port, "bo@example.org").await;
	assert_eq!(raw(port, "GET", "/cards/seats/index.html", &[("Cookie", &other)], b"").await.0, 404, "another account's deck holds no such card");

	// the card sets its state from the page: the machine is sent the change, and the pages are told
	tell(&mut page, json!({ "type": "call", "id": "s1", "name": "state.set", "args": { "url": "#card/seats", "key": "count", "value": 13 }, "caller": { "kind": "card", "url": "#card/seats" } })).await;
	let (mut answered, mut told) = (false, None);
	while !(answered && told.is_some()) {
		match next(&mut page).await.expect("the answer and the event") {
			Heard::Words(heard) if heard["type"] == "answer" && heard["id"] == "s1" => answered = heard["ok"] == true,
			Heard::Words(heard) if heard["name"] == "state.changed" => told = Some(heard),
			_ => {}
		}
	}
	let told = told.unwrap();
	assert_eq!(
		(told["data"]["url"].as_str(), &told["data"]["keys"], told["data"]["state"]["count"].as_u64()),
		(Some("#card/seats"), &json!(["count"]), Some(13))
	);
	assert_eq!(told["data"]["caller"], json!({ "kind": "card", "url": "#card/seats" }), "the card made the change");
	let Some(FromCell::Change(change)) = hear(&mut mac).await else { panic!("the machine was to be sent the change") };
	assert_eq!((change.history.as_str(), change.kind), ("card/seats", Kind::Update));
	seats.import(&change.update).unwrap();
	assert_eq!(seats.state()["count"], 13);
	// set to what it is: nothing changes, and nothing is said
	assert_eq!(asked(&mut page, "s2", "state.set", json!({ "url": "#card/seats", "key": "count", "value": 13 })).await["ok"], true);

	// a machine changes its state, then its code: the page hears each as a machine's own page does
	let have = seats.have();
	seats
		.set_state(
			&serde_json::Map::from_iter([("count".to_string(), json!(20))]),
			&[],
			&Meta { caller: json!({ "kind": "agent", "id": "a1" }), time: 2_000, ..Meta::default() },
		)
		.unwrap();
	say(&mut mac, &ToCell::Push { id: 3, history: "card/seats".into(), first: false, update: seats.updates_since(Some(&have)).unwrap() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 3, .. })));
	let heard = words(&mut page).await;
	assert_eq!(
		(heard["name"].as_str(), heard["data"]["state"]["count"].as_u64(), heard["data"]["caller"]["kind"].as_str()),
		(Some("state.changed"), Some(20), Some("agent"))
	);
	let have = seats.have();
	seats.set_files(&BTreeMap::from([("look.css".to_string(), Some("p { color: blue }".to_string()))]), &meta(3_000)).unwrap();
	say(&mut mac, &ToCell::Push { id: 4, history: "card/seats".into(), first: false, update: seats.updates_since(Some(&have)).unwrap() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 4, .. })));
	let heard = words(&mut page).await;
	assert_eq!(
		(heard["name"].as_str(), &heard["data"]["files"], heard["data"]["version"].as_str()),
		(Some("card.changed"), &json!(["look.css"]), Some(seats.code_version().as_str()))
	);
	assert_eq!(raw(port, "GET", "/cards/seats/look.css", &[("Cookie", &cookie)], b"").await.2, b"p { color: blue }");
	// taking a key away
	assert_eq!(asked_hearing(&mut page, "s3", "state.delete", json!({ "url": "#card/seats", "key": "count" })).await.0["ok"], true);
	assert_eq!(asked(&mut page, "s4", "state.read", json!({ "url": "#card/seats" })).await["value"], json!({}));
}

/// Spec C.9: Edit together, the second kind of share. The people a canvas's owner names open the
/// canvas itself, in the owner's deck, and nothing else of that deck; what each changes the others
/// have, each sees where the others are at work, and stopping the share lets them go.
#[tokio::test]
async fn people_named_on_a_canvas_edit_it_together_and_reach_nothing_else_of_the_deck() {
	let (_cloud, port) = running("together").await;
	let ada = account(port, "ada@example.org").await;
	let mut launch = CanvasHistory::create(&pen(&["Plan"]), &meta(1_000)).unwrap();
	let mut mac = machine_with_a_canvas(port, &ada, &launch).await;
	let mut secret = CanvasHistory::create(&pen(&["Salaries"]), &meta(1_000)).unwrap();
	say(&mut mac, &ToCell::Push { id: 2, history: "canvas/secret".into(), first: true, update: secret.export_all() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 2, .. })));
	let bo = person(port, "bo@example.org", "Bo").await;
	let cy = person(port, "cy@example.org", "Cy").await;

	// it is for people named, on one canvas: never for whoever has a link
	let (status, _, why) = ask(port, "POST", "/api/shares", &[("Cookie", &ada)], Some(json!({ "canvas": "launch", "edit": true }))).await;
	assert!(status == 400 && why["error"].as_str().unwrap().contains("people you name"), "{why}");
	let (status, _, made) =
		ask(port, "POST", "/api/shares", &[("Cookie", &ada)], Some(json!({ "canvas": "launch", "title": "Launch", "who": ["bo@example.org"], "edit": true })))
			.await;
	assert_eq!((status, made["edit"].as_bool(), made["canvas"].as_str()), (200, Some(true), Some("launch")));
	let id = made["id"].as_str().unwrap().to_string();
	assert_eq!(
		ask(port, "POST", &format!("/api/shares/{id}"), &[("Cookie", &ada)], Some(json!({ "who": "link" }))).await.0,
		400,
		"it cannot be opened to a link"
	);

	// its link: the viewer for who is named, sign in first for who is not signed in, nothing for anyone else
	assert_eq!(raw(port, "GET", &format!("/s/{id}"), &[("Cookie", &bo)], b"").await.0, 200);
	assert_eq!(raw(port, "GET", &format!("/s/{id}"), &[], b"").await.0, 401);
	assert_eq!(raw(port, "GET", &format!("/s/{id}"), &[("Cookie", &cy)], b"").await.0, 404);
	let (status, _, told) = ask(port, "GET", &format!("/s/{id}/share.json"), &[("Cookie", &bo)], None).await;
	assert_eq!((status, &told), (200, &json!({ "id": id, "edit": true, "title": "Launch", "owner": "Ada", "canvas": "launch" })));
	assert_eq!(raw(port, "GET", &format!("/s/{id}/share.json"), &[("Cookie", &cy)], b"").await.0, 404);
	// there is no copy of it: the canvas is read over the socket alone
	assert_eq!(raw(port, "GET", &format!("/s/{id}/canvas.pen"), &[("Cookie", &bo)], b"").await.0, 404);
	assert_eq!(raw(port, "GET", &format!("/s/{id}/canvas.update"), &[("Cookie", &bo)], b"").await.0, 404);

	// the socket: opened for the person named and the owner, for nobody else
	assert!(open_at(port, &cy, &format!("/ws?share={id}")).await.is_none(), "not named: no socket");
	assert!(open_at(port, &bo, "/ws?share=nosuchshare0000000000a").await.is_none());
	let mut guest = open_at(port, &bo, &format!("/ws?share={id}")).await.expect("the guest's socket");
	tell(&mut guest, json!({ "type": "hello", "version": 1, "session": "g1" })).await;
	let welcome = words(&mut guest).await;
	assert_eq!(
		(welcome["place"].as_str(), welcome["person"].as_str(), welcome["canvas"].as_str(), welcome["owner"].as_str(), &welcome["deck"]),
		(Some("cloud-edit"), Some("Bo"), Some("launch"), Some("Ada"), &Value::Null)
	);

	// what the one canvas needs, and nothing of the deck around it
	assert_eq!(asked(&mut guest, "g1", "canvas.list", json!({})).await["value"], json!([{ "name": "launch", "title": "launch", "items": 1 }]));
	assert_eq!(asked(&mut guest, "g2", "canvas.read", json!({ "canvas": "launch" })).await["value"]["children"][0]["content"], "Plan");
	for (call_id, name, args) in [
		("g3", "canvas.read", json!({ "canvas": "secret" })),
		("g4", "canvas.read", json!({ "canvas": "home" })),
		("g5", "canvas.create", json!({ "title": "Mine" })),
		("g6", "canvas.remove", json!({ "canvas": "launch" })),
		("g7", "card.read", json!({ "url": "#card/seats" })),
		("g8", "state.set", json!({ "url": "#card/seats", "key": "k", "value": 1 })),
	] {
		assert_eq!(asked(&mut guest, call_id, name, args).await["error"]["code"], "not-shared", "{name}");
	}
	assert_eq!(asked(&mut guest, "g9", "link.resolve", json!({ "url": "#canvas/secret" })).await["value"]["kind"], "elsewhere", "nothing is said of the rest");
	tell(&mut guest, json!({ "type": "watch", "id": "w0", "url": "#canvas/secret" })).await;
	let refused = words(&mut guest).await;
	assert!(refused["ok"] == false && refused["error"]["message"].as_str().unwrap().contains("Only one canvas"), "{refused}");
	assert_eq!(raw(port, "GET", "/assets/site/logo.png", &[("Cookie", &bo)], b"").await.0, 404, "the owner's files are not the guest's");

	// the canvas itself: the guest follows it, and so does a page of its owner's
	tell(&mut guest, json!({ "type": "watch", "id": "w1", "url": "#canvas/launch" })).await;
	let (canvas, whole) = update(&mut guest).await;
	assert_eq!(canvas, "launch");
	assert_eq!(words(&mut guest).await["ok"], true);
	let mut bos = CanvasHistory::replica(&whole).unwrap();
	let mut own = open(port, &ada).await;
	tell(&mut own, json!({ "type": "hello", "version": 1, "session": "o1" })).await;
	assert_eq!(words(&mut own).await["place"], "cloud-own");
	tell(&mut own, json!({ "type": "watch", "id": "w1", "url": "#canvas/launch" })).await;
	let mut adas = CanvasHistory::replica(&update(&mut own).await.1).unwrap();
	assert_eq!(words(&mut own).await["ok"], true);

	// the guest changes it: the machine and the owner's page have the change, made by the guest
	bos.take_in(&pen(&["Plan", "Bo was here"]), &Meta { caller: json!({ "kind": "person", "id": "Bo" }), ..meta(2_000) }).unwrap();
	guest.send(Sent::Binary(frame(UPDATE, "launch", &bos.take_outgoing().unwrap()).into())).await.unwrap();
	let Some(FromCell::Change(change)) = hear(&mut mac).await else { panic!("the machine was to be sent the guest's change") };
	assert_eq!(change.history, "canvas/launch");
	launch.import(&change.update).unwrap();
	adas.import(&update(&mut own).await.1).unwrap();
	assert_eq!(launch.pen()["children"][1]["content"], "Bo was here");
	assert_eq!(adas.pen(), launch.pen());
	assert_eq!(event(&mut guest, "canvas.changed").await["canvas"], "launch");
	// a change to any other canvas of the deck is refused, and the deck holds none of it
	guest.send(Sent::Binary(frame(UPDATE, "secret", &launch.export_all()).into())).await.unwrap();
	let refused = words(&mut guest).await;
	assert_eq!((refused["type"].as_str(), refused["canvas"].as_str()), (Some("refused"), Some("secret")));

	// the owner's machine changes the shared canvas, and another one: the guest has the first and hears nothing of the second
	secret.take_in(&pen(&["Salaries", "Raise"]), &meta(3_000)).unwrap();
	say(&mut mac, &ToCell::Push { id: 3, history: "canvas/secret".into(), first: false, update: secret.take_outgoing().unwrap() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 3, .. })));
	launch.take_in(&pen(&["Plan", "Bo was here", "Ada too"]), &meta(4_000)).unwrap();
	say(&mut mac, &ToCell::Push { id: 4, history: "canvas/launch".into(), first: false, update: launch.take_outgoing().unwrap() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 4, .. })));
	let (canvas, change) = update(&mut guest).await;
	assert_eq!(canvas, "launch", "the next thing the guest hears is of its own canvas");
	bos.import(&change).unwrap();
	assert_eq!(bos.pen(), launch.pen());

	// who is here: the owner says where they are at work, and the guest is told; the owner's page gone, so is the mark
	assert_eq!(asked(&mut own, "p1", "presence.set", json!({ "canvas": "launch", "items": ["t0"], "position": { "x": 10, "y": 20 } })).await["ok"], true);
	let here = event(&mut guest, "person.presence").await;
	assert_eq!(
		(here["name"].as_str(), here["canvas"].as_str(), &here["items"], here["position"]["x"].as_u64()),
		(Some("Ada"), Some("launch"), &json!(["t0"]), Some(10))
	);
	assert!(here["expires"].as_u64().unwrap() > crate::now() && here["color"].as_str().unwrap().starts_with('#'));
	// the guest says where they are, on the canvas they have; of any other, nothing is passed on
	assert_eq!(asked(&mut guest, "p2", "presence.set", json!({ "canvas": "secret", "items": [] })).await["ok"], true);
	assert_eq!(asked(&mut guest, "p3", "presence.set", json!({ "canvas": "launch", "items": ["t1"] })).await["ok"], true);
	let there = event(&mut own, "person.presence").await;
	assert_eq!((there["name"].as_str(), &there["items"]), (Some("Bo"), &json!(["t1"])));
	let person = here["person"].clone();
	drop(own);
	let gone = event(&mut guest, "person.presence").await;
	assert_eq!((&gone["person"], gone["expires"].as_u64()), (&person, Some(0)));

	// the owner stops sharing: the guest's next change is refused, and its socket is closed
	assert_eq!(ask(port, "DELETE", &format!("/api/shares/{id}"), &[("Cookie", &ada)], None).await.0, 200);
	bos.take_in(&pen(&["Plan", "Bo was here", "Ada too", "Late"]), &meta(5_000)).unwrap();
	guest.send(Sent::Binary(frame(UPDATE, "launch", &bos.take_outgoing().unwrap()).into())).await.unwrap();
	let refused = words(&mut guest).await;
	assert!(refused["type"] == "refused" && refused["error"]["message"].as_str().unwrap().contains("no longer shared"), "{refused}");
	assert!(next(&mut guest).await.is_none(), "the socket closed");
	assert!(open_at(port, &bo, &format!("/ws?share={id}")).await.is_none());
	assert_eq!(raw(port, "GET", &format!("/s/{id}"), &[("Cookie", &bo)], b"").await.0, 404);
}

#[test]
fn the_calls_served_are_the_ones_the_api_marks() {
	let mut marked: Vec<&str> = served().iter().map(String::as_str).collect();
	marked.sort();
	assert_eq!(
		marked,
		[
			"canvas.create",
			"canvas.list",
			"canvas.read",
			"canvas.remove",
			"canvas.rename",
			"canvas.untrash",
			"card.read",
			"card.started",
			"exposure.report",
			"link.resolve",
			"presence.set",
			"state.delete",
			"state.read",
			"state.set"
		]
	);
	for name in marked {
		let answered = call(None, name, &json!({ "canvas": "x", "url": "#canvas/x", "title": "X" }), "Ada", &json!({ "kind": "person", "id": "Ada" }));
		assert!(answered.as_ref().err().is_none_or(|problem| problem.code != "machine-only"), "{name} is marked and not served");
	}
	assert_eq!(call(None, "canvas.insert", &json!({}), "Ada", &json!({ "kind": "person", "id": "Ada" })).unwrap_err().code, "machine-only");
}

#[test]
fn a_urls_part_is_read_with_its_escapes() {
	assert_eq!(percent_decoded("launch%20plan"), "launch plan");
	assert_eq!(percent_decoded("a%2Fb%41"), "a/bA");
	assert_eq!(percent_decoded("100%"), "100%");
	assert_eq!(percent_decoded("%zz%4"), "%zz%4");
	assert_eq!(percent_decoded("%ff"), "%ff", "bytes that are not words stay as written");
}
