//! Duplicate, copy, cut, paste and insert.

use crate::Camera;
use crate::desk::{Desk, NONE, SHIFT, boxes};
use serde_json::{Value, json};

fn select(desk: &mut Desk, ids: &[&str]) {
	desk.command("select", json!({ "ids": ids })).unwrap();
}

fn made(answer: &Value) -> Vec<String> {
	answer["ids"].as_array().unwrap().iter().map(|id| id.as_str().unwrap().to_string()).collect()
}

#[test]
fn copy_answers_the_items_as_the_file_has_them() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["page", "b"]);
	let copied = desk.command("copy", json!({})).unwrap();
	assert_eq!(copied["canvas"], json!("desk"));
	assert_eq!(copied["parent"], Value::Null);
	assert_eq!(copied["box"], json!([0.0, 0.0, 300.0, 700.0]), "the box round them, where they are");
	let items = copied["items"].as_array().unwrap();
	assert_eq!(items.len(), 2);
	assert_eq!(items[0], json!({"type":"rectangle","id":"b","x":200,"y":0,"width":100,"height":100,"fill":"#0f0"}), "in drawing order, whole");
	assert_eq!(items[1]["children"][1]["content"], json!("Title"), "a frame with everything in it");
	assert_eq!(desk.changes, 0, "copying changes nothing");
	assert_eq!(desk.selection(), ["page", "b"]);
}

#[test]
fn copy_works_in_browse_mode_too_and_with_nothing_selected_answers_nothing() {
	let mut desk = Desk::new(boxes());
	assert_eq!(desk.command("copy", json!({})).unwrap()["items"], json!([]));
}

#[test]
fn paste_at_a_point_puts_their_middle_there_with_ids_of_their_own() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["a", "b"]);
	let mut copied = desk.command("copy", json!({})).unwrap();
	// the box round a and b is (0, 0) to (300, 100): its middle is (150, 50)
	copied["x"] = json!(650);
	copied["y"] = json!(250);
	let answer = desk.command("paste", copied).unwrap();
	let ids = made(&answer);
	assert_eq!(ids.len(), 2);
	assert!(ids.iter().all(|id| !["a", "b", "c", "page"].contains(&id.as_str())));
	assert_eq!(desk.frame(&ids[0]), (500.0, 200.0, 100.0, 100.0));
	assert_eq!(desk.frame(&ids[1]), (700.0, 200.0, 100.0, 100.0));
	assert_eq!(desk.ids(None), ["a", "b", "c", "page", ids[0].as_str(), ids[1].as_str()], "pasted in front of everything");
	assert_eq!(desk.selection(), [ids[0].as_str(), ids[1].as_str()]);
	assert_eq!(desk.changes, 1);
	desk.undo();
	assert_eq!(desk.ids(None), ["a", "b", "c", "page"]);
}

#[test]
fn pasted_where_it_was_copied_a_copy_steps_aside() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["c"]);
	let copied = desk.command("copy", json!({})).unwrap();
	let first = made(&desk.command("paste", copied.clone()).unwrap());
	assert_eq!(desk.frame(&first[0]), (420.0, 320.0, 50.0, 50.0));
	// with nothing selected it still lands beside the original
	select(&mut desk, &[]);
	let second = made(&desk.command("paste", copied).unwrap());
	assert_eq!(desk.frame(&second[0]), (420.0, 320.0, 50.0, 50.0));
}

#[test]
fn pasted_from_another_canvas_it_lands_in_the_middle_of_the_view() {
	let mut desk = Desk::editing(boxes());
	desk.camera = Camera { x: 1000.0, y: 2000.0, zoom: 2.0 };
	let from_elsewhere = json!({ "canvas": "other", "parent": null, "items": [{"type":"ellipse","id":"a","x":10,"y":10,"width":40,"height":20}] });
	let ids = made(&desk.command("paste", from_elsewhere).unwrap());
	assert_ne!(ids[0], "a", "an id the canvas already has is not taken twice");
	// the view is 500 by 400 of canvas from (1000, 2000): its middle is (1250, 2200)
	assert_eq!(desk.frame(&ids[0]), (1230.0, 2190.0, 40.0, 20.0));
	assert_eq!(desk.field(&ids[0], "type"), json!("ellipse"));
}

#[test]
fn pasted_with_a_frame_selected_it_goes_into_the_frame() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["c"]);
	let copied = desk.command("copy", json!({})).unwrap();
	select(&mut desk, &["page"]);
	let ids = made(&desk.command("paste", copied).unwrap());
	assert_eq!(desk.ids(Some("page")), ["in", "title", ids[0].as_str()]);
	assert_eq!(desk.frame(&ids[0]), (16.0, 16.0, 50.0, 50.0), "a little in from the frame's corner");
	// and what is pasted next, with the copy selected, goes beside it in the same frame
	let again = made(&desk.command("paste", json!({ "items": [{"type":"rectangle","x":0,"y":0,"width":10,"height":10}], "x": 150, "y": 550 })).unwrap());
	assert_eq!(desk.ids(Some("page")).len(), 4);
	assert_eq!(desk.frame(&again[0]), (145.0, 145.0, 10.0, 10.0), "the point is on the canvas; the place is counted from the frame");
}

#[test]
fn a_frame_is_pasted_with_everything_in_it_under_new_ids() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["page"]);
	let copied = desk.command("copy", json!({})).unwrap();
	select(&mut desk, &[]);
	let ids = made(&desk.command("paste", copied).unwrap());
	let inside = desk.ids(Some(&ids[0]));
	assert_eq!(inside.len(), 2);
	assert!(inside.iter().all(|id| id != "in" && id != "title"));
	assert_eq!(desk.field(&inside[1], "content"), json!("Title"));
	assert_eq!(desk.ids(Some("page")), ["in", "title"]);
}

#[test]
fn what_is_not_items_cannot_be_pasted() {
	let mut desk = Desk::editing(boxes());
	assert!(desk.command("paste", json!({})).is_err());
	assert!(desk.command("paste", json!({ "items": [] })).is_err());
	assert!(desk.command("paste", json!({ "items": [{ "x": 1 }] })).is_err());
	assert!(desk.command("paste", json!({ "items": "words" })).is_err());
	assert_eq!(desk.changes, 0);
}

#[test]
fn cut_answers_what_copy_would_and_removes_it() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.click(250.0, 50.0, SHIFT);
	let cut = desk.command("cut", json!({})).unwrap();
	assert_eq!(cut["items"].as_array().unwrap().len(), 2);
	assert_eq!(desk.ids(None), ["c", "page"]);
	assert_eq!(desk.changes, 1);
	// pasted back at the middle of where they were, they are where they were
	let mut back = cut.clone();
	back["x"] = json!(150);
	back["y"] = json!(50);
	let ids = made(&desk.command("paste", back).unwrap());
	assert_eq!(desk.frame(&ids[0]), (0.0, 0.0, 100.0, 100.0));
	assert_eq!(desk.frame(&ids[1]), (200.0, 0.0, 100.0, 100.0));
}

#[test]
fn duplicate_puts_a_copy_beside_each_original() {
	let mut desk = Desk::editing(boxes());
	select(&mut desk, &["a", "page"]);
	let ids = made(&desk.command("duplicate", json!({})).unwrap());
	assert_eq!(desk.ids(None), ["a", ids[0].as_str(), "b", "c", "page", ids[1].as_str()]);
	assert_eq!(desk.frame(&ids[0]), (20.0, 20.0, 100.0, 100.0));
	assert_eq!((desk.number(&ids[1], "x"), desk.number(&ids[1], "y")), (20.0, 420.0));
	assert_eq!(desk.ids(Some(&ids[1])).len(), 2);
	assert_eq!(desk.selection(), [ids[0].as_str(), ids[1].as_str()]);
	assert_eq!(desk.changes, 1);
	select(&mut desk, &[]);
	assert!(desk.command("duplicate", json!({})).is_err());
}

#[test]
fn a_copy_of_a_component_is_an_instance_of_it() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"button","reusable":true,"x":0,"y":0,"width":100,"height":40,"layout":"none","children":[{"type":"text","id":"label","content":"OK"}]}
	]}));
	select(&mut desk, &["button"]);
	let ids = made(&desk.command("duplicate", json!({})).unwrap());
	assert_eq!((desk.field(&ids[0], "type"), desk.field(&ids[0], "ref")), (json!("ref"), json!("button")));
	assert_eq!(desk.bounds(&ids[0]).w, 100.0, "drawn as the component is");
	// a copy of the instance is another instance
	let again = made(&desk.command("duplicate", json!({})).unwrap());
	assert_eq!(desk.field(&again[0], "ref"), json!("button"));
	assert_eq!(desk.number(&again[0], "x"), 40.0);
}

#[test]
fn insert_puts_one_item_at_a_point() {
	let mut desk = Desk::editing(boxes());
	let answer =
		desk.command("insert", json!({ "item": {"type":"card","id":"pricing","url":"#card/pricing","width":200,"height":100}, "x": 700, "y": 300 })).unwrap();
	assert_eq!(answer, json!({ "id": "pricing" }), "it keeps the id it came with when the canvas can take it");
	assert_eq!(desk.frame("pricing"), (600.0, 250.0, 200.0, 100.0), "its middle at the point");
	assert_eq!(desk.selection(), ["pricing"]);
	assert_eq!(desk.changes, 1);
	// an id already taken is given anew; a point over a frame puts the item in the frame
	let second = desk.command("insert", json!({ "item": {"type":"rectangle","id":"a","width":20,"height":20}, "x": 150, "y": 550, "select": false })).unwrap();
	let id = second["id"].as_str().unwrap();
	assert_ne!(id, "a");
	assert_eq!(desk.ids(Some("page")), ["in", "title", id]);
	assert_eq!(desk.frame(id), (140.0, 140.0, 20.0, 20.0));
	assert_eq!(desk.selection(), ["pricing"], "left alone when asked");
}

#[test]
fn insert_takes_a_whole_frame_and_a_parent_by_name() {
	let mut desk = Desk::editing(boxes());
	let item = json!({"type":"frame","id":"panel","x":10,"y":10,"width":100,"height":100,"layout":"none","children":[{"type":"text","id":"heading","content":"Costs"}]});
	desk.command("insert", json!({ "item": item, "parent": "page" })).unwrap();
	assert_eq!(desk.ids(Some("page")), ["in", "title", "panel"]);
	assert_eq!(desk.ids(Some("panel")), ["heading"]);
	assert_eq!((desk.number("panel", "x"), desk.number("panel", "y")), (10.0, 10.0), "with no point it stays where it says");
	assert!(desk.command("insert", json!({ "item": { "x": 1 } })).is_err());
	assert!(desk.command("insert", json!({ "item": {"type":"text"}, "parent": "nobody" })).is_err());
	assert!(desk.command("insert", json!({})).is_err());
}
