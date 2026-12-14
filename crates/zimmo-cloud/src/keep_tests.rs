//! Looking after what is kept: a backup made while machines are on the line opens as a cloud,
//! a damaged one is found out, a file nothing names is swept and one a deck names is not.

use super::*;
use crate::blobs::fingerprint_of;
use crate::web::tests::{account, ask, hear, join, machine, running, say};
use serde_json::json;
use std::collections::BTreeMap;
use zimmo_history::manifest::Entry;
use zimmo_history::{CanvasHistory, ManifestHistory, Meta, Synced};
use zimmo_sync::{FromCell, ToCell};

async fn put_blob(port: u16, key: &str, bytes: &[u8]) -> (u16, String) {
	let name = fingerprint_of(bytes);
	let client = |method: &str, path: String, body: Vec<u8>| {
		let key = key.to_string();
		let method = method.to_string();
		async move {
			use tokio::io::{AsyncReadExt, AsyncWriteExt};
			let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
			let kind = if method == "POST" { "application/json" } else { "application/octet-stream" };
			let head = format!(
				"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAuthorization: Bearer {key}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\n\r\n",
				body.len()
			);
			stream.write_all(&[head.as_bytes(), &body].concat()).await.unwrap();
			let mut answer = String::new();
			let _ = stream.read_to_string(&mut answer).await;
			answer.split(' ').nth(1).and_then(|status| status.parse::<u16>().ok()).unwrap_or(0)
		}
	};
	assert_eq!(client("PUT", format!("/api/blobs/{name}/0"), bytes.to_vec()).await, 200);
	(client("POST", format!("/api/blobs/{name}"), json!({ "size": bytes.len() }).to_string().into_bytes()).await, name)
}

#[tokio::test]
async fn a_backup_opens_as_a_cloud_a_damaged_one_is_found_out_and_only_unnamed_files_are_swept() {
	let run = running("keep").await;
	let cookie = account(run.port, "ada@example.org").await;
	let key = machine(run.port, &cookie, "Mac").await;
	// a deck with a canvas and a project whose manifest names one file
	let mut mac = join(run.port, &key).await;
	say(&mut mac, &ToCell::Hello { deck: "deck1".into(), name: "Work".into(), generation: None, after: 0 }).await;
	let Some(FromCell::Welcome { generation, .. }) = hear(&mut mac).await else { panic!("no welcome") };
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Caught { .. })));
	let pen = json!({ "version": "2.26", "children": [{ "type": "text", "id": "title", "content": "Plan", "x": 0, "y": 0 }] });
	let canvas = CanvasHistory::create(&pen, &Meta { time: 1_000, kind: "canvas".into(), ..Meta::default() }).unwrap();
	say(&mut mac, &ToCell::Push { id: 1, history: "canvas/launch".into(), first: true, update: canvas.export_all() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 1, .. })));
	let (named, loose) = (b"the bytes of a picture a deck names".to_vec(), b"bytes no deck names any more".to_vec());
	let (status, named_as) = put_blob(run.port, &key, &named).await;
	assert_eq!(status, 200);
	let (status, loose_as) = put_blob(run.port, &key, &loose).await;
	assert_eq!(status, 200);
	let mut manifest = ManifestHistory::new();
	let entry = Entry { fingerprint: named_as.clone(), size: named.len() as u64, time: 1, machine: "m1".into() };
	manifest
		.change(&BTreeMap::from([("hero.png".to_string(), Some(entry))]), &BTreeMap::new(), &Meta { time: 1_000, kind: "files".into(), ..Meta::default() })
		.unwrap();
	say(&mut mac, &ToCell::Push { id: 2, history: "files/launch".into(), first: true, update: manifest.updates_since(None).unwrap() }).await;
	assert!(matches!(hear(&mut mac).await, Some(FromCell::Pushed { id: 2, .. })));
	// and a share
	let bearer = format!("Bearer {key}");
	let (_, _, made) = ask(run.port, "POST", "/api/shares", &[("Authorization", &bearer)], Some(json!({}))).await;
	let id = made["id"].as_str().unwrap().to_string();
	for (path, bytes) in [("canvas.pen", &b"{\"children\":[]}"[..]), ("share.json", &b"{\"title\":\"T\"}"[..])] {
		run.cloud.shares.put(&run.cloud.accounts.ids()[0], &id, path, bytes).unwrap();
	}
	let files = json!({ "canvas.pen": { "size": 15, "fingerprint": fingerprint_of(b"{\"children\":[]}") }, "share.json": { "size": 13, "fingerprint": fingerprint_of(b"{\"title\":\"T\"}") } });
	assert_eq!(ask(run.port, "POST", &format!("/api/shares/{id}/publish"), &[("Authorization", &bearer)], Some(json!({ "files": files }))).await.0, 200);

	// the backup is made while the machine is still on the line, and reads whole
	let to = std::env::temp_dir().join(format!("zc-cloud-backup-{}", std::process::id()));
	let _ = fs::remove_dir_all(&to);
	let cloud = run.cloud.clone();
	let target = to.clone();
	let kept = tokio::task::spawn_blocking(move || backup(&cloud, &target)).await.unwrap().unwrap();
	assert_eq!(kept, Kept { decks: 1, blobs: 2, shares: 1 });
	let found = check(&to);
	assert_eq!((found.accounts, found.decks, found.changes, found.histories, found.blobs, found.shares, found.wrong.clone()), (1, 1, 2, 2, 2, 1, vec![]));
	// a second backup copies nothing twice and stays whole
	let cloud = run.cloud.clone();
	let target = to.clone();
	assert_eq!(tokio::task::spawn_blocking(move || backup(&cloud, &target)).await.unwrap().unwrap(), kept);
	assert!(check(&to).wrong.is_empty());

	// the backup put in place: a cloud opens on it, the account signs in, and the deck is as it was;
	// the machine is told it was put back, so it sends what it holds
	assert_eq!(restored(&to).unwrap(), 1);
	let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
	let port = listener.local_addr().unwrap().port();
	let again = Cloud::open_with(&to, &format!("http://127.0.0.1:{port}"), 1_000).unwrap();
	tokio::spawn(crate::serve(again.clone(), listener, std::future::pending()));
	assert_eq!(ask(port, "POST", "/api/session", &[], Some(json!({ "email": "ada@example.org", "password": "correct horse battery" }))).await.0, 200);
	let mut back = join(port, &key).await;
	say(&mut back, &ToCell::Hello { deck: "deck1".into(), name: "Work".into(), generation: Some(generation), after: 2 }).await;
	assert!(matches!(hear(&mut back).await, Some(FromCell::Welcome { reset: true, number: 2, .. })), "the deck starts a new life");
	let mut came = vec![];
	while let Some(FromCell::Change(change)) = hear(&mut back).await {
		came.push(change.history);
	}
	came.sort();
	assert_eq!(came, ["canvas/launch", "files/launch"], "and holds what was backed up");
	drop(back);

	// a file in the backup that is not the bytes its name says is found out; so is one that is missing
	let file = to.join("blobs").join(&again.accounts.ids()[0]).join(&named_as[..2]).join(&named_as);
	fs::write(&file, b"rotted").unwrap();
	let found = check(&to);
	assert!(found.wrong.iter().any(|wrong| wrong.contains("is not the bytes its name says")), "{:?}", found.wrong);
	fs::remove_file(&file).unwrap();
	let found = check(&to);
	assert!(found.wrong.iter().any(|wrong| wrong.contains("which is not here")), "{:?}", found.wrong);

	// the sweep: nothing while the bytes are young; later, only the file no deck names
	let account = run.cloud.accounts.ids()[0].clone();
	let cloud = run.cloud.clone();
	let now = crate::now();
	let freed = tokio::task::spawn_blocking(move || (sweep(&cloud, now), sweep(&cloud, now + 31 * 24 * 60 * 60 * 1000))).await.unwrap();
	assert_eq!(freed, (0, loose.len() as u64));
	assert_eq!((run.cloud.blobs.size(&account, &named_as), run.cloud.blobs.size(&account, &loose_as)), (Some(named.len() as u64), None));
	// what the account keeps: its files and its shares
	assert!(bytes_of(&run.cloud, &account) > named.len() as u64 && has_room(&run.cloud, &account, 1_000) && !has_room(&run.cloud, &account, u64::MAX));
	drop(mac);
}
