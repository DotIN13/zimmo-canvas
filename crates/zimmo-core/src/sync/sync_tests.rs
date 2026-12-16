//! Sync from end to end: cores on their own decks and a cloud, all in this process, talking over
//! real sockets on this machine.

use super::*;
use crate::testing::{Scratch, call, core};
use serde_json::json;
use zimmo_cloud::Cloud;

pub(crate) struct Running {
	pub cloud: Arc<Cloud>,
	pub address: String,
	pub account: String,
	/// Deleted once nothing running uses it.
	pub folder: Arc<Folder>,
}

/// The cloud's data, for as long as the test runs.
pub(crate) struct Folder(std::path::PathBuf);

impl Drop for Folder {
	fn drop(&mut self) {
		let _ = std::fs::remove_dir_all(&self.0);
	}
}

/// A cloud on a port of this machine, with one account in it.
pub(crate) async fn cloud() -> Running {
	let folder = std::env::temp_dir().join(format!("zc-core-cloud-{}", crate::new_id(10)));
	let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.expect("a port");
	let address = format!("http://127.0.0.1:{}", listener.local_addr().expect("its address").port());
	let cloud = Cloud::open_with(&folder, &address, 1_000).expect("a cloud");
	let account = cloud.accounts.create("ada@example.org", "correct horse battery", "Ada", now()).map_err(|p| p.text()).expect("an account").id;
	tokio::spawn(zimmo_cloud::serve(cloud.clone(), listener, std::future::pending()));
	Running { cloud, address, account, folder: Arc::new(Folder(folder)) }
}

/// Waits until something is so, looking every 10 ms for up to ten seconds.
pub(crate) async fn until(what: &str, mut is_so: impl FnMut() -> bool) {
	for _ in 0..1000 {
		if is_so() {
			return;
		}
		tokio::time::sleep(Duration::from_millis(10)).await;
	}
	panic!("never came about: {what}");
}

/// A core whose line is running, signed in to the cloud the way a person does it: the machine
/// shows a code, and the person, signed in at the cloud, says it is theirs. The account has one
/// deck: the first machine's becomes it, and every machine after joins that one.
pub(crate) async fn machine(run: &Running, name: &str) -> Scratch {
	let scratch = core();
	line::start(scratch.core.clone());
	let status = call(&scratch.core, "sync.signin", json!({ "cloud": run.address, "name": name })).await;
	assert_eq!(status["state"], "waiting");
	let code = status["code"]["code"].as_str().expect("a code").to_string();
	assert_eq!(run.cloud.accounts.approve(&run.account, &code, now()).map_err(|p| p.text()).as_deref(), Ok(name));
	let core = scratch.core.clone();
	until("the machine is signed in and caught up", || core.sync.status(&core)["state"] == "in-sync").await;
	scratch
}

async fn state_of(core: &Arc<Core>) -> String {
	call(core, "sync.status", json!({})).await["state"].as_str().unwrap_or_default().to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_canvas_made_on_one_machine_is_on_the_other_and_both_change_it() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	let status = call(&mac.core, "sync.status", json!({})).await;
	assert_eq!((status["account"]["email"].as_str(), status["machine"]["name"].as_str()), (Some("ada@example.org"), Some("Mac")));
	call(&mac.core, "canvas.create", json!({ "title": "Launch plan" })).await;
	call(
		&mac.core,
		"canvas.insert",
		json!({ "canvas": "launch-plan", "item": { "type": "note", "name": "First", "content": "from the Mac", "x": 0, "y": 0 } }),
	)
	.await;

	// the laptop signs in to the same account, so it joins the Mac's deck: it gets the canvas, and its tile on Home
	let laptop = machine(&run, "Laptop").await;
	let core = laptop.core.clone();
	until("the canvas arrives", || core.canvases.exists(&core, "launch-plan")).await;
	let read = call(&laptop.core, "canvas.read", json!({ "canvas": "launch-plan" })).await;
	assert_eq!(read["children"][0]["content"], "from the Mac");
	let home = call(&laptop.core, "home.read", json!({})).await;
	assert!(home.to_string().contains("#canvas/launch-plan"), "its tile is on the laptop's Home");

	// each changes it; both come to hold both changes
	call(
		&laptop.core,
		"canvas.insert",
		json!({ "canvas": "launch-plan", "item": { "type": "note", "name": "Second", "content": "from the laptop", "x": 300, "y": 0 } }),
	)
	.await;
	call(&mac.core, "canvas.update", json!({ "canvas": "launch-plan", "item": "first", "set": { "content": "changed on the Mac" } })).await;
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("both hold the same canvas", || {
		let (one, other) = (a.canvases.pen(&a, "launch-plan"), b.canvases.pen(&b, "launch-plan"));
		one.is_ok()
			&& one.as_ref().ok() == other.as_ref().ok()
			&& one.is_ok_and(|pen| pen.to_string().contains("from the laptop") && pen.to_string().contains("changed on the Mac"))
	})
	.await;
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("nothing is left to send", || a.sync.status(&a)["state"] == "in-sync" && b.sync.status(&b)["state"] == "in-sync").await;
	// the change came with who made it, as any change does
	let history = call(&mac.core, "canvas.history", json!({ "canvas": "launch-plan" })).await;
	assert!(history.to_string().contains("\"you\""), "{history}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_card_goes_across_with_its_code_and_its_state() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	let laptop = machine(&run, "Laptop").await;
	let made = call(&mac.core, "card.create", json!({ "title": "Pricing" })).await;
	let url = made["url"].as_str().expect("the card's url").to_string();
	call(&mac.core, "state.set", json!({ "url": url, "key": "plan", "value": "team" })).await;
	let core = laptop.core.clone();
	until("the card arrives", || core.cards.exists(&core, "pricing")).await;
	let folder = laptop.root.join("cards/pricing");
	let html = std::fs::read_to_string(folder.join("index.html")).expect("its page");
	assert_eq!(html, std::fs::read_to_string(mac.root.join("cards/pricing/index.html")).expect("the Mac's"));
	let core = laptop.core.clone();
	let there = url.clone();
	until("its state arrives", || {
		futures_util::FutureExt::now_or_never(core.call("state.read", json!({ "url": there }), core.person()))
			.and_then(Result::ok)
			.is_some_and(|state| state.to_string().contains("team"))
	})
	.await;

	// the laptop changes the code by hand, as an agent's own tools would: the Mac's file follows
	std::fs::write(folder.join("index.html"), html.replace("Pricing", "Prices")).expect("written");
	laptop.core.cards.files_changed(&laptop.core, "pricing", &Caller::agent("ada", Some("t1".into()))).expect("taken in");
	let root = mac.root.clone();
	until("the Mac's file follows", || std::fs::read_to_string(root.join("cards/pricing/index.html")).is_ok_and(|text| text.contains("Prices"))).await;
	// and its state changed on the laptop reaches the Mac
	call(&laptop.core, "state.set", json!({ "url": url, "key": "plan", "value": "solo" })).await;
	let root = mac.root.clone();
	until("the Mac's state follows", || std::fs::read_to_string(root.join("cards/pricing/state.json")).is_ok_and(|text| text.contains("solo"))).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn work_done_off_line_goes_up_when_the_line_is_back() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	let laptop = machine(&run, "Laptop").await;
	call(&mac.core, "canvas.create", json!({ "title": "Notes" })).await;
	let core = laptop.core.clone();
	until("the canvas arrives", || core.canvases.exists(&core, "notes")).await;

	// the laptop goes off line (sync off is the same to the line as no network) and works on
	call(&laptop.core, "sync.set", json!({ "on": false })).await;
	assert_eq!(state_of(&laptop.core).await, "off");
	call(&laptop.core, "canvas.insert", json!({ "canvas": "notes", "item": { "type": "note", "name": "Train", "content": "written on the train" } })).await;
	call(&mac.core, "canvas.insert", json!({ "canvas": "notes", "item": { "type": "note", "name": "Desk", "content": "written at the desk" } })).await;
	tokio::time::sleep(Duration::from_millis(150)).await;
	assert!(!mac.core.canvases.pen(&mac.core, "notes").expect("the canvas").to_string().contains("train"));

	call(&laptop.core, "sync.set", json!({ "on": true })).await;
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("both hold both notes", || {
		let (one, other) = (a.canvases.pen(&a, "notes").unwrap_or_default().to_string(), b.canvases.pen(&b, "notes").unwrap_or_default().to_string());
		one == other && one.contains("train") && one.contains("desk")
	})
	.await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_canvas_trashed_on_one_machine_leaves_the_other() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	let laptop = machine(&run, "Laptop").await;
	call(&mac.core, "canvas.create", json!({ "title": "Old plan" })).await;
	let core = laptop.core.clone();
	until("the canvas arrives", || core.canvases.exists(&core, "old-plan")).await;
	call(&mac.core, "canvas.remove", json!({ "canvas": "old-plan" })).await;
	let core = laptop.core.clone();
	until("the canvas leaves the laptop", || !core.canvases.exists(&core, "old-plan")).await;
	let trashed =
		std::fs::read_dir(laptop.root.join(".zc/trash")).expect("the trash").flatten().any(|entry| entry.file_name().to_string_lossy().ends_with("old-plan"));
	assert!(trashed, "in the laptop's trash, to bring back");
	let core = laptop.core.clone();
	until("its tile leaves the laptop's Home", || core.canvases.pen(&core, "home").is_ok_and(|home| !home.to_string().contains("#canvas/old-plan"))).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_out_ends_the_line_and_the_cloud_forgets_the_machine() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	let listed = call(&mac.core, "sync.machines", json!({})).await;
	assert_eq!((listed["machines"][0]["name"].as_str(), listed["machines"][0]["here"].as_bool()), (Some("Mac"), Some(true)));
	assert_eq!((listed["deck"]["id"].as_str(), listed["deck"]["name"].as_str()), (Some(mac.core.deck.id.as_str()), Some(mac.core.deck.name.as_str())));
	let key = std::fs::read_to_string(mac.root.join(".zc/sync/key")).expect("its key");
	#[cfg(unix)]
	{
		use std::os::unix::fs::PermissionsExt;
		let mode = std::fs::metadata(mac.root.join(".zc/sync/key")).expect("the key's file").permissions().mode();
		assert_eq!(mode & 0o077, 0, "only the person reads the key");
	}
	call(&mac.core, "sync.signout", json!({})).await;
	assert_eq!(state_of(&mac.core).await, "signed-out");
	assert!(!mac.root.join(".zc/sync/key").exists());
	assert!(run.cloud.accounts.machines(&run.account).is_empty());
	let (id, secret) = key.trim().split_once('.').expect("id and key");
	assert!(run.cloud.accounts.machine(id, secret, now()).is_none());
	let cloud = run.cloud.clone();
	until("its line is gone", || cloud.rooms.counts().1 == 0).await;
	// an agent may see how sync stands, and may not sign anything in or out
	let agent = Caller::agent("ada", None);
	assert!(mac.core.call("sync.status", json!({}), agent.clone()).await.is_ok());
	assert!(mac.core.call("sync.signin", json!({ "cloud": run.address }), agent).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_machine_knows_of_the_line_is_there_after_a_restart() {
	let run = cloud().await;
	let mac = machine(&run, "Mac").await;
	call(&mac.core, "canvas.create", json!({ "title": "Kept" })).await;
	let core = mac.core.clone();
	until("it is sent", || core.sync.status(&core)["state"] == "in-sync" && core.sync.ledger.lock().knows("canvas/kept")).await;
	mac.core.stop().await;
	let again = crate::testing::reopen(&mac);
	assert_eq!(again.sync.status(&again)["account"]["email"], "ada@example.org");
	assert!(again.sync.ledger.lock().knows("canvas/kept"), "the ledger was written");
	assert!(again.sync.ledger.lock().number >= 1);
}
