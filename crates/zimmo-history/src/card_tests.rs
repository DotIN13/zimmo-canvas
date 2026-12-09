//! What a card's history must do, case by case.

use super::*;
use serde_json::json;

fn by(who: &str, turn: Option<&str>, time: u64) -> Meta {
	Meta { caller: json!({ "kind": if who == "you" { "person" } else { "agent" }, "id": who }), turn: turn.map(str::to_string), time, ..Meta::default() }
}

fn texts(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
	pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

fn set(pairs: &[(&str, Option<&str>)]) -> BTreeMap<String, Option<String>> {
	pairs.iter().map(|(k, v)| (k.to_string(), v.map(str::to_string))).collect()
}

fn keys(value: Value) -> Map<String, Value> {
	value.as_object().unwrap().clone()
}

fn card() -> CardHistory {
	CardHistory::create(
		&texts(&[("index.html", "<h1>Pricing</h1>\n<p>Solo</p>\n"), ("style.css", "h1 { color: red }\n")]),
		&keys(json!({ "plan": "Solo", "seats": 1 })),
		&by("ada", Some("u1"), 1_000),
	)
	.unwrap()
}

#[test]
fn code_and_state_share_one_history() {
	let mut card = card();
	let changed =
		card.set_files(&set(&[("index.html", Some("<h1>Pricing</h1>\n<p>Team earns most</p>\n<p>at 12 seats</p>\n"))]), &by("ada", Some("u2"), 2_000)).unwrap();
	assert_eq!(changed, vec![FileChange { path: "index.html".into(), added: 2, removed: 1 }]);
	card.set_state(&keys(json!({ "plan": "Team", "seats": 12.0 })), &[], &by("you", None, 3_000)).unwrap();

	let kinds: Vec<String> = card.revisions(10, None).iter().map(|r| r.kind.clone()).collect();
	assert_eq!(kinds, vec!["state", "code", "created"]);
	assert_eq!(card.revisions(10, Some("code")).len(), 2);
	assert_eq!(card.revisions(10, Some("state"))[0].details.as_ref().unwrap()["keys"], json!(["plan", "seats"]));
	assert_eq!(card.revisions(10, Some("code"))[0].details.as_ref().unwrap()["files"][0]["added"], 2);
	assert_eq!(card.state()["seats"], 12);
	assert_ne!(card.version(), card.code_version(), "a state change is not new code");
}

#[test]
fn the_same_text_again_is_not_a_change() {
	let mut card = card();
	assert!(card.set_files(&set(&[("style.css", Some("h1 { color: red }\n"))]), &by("ada", Some("u2"), 2_000)).unwrap().is_empty());
	assert!(card.set_state(&keys(json!({ "plan": "Solo" })), &[], &by("you", None, 3_000)).unwrap().is_empty());
	assert_eq!(card.revisions(10, None).len(), 1);
}

#[test]
fn the_code_goes_back_and_the_state_stays_or_the_other_way_round() {
	let mut card = card();
	let made = card.version();
	card.set_files(&set(&[("index.html", Some("<h1>New</h1>\n")), ("chart.js", Some("draw()\n")), ("style.css", None)]), &by("ada", Some("u2"), 2_000))
		.unwrap();
	card.set_state(&keys(json!({ "plan": "Team" })), &["seats".to_string()], &by("you", None, 3_000)).unwrap();
	assert_eq!(card.files().keys().collect::<Vec<_>>(), vec!["chart.js", "index.html"]);

	let (files, keys_changed) = card.restore(&made, Include::Code, &by("you", None, 4_000)).unwrap();
	assert_eq!(files.len(), 3);
	assert!(keys_changed.is_empty());
	assert_eq!(card.files(), texts(&[("index.html", "<h1>Pricing</h1>\n<p>Solo</p>\n"), ("style.css", "h1 { color: red }\n")]));
	assert_eq!(card.state(), keys(json!({ "plan": "Team" })));

	card.restore(&made, Include::State, &by("you", None, 5_000)).unwrap();
	assert_eq!(card.state(), keys(json!({ "plan": "Solo", "seats": 1 })));
	let (then_files, then_state) = card.state_at(&made).unwrap();
	assert_eq!((then_files.len(), then_state.len()), (2, 2));
}

#[test]
fn undoing_a_turn_takes_back_its_code_and_keeps_what_changed_since() {
	let mut card = card();
	card.set_files(&set(&[("index.html", Some("<h1>By Bo</h1>\n")), ("chart.js", Some("draw()\n"))]), &by("bo", Some("b1"), 2_000)).unwrap();
	card.set_state(&keys(json!({ "plan": "Team" })), &[], &by("bo", Some("b1"), 2_500)).unwrap();
	card.set_state(&keys(json!({ "plan": "Business" })), &[], &by("you", None, 3_000)).unwrap();

	let (files, keys_changed, clashes) = card.undo_turn("bo", "b1", &by("you", None, 4_000)).unwrap();
	assert_eq!(files.len(), 2);
	assert!(keys_changed.is_empty());
	assert_eq!(card.files()["index.html"], "<h1>Pricing</h1>\n<p>Solo</p>\n");
	assert!(!card.files().contains_key("chart.js"));
	assert_eq!(card.state()["plan"], "Business");
	assert_eq!(clashes, vec!["state plan was changed since and is kept"]);
}

#[test]
fn it_reads_back_from_its_file_with_a_note_on_whether_it_started() {
	let mut card = card();
	let version = card.code_version();
	card.note(&version, "started", json!("failed"), 2_000).unwrap();
	card.label(&version, "First draft", 2_500).unwrap();
	let mut file = card.snapshot();
	card.set_state(&keys(json!({ "seats": 3 })), &[], &by("you", None, 3_000)).unwrap();
	file.extend(card.save().unwrap());

	let again = CardHistory::load(&file).unwrap();
	assert_eq!(again.state()["seats"], 3);
	let first = again.revisions(10, Some("code")).pop().unwrap();
	assert_eq!(first.details.as_ref().unwrap()["started"], "failed");
	assert_eq!(first.label.as_deref(), Some("First draft"));
	assert_eq!(again.revisions(10, None).len(), 2);
}

#[test]
fn two_machines_editing_one_file_merge_line_by_line() {
	let mut here = card();
	let mut there = CardHistory::load(&here.snapshot()).unwrap();
	here.set_files(&set(&[("index.html", Some("<h1>Pricing, here</h1>\n<p>Solo</p>\n"))]), &by("you", None, 2_000)).unwrap();
	there.set_files(&set(&[("index.html", Some("<h1>Pricing</h1>\n<p>Solo</p>\n<p>added there</p>\n"))]), &by("ada", Some("u2"), 2_000)).unwrap();
	let (to_there, to_here) = (here.updates_since(Some(&there.have())).unwrap(), there.updates_since(Some(&here.have())).unwrap());
	there.import(&to_there).unwrap();
	here.import(&to_here).unwrap();
	assert_eq!(here.files(), there.files());
	assert_eq!(here.files()["index.html"], "<h1>Pricing, here</h1>\n<p>Solo</p>\n<p>added there</p>\n");
}

#[test]
fn lines_are_counted_as_a_reader_would() {
	assert_eq!(lines_changed("a\nb\nc\n", "a\nb\nc\n"), (0, 0));
	assert_eq!(lines_changed("a\nb\nc\n", "a\nx\nc\nd\n"), (2, 1));
	assert_eq!(lines_changed("", "one\ntwo\n"), (2, 0));
}
