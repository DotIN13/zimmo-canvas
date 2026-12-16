//! The cloud from outside: real requests to a real listener on this machine, and machines on
//! real WebSockets.

use super::*;
use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::tungstenite::Message as Said;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use zimmo_history::{CanvasHistory, Meta};
use zimmo_sync::message::Framed;
use zimmo_sync::{FromCell, Kind, ToCell, Why};

pub(crate) type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

pub(crate) struct Running {
	pub(crate) cloud: Arc<Cloud>,
	pub(crate) port: u16,
}

pub(crate) async fn running(name: &str) -> Running {
	let folder = crate::testing::scratch(&format!("web-{name}"));
	let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
	let port = listener.local_addr().unwrap().port();
	let cloud = Cloud::open_with(&folder, &format!("http://127.0.0.1:{port}"), 1_000).unwrap();
	tokio::spawn(crate::serve(cloud.clone(), listener, std::future::pending()));
	Running { cloud, port }
}

/// One request, written by hand: the status, the headers and the body as JSON.
pub(crate) async fn ask(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: Option<Value>) -> (u16, String, Value) {
	let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
	let body = body.map(|b| b.to_string()).unwrap_or_default();
	let mut request = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
	if !body.is_empty() && !headers.iter().any(|(name, _)| name.eq_ignore_ascii_case("content-type")) {
		request.push_str("Content-Type: application/json\r\n");
	}
	for (name, value) in headers {
		request.push_str(&format!("{name}: {value}\r\n"));
	}
	request.push_str("\r\n");
	request.push_str(&body);
	stream.write_all(request.as_bytes()).await.unwrap();
	let mut answer = String::new();
	stream.read_to_string(&mut answer).await.unwrap();
	let (head, rest) = answer.split_once("\r\n\r\n").unwrap_or((&answer, ""));
	let status = head.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
	(status, head.to_string(), serde_json::from_str(rest).unwrap_or(Value::Null))
}

/// The session cookie an answer set, as a Cookie header's value.
pub(crate) fn cookie_in(head: &str) -> String {
	let line = head.lines().find(|line| line.to_ascii_lowercase().starts_with("set-cookie:")).expect("a cookie");
	line.split_once(':').unwrap().1.trim().split(';').next().unwrap().to_string()
}

/// Makes an account and signs a machine in to it, the way a person and a machine do.
pub(crate) async fn machine(port: u16, cookie: &str, name: &str) -> String {
	let (_, _, started) = ask(port, "POST", "/api/machine/start", &[], Some(json!({ "name": name }))).await;
	let (status, _, _) = ask(port, "POST", "/api/machine/finish", &[], Some(json!({ "secret": started["secret"] }))).await;
	assert_eq!(status, 202, "not yet");
	let (status, _, asked) = ask(port, "GET", &format!("/api/machine/waiting?code={}", started["code"].as_str().unwrap()), &[("Cookie", cookie)], None).await;
	assert_eq!((status, asked["name"].as_str()), (200, Some(name)));
	let (status, _, _) = ask(port, "POST", "/api/machine/approve", &[("Cookie", cookie)], Some(json!({ "code": started["code"] }))).await;
	assert_eq!(status, 200);
	let (status, _, done) = ask(port, "POST", "/api/machine/finish", &[], Some(json!({ "secret": started["secret"] }))).await;
	assert_eq!(status, 200);
	format!("{}.{}", done["machine"]["id"].as_str().unwrap(), done["key"].as_str().unwrap())
}

pub(crate) async fn account(port: u16, email: &str) -> String {
	let (status, head, made) =
		ask(port, "POST", "/api/account", &[], Some(json!({ "email": email, "password": "correct horse battery", "name": "Ada" }))).await;
	assert_eq!((status, made["email"].as_str()), (200, Some(email)));
	cookie_in(&head)
}

pub(crate) async fn join(port: u16, key: &str) -> Socket {
	let mut request = format!("ws://127.0.0.1:{port}/line").into_client_request().unwrap();
	request.headers_mut().insert("authorization", format!("Bearer {key}").parse().unwrap());
	tokio_tungstenite::connect_async(request).await.expect("the line").0
}

pub(crate) async fn say(socket: &mut Socket, message: &ToCell) {
	socket.send(Said::Binary(message.frame().into())).await.unwrap();
}

/// The next message from the cell; None when the line ended or nothing came in two seconds.
pub(crate) async fn hear(socket: &mut Socket) -> Option<FromCell> {
	loop {
		match tokio::time::timeout(Duration::from_secs(2), socket.next()).await.ok()?? {
			Ok(Said::Binary(frame)) => return FromCell::unframe(&frame).ok(),
			Ok(Said::Close(_)) | Err(_) => return None,
			Ok(_) => continue,
		}
	}
}

/// Everything the cell says until it has been quiet for a moment.
pub(crate) async fn all_heard(socket: &mut Socket) -> Vec<FromCell> {
	let mut all = vec![];
	while let Ok(Some(heard)) = tokio::time::timeout(Duration::from_millis(300), hear(socket)).await {
		all.push(heard);
	}
	all
}

fn canvas() -> CanvasHistory {
	let pen = json!({ "version": "2.26", "children": [{ "type": "text", "id": "title", "content": "Plan", "x": 0, "y": 0 }] });
	CanvasHistory::create(&pen, &Meta { time: 1_000, kind: "canvas".into(), ..Meta::default() }).unwrap()
}

fn hello(after: u64, generation: Option<&str>) -> ToCell {
	ToCell::Hello { deck: "deck1".into(), name: "Work".into(), generation: generation.map(str::to_string), after }
}

#[tokio::test]
async fn a_person_makes_an_account_and_signs_a_machine_in_with_a_code() {
	let run = running("signin").await;
	let cookie = account(run.port, "ada@example.org").await;
	assert!(cookie.starts_with("zc_session="));
	let key = machine(run.port, &cookie, "Ada's Mac").await;
	// the page and the machine both see the account's machines
	let (status, _, mine) = ask(run.port, "GET", "/api/me", &[("Cookie", &cookie)], None).await;
	assert_eq!((status, mine["account"]["email"].as_str(), mine["machines"][0]["name"].as_str()), (200, Some("ada@example.org"), Some("Ada's Mac")));
	let (status, _, mine) = ask(run.port, "GET", "/api/me", &[("Authorization", &format!("Bearer {key}"))], None).await;
	assert_eq!((status, mine["machines"][0]["here"].as_bool()), (200, Some(true)));
	// signing in again with the password, and out
	let (status, head, _) = ask(run.port, "POST", "/api/session", &[], Some(json!({ "email": "ada@example.org", "password": "correct horse battery" }))).await;
	assert_eq!(status, 200);
	let second = cookie_in(&head);
	assert_eq!(ask(run.port, "DELETE", "/api/session", &[("Cookie", &second)], None).await.0, 200);
	assert_eq!(ask(run.port, "GET", "/api/me", &[("Cookie", &second)], None).await.0, 401);
	assert_eq!(ask(run.port, "POST", "/api/session", &[], Some(json!({ "email": "ada@example.org", "password": "wrong" }))).await.0, 403);
}

#[tokio::test]
async fn nobody_is_let_in_without_a_cookie_or_a_key_and_no_other_site_can_ask() {
	let run = running("fence").await;
	let cookie = account(run.port, "ada@example.org").await;
	assert_eq!(ask(run.port, "GET", "/api/me", &[], None).await.0, 401);
	assert_eq!(ask(run.port, "GET", "/api/me", &[("Authorization", "Bearer m123.nope")], None).await.0, 401);
	assert_eq!(ask(run.port, "POST", "/api/machine/approve", &[], Some(json!({ "code": "ABCD2345" }))).await.0, 401);
	assert_eq!(
		ask(
			run.port,
			"GET",
			"/line",
			&[("Connection", "Upgrade"), ("Upgrade", "websocket"), ("Sec-WebSocket-Version", "13"), ("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")],
			None
		)
		.await
		.0,
		401
	);
	// the right cookie, sent by another site's page
	assert_eq!(ask(run.port, "GET", "/api/me", &[("Cookie", &cookie), ("Origin", "https://elsewhere.example")], None).await.0, 401);
	// a form, which any site can post, is not JSON
	let (status, _, _) = ask(
		run.port,
		"POST",
		"/api/session",
		&[("Content-Type", "application/x-www-form-urlencoded")],
		Some(json!({ "email": "ada@example.org", "password": "correct horse battery" })),
	)
	.await;
	assert_eq!(status, 400);
	// the page says what it may run, and that nothing may frame it
	let (status, head, _) = ask(run.port, "GET", "/", &[], None).await;
	assert!(status == 200 && head.to_ascii_lowercase().contains("frame-ancestors 'none'"));
	assert_eq!(ask(run.port, "GET", "/health", &[], None).await.2["ok"], true);
}

#[tokio::test]
async fn two_machines_follow_one_deck_over_the_line() {
	let run = running("line").await;
	let cookie = account(run.port, "ada@example.org").await;
	let (mac, phone) = (machine(run.port, &cookie, "Mac").await, machine(run.port, &cookie, "Phone").await);
	let mut mac = join(run.port, &mac).await;
	say(&mut mac, &hello(0, None)).await;
	let Some(FromCell::Welcome { number: 0, reset: false, .. }) = hear(&mut mac).await else { panic!("no welcome") };
	assert_eq!(hear(&mut mac).await, Some(FromCell::Caught { number: 0 }));
	let launch = canvas();
	say(&mut mac, &ToCell::Push { id: 1, history: "canvas/launch".into(), first: true, update: launch.export_all() }).await;
	let Some(FromCell::Pushed { id: 1, number: 1, version, .. }) = hear(&mut mac).await else { panic!("not pushed") };
	assert_eq!(version, launch.have());

	// the phone joins later: it is sent the canvas, then follows live
	let mut phone = join(run.port, &phone).await;
	say(&mut phone, &hello(0, None)).await;
	assert!(matches!(hear(&mut phone).await, Some(FromCell::Welcome { number: 1, .. })));
	let Some(FromCell::Change(change)) = hear(&mut phone).await else { panic!("no change") };
	assert_eq!((change.number, change.kind, change.history.as_str()), (1, Kind::Update, "canvas/launch"));
	let mut mirror = CanvasHistory::replica(&change.update).unwrap();
	assert_eq!(mirror.pen(), launch.pen());
	assert_eq!(hear(&mut phone).await, Some(FromCell::Caught { number: 1 }));

	say(&mut phone, &ToCell::Presence { presence: json!({ "canvas": "launch" }) }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Presence { presence, .. }) if presence["canvas"] == "launch"));
	say(&mut mac, &ToCell::Moved { id: 2, history: "canvas/launch".into(), name: "canvas/plan".into() }).await;
	assert_eq!(hear(&mut mac).await, Some(FromCell::Done { id: 2, number: 2 }));
	let Some(FromCell::Change(moved)) = hear(&mut phone).await else { panic!("no move") };
	assert_eq!((moved.kind, moved.name.as_deref()), (Kind::Moved, Some("canvas/plan")));
	mirror.import(&change.update).unwrap();

	// what cannot be read or done is said, and the line goes on
	mac.send(Said::Binary(vec![1, 2, 3].into())).await.unwrap();
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Refused { why: Why::Broken, .. })));
	say(&mut mac, &ToCell::Gone { id: 3, history: "canvas/nowhere".into() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Refused { id: 3, why: Why::Missing, .. })));

	// the deck is the account's one deck, and its owner's page is told what it holds
	let (_, _, mine) = ask(run.port, "GET", "/api/me", &[("Cookie", &cookie)], None).await;
	assert_eq!((mine["deck"]["id"].as_str(), mine["deck"]["name"].as_str(), mine["deck"]["number"].as_u64()), (Some("deck1"), Some("Work"), Some(2)));
	assert_eq!(mine["deck"]["canvases"], json!([{ "name": "plan", "title": "plan", "items": 1 }]), "a canvas with no title of its own goes by its name");
	assert!(mine["deck"]["changed"].as_u64().unwrap() > 0 && mine["decks"].is_null());
	drop(phone);
	tokio::time::sleep(Duration::from_millis(100)).await;
	assert_eq!(run.cloud.rooms.counts(), (1, 1));
}

/// Spec B.7, one deck for an account, and 3.24, the deck on the cloud's page.
#[tokio::test]
async fn an_account_has_one_deck_and_its_page_lists_what_the_deck_holds() {
	let run = running("onedeck").await;
	let cookie = account(run.port, "ada@example.org").await;
	// nothing is there until a machine has synced
	let (_, _, mine) = ask(run.port, "GET", "/api/me", &[("Cookie", &cookie)], None).await;
	assert!(mine["deck"].is_null(), "{mine}");
	let (mac, laptop) = (machine(run.port, &cookie, "Mac").await, machine(run.port, &cookie, "Laptop").await);
	let (mac_key, laptop_key) = (format!("Bearer {mac}"), format!("Bearer {laptop}"));

	// a machine asks which deck is the account's, offering its own: the first offer is the deck
	let offer = |id: &str, name: &str| Some(json!({ "id": id, "name": name }));
	assert_eq!(ask(run.port, "POST", "/api/deck", &[("Cookie", &cookie)], offer("pagedeck0001", "x")).await.0, 401, "a page offers no deck");
	assert_eq!(ask(run.port, "POST", "/api/deck", &[("Authorization", &mac_key)], offer("../../a1", "x")).await.0, 400);
	let (status, _, first) = ask(run.port, "POST", "/api/deck", &[("Authorization", &mac_key)], offer("macdeck00001", "Mac's deck")).await;
	assert_eq!((status, first["id"].as_str(), first["first"].as_bool()), (200, Some("macdeck00001"), Some(true)));
	// every later machine is given that deck, whatever it offers
	let (_, _, second) = ask(run.port, "POST", "/api/deck", &[("Authorization", &laptop_key)], offer("lapdeck00002", "Laptop's deck")).await;
	assert_eq!((second["id"].as_str(), second["name"].as_str(), second["first"].as_bool()), (Some("macdeck00001"), Some("Mac's deck"), Some(false)));
	let (_, _, again) = ask(run.port, "POST", "/api/deck", &[("Authorization", &mac_key)], offer("macdeck00001", "Renamed")).await;
	assert_eq!((again["name"].as_str(), again["first"].as_bool()), (Some("Mac's deck"), Some(false)));

	// the line is joined on that deck alone; another is refused in a way the machine acts on by itself
	let mut wrong = join(run.port, &laptop).await;
	say(&mut wrong, &ToCell::Hello { deck: "lapdeck00002".into(), name: "Laptop's deck".into(), generation: None, after: 0 }).await;
	assert!(matches!(hear(&mut wrong).await, Some(FromCell::Refused { why: Why::Deck, .. })));
	assert_eq!(hear(&mut wrong).await, None);
	let mut line = join(run.port, &laptop).await;
	say(&mut line, &ToCell::Hello { deck: "macdeck00001".into(), name: "Laptop's deck".into(), generation: None, after: 0 }).await;
	assert!(matches!(hear(&mut line).await, Some(FromCell::Welcome { number: 0, .. })));
	assert_eq!(hear(&mut line).await, Some(FromCell::Caught { number: 0 }));

	// the deck is the account's and nothing has been pushed: the page is told it holds nothing yet
	let (_, _, mine) = ask(run.port, "GET", "/api/me", &[("Cookie", &cookie)], None).await;
	assert_eq!((mine["deck"]["id"].as_str(), mine["deck"]["number"].as_u64(), mine["deck"]["changed"].as_u64()), (Some("macdeck00001"), Some(0), Some(0)));
	assert_eq!((mine["deck"]["canvases"].clone(), mine["deck"]["cards"].as_u64()), (json!([]), Some(0)));

	// two canvases with titles, one of them holding a frame with two items in it; a card; a project with two files
	let meta = || Meta { time: 1_000, kind: "canvas".into(), ..Meta::default() };
	let plan = json!({ "version": "2.26", "name": "Launch plan", "children": [
		{ "type": "text", "id": "title", "content": "Plan", "x": 0, "y": 0 },
		{ "type": "frame", "id": "box", "x": 0, "y": 40, "width": 200, "height": 100, "children": [
			{ "type": "text", "id": "one", "content": "1", "x": 0, "y": 0 }, { "type": "text", "id": "two", "content": "2", "x": 0, "y": 20 } ] } ] });
	let ideas = json!({ "version": "2.26", "name": "a list of ideas", "children": [] });
	let mut pushes = vec![
		("canvas/launch-plan", CanvasHistory::create(&plan, &meta()).unwrap().export_all()),
		("canvas/ideas", CanvasHistory::create(&ideas, &meta()).unwrap().export_all()),
		("home", canvas().export_all()),
		("card/seats", canvas().export_all()),
	];
	let mut manifest = zimmo_history::ManifestHistory::new();
	let entry = |size: u64| Some(zimmo_history::manifest::Entry { fingerprint: format!("{size:064x}"), size, time: 1_000, machine: "m1".into() });
	manifest.change(&[("hero.png".to_string(), entry(2_000)), ("notes/plan.md".to_string(), entry(500))].into(), &Default::default(), &meta()).unwrap();
	pushes.push(("files/launch", zimmo_history::Synced::updates_since(&manifest, None).unwrap()));
	for (id, (history, update)) in pushes.into_iter().enumerate() {
		say(&mut line, &ToCell::Push { id: id as u64 + 1, history: history.into(), first: true, update }).await;
		assert!(matches!(hear(&mut line).await, Some(FromCell::Pushed { .. })), "{history}");
	}
	let (_, _, mine) = ask(run.port, "GET", "/api/me", &[("Cookie", &cookie)], None).await;
	let deck = &mine["deck"];
	assert_eq!(
		deck["canvases"],
		json!([{ "name": "ideas", "title": "a list of ideas", "items": 0, "group": "New" }, { "name": "launch-plan", "title": "Launch plan", "items": 4, "group": "New" }]),
		"each canvas by its title, in the titles' order, with every item counted, the ones in a frame too, and the group its tile stands in on Home; Home is not a canvas of the list"
	);
	assert_eq!((deck["cards"].as_u64(), deck["files"].clone(), deck["number"].as_u64()), (Some(1), json!({ "count": 2, "bytes": 2_500 }), Some(5)));
	assert!(deck["changed"].as_u64().unwrap() > 1_000_000);
	// a machine is told the same, for Settings
	let (_, _, told) = ask(run.port, "GET", "/api/me", &[("Authorization", &mac_key)], None).await;
	assert_eq!(told["deck"]["canvases"], deck["canvases"]);
	// a canvas taken away leaves the list
	say(&mut line, &ToCell::Gone { id: 9, history: "canvas/ideas".into() }).await;
	assert!(matches!(hear(&mut line).await, Some(FromCell::Done { id: 9, .. })));
	let (_, _, mine) = ask(run.port, "GET", "/api/me", &[("Cookie", &cookie)], None).await;
	assert_eq!(mine["deck"]["canvases"].as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn a_machine_removed_is_let_go_at_once_and_not_let_in_again() {
	let run = running("removed").await;
	let cookie = account(run.port, "ada@example.org").await;
	let key = machine(run.port, &cookie, "Old laptop").await;
	let mut laptop = join(run.port, &key).await;
	say(&mut laptop, &hello(0, None)).await;
	assert!(matches!(hear(&mut laptop).await, Some(FromCell::Welcome { .. })));
	assert!(matches!(hear(&mut laptop).await, Some(FromCell::Caught { .. })));
	let id = key.split('.').next().unwrap();
	assert_eq!(ask(run.port, "DELETE", &format!("/api/machines/{id}"), &[("Cookie", &cookie)], None).await.0, 200);
	assert_eq!(hear(&mut laptop).await, None, "its line ends");
	let mut request = format!("ws://127.0.0.1:{}/line", run.port).into_client_request().unwrap();
	request.headers_mut().insert("authorization", format!("Bearer {key}").parse().unwrap());
	assert!(tokio_tungstenite::connect_async(request).await.is_err());
}

#[tokio::test]
async fn another_account_cannot_reach_a_deck_or_a_machine() {
	let run = running("apart").await;
	let ada = account(run.port, "ada@example.org").await;
	let ben = account(run.port, "ben@example.org").await;
	let (ada_key, ben_key) = (machine(run.port, &ada, "Ada's").await, machine(run.port, &ben, "Ben's").await);
	let mut ada_line = join(run.port, &ada_key).await;
	say(&mut ada_line, &hello(0, None)).await;
	hear(&mut ada_line).await;
	hear(&mut ada_line).await;
	say(&mut ada_line, &ToCell::Push { id: 1, history: "canvas/launch".into(), first: true, update: canvas().export_all() }).await;
	assert!(matches!(hear(&mut ada_line).await, Some(FromCell::Pushed { number: 1, .. })));
	// ben names the same deck id: it is a deck of his own, empty
	let mut ben_line = join(run.port, &ben_key).await;
	say(&mut ben_line, &hello(0, None)).await;
	assert!(matches!(hear(&mut ben_line).await, Some(FromCell::Welcome { number: 0, .. })));
	assert_eq!(hear(&mut ben_line).await, Some(FromCell::Caught { number: 0 }));
	// and he cannot remove her machine
	let id = ada_key.split('.').next().unwrap();
	assert_eq!(ask(run.port, "DELETE", &format!("/api/machines/{id}"), &[("Cookie", &ben)], None).await.0, 404);
	// a line that does not say Hello first is ended
	let mut rude = join(run.port, &ben_key).await;
	say(&mut rude, &ToCell::Want { history: "canvas/launch".into() }).await;
	assert!(matches!(hear(&mut rude).await, Some(FromCell::Refused { why: Why::Hello, .. })));
	assert_eq!(hear(&mut rude).await, None);
	// a deck id that would leave the folder is refused (cy has no deck yet, so the id itself is what is weighed)
	let cy = account(run.port, "cy@example.org").await;
	let cy_key = machine(run.port, &cy, "Cy's").await;
	let mut sly = join(run.port, &cy_key).await;
	say(&mut sly, &ToCell::Hello { deck: "../../a1".into(), name: String::new(), generation: None, after: 0 }).await;
	assert!(matches!(hear(&mut sly).await, Some(FromCell::Refused { why: Why::Hello, .. })));
}

/// One request with a body of bytes; the status and the body as it came.
async fn ask_bytes(port: u16, method: &str, path: &str, key: &str, body: &[u8]) -> (u16, Vec<u8>) {
	let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
	let head = format!(
		"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAuthorization: Bearer {key}\r\nContent-Length: {}\r\n\r\n",
		body.len()
	);
	stream.write_all(head.as_bytes()).await.unwrap();
	stream.write_all(body).await.unwrap();
	let mut answer = vec![];
	stream.read_to_end(&mut answer).await.unwrap();
	let split = answer.windows(4).position(|window| window == b"\r\n\r\n").map(|at| at + 4).unwrap_or(answer.len());
	let status = std::str::from_utf8(&answer[..split]).ok().and_then(|head| head.split(' ').nth(1)?.parse().ok()).unwrap_or(0);
	(status, answer[split..].to_vec())
}

#[tokio::test]
async fn a_machine_sends_a_file_in_parts_and_another_fetches_it() {
	let run = running("blobs").await;
	let cookie = account(run.port, "ada@example.org").await;
	let (mac, phone) = (machine(run.port, &cookie, "Mac").await, machine(run.port, &cookie, "Phone").await);
	let bytes: Vec<u8> = (0..70_000u32).map(|n| (n % 253) as u8).collect();
	let name = crate::blobs::fingerprint_of(&bytes);
	let bearer = format!("Bearer {mac}");
	let (_, _, asked) = ask(run.port, "POST", "/api/blobs/have", &[("Authorization", &bearer)], Some(json!({ "fingerprints": [name] }))).await;
	assert_eq!(asked, json!({ "have": {}, "parts": { name.clone(): [] } }));
	assert_eq!(ask_bytes(run.port, "PUT", &format!("/api/blobs/{name}/0"), &mac, &bytes[..40_000]).await.0, 200);
	// taken up again after a break: the cloud says which parts it has
	let (_, _, asked) = ask(run.port, "POST", "/api/blobs/have", &[("Authorization", &bearer)], Some(json!({ "fingerprints": [name] }))).await;
	assert_eq!(asked["parts"][&name], json!([0]));
	assert_eq!(ask_bytes(run.port, "PUT", &format!("/api/blobs/{name}/1"), &mac, &bytes[40_000..]).await.0, 200);
	assert_eq!(ask(run.port, "POST", &format!("/api/blobs/{name}"), &[("Authorization", &bearer)], Some(json!({ "size": 70_000 }))).await.0, 200);
	// the account's other machine fetches it
	let (status, fetched) = ask_bytes(run.port, "GET", &format!("/api/blobs/{name}?part=0"), &phone, &[]).await;
	assert_eq!((status, fetched), (200, bytes.clone()));
	// bytes sent under a fingerprint that is not theirs are refused
	let wrong = crate::blobs::fingerprint_of(b"something else");
	ask_bytes(run.port, "PUT", &format!("/api/blobs/{wrong}/0"), &mac, b"not that").await;
	assert_eq!(ask(run.port, "POST", &format!("/api/blobs/{wrong}"), &[("Authorization", &bearer)], Some(json!({ "size": 8 }))).await.0, 400);
	// nobody without a key, and no other account
	assert_eq!(ask_bytes(run.port, "GET", &format!("/api/blobs/{name}?part=0"), "m0.nope", &[]).await.0, 401);
	let ben = account(run.port, "ben@example.org").await;
	let ben_key = machine(run.port, &ben, "Ben's").await;
	assert_eq!(ask_bytes(run.port, "GET", &format!("/api/blobs/{name}?part=0"), &ben_key, &[]).await.0, 404);
}

#[tokio::test]
async fn a_machine_that_holds_the_same_changes_differently_is_told() {
	let run = running("same").await;
	let cookie = account(run.port, "ada@example.org").await;
	let key = machine(run.port, &cookie, "Mac").await;
	let mut mac = join(run.port, &key).await;
	say(&mut mac, &hello(0, None)).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Welcome { .. })));
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Caught { .. })));
	let launch = canvas();
	say(&mut mac, &ToCell::Push { id: 1, history: "canvas/launch".into(), first: true, update: launch.export_all() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 1, .. })));
	use zimmo_history::Synced;
	use zimmo_sync::same::{Held, sameness};
	let version = zimmo_sync::ledger::hex(&launch.have());
	let held = |version: &str, state: String| Held { history: "canvas/launch".into(), version: version.to_string(), state };
	// the same changes and the same state: compared, and the same
	say(&mut mac, &ToCell::Same { histories: vec![held(&version, sameness(&launch.state()))] }).await;
	assert_eq!(hear(&mut mac).await, Some(FromCell::Differ { compared: 1, histories: vec![] }));
	// the same changes shown differently: one copy is damaged
	say(&mut mac, &ToCell::Same { histories: vec![held(&version, "0123456789abcdef".into())] }).await;
	assert_eq!(hear(&mut mac).await, Some(FromCell::Differ { compared: 1, histories: vec!["canvas/launch".into()] }));
	// other changes, or a history the cell does not hold: not level yet, so not compared
	say(&mut mac, &ToCell::Same { histories: vec![held("00", "x".into()), Held { history: "canvas/nowhere".into(), version, state: "x".into() }] }).await;
	assert_eq!(hear(&mut mac).await, Some(FromCell::Differ { compared: 0, histories: vec![] }));
}
