//! Grouping, order, aligning, distributing, nudging and removing.

use crate::desk::{Desk, NONE, boxes};
use serde_json::{Value, json};

fn select(desk: &mut Desk, ids: &[&str]) {
	desk.command("select", json!({ "ids": ids })).unwrap();
}

#[test]
fn group_and_ungroup_keep_everything_where_it_is() {
	let mut desk = Desk::editing(boxes());
	let before = desk.file();
	let places_before = (desk.bounds("b"), desk.bounds("c"));
	select(&mut desk, &["c", "b"]);
	let answer = desk.command("group", json!({})).unwrap();
	let group = answer["id"].as_str().unwrap().to_string();
	assert_eq!(desk.selection(), [group.as_str()]);
	assert_eq!(desk.ids(None), ["a", group.as_str(), "page"], "the group takes the place of the frontmost of them");
	assert_eq!(desk.ids(Some(&group)), ["b", "c"], "in the order they were drawn");
	assert_eq!((desk.number(&group, "x"), desk.number(&group, "y")), (200.0, 0.0));
	assert_eq!((desk.number("c", "x"), desk.number("c", "y")), (200.0, 300.0), "counted from the group's corner now");
	assert_eq!((desk.bounds("b"), desk.bounds("c")), places_before, "and nothing moved on the canvas");
	assert_eq!(desk.changes, 1);
	let freed = desk.command("ungroup", json!({})).unwrap();
	assert_eq!(freed, json!({ "ids": ["b", "c"] }));
	assert_eq!(desk.selection(), ["b", "c"]);
	assert_eq!(desk.file(), before);
	assert_eq!(desk.changes, 2);
}

#[test]
fn a_group_inside_a_frame_is_made_in_the_frame() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["in", "title"]);
	let group = desk.command("group", json!({})).unwrap()["id"].as_str().unwrap().to_string();
	assert_eq!(desk.ids(Some("page")), [group.as_str()]);
	assert_eq!((desk.number(&group, "x"), desk.number(&group, "y")), (20.0, 20.0));
	assert_eq!(desk.bounds("in").y, 420.0);
	// presses still pick inside the page: the group is one press away
	desk.click(700.0, 700.0, NONE);
	desk.double_click(50.0, 450.0);
	assert_eq!(desk.selection(), [group.as_str()]);
}

#[test]
fn what_cannot_be_grouped_or_ungrouped_says_why() {
	let mut desk = Desk::editing(boxes());
	assert_eq!(desk.command("group", json!({})).unwrap_err(), "Select something to group");
	select(&mut desk, &["a", "in"]);
	assert_eq!(desk.command("group", json!({})).unwrap_err(), "Select items that are in the same frame");
	select(&mut desk, &["a"]);
	assert_eq!(desk.command("ungroup", json!({})).unwrap_err(), "Select a group or a frame with things in it");
	assert_eq!(desk.changes, 0);
}

#[test]
fn ungrouping_a_frame_frees_what_is_in_it_where_it_is() {
	let mut desk = Desk::editing(boxes());
	let inner = desk.bounds("in");
	select(&mut desk, &["page"]);
	desk.command("ungroup", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["a", "b", "c", "in", "title"]);
	assert_eq!((desk.number("in", "x"), desk.number("in", "y")), (20.0, 420.0));
	assert_eq!(desk.bounds("in"), inner);
	assert!(!desk.has("page"));
}

#[test]
fn two_groups_ungrouped_at_once_each_free_their_own_in_place() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"group","id":"g1","x":0,"y":0,"children":[{"type":"rectangle","id":"p","x":0,"y":0,"width":10,"height":10},{"type":"rectangle","id":"q","x":20,"y":0,"width":10,"height":10}]},
		{"type":"rectangle","id":"between","x":100,"y":0,"width":10,"height":10},
		{"type":"group","id":"g2","x":200,"y":0,"children":[{"type":"rectangle","id":"r","x":0,"y":0,"width":10,"height":10}]}
	]}));
	select(&mut desk, &["g1", "g2"]);
	desk.command("ungroup", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["p", "q", "between", "r"]);
	assert_eq!(desk.selection(), ["p", "q", "r"]);
	assert_eq!((desk.number("q", "x"), desk.number("r", "x")), (20.0, 200.0));
}

#[test]
fn order_goes_one_step_or_all_the_way() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["a"]);
	desk.command("bring-to-front", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["b", "c", "page", "a"]);
	desk.command("send-backward", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["b", "c", "a", "page"]);
	desk.command("send-to-back", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["a", "b", "c", "page"]);
	desk.command("bring-forward", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["b", "a", "c", "page"]);
	// at the back already, a step back is no change at all
	select(&mut desk, &["b"]);
	let changes = desk.changes;
	desk.command("send-backward", json!({})).unwrap();
	assert_eq!(desk.changes, changes);
}

#[test]
fn neighbours_in_the_selection_keep_their_order() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["a", "b"]);
	desk.command("bring-forward", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["c", "a", "b", "page"]);
	desk.command("bring-to-front", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["c", "page", "a", "b"]);
	desk.command("send-to-back", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["a", "b", "c", "page"]);
	// items of different parents each move among their own siblings
	select(&mut desk, &["a", "in"]);
	desk.command("bring-to-front", json!({})).unwrap();
	assert_eq!(desk.ids(None), ["b", "c", "page", "a"]);
	assert_eq!(desk.ids(Some("page")), ["title", "in"]);
}

#[test]
fn several_items_align_to_the_box_round_them() {
	// a is (0, 0) 100 by 100, c is (400, 300) 50 by 50: the box round them is (0, 0) to (450, 350)
	let cases = [
		("align-left", "c", "x", 0.0),
		("align-center", "c", "x", 200.0),
		("align-right", "a", "x", 350.0),
		("align-top", "c", "y", 0.0),
		("align-middle", "c", "y", 150.0),
		("align-bottom", "a", "y", 250.0),
	];
	for (name, id, key, wanted) in cases {
		let mut desk = Desk::editing(boxes());
		select(&mut desk, &["a", "c"]);
		desk.command(name, json!({})).unwrap();
		assert_eq!(desk.number(id, key), wanted, "{name}");
		assert_eq!(desk.changes, 1, "{name}");
	}
}

#[test]
fn one_item_aligns_to_the_frame_it_is_in() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["in"]);
	desk.command("align-right", json!({})).unwrap();
	desk.command("align-middle", json!({})).unwrap();
	assert_eq!((desk.number("in", "x"), desk.number("in", "y")), (240.0, 120.0));
	select(&mut desk, &["a"]);
	assert!(desk.command("align-left", json!({})).is_err(), "at the top level there is nothing to align one item to");
}

#[test]
fn distribute_makes_the_gaps_the_same() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"rectangle","id":"a","x":0,"y":0,"width":100,"height":100},
		{"type":"rectangle","id":"b","x":110,"y":40,"width":50,"height":50},
		{"type":"rectangle","id":"c","x":400,"y":300,"width":100,"height":100}
	]}));
	select(&mut desk, &["a", "b", "c"]);
	desk.command("distribute-horizontal", json!({})).unwrap();
	// 500 across, 250 of it filled: two gaps of 125
	assert_eq!((desk.number("a", "x"), desk.number("b", "x"), desk.number("c", "x")), (0.0, 225.0, 400.0));
	desk.command("distribute-vertical", json!({})).unwrap();
	assert_eq!((desk.number("a", "y"), desk.number("b", "y"), desk.number("c", "y")), (0.0, 175.0, 300.0));
	select(&mut desk, &["a", "b"]);
	assert!(desk.command("distribute-horizontal", json!({})).is_err(), "two items have one gap");
}

#[test]
fn nudge_moves_the_selection_by_a_step() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["a", "page", "in"]);
	desk.command("nudge", json!({ "x": 5, "y": -3 })).unwrap();
	assert_eq!((desk.number("a", "x"), desk.number("a", "y")), (5.0, -3.0));
	assert_eq!((desk.number("page", "x"), desk.number("page", "y")), (5.0, 397.0));
	assert_eq!((desk.number("in", "x"), desk.number("in", "y")), (20.0, 20.0), "what is inside a moved frame moves with it, not twice");
}

#[test]
fn what_a_row_places_is_not_moved_by_aligning_or_nudging() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"row","x":100,"y":100,"width":400,"height":100,"gap":10,"children":[
			{"type":"rectangle","id":"one","width":80,"height":80},
			{"type":"rectangle","id":"two","width":80,"height":40}
		]}
	]}));
	select(&mut desk, &["one", "two"]);
	desk.command("nudge", json!({ "x": 5 })).unwrap();
	desk.command("align-bottom", json!({})).unwrap();
	assert_eq!((desk.field("one", "x"), desk.field("two", "y")), (Value::Null, Value::Null));
	assert_eq!(desk.changes, 0);
}

#[test]
fn delete_removes_the_selection_and_what_is_in_it() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["page", "in", "c"]);
	assert_eq!(desk.command("delete", json!({})).unwrap(), json!({ "removed": 2 }), "what is inside a removed frame goes with it, not on its own");
	assert_eq!(desk.ids(None), ["a", "b"]);
	assert!(desk.selection().is_empty());
	assert_eq!(desk.changes, 1);
}

#[test]
fn deleting_the_frame_gone_into_leaves_it() {
	let mut desk = Desk::editing(boxes());
	// two presses on the page's own ground go into it and leave it selected
	desk.double_click(250.0, 650.0);
	assert_eq!(desk.selection(), ["page"]);
	assert!(desk.take_events().contains(&crate::Event::Entered(Some("page".into()))));
	desk.command("delete", json!({})).unwrap();
	assert!(desk.take_events().contains(&crate::Event::Entered(None)));
	assert_eq!(desk.ids(None), ["a", "b", "c"]);
	desk.click(50.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["a"]);
}
