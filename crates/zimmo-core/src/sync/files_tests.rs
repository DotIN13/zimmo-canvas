//! Files by fingerprint: what is decided for a path, case by case, and two machines keeping a
//! project's files the same through a cloud in this process.

use super::*;
use crate::sync::tests::{cloud, machine, until};
use crate::testing::call;

fn file(fingerprint: &str) -> OnDisk {
	OnDisk { fingerprint: fingerprint.into(), size: 1, time: 1 }
}

fn entry(fingerprint: &str) -> Entry {
	Entry { fingerprint: fingerprint.into(), size: 1, time: 1, machine: "other".into() }
}

fn decide(here: Option<&str>, manifest: Option<&str>, base: Option<Option<&str>>) -> Vec<Act> {
	let here = here.map(|f| ("a.txt".to_string(), file(f))).into_iter().collect();
	let manifest = manifest.map(|f| ("a.txt".to_string(), entry(f))).into_iter().collect();
	let base = base.map(|b| ("a.txt".to_string(), b.map(str::to_string))).into_iter().collect();
	plan(&here, &manifest, &base)
}

#[test]
fn what_is_done_about_a_path_follows_from_who_moved_on_since_the_two_agreed() {
	let path = || "a.txt".to_string();
	// the two agree: nothing, but noted the first time
	assert_eq!(decide(Some("x"), Some("x"), Some(Some("x"))), vec![]);
	assert_eq!(decide(Some("x"), Some("x"), None), vec![Act::Agree(path(), Some("x".into()))]);
	// only this machine moved on: made, changed, deleted
	assert_eq!(decide(Some("x"), None, None), vec![Act::Enter(path(), file("x"))]);
	assert_eq!(decide(Some("y"), Some("x"), Some(Some("x"))), vec![Act::Enter(path(), file("y"))]);
	assert_eq!(decide(None, Some("x"), Some(Some("x"))), vec![Act::Leave(path())]);
	// only the manifest moved on: made, changed, deleted elsewhere
	assert_eq!(decide(None, Some("x"), None), vec![Act::Fetch(path(), entry("x"))]);
	assert_eq!(decide(Some("x"), Some("y"), Some(Some("x"))), vec![Act::Fetch(path(), entry("y"))]);
	assert_eq!(decide(Some("x"), None, Some(Some("x"))), vec![Act::Trash(path())]);
	// both moved on: both are kept; a deletion never beats a change
	assert_eq!(decide(Some("y"), Some("z"), Some(Some("x"))), vec![Act::Both(path(), entry("z"))]);
	assert_eq!(decide(Some("y"), Some("z"), None), vec![Act::Both(path(), entry("z"))]);
	assert_eq!(decide(None, Some("z"), Some(Some("x"))), vec![Act::Fetch(path(), entry("z"))]);
	assert_eq!(decide(Some("y"), None, Some(Some("x"))), vec![Act::Enter(path(), file("y"))]);
	// gone on both sides: agreed absent
	assert_eq!(decide(None, None, Some(Some("x"))), vec![Act::Agree(path(), None)]);
}

#[test]
fn a_file_kept_beside_another_machines_says_whose_it_is() {
	assert_eq!(kept_name("hero.png", "Mac"), "hero (from Mac).png");
	assert_eq!(kept_name("press/kit/hero.final.png", "Mac"), "press/kit/hero.final (from Mac).png");
	assert_eq!(kept_name("notes/README", "Mac"), "notes/README (from Mac)");
}

fn write(root: &Path, path: &str, bytes: &[u8]) {
	let file = root.join("assets").join(path);
	fs::create_dir_all(file.parent().expect("a folder")).expect("the folder");
	fs::write(file, bytes).expect("written");
}

fn read(root: &Path, path: &str) -> Option<Vec<u8>> {
	fs::read(root.join("assets").join(path)).ok()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_projects_files_are_the_same_on_both_machines() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	for scratch in [&mac, &laptop] {
		start(scratch.core.clone());
	}
	// larger than one part would be too slow here; three files, one in a folder, one empty
	let picture: Vec<u8> = (0..200_000u32).map(|n| (n % 241) as u8).collect();
	write(&mac.root, "launch/hero.png", &picture);
	write(&mac.root, "launch/press/kit.txt", b"the press kit");
	write(&mac.root, "launch/empty.txt", b"");
	mac.core.sync.files.touched("launch");
	let root = laptop.root.clone();
	let expected = picture.clone();
	until("the files arrive", || {
		read(&root, "launch/hero.png").as_ref() == Some(&expected)
			&& read(&root, "launch/press/kit.txt").as_deref() == Some(&b"the press kit"[..])
			&& read(&root, "launch/empty.txt").is_some()
	})
	.await;

	// changed on the laptop, it changes on the Mac; deleted on the Mac, it goes to the laptop's trash
	write(&laptop.root, "launch/press/kit.txt", b"the press kit, second draft");
	laptop.core.sync.files.touched("launch");
	let root = mac.root.clone();
	until("the change arrives", || read(&root, "launch/press/kit.txt").as_deref() == Some(&b"the press kit, second draft"[..])).await;
	fs::remove_file(mac.root.join("assets/launch/hero.png")).expect("removed");
	mac.core.sync.files.touched("launch");
	let root = laptop.root.clone();
	until("the deletion arrives", || read(&root, "launch/hero.png").is_none()).await;
	let trashed =
		fs::read_dir(laptop.root.join(".zc/trash")).expect("the trash").flatten().any(|entry| entry.file_name().to_string_lossy().ends_with("hero.png"));
	assert!(trashed, "in the trash, not gone");
	// nothing half fetched is left lying about
	let stray: Vec<String> = fs::read_dir(laptop.root.join("assets/launch"))
		.expect("the folder")
		.flatten()
		.filter_map(|e| e.file_name().to_str().map(str::to_string))
		.filter(|name| name.starts_with('.'))
		.collect();
	assert!(stray.is_empty(), "{stray:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_path_changed_on_both_machines_keeps_both_files() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	for scratch in [&mac, &laptop] {
		start(scratch.core.clone());
	}
	write(&mac.root, "launch/plan.txt", b"the plan");
	mac.core.sync.files.touched("launch");
	let root = laptop.root.clone();
	until("the file arrives", || read(&root, "launch/plan.txt").is_some()).await;
	let (a, b) = (mac.core.clone(), laptop.core.clone());
	until("both are in step", || a.sync.status(&a)["state"] == "in-sync" && b.sync.status(&b)["state"] == "in-sync").await;

	// the laptop goes off line; both change the file
	call(&laptop.core, "sync.set", json!({ "on": false })).await;
	write(&laptop.root, "launch/plan.txt", b"the plan, as the laptop has it");
	write(&mac.root, "launch/plan.txt", b"the plan, as the Mac has it");
	mac.core.sync.files.touched("launch");
	let core = mac.core.clone();
	until("the Mac's is sent", || core.sync.status(&core)["state"] == "in-sync").await;
	tokio::time::sleep(Duration::from_millis(900)).await;
	call(&laptop.core, "sync.set", json!({ "on": true })).await;
	laptop.core.sync.files.touched("launch");

	let root = laptop.root.clone();
	until("the laptop has both", || {
		read(&root, "launch/plan.txt").as_deref() == Some(&b"the plan, as the Mac has it"[..])
			&& read(&root, "launch/plan (from Laptop).txt").as_deref() == Some(&b"the plan, as the laptop has it"[..])
	})
	.await;
	let root = mac.root.clone();
	until("and so has the Mac", || {
		read(&root, "launch/plan (from Laptop).txt").as_deref() == Some(&b"the plan, as the laptop has it"[..])
			&& read(&root, "launch/plan.txt").as_deref() == Some(&b"the plan, as the Mac has it"[..])
	})
	.await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_large_file_stays_where_it_was_made_until_it_is_asked_for() {
	let run = cloud().await;
	let mac = machine(&run, "Mac", None).await;
	let laptop = machine(&run, "Laptop", Some(&mac.core.deck.id)).await;
	for scratch in [&mac, &laptop] {
		// "large" is anything over a thousand bytes, for the test
		call(&scratch.core, "sync.set", json!({ "large": 1000 })).await;
		start(scratch.core.clone());
	}
	let film: Vec<u8> = (0..50_000u32).map(|n| (n % 239) as u8).collect();
	write(&mac.root, "launch/film.mov", &film);
	write(&mac.root, "launch/note.txt", b"small");
	mac.core.sync.files.touched("launch");
	let root = laptop.root.clone();
	until("the small file arrives", || read(&root, "launch/note.txt").is_some()).await;
	let core = laptop.core.clone();
	until("the large one is listed as waiting", || core.sync.status(&core)["files"].to_string().contains("#asset/launch/film.mov")).await;
	assert!(read(&laptop.root, "launch/film.mov").is_none());
	let name = fingerprint(&mac.root.join("assets/launch/film.mov")).expect("its fingerprint");
	assert_eq!(run.cloud.blobs.size(&run.account, &name), None, "its bytes have not left the Mac");

	let asked = call(&laptop.core, "sync.fetch", json!({ "url": "#asset/launch/film.mov" })).await;
	assert_eq!(asked["size"], 50_000);
	let root = laptop.root.clone();
	let expected = film.clone();
	until("it arrives once asked for", || read(&root, "launch/film.mov").as_ref() == Some(&expected)).await;
	let core = laptop.core.clone();
	until("and no longer waits", || core.sync.status(&core)["files"] == json!([])).await;
	assert!(laptop.core.call("sync.fetch", json!({ "url": "#asset/launch/nothing.mov" }), laptop.core.person()).await.is_err());
}
