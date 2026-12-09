use crate::api::Caller;
use crate::testing::{call, core};
use serde_json::json;
use std::sync::Arc;

/// Two apps in the deck, each saying its window's first size in its manifest (D.5).
async fn with_apps(core: &Arc<crate::Core>) {
	for (name, title, width) in [("progress", "Progress", 740), ("settings", "Settings", 720)] {
		call(core, "file.write", json!({ "url": format!("apps/{name}/app.json"), "content": json!({ "title": title, "kind": "static", "window": { "width": width, "height": 600 } }).to_string() })).await;
		call(core, "file.write", json!({ "url": format!("apps/{name}/index.html"), "content": "<p>app</p>" })).await;
	}
}

#[tokio::test]
async fn a_window_opens_once_moves_and_closes_remembering_its_place() {
	let scratch = core();
	let core = &scratch.core;
	with_apps(core).await;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "desktop.show", json!({ "canvas": "plan" })).await;
	let window = call(core, "window.open", json!({ "url": "#app/progress" })).await;
	assert_eq!((&window["desktop"], &window["title"], &window["width"]), (&json!("#canvas/plan"), &json!("Progress"), &json!(740.0)));
	// opening it again brings it forward instead
	let again = call(core, "window.open", json!({ "url": "#app/progress" })).await;
	assert_eq!(again["window"], window["window"]);
	assert_eq!(call(core, "window.list", json!({})).await.as_array().map(Vec::len), Some(1));
	let moved = call(core, "window.move", json!({ "window": window["window"], "x": 300, "y": 200, "width": 500 })).await;
	assert_eq!((&moved["x"], &moved["width"]), (&json!(300.0), &json!(500.0)));
	assert_eq!(call(core, "window.mode", json!({ "window": window["window"], "mode": "minimized" })).await["mode"], "minimized");
	call(core, "window.close", json!({ "window": window["window"] })).await;
	let reopened = call(core, "window.open", json!({ "url": "#app/progress" })).await;
	assert_eq!((&reopened["x"], &reopened["width"]), (&json!(300.0), &json!(500.0)), "it opens where it was");
}

#[tokio::test]
async fn each_desktop_keeps_its_own_windows_and_some_show_everywhere() {
	let scratch = core();
	let core = &scratch.core;
	with_apps(core).await;
	call(core, "canvas.create", json!({ "title": "One" })).await;
	call(core, "canvas.create", json!({ "title": "Two" })).await;
	call(core, "desktop.show", json!({ "canvas": "one" })).await;
	let window = call(core, "window.open", json!({ "url": "#app/settings" })).await;
	call(core, "desktop.show", json!({ "canvas": "#canvas/two" })).await;
	assert!(call(core, "window.list", json!({})).await.as_array().is_some_and(Vec::is_empty));
	call(core, "window.move", json!({ "window": window["window"], "everywhere": true })).await;
	assert_eq!(call(core, "window.list", json!({})).await[0]["desktop"], "everywhere");
	assert_eq!(call(core, "window.list", json!({ "desktop": "one" })).await.as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn an_agents_window_does_not_take_the_persons_focus() {
	let scratch = core();
	let core = &scratch.core;
	with_apps(core).await;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "desktop.show", json!({ "canvas": "plan" })).await;
	let mine = call(core, "window.open", json!({ "url": "#app/settings" })).await;
	let theirs = core.call("window.open", json!({ "url": "#app/progress" }), Caller::agent("ada", None)).await.expect("opened");
	assert!(theirs["z"].as_i64() > mine["z"].as_i64(), "on top");
	assert_eq!(call(core, "workspace.read", json!({})).await["desktops"]["#canvas/plan"]["focus"], mine["window"]);
}

#[tokio::test]
async fn the_workspace_takes_cameras_and_is_written_out() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "workspace.update", json!({ "set": { "home": { "camera": { "x": 10, "y": 20, "zoom": 0.5 } }, "composer": { "open": true } } })).await;
	let workspace = call(core, "workspace.read", json!({})).await;
	assert_eq!(
		(&workspace["home"]["camera"]["zoom"], &workspace["composer"]["open"], &workspace["desktop"]),
		(&json!(0.5), &json!(true), &json!("#canvas/home"))
	);
	core.workspace.write_out(core, true);
	assert!(scratch.root.join(".zc/people/you/workspace.json").is_file());
	let error = core.call("workspace.update", json!({ "set": { "everywhere": [] } }), core.person()).await.expect_err("windows have their own calls");
	assert_eq!(error.code, "bad-arguments");
}
