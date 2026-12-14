//! Apps in git: a repository an app, a commit a change, the pin other machines follow. The
//! repository apps are kept in stands in for GitHub here: a bare one in a folder of this machine.

use super::*;
use crate::sync::tests::{cloud, machine, until};
use crate::testing::{Scratch, call, core};

fn write(scratch: &Scratch, path: &str, text: &str) {
	let file = scratch.root.join(path);
	fs::create_dir_all(file.parent().expect("a folder")).expect("its folder");
	fs::write(file, text).expect("written");
}

fn read(scratch: &Scratch, path: &str) -> String {
	fs::read_to_string(scratch.root.join(path)).unwrap_or_default()
}

/// An app as a person or an agent would make it: its manifest and a page.
fn notes(scratch: &Scratch) {
	write(scratch, "apps/notes/app.json", &json!({ "title": "Notes", "kind": "static", "root": ".", "data": ["data"] }).to_string());
	write(scratch, "apps/notes/index.html", "<h1>Notes</h1>\n");
}

/// Commits what changed in an app now, as the regular work would once it had rested.
async fn settled(scratch: &Scratch, app: &str, writer: Option<&Caller>) {
	scratch.core.repos.touched(app, writer);
	tick(&scratch.core, Some(0)).await;
}

/// An empty repository to keep apps in, as one made on GitHub would be.
fn kept_somewhere() -> PathBuf {
	let folder = std::env::temp_dir().join(format!("zc-repo-{}.git", crate::new_id(10)));
	let made = std::process::Command::new("git").args(["init", "-q", "--bare"]).arg(&folder).status().expect("git runs");
	assert!(made.success());
	folder
}

async fn listed(scratch: &Scratch, app: &str) -> Vec<Value> {
	call(&scratch.core, "app.versions", json!({ "app": app })).await.as_array().cloned().unwrap_or_default()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_app_is_a_repository_with_a_commit_for_each_change_and_its_data_left_out() {
	let scratch = core();
	notes(&scratch);
	write(&scratch, "apps/notes/data/library.json", "{\"mine\":true}");
	write(&scratch, "apps/notes/node_modules/left/index.js", "x");
	assert!(listed(&scratch, "notes").await.is_empty(), "no repository yet");
	settled(&scratch, "notes", None).await;
	let first = listed(&scratch, "notes").await;
	assert_eq!(first.len(), 1);
	assert_eq!((first[0]["by"].as_str(), first[0]["message"].as_str(), first[0]["pinned"].as_bool()), (Some("you"), Some("Edited by you"), Some(true)));
	let tracked = git(&scratch.root.join("apps/notes"), &["ls-files"]).await.expect("listed");
	assert_eq!(tracked.lines().collect::<Vec<_>>(), ["app.json", "index.html"], "its data and what it installs are not in git");
	assert!(!scratch.root.join("apps/notes/.gitignore").exists(), "nothing is added to the app's folder");

	// an agent's change is its own commit, by the agent
	let ada = call(&scratch.core, "agent.create", json!({ "name": "Ada", "brief": "x" })).await["id"].as_str().expect("its id").to_string();
	write(&scratch, "apps/notes/index.html", "<h1>Notes, by Ada</h1>\n");
	settled(&scratch, "notes", Some(&Caller::agent(ada, Some("t1".into())))).await;
	let both = listed(&scratch, "notes").await;
	assert_eq!(both.len(), 2);
	assert_eq!((both[0]["by"].as_str(), both[0]["pinned"].as_bool(), both[1]["pinned"].as_bool()), (Some("Ada"), Some(true), Some(false)));
	// nothing changed, nothing committed
	settled(&scratch, "notes", None).await;
	assert_eq!(listed(&scratch, "notes").await.len(), 2);
	// the pin names the commit the app is at, and says it is on this machine only
	let pin = pins(&scratch.core)["notes"].clone();
	assert_eq!((pin["commit"].as_str(), pin["repo"].is_null(), pin["from"].as_str()), (both[0]["commit"].as_str(), true, Some("mine")));
	let app =
		call(&scratch.core, "app.list", json!({})).await.as_array().and_then(|apps| apps.iter().find(|app| app["name"] == "notes").cloned()).expect("listed");
	assert_eq!((app["git"]["pinned"].as_bool(), app["git"]["commit"].as_str()), (Some(true), both[0]["commit"].as_str()));

	// an earlier version put back is a new commit, with the files as they were
	let restored = call(&scratch.core, "app.restore", json!({ "app": "notes", "commit": both[1]["commit"] })).await;
	assert_eq!(read(&scratch, "apps/notes/index.html"), "<h1>Notes</h1>\n");
	let all = listed(&scratch, "notes").await;
	assert_eq!((all.len(), all[0]["commit"].as_str()), (3, restored["commit"].as_str()));
	assert_eq!(read(&scratch, "apps/notes/data/library.json"), "{\"mine\":true}", "its data is not touched");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_published_app_reaches_the_other_machine_by_its_pin_and_follows_it() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	notes(&mac);
	settled(&mac, "notes", None).await;
	// on this machine only: the laptop hears of it and says why it is not there
	let core = laptop.core.clone();
	until("the laptop says where the app is", || {
		status(&core, "notes").is_some_and(|git| git["problem"].as_str().is_some_and(|why| why.contains("another machine")))
	})
	.await;
	assert!(!laptop.root.join("apps/notes").exists());

	let repo = kept_somewhere();
	let published = call(&mac.core, "app.publish", json!({ "app": "notes", "repo": repo.display().to_string() })).await;
	let root = laptop.root.clone();
	until("the app arrives on the laptop", || root.join("apps/notes/index.html").is_file()).await;
	assert_eq!(head_of(&laptop.root.join("apps/notes")).as_deref(), published["commit"].as_str());
	assert_eq!(read(&laptop, "apps/notes/index.html"), "<h1>Notes</h1>\n");

	// its data is not in the repository: it follows as files, once the app is there to hold it
	crate::sync::files::start(mac.core.clone());
	crate::sync::files::start(laptop.core.clone());
	write(&mac, "apps/notes/data/library.json", "{\"notes\":[\"first\"]}");
	mac.core.sync.files.touched(&crate::sync::files::app_data("notes"));
	let root = laptop.root.clone();
	until("the app's data arrives", || fs::read_to_string(root.join("apps/notes/data/library.json")).is_ok_and(|text| text.contains("first"))).await;
	let tracked = git(&laptop.root.join("apps/notes"), &["status", "--porcelain"]).await.expect("asked");
	assert!(tracked.is_empty(), "and git on the laptop does not see it: {tracked}");

	// changed on the Mac: sent to the repository, the pin moves, the laptop follows
	write(&mac, "apps/notes/index.html", "<h1>Notes</h1>\n<p>from the Mac</p>\n");
	settled(&mac, "notes", None).await;
	let root = laptop.root.clone();
	until("the laptop follows the pin", || fs::read_to_string(root.join("apps/notes/index.html")).is_ok_and(|html| html.contains("from the Mac"))).await;

	// changed on both, in different files: the second to send merges, and both end with both
	write(&laptop, "apps/notes/style.css", "h1 { color: teal }\n");
	write(&mac, "apps/notes/main.js", "console.log('mac')\n");
	settled(&laptop, "notes", None).await;
	settled(&mac, "notes", None).await;
	let (a, b) = (mac.root.clone(), laptop.root.clone());
	until("both hold both files", || [&a, &b].iter().all(|root| root.join("apps/notes/style.css").is_file() && root.join("apps/notes/main.js").is_file()))
		.await;
	let (a, b) = (mac.root.clone(), laptop.root.clone());
	until("both are at the pinned commit", || {
		let (one, other) = (head_of(&a.join("apps/notes")), head_of(&b.join("apps/notes")));
		one.is_some() && one == other
	})
	.await;
	assert_eq!(pins(&mac.core)["notes"]["commit"].as_str(), head_of(&mac.root.join("apps/notes")).as_deref());
	let _ = fs::remove_dir_all(repo);
}

#[tokio::test(flavor = "multi_thread")]
async fn changes_that_clash_keep_this_machines_as_a_branch_and_ask_the_person() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	notes(&mac);
	let repo = kept_somewhere();
	call(&mac.core, "app.publish", json!({ "app": "notes", "repo": repo.display().to_string() })).await;
	let root = laptop.root.clone();
	until("the app arrives on the laptop", || root.join("apps/notes/index.html").is_file()).await;

	// the laptop goes off line; both change the same line
	call(&laptop.core, "sync.set", json!({ "on": false })).await;
	write(&mac, "apps/notes/index.html", "<h1>Notes on the Mac</h1>\n");
	write(&laptop, "apps/notes/index.html", "<h1>Notes on the laptop</h1>\n");
	settled(&mac, "notes", None).await;
	// the laptop's commit cannot be sent as it is: the Mac's is in the way, and the two clash
	settled(&laptop, "notes", None).await;
	assert_eq!(read(&laptop, "apps/notes/index.html"), "<h1>Notes on the Mac</h1>\n", "the app runs the first");
	let branches = git(&laptop.root.join("apps/notes"), &["branch", "--list", "kept/*"]).await.expect("listed");
	assert!(branches.contains("kept/laptop-"), "the laptop's work is kept as a branch: {branches}");
	let kept = branches.trim().trim_start_matches("* ").to_string();
	let theirs = git(&laptop.root.join("apps/notes"), &["show", &format!("{kept}:index.html")]).await.expect("shown");
	assert_eq!(theirs, "<h1>Notes on the laptop</h1>");
	let review = crate::notifications::all(&laptop.core).into_iter().find(|one| one["kind"] == "review").expect("the person is asked to look");
	assert_eq!(review["where"], "#app/notes");
	assert!(review["text"].as_str().is_some_and(|text| text.contains(&kept)), "{review:?}");
	assert!(status(&laptop.core, "notes").expect("its status")["problem"].as_str().is_some_and(|why| why.contains("clash")));
	// the branch is in the repository too, not on the laptop alone
	let there = std::process::Command::new("git").arg("-C").arg(&repo).args(["branch", "--list", "kept/*"]).output().expect("git runs");
	assert!(String::from_utf8_lossy(&there.stdout).contains("kept/laptop-"));
	let _ = fs::remove_dir_all(repo);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_in_a_file_stops_the_app_from_leaving_the_machine() {
	let scratch = core();
	notes(&scratch);
	write(&scratch, "apps/notes/config.js", &format!("const ok = 1\nconst token = \"ghp_{}\"\n", "a1B2".repeat(9)));
	let repo = kept_somewhere();
	let refused =
		scratch.core.call("app.publish", json!({ "app": "notes", "repo": repo.display().to_string() }), scratch.core.person()).await.expect_err("stopped");
	assert!(refused.message.contains("apps/notes/config.js, line 2,") && refused.message.contains("looks like a key"), "{}", refused.message);
	let sent = std::process::Command::new("git").arg("-C").arg(&repo).args(["branch", "--list"]).output().expect("git runs");
	assert!(sent.stdout.is_empty(), "nothing was sent");
	assert!(pins(&scratch.core).get("notes").is_none_or(|pin| pin["repo"].is_null()));
	// named as the app's data it stays out of git, and the app goes
	write(&scratch, "apps/notes/app.json", &json!({ "title": "Notes", "kind": "static", "root": ".", "data": ["data", "config.js"] }).to_string());
	call(&scratch.core, "app.publish", json!({ "app": "notes", "repo": repo.display().to_string() })).await;
	let tracked = git(&scratch.root.join("apps/notes"), &["ls-files"]).await.expect("listed");
	assert!(!tracked.contains("config.js"));
	assert!(scratch.root.join("apps/notes/config.js").is_file(), "the file itself stays");
	// and the commit that once held the key did not leave either
	let everything = std::process::Command::new("git").arg("-C").arg(&repo).args(["log", "-p", "--all"]).output().expect("git runs");
	let everything = String::from_utf8_lossy(&everything.stdout);
	assert!(everything.contains("index.html") && !everything.contains("ghp_"), "the key is nowhere in what was sent");
	// only the person publishes
	let agent = scratch.core.call("app.publish", json!({ "app": "notes", "repo": repo.display().to_string() }), Caller::agent("ada", None)).await;
	assert!(agent.is_err());
	let _ = fs::remove_dir_all(repo);
}

#[tokio::test(flavor = "multi_thread")]
async fn someone_elses_app_is_added_at_a_commit_stays_there_and_runs_nothing_unasked() {
	// someone publishes an app that builds
	let theirs = core();
	write(
		&theirs,
		"apps/chart/app.json",
		&json!({ "title": "Chart", "kind": "static", "build": { "run": "mkdir -p dist && printf one > dist/index.html", "out": "dist" } }).to_string(),
	);
	write(&theirs, "apps/chart/main.js", "one\n");
	let repo = kept_somewhere();
	let first = call(&theirs.core, "app.publish", json!({ "app": "chart", "repo": repo.display().to_string() })).await["commit"]
		.as_str()
		.expect("a commit")
		.to_string();
	write(&theirs, "apps/chart/main.js", "two\n");
	settled(&theirs, "chart", None).await;

	// the person adds it at the first commit, under a name of their own
	let mine = core();
	let added = call(&mine.core, "app.add", json!({ "repo": repo.display().to_string(), "commit": first, "name": "their-chart" })).await;
	assert_eq!((added["app"]["name"].as_str(), added["app"]["git"]["from"].as_str()), (Some("their-chart"), Some("theirs")));
	assert_eq!(read(&mine, "apps/their-chart/main.js"), "one\n");
	assert_eq!(pins(&mine.core)["their-chart"]["commit"], first.as_str());
	// its build command does not run until the person says yes to it
	let built = mine.core.apps.build(&mine.core, "their-chart").await;
	assert!(built.is_err_and(|why| why.contains("waits for the person's yes")));
	assert!(!mine.root.join("apps/their-chart/dist").exists());
	let asked = crate::notifications::all(&mine.core).into_iter().find(|one| one["kind"] == "approval").expect("the person is asked");
	assert!(asked["text"].as_str().is_some_and(|text| text.contains("It came from") && text.contains("mkdir -p dist")), "{asked:?}");
	call(&mine.core, "notify.answer", json!({ "id": asked["id"], "answer": "allow" })).await;
	mine.core.apps.build(&mine.core, "their-chart").await.expect("built once allowed");
	assert_eq!(read(&mine, "apps/their-chart/dist/index.html"), "one");

	// following its pins does not move it: a newer commit is taken only when the person takes it
	follow(&mine.core).await;
	assert_eq!(read(&mine, "apps/their-chart/main.js"), "one\n");
	let updated = call(&mine.core, "app.update", json!({ "app": "their-chart" })).await;
	assert_eq!(read(&mine, "apps/their-chart/main.js"), "two\n");
	assert_eq!(pins(&mine.core)["their-chart"]["commit"], updated["commit"]);
	// an agent may not add an app
	assert!(mine.core.call("app.add", json!({ "repo": repo.display().to_string(), "name": "again" }), Caller::agent("ada", None)).await.is_err());
	// and an address that is not one is refused before git sees it
	assert!(mine.core.call("app.add", json!({ "repo": "--upload-pack=touch /tmp/x" }), mine.core.person()).await.is_err());
	let _ = fs::remove_dir_all(repo);
}
