//! Shares from outside: a machine sends a copy, and people with and without the right to look
//! ask for it, over real requests.

use crate::blobs::fingerprint_of;
use crate::web::tests::{account, ask, cookie_in, machine, running};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// One request with a body of bytes: the status, the head and the body as it came.
pub(crate) async fn raw(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8]) -> (u16, String, Vec<u8>) {
	let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
	let mut request = format!("{method} {path} HTTP/1.1\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
	if !headers.iter().any(|(name, _)| name.eq_ignore_ascii_case("host")) {
		request.push_str(&format!("Host: 127.0.0.1:{port}\r\n"));
	}
	for (name, value) in headers {
		request.push_str(&format!("{name}: {value}\r\n"));
	}
	request.push_str("\r\n");
	let mut bytes = request.into_bytes();
	bytes.extend_from_slice(body);
	stream.write_all(&bytes).await.unwrap();
	let mut answer = vec![];
	stream.read_to_end(&mut answer).await.unwrap();
	let at = answer.windows(4).position(|four| four == b"\r\n\r\n").unwrap_or(answer.len());
	let head = String::from_utf8_lossy(&answer[..at]).to_string();
	let status = head.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
	let mut rest = answer.get(at + 4..).unwrap_or_default().to_vec();
	if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
		rest = unchunked(&rest);
	}
	(status, head, rest)
}

fn unchunked(mut bytes: &[u8]) -> Vec<u8> {
	let mut whole = vec![];
	while let Some(at) = bytes.windows(2).position(|two| two == b"\r\n") {
		let size = usize::from_str_radix(String::from_utf8_lossy(&bytes[..at]).trim(), 16).unwrap_or(0);
		if size == 0 {
			break;
		}
		whole.extend_from_slice(&bytes[at + 2..at + 2 + size]);
		bytes = &bytes[at + 2 + size + 2..];
	}
	whole
}

fn header_of<'a>(head: &'a str, name: &str) -> Option<&'a str> {
	head.lines().find_map(|line| line.split_once(':').filter(|(found, _)| found.eq_ignore_ascii_case(name)).map(|(_, value)| value.trim()))
}

const PEN: &[u8] = b"{\"version\":\"2.26\",\"children\":[{\"type\":\"card\",\"id\":\"chart\",\"url\":\"share:chart\"}]}";
const PICTURE: &[u8] = b"\x89PNG\r\n\x1a\nnot really a picture";
const STILL: &[u8] = b"<!doctype html><p>Revenue</p>";

fn share_json() -> Vec<u8> {
	json!({ "title": "Launch plan", "cards": { "chart": { "title": "Revenue", "picture": "files/chart.png", "still": "still/chart/index.html", "live": null } } }).to_string().into_bytes()
}

/// Sends one whole copy as a machine does, and answers what publishing said.
async fn send(port: u16, key: &str, id: &str, pen: &[u8]) -> (u16, Value) {
	let bearer = format!("Bearer {key}");
	let share = share_json();
	let files: [(&str, &[u8]); 4] = [("canvas.pen", pen), ("share.json", &share), ("files/chart.png", PICTURE), ("still/chart/index.html", STILL)];
	let mut named = serde_json::Map::new();
	for (path, bytes) in files {
		let (status, _, _) = raw(port, "PUT", &format!("/api/shares/{id}/files/{path}"), &[("Authorization", &bearer)], bytes).await;
		assert_eq!(status, 200, "{path}");
		named.insert(path.to_string(), json!({ "size": bytes.len(), "fingerprint": fingerprint_of(bytes) }));
	}
	let (status, _, published) = ask(port, "POST", &format!("/api/shares/{id}/publish"), &[("Authorization", &bearer)], Some(json!({ "files": named }))).await;
	(status, published)
}

#[tokio::test]
async fn a_machine_shares_a_canvas_and_anyone_with_the_link_looks_and_runs_nothing() {
	let run = running("share-link").await;
	let cookie = account(run.port, "ada@example.org").await;
	let key = machine(run.port, &cookie, "Ada's Mac").await;
	let bearer = format!("Bearer {key}");
	let (status, _, made) =
		ask(run.port, "POST", "/api/shares", &[("Authorization", &bearer)], Some(json!({ "canvas": "launch-plan", "licence": "CC BY 4.0" }))).await;
	assert_eq!(status, 200);
	let id = made["id"].as_str().unwrap().to_string();
	assert_eq!(made["address"].as_str(), Some(format!("http://127.0.0.1:{}/s/{id}", run.port).as_str()));
	assert!(made.get("account").is_none(), "the account's id is not told");
	// nothing is there until a version is whole
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}/canvas.pen"), &[], b"").await.0, 404);
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}"), &[], b"").await.0, 404);
	let (status, published) = send(run.port, &key, &id, PEN).await;
	assert_eq!((status, published["version"].as_u64(), published["title"].as_str()), (200, Some(1), Some("Launch plan")));

	// anyone reads it, with no cookie and no key, from any page
	let (status, head, pen) = raw(run.port, "GET", &format!("/s/{id}/canvas.pen"), &[("Origin", "https://viewer.example")], b"").await;
	assert_eq!((status, pen.as_slice()), (200, PEN));
	assert_eq!(header_of(&head, "access-control-allow-origin"), Some("*"));
	assert_eq!(header_of(&head, "x-content-type-options"), Some("nosniff"));
	assert_eq!(header_of(&head, "referrer-policy"), Some("no-referrer"));
	// a still page is never answered as a page: it is plain text, which a tab opened on it shows
	// as words and the viewer reads and places; nothing of a share is fenced in a frame
	let (status, head, still) = raw(run.port, "GET", &format!("/s/{id}/still/chart/index.html"), &[], b"").await;
	assert_eq!((status, still.as_slice()), (200, STILL));
	let policy = header_of(&head, "content-security-policy").unwrap();
	assert!(policy.starts_with("default-src 'none'") && !policy.contains("sandbox") && !policy.contains("script-src"), "{policy}");
	assert!(header_of(&head, "content-type").unwrap().starts_with("text/plain"));
	// the canvas as the engine takes it: an update that holds what canvas.pen says
	let (status, head, update) = raw(run.port, "GET", &format!("/s/{id}/canvas.update"), &[], b"").await;
	assert_eq!((status, header_of(&head, "content-type")), (200, Some("application/octet-stream")));
	let history = zimmo_history::CanvasHistory::replica(&update).unwrap();
	let drawn = history.pen();
	assert_eq!((drawn["children"][0]["id"].as_str(), drawn["children"][0]["url"].as_str()), (Some("chart"), Some("share:chart")));
	// the cloud wrote in the id, the owner and the version
	let (_, _, share) = ask(run.port, "GET", &format!("/s/{id}/share.json"), &[], None).await;
	assert_eq!(
		(share["id"].as_str(), share["owner"].as_str(), share["version"].as_u64(), share["licence"].as_str()),
		(Some(id.as_str()), Some("Ada"), Some(1), Some("CC BY 4.0"))
	);
	// the page a browser opens: words and pictures, no script
	let (status, head, page) = raw(run.port, "GET", &format!("/s/{id}"), &[], b"").await;
	let page = String::from_utf8(page).unwrap();
	assert_eq!(status, 200);
	assert!(
		page.contains("<h1>Launch plan</h1>")
			&& page.contains("shared by Ada")
			&& page.contains(&format!("src=\"{id}/files/chart.png\""))
			&& !page.contains("<script"),
		"{page}"
	);
	let policy = header_of(&head, "content-security-policy").unwrap();
	assert!(policy.starts_with("default-src 'none'") && !policy.contains("sandbox") && !policy.contains("script-src"), "{policy}");

	// a second version: the first is still there by its number, for a fork that was made from it
	let second = b"{\"version\":\"2.26\",\"children\":[]}";
	assert_eq!(send(run.port, &key, &id, second).await.1["version"].as_u64(), Some(2));
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}/canvas.pen"), &[], b"").await.2, second);
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}/v/1/canvas.pen"), &[], b"").await.2, PEN);
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}/v/9/canvas.pen"), &[], b"").await.0, 404);
	// no way out of the share's folder
	for bad in ["..%2F..%2Faccounts.sqlite", "record.json", "v/1/..%2Frecord.json", ".%2Frecord.json"] {
		assert_eq!(raw(run.port, "GET", &format!("/s/{id}/{bad}"), &[], b"").await.0, 404, "{bad}");
	}

	// its owner sees how it stands and that it was looked at
	let (_, _, mine) = ask(run.port, "GET", "/api/shares", &[("Cookie", &cookie)], None).await;
	assert_eq!((mine["shares"][0]["id"].as_str(), mine["shares"][0]["version"].as_u64()), (Some(id.as_str()), Some(2)));
	assert!(mine["shares"][0]["seen"]["count"].as_u64().unwrap() >= 2 && mine["shares"][0]["seen"]["days"].as_object().unwrap().len() == 1);
	// a version that holds a script is refused whole, and the one before stays
	let bad = b"<p onclick=\"steal()\">x</p>";
	assert_eq!(raw(run.port, "PUT", &format!("/api/shares/{id}/files/still/chart/index.html"), &[("Authorization", &bearer)], bad).await.0, 200);
	let named = json!({ "files": { "canvas.pen": { "size": second.len(), "fingerprint": fingerprint_of(second) }, "share.json": { "size": share_json().len(), "fingerprint": fingerprint_of(&share_json()) }, "still/chart/index.html": { "size": bad.len(), "fingerprint": fingerprint_of(bad) } } });
	assert_eq!(raw(run.port, "PUT", &format!("/api/shares/{id}/files/canvas.pen"), &[("Authorization", &bearer)], second).await.0, 200);
	assert_eq!(raw(run.port, "PUT", &format!("/api/shares/{id}/files/share.json"), &[("Authorization", &bearer)], &share_json()).await.0, 200);
	let (status, _, why) = ask(run.port, "POST", &format!("/api/shares/{id}/publish"), &[("Authorization", &bearer)], Some(named)).await;
	assert!(status == 400 && why["error"].as_str().unwrap().contains("holds something that runs"), "{why}");
	assert_eq!(ask(run.port, "GET", "/api/shares", &[("Cookie", &cookie)], None).await.2["shares"][0]["version"], 2);
	// anyone may say what is wrong with it, from the page; whoever runs the cloud takes it down
	assert!(page.contains(&format!("/report/{id}\">Report this canvas")));
	let (status, _, form) = raw(run.port, "GET", &format!("/report/{id}"), &[], b"").await;
	assert!(status == 200 && String::from_utf8_lossy(&form).contains("<form method=\"post\""));
	let (status, _, _) =
		raw(run.port, "POST", &format!("/report/{id}"), &[("Content-Type", "application/x-www-form-urlencoded")], b"why=It+shows+my+address%21&x=1").await;
	assert_eq!(status, 200);
	assert_eq!(run.cloud.shares.reports()[0]["why"], "It shows my address!");
	run.cloud.shares.take_down(&id, true).unwrap();
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}/canvas.pen"), &[], b"").await.0, 404);
	assert_eq!(ask(run.port, "GET", "/api/shares", &[("Cookie", &cookie)], None).await.2["shares"][0]["down"], true, "its owner is told");
	run.cloud.shares.take_down(&id, false).unwrap();
	// revoked: the link opens nothing, at any version
	assert_eq!(ask(run.port, "DELETE", &format!("/api/shares/{id}"), &[("Authorization", &bearer)], None).await.0, 200);
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}/canvas.pen"), &[], b"").await.0, 404);
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}/v/1/canvas.pen"), &[], b"").await.0, 404);
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}"), &[], b"").await.0, 404);
}

#[tokio::test]
async fn a_share_for_named_people_is_theirs_alone_and_nobody_else_sends_to_it() {
	let run = running("share-named").await;
	let ada = account(run.port, "ada@example.org").await;
	let key = machine(run.port, &ada, "Ada's Mac").await;
	let bearer = format!("Bearer {key}");
	let (_, _, made) = ask(run.port, "POST", "/api/shares", &[("Authorization", &bearer)], Some(json!({ "who": ["bo@example.org"], "fork": false }))).await;
	let id = made["id"].as_str().unwrap().to_string();
	assert_eq!(send(run.port, &key, &id, PEN).await.0, 200);

	let (_, head, _) =
		ask(run.port, "POST", "/api/account", &[], Some(json!({ "email": "bo@example.org", "password": "correct horse battery", "name": "Bo" }))).await;
	let bo = cookie_in(&head);
	let (_, head, _) =
		ask(run.port, "POST", "/api/account", &[], Some(json!({ "email": "cy@example.org", "password": "correct horse battery", "name": "Cy" }))).await;
	let cy = cookie_in(&head);
	let bos_key = machine(run.port, &bo, "Bo's Mac").await;
	let cys_key = machine(run.port, &cy, "Cy's Mac").await;

	let pen = format!("/s/{id}/canvas.pen");
	// nobody without a sign-in, and nobody who was not named: told the same as when there is none
	assert_eq!(raw(run.port, "GET", &pen, &[], b"").await.0, 404);
	assert_eq!(raw(run.port, "GET", &pen, &[("Cookie", &cy)], b"").await.0, 404);
	assert_eq!(raw(run.port, "GET", &pen, &[("Authorization", &format!("Bearer {cys_key}"))], b"").await.0, 404);
	// the person named, on the page or from their machine; and the owner
	let (status, head, _) = raw(run.port, "GET", &pen, &[("Cookie", &bo)], b"").await;
	assert_eq!(status, 200);
	assert!(header_of(&head, "access-control-allow-origin").is_none() && header_of(&head, "cache-control") == Some("private, no-store"));
	assert_eq!(raw(run.port, "GET", &pen, &[("Authorization", &format!("Bearer {bos_key}"))], b"").await.0, 200);
	assert_eq!(raw(run.port, "GET", &pen, &[("Cookie", &ada)], b"").await.0, 200);

	// nobody else sends to it, changes it, publishes it or takes it away
	let cys = format!("Bearer {cys_key}");
	assert_eq!(raw(run.port, "PUT", &format!("/api/shares/{id}/files/canvas.pen"), &[("Authorization", &cys)], b"{}").await.0, 404);
	assert_eq!(raw(run.port, "PUT", &format!("/api/shares/{id}/files/canvas.pen"), &[], b"{}").await.0, 401);
	assert_eq!(ask(run.port, "POST", &format!("/api/shares/{id}"), &[("Authorization", &cys)], Some(json!({ "who": "link" }))).await.0, 404);
	assert_eq!(ask(run.port, "POST", &format!("/api/shares/{id}/publish"), &[("Authorization", &cys)], Some(json!({ "files": {} }))).await.0, 404);
	assert_eq!(ask(run.port, "DELETE", &format!("/api/shares/{id}"), &[("Authorization", &cys)], None).await.0, 404);
	assert_eq!(ask(run.port, "GET", "/api/shares", &[("Authorization", &cys)], None).await.2["shares"], json!([]));
	// a copy is sent by a machine, not from a page; and what was not sent whole is not shown
	assert_eq!(raw(run.port, "PUT", &format!("/api/shares/{id}/files/canvas.pen"), &[("Cookie", &ada)], b"{}").await.0, 401);
	assert_eq!(raw(run.port, "PUT", &format!("/api/shares/{id}/files/canvas.pen"), &[("Authorization", &bearer)], b"{\"children\":[1]}").await.0, 200);
	let (status, _, why) = ask(
		run.port,
		"POST",
		&format!("/api/shares/{id}/publish"),
		&[("Authorization", &bearer)],
		Some(json!({ "files": { "canvas.pen": { "size": 3, "fingerprint": "x" }, "share.json": { "size": 1, "fingerprint": "y" } } })),
	)
	.await;
	assert_eq!(status, 400, "{why}");
	assert_eq!(raw(run.port, "GET", &pen, &[("Cookie", &bo)], b"").await.2, PEN, "the version shown is still the whole one");

	// in a browser, at the one address: who is not signed in is asked to; who is not named is
	// told nothing; the person named sees it, by their sign-in and with no word to carry
	let (status, _, asked) = raw(run.port, "GET", &format!("/s/{id}"), &[], b"").await;
	assert!(status == 401 && String::from_utf8_lossy(&asked).contains("Sign in to look"));
	assert_eq!(raw(run.port, "GET", &format!("/s/{id}"), &[("Cookie", &cy)], b"").await.0, 404, "not named: told nothing");
	let (status, head, _) = raw(run.port, "GET", &format!("/s/{id}"), &[("Cookie", &bo)], b"").await;
	assert!(status == 200 && header_of(&head, "set-cookie").is_none() && header_of(&head, "location").is_none(), "{head}");
	assert_eq!(raw(run.port, "GET", &format!("/look/{id}"), &[("Cookie", &bo)], b"").await.0, 404, "no second door");
	// another share that names nobody they are is not theirs
	let (_, _, other) = ask(run.port, "POST", "/api/shares", &[("Authorization", &bearer)], Some(json!({ "who": ["di@example.org"] }))).await;
	let other = other["id"].as_str().unwrap().to_string();
	assert_eq!(send(run.port, &key, &other, PEN).await.0, 200);
	assert_eq!(raw(run.port, "GET", &format!("/s/{other}/canvas.pen"), &[("Cookie", &bo)], b"").await.0, 404);

	// the owner opens it to anyone with the link
	let (status, _, open) = ask(run.port, "POST", &format!("/api/shares/{id}"), &[("Authorization", &bearer)], Some(json!({ "who": "link" }))).await;
	assert_eq!((status, open["who"].as_str(), open["fork"].as_bool()), (200, Some("link"), Some(false)));
	assert_eq!(raw(run.port, "GET", &pen, &[], b"").await.0, 200);
	let _ = &run.cloud;
}

#[tokio::test]
async fn a_shares_link_opens_the_viewer_and_only_a_live_cards_own_files_are_scripts() {
	// one address: a deck and the canvases shared with its person are read at the same one
	let folder = std::env::temp_dir().join(format!("zc-cloud-web-share-viewer-{}", std::process::id()));
	let _ = std::fs::remove_dir_all(&folder);
	let viewer = folder.join("viewer");
	std::fs::create_dir_all(&viewer).unwrap();
	std::fs::write(viewer.join("index.html"), "<!doctype html><title>Zimmo</title><script type=module src=/view/assets/main.js></script>").unwrap();
	let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
	let port = listener.local_addr().unwrap().port();
	let opened = crate::Opened { address: format!("http://127.0.0.1:{port}"), viewer: Some(viewer), rounds: Some(1_000), ..Default::default() };
	let cloud = crate::Cloud::open_as(&folder.join("data"), opened).unwrap();
	tokio::spawn(crate::serve(cloud.clone(), listener, std::future::pending()));
	let cookie = account(port, "ada@example.org").await;
	let key = machine(port, &cookie, "Ada's Mac").await;
	let bearer = format!("Bearer {key}");
	let (_, _, made) = ask(port, "POST", "/api/shares", &[("Authorization", &bearer)], Some(json!({ "live": true }))).await;
	let id = made["id"].as_str().unwrap().to_string();
	assert_eq!(made["address"].as_str(), Some(format!("http://127.0.0.1:{port}/s/{id}").as_str()), "the link is at the cloud's one address");
	assert!(ask(port, "GET", "/health", &[], None).await.2.get("shares").is_none(), "there is no second address to say");

	// the copy, with a card's own files beside its still page
	let share = share_json();
	let page = b"<p id=\"n\">0</p><script type=\"module\">export default () => 1;</script><script type=\"module\" src=\"main.js\"></script><script type=\"module\">export default () => 2;</script>";
	let files: [(&str, &[u8]); 7] = [
		("canvas.pen", PEN),
		("share.json", &share),
		("files/chart.png", PICTURE),
		("still/chart/index.html", STILL),
		("live/chart/index.html", page),
		("live/chart/main.js", b"export default () => 3;"),
		("live/chart/card.json", b"{\"title\":\"Revenue\"}"),
	];
	let mut named = serde_json::Map::new();
	for (path, bytes) in files {
		assert_eq!(raw(port, "PUT", &format!("/api/shares/{id}/files/{path}"), &[("Authorization", &bearer)], bytes).await.0, 200, "{path}");
		named.insert(path.to_string(), json!({ "size": bytes.len(), "fingerprint": fingerprint_of(bytes) }));
	}
	assert_eq!(ask(port, "POST", &format!("/api/shares/{id}/publish"), &[("Authorization", &bearer)], Some(json!({ "files": named }))).await.0, 200);

	// the link opens the viewer: the page the person's own canvases open in, under its own policy
	let (status, head, opened) = raw(port, "GET", &format!("/s/{id}"), &[], b"").await;
	assert!(status == 200 && String::from_utf8_lossy(&opened).contains("/view/assets/main.js"), "{head}");
	let policy = header_of(&head, "content-security-policy").unwrap();
	assert!(
		policy.contains("script-src 'self'")
			&& !policy.contains("unsafe-inline'; script")
			&& !policy.contains("sandbox")
			&& policy.contains("frame-ancestors 'none'"),
		"{policy}"
	);
	// the viewer asks who looks, to say Sign in or show their letter: nobody is an answer, not a refusal
	assert_eq!(ask(port, "GET", "/api/who", &[], None).await, (200, ask(port, "GET", "/api/who", &[], None).await.1, json!({ "name": null })));
	assert_eq!(ask(port, "GET", "/api/who", &[("Cookie", &cookie)], None).await.2["name"].as_str().map(str::is_empty), Some(false));
	// a link that opens nothing says so as before, viewer or not
	assert_eq!(raw(port, "GET", "/s/nosuchshare0000000000a", &[], b"").await.0, 404);

	// a card's page is plain text here too; what it runs is answered as script files, and only under live/
	let kind = |head: &str| header_of(head, "content-type").unwrap_or_default().split(';').next().unwrap_or_default().to_string();
	let (_, head, _) = raw(port, "GET", &format!("/s/{id}/live/chart/index.html"), &[], b"").await;
	assert_eq!(kind(&head), "text/plain");
	let (status, head, first) = raw(port, "GET", &format!("/s/{id}/live/chart/index.html.m0.js"), &[], b"").await;
	assert_eq!((status, kind(&head).as_str(), first.as_slice()), (200, "text/javascript", b"export default () => 1;".as_slice()));
	assert_eq!(header_of(&head, "x-content-type-options"), Some("nosniff"));
	assert_eq!(raw(port, "GET", &format!("/s/{id}/live/chart/index.html.m1.js"), &[], b"").await.2, b"export default () => 2;");
	assert_eq!(raw(port, "GET", &format!("/s/{id}/live/chart/index.html.m2.js"), &[], b"").await.0, 404);
	let (_, head, _) = raw(port, "GET", &format!("/s/{id}/live/chart/main.js"), &[], b"").await;
	assert_eq!(kind(&head), "text/javascript");
	// a still page holds no script, and is never one
	assert_eq!(raw(port, "GET", &format!("/s/{id}/still/chart/index.html.m0.js"), &[], b"").await.0, 404);
	let (_, head, _) = raw(port, "GET", &format!("/s/{id}/still/chart/index.html"), &[], b"").await;
	assert_eq!(kind(&head), "text/plain");
}
