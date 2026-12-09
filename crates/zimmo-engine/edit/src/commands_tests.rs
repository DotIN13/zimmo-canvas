//! Commands by name.

use crate::desk::{Desk, META, NONE, boxes};
use crate::{Event, Step};
use serde_json::{Value, json};

#[test]
fn every_command_has_a_name_and_an_unknown_one_says_so() {
	let names = [
		"delete",
		"duplicate",
		"group",
		"ungroup",
		"bring-forward",
		"send-backward",
		"bring-to-front",
		"send-to-back",
		"align-left",
		"align-center",
		"align-right",
		"align-top",
		"align-middle",
		"align-bottom",
		"distribute-horizontal",
		"distribute-vertical",
		"nudge",
		"select-all",
		"select",
		"copy",
		"cut",
		"paste",
		"insert",
		"set",
		"link",
		"unlink",
		"zoom-fit",
		"zoom-selection",
		"zoom-100",
		"zoom-in",
		"zoom-out",
		"undo",
		"redo",
		"enter",
		"escape",
		"open",
	];
	for name in names {
		let mut desk = Desk::editing(boxes());
		// with nothing selected and nothing said, a command may have nothing to do, but it is known
		if let Err(why) = desk.command(name, json!({})) {
			assert!(!why.contains("no command"), "{name}: {why}");
		}
	}
	let mut desk = Desk::editing(boxes());
	assert_eq!(desk.command("fly", json!({})).unwrap_err(), "There is no command named fly");
}

#[test]
fn a_command_s_outcome_is_the_editor_s_like_any_other() {
	let mut desk = Desk::editing(boxes());
	desk.take_events();
	desk.command("select", json!({ "ids": ["b"] })).unwrap();
	assert_eq!(desk.take_events(), [Event::Selection(vec!["b".into()])], "the shell hears of the selection as after a press");
	desk.command("nudge", json!({ "x": 10 })).unwrap();
	assert_eq!((desk.number("b", "x"), desk.changes), (210.0, 1));
}

#[test]
fn set_changes_fields_on_the_selection_or_on_the_items_named() {
	let mut desk = Desk::editing(boxes());
	desk.command("select", json!({ "ids": ["a", "b"] })).unwrap();
	let answer = desk.command("set", json!({ "fields": { "fill": "#123456", "cornerRadius": 8 } })).unwrap();
	assert_eq!(answer, json!({ "changed": 4 }));
	assert_eq!((desk.field("a", "fill"), desk.field("b", "cornerRadius")), (json!("#123456"), json!(8)));
	assert_eq!(desk.changes, 1, "one change, however many fields and items");
	// a null takes a field away; items can be named whatever is selected
	desk.command("set", json!({ "fields": { "fill": null, "width": 40.0 }, "ids": ["c", "nobody"] })).unwrap();
	assert_eq!((desk.field("c", "fill"), desk.field("c", "width")), (Value::Null, json!(40)));
	assert_eq!(desk.field("a", "fill"), json!("#123456"));
	desk.undo();
	assert_eq!(desk.field("c", "fill"), json!("#00f"));
}

#[test]
fn set_refuses_what_is_not_a_field() {
	let mut desk = Desk::editing(boxes());
	desk.command("select", json!({ "ids": ["a"] })).unwrap();
	assert_eq!(desk.command("set", json!({ "fields": { "id": "z" } })).unwrap_err(), "id is not a field that can be set");
	assert!(desk.command("set", json!({ "fields": { "children": [] } })).is_err());
	assert!(desk.command("set", json!({ "fields": { "type": null } })).is_err());
	assert!(desk.command("set", json!({})).is_err());
	assert_eq!(desk.changes, 0);
}

#[test]
fn select_and_select_all() {
	let mut desk = Desk::editing(boxes());
	assert_eq!(desk.command("select-all", json!({})).unwrap(), json!({ "ids": ["a", "b", "c", "page"] }));
	// selecting something inside a frame goes into the frame: its siblings are a press away
	desk.take_events();
	desk.command("select", json!({ "ids": ["in"] })).unwrap();
	assert!(desk.take_events().contains(&Event::Entered(Some("page".into()))));
	desk.click(120.0, 430.0, NONE);
	assert_eq!(desk.selection(), ["title"]);
	// selecting nothing comes back out
	desk.command("select", json!({ "ids": [] })).unwrap();
	assert!(desk.take_events().contains(&Event::Entered(None)));
	assert!(desk.command("select", json!({})).is_err());
}

#[test]
fn undo_and_redo_ask_the_history() {
	let mut desk = Desk::editing(boxes());
	desk.command("undo", json!({})).unwrap();
	desk.command("redo", json!({})).unwrap();
	assert_eq!(desk.steps, [Step::Undo, Step::Redo]);
	assert_eq!(desk.changes, 0);
}

#[test]
fn open_asks_for_the_selected_card_in_a_window() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"card","id":"pricing","url":"cards/pricing/index.html","x":0,"y":0,"width":200,"height":100},
		{"type":"rectangle","id":"plain","x":300,"y":0,"width":100,"height":100}
	]}));
	assert!(desk.command("open", json!({})).is_err());
	desk.click(100.0, 50.0, NONE);
	desk.take_events();
	assert_eq!(desk.command("open", json!({})).unwrap(), json!({ "url": "#card/pricing" }));
	assert!(desk.take_events().contains(&Event::Open("#card/pricing".into())));
	assert!(desk.command("open", json!({ "item": "plain" })).is_err(), "only a card or an app opens");
}

#[test]
fn a_command_that_edits_waits_for_the_drag_in_hand() {
	let mut desk = Desk::editing(boxes());
	desk.down(50.0, 50.0, META);
	desk.move_to(50.0, 150.0, META);
	assert_eq!(desk.command("delete", json!({})).unwrap_err(), "A gesture is in progress");
	// the view can still move, and Escape still works
	assert!(desk.command("zoom-in", json!({})).is_ok());
	desk.command("escape", json!({})).unwrap();
	assert_eq!(desk.gesture(), "none");
	assert_eq!(desk.number("a", "y"), 0.0);
}

#[test]
fn enter_and_escape_by_name_do_what_the_keys_do() {
	let mut desk = Desk::editing(boxes());
	desk.command("select", json!({ "ids": ["page"] })).unwrap();
	desk.command("enter", json!({})).unwrap();
	assert_eq!(desk.selection(), ["in", "title"]);
	desk.command("escape", json!({})).unwrap();
	assert_eq!(desk.selection(), ["page"]);
	let mut browsing = Desk::new(boxes());
	assert!(browsing.command("enter", json!({})).is_err());
}
