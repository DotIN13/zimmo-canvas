use super::{Access, Rules, clean};
use crate::api::Caller;
use crate::files::file_url;
use crate::testing::{call, core};
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};

/// A folder of its own for a test, outside the deck: (the folder, a read-only one, a writable one, a blocked file).
fn places(root: &Path) -> (PathBuf, PathBuf, PathBuf) {
	let (read, write) = (root.join("papers"), root.join("site"));
	fs::create_dir_all(&read).expect("made");
	fs::create_dir_all(write.join("src")).expect("made");
	fs::write(read.join("a.md"), "# A").expect("written");
	fs::write(write.join(".env"), "KEY=1").expect("written");
	fs::write(write.join("src/app.js"), "1").expect("written");
	(clean(&read), clean(&write), clean(&write.join(".env")))
}

fn outside_root(name: &str) -> PathBuf {
	// under Cargo's own folder, not the system's temporary folders, which the sandbox always opens
	let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/sandbox-tests").join(format!("zc-sandbox-{name}-{}", crate::new_id(6)));
	fs::create_dir_all(&root).expect("made");
	clean(&fs::canonicalize(&root).expect("real"))
}

#[test]
fn the_rules_open_the_deck_the_temporary_folders_and_the_list_and_nothing_else() {
	let root = outside_root("rules");
	let deck = root.join("deck");
	fs::create_dir_all(&deck).expect("made");
	let (read, write, blocked) = places(&root);
	let rules = Rules {
		deck: deck.clone(),
		temp: vec![root.join("tmp")],
		home: None,
		folders: vec![(read.clone(), Access::Read), (write.clone(), Access::Write), (blocked.clone(), Access::Block)],
	};
	assert!(rules.allows(&deck.join("cards/a/index.html"), true).is_ok(), "the deck is read and write");
	assert!(rules.allows(&root.join("tmp/x"), true).is_ok(), "temporary folders are read and write");
	assert!(rules.allows(&read.join("a.md"), false).is_ok());
	assert!(rules.allows(&read.join("a.md"), true).expect_err("read only").contains("read only"));
	assert!(rules.allows(&write.join("src/app.js"), true).is_ok());
	assert!(rules.allows(&blocked, false).expect_err("blocked").contains("blocked"));
	assert!(rules.allows(&root.join("other/file"), false).expect_err("outside").contains("outside"));
	// a way round through ".." is the path it leads to
	assert!(rules.allows(&read.join("../site/.env"), false).is_err());
	let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn the_folder_list_is_checked_and_is_the_persons_alone() {
	let scratch = core();
	let core = &scratch.core;
	let root = outside_root("list");
	let (read, write, blocked) = places(&root);
	let folders = json!([
		{ "path": read.display().to_string(), "access": "read" },
		{ "path": write.display().to_string(), "access": "write" },
		{ "path": blocked.display().to_string(), "access": "block" },
	]);
	call(core, "settings.update", json!({ "set": { "agents": { "sandbox": { "on": true, "folders": folders } } } })).await;
	let rules = super::rules(core).expect("on");
	assert_eq!(rules.folders.len(), 3);
	assert!(rules.temp.iter().any(|temp| temp.is_absolute()));
	let bad = |set: serde_json::Value| async move {
		core.call("settings.update", json!({ "set": { "agents": set } }), core.person()).await.expect_err("refused").code
	};
	assert_eq!(bad(json!({ "sandbox": { "folders": [{ "path": "relative/path", "access": "read" }] } })).await, "bad-arguments");
	assert_eq!(bad(json!({ "sandbox": { "folders": [{ "path": root.join("missing").display().to_string(), "access": "read" }] } })).await, "not-found");
	assert_eq!(bad(json!({ "sandbox": { "folders": [{ "path": read.display().to_string(), "access": "all" }] } })).await, "bad-arguments");
	assert_eq!(
		bad(json!({ "sandbox": { "folders": [{ "path": read.display().to_string(), "access": "read" }, { "path": read.display().to_string(), "access": "write" }] } })).await,
		"bad-arguments"
	);
	let root_of_disk = if cfg!(windows) { "C:\\" } else { "/" };
	assert_eq!(bad(json!({ "sandbox": { "folders": [{ "path": root_of_disk, "access": "read" }] } })).await, "bad-arguments");
	// a blocked path need not exist yet
	call(
		core,
		"settings.update",
		json!({ "set": { "agents": { "sandbox": { "folders": [{ "path": root.join("later/secret").display().to_string(), "access": "block" }] } } } }),
	)
	.await;
	// agents and cards cannot change it; an app acting for the person (Settings) can
	let agent = core.call("settings.update", json!({ "set": { "agents": { "sandbox": { "on": false } } } }), Caller::agent("ada", None)).await.expect_err("an agent");
	assert_eq!(agent.code, "refused");
	let card = core.call("settings.update", json!({ "set": { "filesystem": [] } }), Caller::card("#card/x", None)).await.expect_err("a card");
	assert_eq!(card.code, "refused");
	core.call("settings.update", json!({ "set": { "agents": { "sandbox": { "folders": folders } } } }), Caller::app("#app/settings", Some("you".into())))
		.await
		.expect("Settings changes it");
	let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn folders_and_places_change_one_at_a_time_so_quick_changes_all_stay() {
	let scratch = core();
	let core = &scratch.core;
	let root = outside_root("one-at-a-time");
	let (read, write, blocked) = places(&root);
	let settings = Caller::app("#app/settings", Some("you".into()));
	let folder = |path: &Path, access: serde_json::Value| core.call("sandbox.update", json!({ "path": path.display().to_string(), "access": access }), settings.clone());
	// three presses before any answer comes back: each lands on the list as the one before left it
	let (a, b, c) = tokio::join!(folder(&read, json!("read")), folder(&write, json!("write")), folder(&blocked, json!("block")));
	let versions: Vec<u64> = [a, b, c].into_iter().map(|answer| answer.expect("changed")["version"].as_u64().expect("a version")).collect();
	let mut sorted = versions.clone();
	sorted.sort();
	assert_eq!(sorted, [1, 2, 3], "each change is one more version");
	let now = call(core, "settings.read", json!({})).await;
	assert_eq!(now["agents"]["sandbox"]["folders"].as_array().map(Vec::len), Some(3));
	// one changed and one taken out, both at once
	let (changed, gone) = tokio::join!(folder(&read, json!("write")), folder(&blocked, serde_json::Value::Null));
	changed.expect("changed");
	let answer = gone.expect("taken out");
	assert_eq!(answer["version"], 5);
	let now = call(core, "settings.read", json!({})).await;
	let list: Vec<(String, String)> = now["agents"]["sandbox"]["folders"]
		.as_array()
		.expect("a list")
		.iter()
		.map(|one| (one["path"].as_str().unwrap_or("").to_string(), one["access"].as_str().unwrap_or("").to_string()))
		.collect();
	assert_eq!(list.len(), 2);
	assert!(list.contains(&(read.display().to_string(), "write".into())) && list.contains(&(write.display().to_string(), "write".into())), "{list:?}");
	// the deck is always open, so it is never listed
	let deck = folder(&core.deck.root, json!("read")).await.expect("answered");
	assert_eq!(deck["agents"]["sandbox"]["folders"].as_array().map(Vec::len), Some(2));
	assert_eq!(folder(&read, json!("all")).await.expect_err("no such access").code, "bad-arguments");
	// places, the same way
	let place = |url: String, remove: bool| core.call("filesystem.update", json!({ "url": url, "remove": remove }), settings.clone());
	let (one, two) = (file_url(&read), file_url(&write));
	let (x, y) = tokio::join!(place(one.clone(), false), place(two.clone(), false));
	x.expect("added");
	y.expect("added");
	assert_eq!(call(core, "settings.read", json!({})).await["filesystem"].as_array().map(Vec::len), Some(2));
	let after = place(one, true).await.expect("taken out");
	assert_eq!(after["filesystem"], json!([two]));
	// still the person's alone
	let agent = core.call("sandbox.update", json!({ "path": read.display().to_string(), "access": null }), Caller::agent("ada", None)).await.expect_err("an agent");
	assert_eq!(agent.code, "refused");
	let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn settings_saved_under_the_old_names_are_converted() {
	let scratch = core();
	let core = &scratch.core;
	let root = outside_root("old-names");
	let (read, _, _) = places(&root);
	let file = core.deck.own().join("people").join(crate::deck::slug(&core.options.person)).join("settings.json");
	fs::create_dir_all(file.parent().expect("a folder")).expect("made");
	let old = json!({ "theme": "dark", "agents": { "sandbox": true, "folders": [{ "path": read.display().to_string(), "access": "read" }] }, "places": [file_url(&read)] });
	fs::write(&file, old.to_string()).expect("written");
	// read under the new names before the file is rewritten
	let now = call(core, "settings.read", json!({})).await;
	assert_eq!(now["agents"]["sandbox"]["folders"].as_array().map(Vec::len), Some(1));
	assert_eq!(now["filesystem"], json!([file_url(&read)]));
	assert_eq!(now["agents"]["sandbox"]["on"], true);
	assert!(now["agents"].get("folders").is_none() && now.get("places").is_none());
	// and rewritten under them, keeping everything else
	crate::settings::convert(core);
	let kept: serde_json::Value = serde_json::from_slice(&fs::read(&file).expect("file")).expect("JSON");
	assert_eq!(kept["theme"], "dark");
	assert!(kept["agents"]["sandbox"]["folders"].is_array() && kept["filesystem"].is_array());
	assert!(kept["agents"].get("folders").is_none() && kept.get("places").is_none());
	// a caller still using the old names is understood
	call(core, "settings.update", json!({ "set": { "places": [], "agents": { "sandbox": false } } })).await;
	let now = call(core, "settings.read", json!({})).await;
	assert_eq!(now["filesystem"], json!([]));
	assert_eq!(now["agents"]["sandbox"], json!({ "on": false, "folders": [{ "path": read.display().to_string(), "access": "read" }] }), "the switch turned off, the list kept");
	let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn a_sandboxed_agent_is_refused_files_outside_its_folders_and_agents_restart() {
	let scratch = core();
	let core = &scratch.core;
	let ada = call(core, "agent.create", json!({ "name": "Ada" })).await["id"].as_str().expect("an id").to_string();
	let agent = Caller::agent(ada.clone(), None);
	let root = outside_root("calls");
	let (read, write, blocked) = places(&root);
	let outside = root.join("elsewhere.md");
	fs::write(&outside, "secret").expect("written");
	// off: an agent reaches anything on the server, as before (principle 2)
	assert!(core.call("file.read", json!({ "url": file_url(&outside) }), agent.clone()).await.is_ok());
	call(
		core,
		"settings.update",
		json!({ "set": { "agents": { "sandbox": { "on": true, "folders": [
		{ "path": read.display().to_string(), "access": "read" },
		{ "path": write.display().to_string(), "access": "write" },
		{ "path": blocked.display().to_string(), "access": "block" },
	] } } } }),
	)
	.await;
	assert!(core.agents.runtimes.restarts(&ada), "the change reaches the agent when it starts again");
	let refused = |name: &'static str, args: serde_json::Value| {
		let agent = agent.clone();
		async move { core.call(name, args, agent).await.expect_err("refused") }
	};
	let outside_read = refused("file.read", json!({ "url": file_url(&outside) })).await;
	assert_eq!(outside_read.code, "refused");
	assert!(outside_read.message.contains("outside the folders agents may use"), "{}", outside_read.message);
	assert!(core.call("file.read", json!({ "url": file_url(&read.join("a.md")) }), agent.clone()).await.is_ok());
	assert!(refused("file.write", json!({ "url": file_url(&read.join("b.md")), "content": "x" })).await.message.contains("read only"));
	assert!(core.call("file.write", json!({ "url": file_url(&write.join("src/b.js")), "content": "2" }), agent.clone()).await.is_ok());
	assert!(refused("file.read", json!({ "url": file_url(&blocked) })).await.message.contains("blocked"));
	assert!(refused("file.list", json!({ "path": file_url(&root) })).await.message.contains("outside"));
	// the person is not sandboxed
	assert!(core.call("file.read", json!({ "url": file_url(&outside) }), core.person()).await.is_ok());
	let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn a_server_apps_commands_wait_for_the_persons_yes_while_agents_are_sandboxed() {
	let scratch = core();
	let core = &scratch.core;
	let app = core.deck.apps().join("notes-server");
	fs::create_dir_all(&app).expect("made");
	fs::write(app.join("app.json"), json!({ "title": "Notes server", "kind": "server", "start": "exit 0" }).to_string()).expect("written");
	call(core, "settings.update", json!({ "set": { "agents": { "sandbox": { "on": true } } } })).await;
	let waiting = core.apps.port(core, "notes-server").await.expect_err("waits");
	assert_eq!(waiting.code, "refused");
	let asked = crate::notifications::all(core).into_iter().find(|one| one.get("appRun").is_some()).expect("asked in the center");
	assert_eq!(asked["kind"], "approval");
	call(core, "notify.answer", json!({ "id": asked["id"], "answer": "allow" })).await;
	assert!(super::super::apps::manifest(core, "notes-server").is_some());
	let allowed: serde_json::Value = serde_json::from_slice(&fs::read(core.deck.own().join("apps/allowed.json")).expect("kept")).expect("json");
	assert!(allowed["notes-server"].is_string());
	// a changed command is asked about again
	fs::write(app.join("app.json"), json!({ "title": "Notes server", "kind": "server", "start": "exit 1" }).to_string()).expect("written");
	assert_eq!(core.apps.port(core, "notes-server").await.expect_err("asks again").code, "refused");
}

#[tokio::test]
async fn an_agents_own_settings_narrow_its_folders_and_never_widen_them() {
	let scratch = core();
	let core = &scratch.core;
	let root = outside_root("narrow");
	let (read, write, _) = places(&root);
	call(
		core,
		"settings.update",
		json!({ "set": { "agents": { "sandbox": { "on": true, "folders": [
		{ "path": read.display().to_string(), "access": "read" },
		{ "path": write.display().to_string(), "access": "write" },
	] } } } }),
	)
	.await;
	// Bo may use the papers alone; a path that is not listed gives it nothing
	let bo = call(core, "agent.create", json!({ "name": "Bo", "folders": [read.display().to_string(), root.join("other").display().to_string()] })).await["id"]
		.as_str()
		.expect("an id")
		.to_string();
	let rules = super::rules_for(core, &bo).expect("on");
	let listed: Vec<_> = rules.folders.iter().filter(|(path, _)| !path.starts_with(core.deck.own())).cloned().collect();
	assert_eq!(listed, vec![(read.clone(), Access::Read)]);
	let as_bo = Caller::agent(bo.clone(), None);
	assert!(core.call("file.read", json!({ "url": file_url(&read.join("a.md")) }), as_bo.clone()).await.is_ok());
	assert_eq!(core.call("file.read", json!({ "url": file_url(&write.join("src/app.js")) }), as_bo.clone()).await.expect_err("not Bo's").code, "refused");
	// null is every listed folder again; an agent cannot change its own
	call(core, "agent.update", json!({ "agent": bo, "set": { "folders": null } })).await;
	assert_eq!(super::rules_for(core, &bo).expect("on").folders.iter().filter(|(path, _)| !path.starts_with(core.deck.own())).count(), 2);
	assert_eq!(core.call("agent.update", json!({ "agent": bo, "set": { "folders": [] } }), as_bo).await.expect_err("the person's").code, "refused");
	assert_eq!(
		core.call("agent.update", json!({ "agent": bo, "set": { "folders": ["relative"] } }), core.person()).await.expect_err("not whole").code,
		"bad-arguments"
	);
	let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn an_agent_never_reaches_the_api_keys_or_another_accounts_sign_in_though_the_deck_is_open() {
	let scratch = core();
	let core = &scratch.core;
	let logins = core.deck.own().join("logins");
	let (mine, theirs) = (logins.join("claude-mine"), logins.join("codex-theirs"));
	for folder in [&mine, &theirs, &core.deck.own().join("keys")] {
		fs::create_dir_all(folder).expect("made");
	}
	fs::write(mine.join("auth.json"), "{}").expect("written");
	fs::write(theirs.join("auth.json"), "{}").expect("written");
	fs::write(core.deck.own().join("keys").join("k"), "sk-1").expect("written");
	let account = crate::agents::accounts::remember_login(core, "claude-mine", &mine, "claude", "subscription", &json!({ "email": "ada@example.com" })).expect("kept");
	call(core, "settings.update", json!({ "set": { "agents": { "sandbox": { "on": true } } } })).await;
	let ada = call(core, "agent.create", json!({ "name": "Ada", "account": account["id"] })).await["id"].as_str().expect("an id").to_string();
	let rules = super::rules_for(core, &ada).expect("on");
	let blocked: Vec<&PathBuf> = rules.folders.iter().filter(|(_, access)| *access == Access::Block).map(|(path, _)| path).collect();
	assert!(blocked.contains(&&clean(&theirs)) && blocked.contains(&&clean(&core.deck.own().join("keys"))), "{blocked:?}");
	assert!(!blocked.contains(&&clean(&mine)), "its own sign-in is its runtime's to read");
	// nor the core's own files, through which it could write its way out
	for kept in ["people", "accounts.json", "apps"] {
		let path = core.deck.own().join(kept).join("x");
		assert!(rules.allows(&path, true).is_err() && rules.allows(&core.deck.own().join(kept), true).is_err(), "{kept}");
	}
	assert!(rules.allows(&core.deck.own().join("skills/drawing/SKILL.md"), false).is_ok(), "its skills it reads");
	// a link made in the deck to a folder outside is judged where it leads, for a file not there yet
	#[cfg(unix)]
	{
		std::os::unix::fs::symlink("/usr", core.deck.root.join("x")).expect("linked");
		assert!(rules.allows(&core.deck.root.join("x/new.txt"), true).is_err(), "through the link");
	}
	let as_ada = Caller::agent(ada, None);
	assert_eq!(core.call("file.read", json!({ "url": file_url(&theirs.join("auth.json")) }), as_ada.clone()).await.expect_err("another's").code, "refused");
	assert_eq!(core.call("file.read", json!({ "url": file_url(&core.deck.own().join("keys/k")) }), as_ada).await.expect_err("the keys").code, "refused");
}
