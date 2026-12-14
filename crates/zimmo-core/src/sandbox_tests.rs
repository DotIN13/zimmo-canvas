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
	call(core, "settings.update", json!({ "set": { "agents": { "sandbox": true, "folders": folders } } })).await;
	let rules = super::rules(core).expect("on");
	assert_eq!(rules.folders.len(), 3);
	assert!(rules.temp.iter().any(|temp| temp.is_absolute()));
	let bad = |set: serde_json::Value| async move {
		core.call("settings.update", json!({ "set": { "agents": set } }), core.person()).await.expect_err("refused").code
	};
	assert_eq!(bad(json!({ "folders": [{ "path": "relative/path", "access": "read" }] })).await, "bad-arguments");
	assert_eq!(bad(json!({ "folders": [{ "path": root.join("missing").display().to_string(), "access": "read" }] })).await, "not-found");
	assert_eq!(bad(json!({ "folders": [{ "path": read.display().to_string(), "access": "all" }] })).await, "bad-arguments");
	assert_eq!(
		bad(json!({ "folders": [{ "path": read.display().to_string(), "access": "read" }, { "path": read.display().to_string(), "access": "write" }] })).await,
		"bad-arguments"
	);
	let root_of_disk = if cfg!(windows) { "C:\\" } else { "/" };
	assert_eq!(bad(json!({ "folders": [{ "path": root_of_disk, "access": "read" }] })).await, "bad-arguments");
	// a blocked path need not exist yet
	call(
		core,
		"settings.update",
		json!({ "set": { "agents": { "folders": [{ "path": root.join("later/secret").display().to_string(), "access": "block" }] } } }),
	)
	.await;
	// agents and cards cannot change it; an app acting for the person (Settings) can
	let agent = core.call("settings.update", json!({ "set": { "agents": { "sandbox": false } } }), Caller::agent("ada", None)).await.expect_err("an agent");
	assert_eq!(agent.code, "refused");
	let card = core.call("settings.update", json!({ "set": { "places": [] } }), Caller::card("#card/x", None)).await.expect_err("a card");
	assert_eq!(card.code, "refused");
	core.call("settings.update", json!({ "set": { "agents": { "folders": folders } } }), Caller::app("#app/settings", Some("you".into())))
		.await
		.expect("Settings changes it");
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
		json!({ "set": { "agents": { "sandbox": true, "folders": [
		{ "path": read.display().to_string(), "access": "read" },
		{ "path": write.display().to_string(), "access": "write" },
		{ "path": blocked.display().to_string(), "access": "block" },
	] } } }),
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
	call(core, "settings.update", json!({ "set": { "agents": { "sandbox": true } } })).await;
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
		json!({ "set": { "agents": { "sandbox": true, "folders": [
		{ "path": read.display().to_string(), "access": "read" },
		{ "path": write.display().to_string(), "access": "write" },
	] } } }),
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
	call(core, "settings.update", json!({ "set": { "agents": { "sandbox": true } } })).await;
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
