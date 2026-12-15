use super::*;
use crate::testing::{call, core};

async fn write(core: &Arc<Core>, url: &str, content: &str) {
	call(core, "file.write", json!({ "url": url, "content": content })).await;
}

#[tokio::test]
async fn an_app_with_a_build_command_is_served_from_what_it_built() {
	let scratch = core();
	let core = &scratch.core;
	write(core, "apps/notes/app.json", &json!({ "title": "Notes", "kind": "static", "build": { "run": "mkdir -p dist && printf built > dist/index.html", "out": "dist" } }).to_string()).await;
	write(core, "apps/notes/src/main.ts", "export const x: number = 1;").await;
	let listed = |core: &Arc<Core>| all(core).into_iter().find(|a| a["name"] == "notes").expect("listed");
	assert_eq!(listed(core)["status"], "ready", "an app that builds says so before its first build");
	let answer = call(core, "app.build", json!({ "app": "notes" })).await;
	assert_eq!(answer, json!({ "ok": true }));
	let app = listed(core);
	assert_eq!(app["status"], "ready");
	assert!(app["built"].as_u64().is_some(), "{app}");
	let root = root(core, "notes").expect("a root");
	assert!(root.ends_with("apps/notes/dist"), "{root:?}");
	assert_eq!(fs::read_to_string(root.join("index.html")).unwrap(), "built");
}

#[tokio::test]
async fn a_failed_build_says_why_and_keeps_the_last_good_output() {
	let scratch = core();
	let core = &scratch.core;
	write(core, "apps/notes/app.json", &json!({ "title": "Notes", "kind": "static", "build": { "run": "mkdir -p dist && printf one > dist/index.html", "out": "dist" } }).to_string()).await;
	assert_eq!(call(core, "app.build", json!({ "app": "notes" })).await["ok"], true);
	write(core, "apps/notes/app.json", &json!({ "title": "Notes", "kind": "static", "build": { "run": "echo 'main.ts(3): nope' >&2; exit 3", "out": "dist" } }).to_string()).await;
	let failed = call(core, "app.build", json!({ "app": "notes" })).await;
	assert_eq!(failed["ok"], false);
	assert!(failed["error"].as_str().unwrap().contains("main.ts(3): nope"), "{failed}");
	let app = all(core).into_iter().find(|a| a["name"] == "notes").unwrap();
	assert_eq!(app["status"], "failed");
	assert!(app["error"].as_str().unwrap().contains("nope"));
	assert_eq!(fs::read_to_string(root(core, "notes").unwrap().join("index.html")).unwrap(), "one", "the last good output stays served");
}

#[tokio::test]
async fn an_app_with_no_build_command_cannot_be_built() {
	let scratch = core();
	let core = &scratch.core;
	write(core, "apps/plain/index.html", "<p>hi</p>").await;
	let refused = core.call("app.build", json!({ "app": "plain" }), core.person()).await.expect_err("no build command");
	assert!(refused.message.contains("names no build command"), "{}", refused.message);
	// and it is listed as before, with no status
	assert!(all(core).into_iter().find(|a| a["name"] == "plain").unwrap().get("status").is_none());
}

#[test]
fn what_builds_an_app_again() {
	let spec = build_spec(&json!({ "build": { "run": "npm run build", "out": "dist/", "watch": ["src", "package.json"] } })).expect("a spec");
	assert_eq!(spec.out, "dist");
	assert!(builds_from(&spec, "src/main.ts") && builds_from(&spec, "package.json"));
	assert!(!builds_from(&spec, "dist/index.js") && !builds_from(&spec, "README.md") && !builds_from(&spec, "app.json"));
	let everything = build_spec(&json!({ "build": { "run": "make" } })).unwrap();
	assert_eq!(everything.out, "dist");
	assert!(builds_from(&everything, "index.ts") && !builds_from(&everything, "node_modules/x/index.js") && !builds_from(&everything, "dist/a.js"));
	assert!(build_spec(&json!({ "build": { "run": " " } })).is_none());
}

#[test]
fn a_yes_given_before_builds_still_holds_and_a_build_command_asks_again() {
	let old = json!({ "kind": "server", "install": "npm install", "start": "node server.js" });
	assert_eq!(commands_hash(&old), deck::hash(b"npm install\nnode server.js"), "an app with no build hashes as before");
	let built = json!({ "kind": "server", "install": "npm install", "start": "node server.js", "build": { "run": "npm run build" } });
	assert_ne!(commands_hash(&built), commands_hash(&old));
	assert_eq!(commands(&built), vec!["npm install", "npm run build", "node server.js"]);
}

#[tokio::test]
async fn an_app_that_names_a_layer_is_listed_with_it_and_only_a_page_of_its_own_folder_counts() {
	let scratch = core();
	let core = &scratch.core;
	write(core, "apps/buddy/app.json", &json!({ "title": "Buddy", "kind": "static", "layer": "layer.html" }).to_string()).await;
	write(core, "apps/plain/index.html", "<p>hi</p>").await;
	let listed = |core: &Arc<Core>, name: &str| all(core).into_iter().find(|a| a["name"] == name).expect("listed");
	assert_eq!(listed(core, "buddy")["layer"], "layer.html");
	assert!(listed(core, "plain").get("layer").is_none(), "an app that names none has none");
	for (named, kept) in [("./over/layer.html", Some("over/layer.html")), ("../other/layer.html", None), ("/etc/passwd.html", None), ("layer.js", None), ("", None)] {
		assert_eq!(layer(&json!({ "layer": named })).as_deref(), kept, "{named}");
	}
}

#[tokio::test]
async fn which_apps_show_a_layer_is_the_persons_to_say() {
	let scratch = core();
	let core = &scratch.core;
	assert_eq!(call(core, "settings.read", json!({})).await["layers"], json!({}), "nothing is said until the person says it");
	let set = call(core, "settings.update", json!({ "set": { "layers": { "buddy": true, "agents": false } } })).await;
	assert_eq!(set["layers"], json!({ "buddy": true, "agents": false }));
	// one switch at a time: the others stay as they were
	assert_eq!(call(core, "settings.update", json!({ "set": { "layers": { "buddy": false } } })).await["layers"], json!({ "buddy": false, "agents": false }));
	let refused = core.call("settings.update", json!({ "set": { "layers": { "buddy": true } } }), crate::api::Caller::agent("ada", None)).await.expect_err("an agent");
	assert_eq!(refused.code, "refused");
	let wrong = core.call("settings.update", json!({ "set": { "layers": { "buddy": "yes" } } }), core.person()).await.expect_err("not a switch");
	assert_eq!(wrong.code, "bad-arguments");
	assert_eq!(call(core, "settings.read", json!({})).await["layers"], json!({ "buddy": false, "agents": false }), "a refused change leaves them as they were");
}
