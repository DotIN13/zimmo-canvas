use crate::testing::{call, core};
use serde_json::json;
use std::sync::Arc;

/// Two apps that open PDFs, as their app.json says (D.10).
async fn with_openers(core: &Arc<crate::Core>) {
	for (name, title) in [("preview", "Preview"), ("reader", "Reader")] {
		let manifest =
			json!({ "title": title, "kind": "static", "opens": [{ "kind": "pdf", "extensions": ["pdf"] }], "window": { "width": 900, "height": 700 } });
		call(core, "file.write", json!({ "url": format!("apps/{name}/app.json"), "content": manifest.to_string() })).await;
		call(core, "file.write", json!({ "url": format!("apps/{name}/index.html"), "content": "<p>app</p>" })).await;
	}
	call(core, "file.write", json!({ "url": "assets/papers/a.pdf", "content": "%PDF-1.4" })).await;
	call(core, "file.write", json!({ "url": "assets/papers/b.pdf", "content": "%PDF-1.4" })).await;
}

#[tokio::test]
async fn a_file_opens_in_the_app_for_its_kind_one_window_per_file() {
	let scratch = core();
	let core = &scratch.core;
	with_openers(core).await;
	let openers = call(core, "app.openers", json!({ "url": "#asset/papers/a.pdf" })).await;
	assert_eq!(
		openers.as_array().unwrap().iter().map(|o| (o["app"].as_str().unwrap(), o["chosen"].as_bool().unwrap())).collect::<Vec<_>>(),
		vec![("#app/preview", true), ("#app/reader", false)]
	);
	let a = call(core, "window.open", json!({ "url": "#asset/papers/a.pdf" })).await;
	assert_eq!(a["url"], "#app/preview?open=%23asset/papers/a.pdf");
	assert_eq!(a["width"], json!(900.0), "the app's own first size");
	// the same file again brings its window forward; another file is another window
	assert_eq!(call(core, "window.open", json!({ "url": "#app/preview?open=%23asset/papers/a.pdf" })).await["window"], a["window"]);
	let b = call(core, "window.open", json!({ "url": "#asset/papers/b.pdf" })).await;
	assert_ne!(b["window"], a["window"]);
	assert_eq!(call(core, "window.list", json!({})).await.as_array().map(Vec::len), Some(2));
	// Settings chooses the other app for the kind
	call(core, "settings.update", json!({ "set": { "openWith": { "pdf": "#app/reader" } } })).await;
	assert_eq!(call(core, "window.open", json!({ "url": "file:///tmp/c.pdf" })).await["url"], "#app/reader?open=file:///tmp/c.pdf");
	// a kind no app opens says so
	let none = core.call("window.open", json!({ "url": "#asset/papers/notes.xyz" }), core.person()).await.unwrap_err();
	assert_eq!(none.code, "no-app");
	// behind the others: lowest, and the person's focus stays
	let behind = call(core, "window.open", json!({ "url": "#app/preview?open=%23asset/papers/z.pdf", "behind": true })).await;
	let lowest = call(core, "window.list", json!({})).await.as_array().unwrap()[0]["window"].clone();
	assert_eq!(behind["window"], lowest);
}

#[tokio::test]
async fn each_instance_has_its_own_state_and_shares_the_apps() {
	let scratch = core();
	let core = &scratch.core;
	with_openers(core).await;
	let (a, b) = ("#app/preview?open=%23asset/papers/a.pdf", "#app/preview?open=%23asset/papers/b.pdf");
	let mut heard = core.events.listen();
	call(core, "state.set", json!({ "url": "#app/preview", "key": "tools", "value": { "pen": { "color": "#1f2430" } } })).await;
	call(core, "state.set", json!({ "url": a, "key": "page", "value": 3 })).await;
	call(core, "state.set", json!({ "url": b, "key": "page", "value": 1, "quiet": true })).await;
	assert_eq!(call(core, "state.read", json!({ "url": a })).await, json!({ "page": 3 }));
	assert_eq!(call(core, "state.read", json!({ "url": "#app/preview/state/page?open=%23asset/papers/a.pdf" })).await, json!(3));
	assert_eq!(
		call(core, "state.read", json!({ "url": "#app/preview" })).await,
		json!({ "tools": { "pen": { "color": "#1f2430" } } }),
		"the app's own holds no instance's"
	);
	// each change is heard under its own URL
	let mut urls = vec![];
	while let Ok(event) = heard.try_recv() {
		if event.name == "state.changed" {
			urls.push((event.data["url"].as_str().unwrap_or_default().to_string(), event.data["quiet"] == true));
		}
	}
	assert_eq!(urls, vec![("#app/preview".to_string(), false), (a.to_string(), false), (b.to_string(), true)]);
	// an agent asking about an instance is given the app's own too
	let agent = crate::api::Caller { kind: crate::api::Who::Agent, ..core.person() };
	assert_eq!(core.call("state.read", json!({ "url": a }), agent).await.unwrap()["app"]["tools"]["pen"]["color"], "#1f2430");
	call(core, "state.delete", json!({ "url": a, "key": "page" })).await;
	assert_eq!(call(core, "state.read", json!({ "url": a })).await, json!({}));
	// the instances, newest first, and one forgotten
	tokio::time::sleep(std::time::Duration::from_millis(5)).await;
	call(core, "window.open", json!({ "url": b })).await;
	let listed = call(core, "state.instances", json!({ "url": "#app/preview" })).await;
	assert_eq!(listed[0]["url"], b);
	assert_eq!(listed[0]["shown"], true);
	assert_eq!(listed[1]["shown"], false);
	assert_eq!(call(core, "state.forget", json!({ "url": b })).await["forgotten"], true);
	assert_eq!(call(core, "state.read", json!({ "url": b })).await, json!({}));
	// an instance's state holds up to 64 KB
	let big = "x".repeat(70_000);
	assert!(core.call("state.set", json!({ "url": a, "key": "big", "value": big }), core.person()).await.is_err());
}
