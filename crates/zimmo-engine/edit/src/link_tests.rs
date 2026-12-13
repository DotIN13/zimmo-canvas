//! Drawing links, and the edits that add and remove them.

use crate::desk::{Desk, NONE, boxes};
use crate::{Event, Tool};
use serde_json::{Value, json};

#[test]
fn the_link_tool_dragged_to_another_item_draws_an_arrow_between_them() {
	let mut desk = Desk::editing(boxes());
	desk.set_tool(Tool::Link);
	desk.take_events();
	desk.down(50.0, 50.0, NONE);
	assert_eq!(desk.gesture(), "link");
	desk.move_to(150.0, 50.0, NONE);
	let overlay = desk.overlay();
	assert!(
		overlay.lines.iter().any(|line| line.kind == "draft" && (line.x1, line.y1, line.x2, line.y2) == (50.0, 50.0, 150.0, 50.0)),
		"the link being dragged runs from the item's middle to the pointer: {:?}",
		overlay.lines
	);
	assert!(overlay.boxes.iter().all(|target| target.kind != "join"));
	desk.move_to(250.0, 50.0, NONE);
	assert!(desk.overlay().boxes.iter().any(|target| target.kind == "join" && target.x == 200.0), "the item it would link to is marked");
	let release = desk.up(250.0, 50.0, NONE);
	assert!(release.commit);
	// an arrow is an item of its own (7.1, 7.3): a's links are untouched
	assert_eq!(desk.field("a", "links"), Value::Null);
	let arrow = desk.selection()[0].to_string();
	assert_eq!(desk.field(&arrow, "metadata"), json!({ "type": "arrow", "start": { "item": "a" }, "end": { "item": "b" } }));
	assert_eq!(desk.changes, 1);
	let events = desk.take_events();
	assert!(events.contains(&Event::Tool(Tool::Select)));
	assert!(!events.iter().any(|event| matches!(event, Event::LinkTarget { .. })));
	desk.undo();
	assert!(!desk.has(&arrow));
}

#[test]
fn released_on_empty_canvas_the_shell_is_asked_for_a_target() {
	let mut desk = Desk::editing(boxes());
	desk.set_tool(Tool::Link);
	desk.take_events();
	let release = desk.drag((50.0, 50.0), (700.0, 250.0), NONE);
	assert!(!release.commit && release.edits.is_empty());
	assert!(desk.take_events().contains(&Event::LinkTarget { item: "a".into(), x: 700.0, y: 250.0 }));
	assert_eq!(desk.field("a", "links"), Value::Null);
	assert_eq!(desk.editor.tool(), Tool::Select);
	// the shell asks the person, then runs the link command with what was chosen
	let answer = desk.command("link", json!({ "item": "a", "href": "#card/pricing", "label": "costs", "show": "chip" })).unwrap();
	assert_eq!(answer, json!({ "added": true }));
	assert_eq!(desk.field("a", "links"), json!([{ "href": "#card/pricing", "label": "costs", "show": "chip" }]));
	assert_eq!(desk.scene.links.chips.len(), 1);
}

#[test]
fn a_press_with_the_link_tool_and_no_drag_asks_for_a_target_too() {
	let mut desk = Desk::editing(boxes());
	desk.set_tool(Tool::Link);
	desk.take_events();
	desk.click(50.0, 50.0, NONE);
	assert!(desk.take_events().iter().any(|event| matches!(event, Event::LinkTarget { item, .. } if item == "a")));
	// on empty canvas there is nothing to link from
	desk.set_tool(Tool::Link);
	desk.click(700.0, 50.0, NONE);
	assert_eq!(desk.gesture(), "none");
	assert!(!desk.take_events().iter().any(|event| matches!(event, Event::LinkTarget { .. })));
}

#[test]
fn a_drag_from_a_side_dot_draws_an_arrow_out_of_that_side() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.take_events();
	// the dot stands 14 pixels right of the middle of a's right edge
	desk.down(114.0, 50.0, NONE);
	assert_eq!(desk.gesture(), "draw");
	desk.move_to(250.0, 50.0, NONE);
	desk.up(250.0, 50.0, NONE);
	let arrow = desk.selection()[0].to_string();
	assert_eq!(desk.field(&arrow, "metadata"), json!({ "type": "arrow", "start": { "item": "a", "side": "right" }, "end": { "item": "b" } }));
	assert!(!desk.take_events().contains(&Event::Tool(Tool::Select)), "the tool was select all along");
	// a press on a dot that does not travel makes nothing
	desk.click(114.0, 50.0, NONE);
	assert_eq!(desk.ids(None).len(), 5);
}

#[test]
fn the_same_link_is_not_made_twice_however_it_is_written() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"rectangle","id":"a","x":0,"y":0,"width":100,"height":100,"links":[{"href":"b"}]},
		{"type":"rectangle","id":"b","x":200,"y":0,"width":100,"height":100}
	]}));
	assert_eq!(desk.command("link", json!({ "item": "a", "href": "#item/desk/b", "show": "chip" })).unwrap(), json!({ "added": false }));
	assert_eq!(desk.changes, 0);
}

#[test]
fn a_link_is_added_to_the_selection_and_taken_away_by_its_href() {
	let mut desk = Desk::editing(boxes());
	assert!(desk.command("link", json!({ "href": "#app/notes" })).is_err(), "nothing selected, nothing named");
	assert!(desk.command("link", json!({ "item": "nobody", "href": "#app/notes" })).is_err());
	assert!(desk.command("link", json!({ "item": "a" })).is_err());
	desk.click(50.0, 50.0, NONE);
	desk.command("link", json!({ "href": "#app/notes" })).unwrap();
	// a link is not shown as an arrow any more: the call is refused with the arrow item's shape
	let refused = desk.command("link", json!({ "href": "b", "show": "arrow" })).unwrap_err();
	assert!(refused.contains("\"type\": \"arrow\""), "{refused}");
	desk.command("link", json!({ "href": "b", "show": "chip" })).unwrap();
	assert_eq!(desk.field("a", "links"), json!([{ "href": "#app/notes" }, { "href": "b", "show": "chip" }]));
	// taken away by either way of writing an item of this canvas
	assert_eq!(desk.command("unlink", json!({ "href": "#item/desk/b" })).unwrap(), json!({ "removed": true }));
	assert_eq!(desk.field("a", "links"), json!([{ "href": "#app/notes" }]));
	desk.command("unlink", json!({ "item": "a", "href": "#app/notes" })).unwrap();
	assert_eq!(desk.field("a", "links"), Value::Null, "an item with no links has no list of them");
	assert_eq!(desk.command("unlink", json!({ "href": "#app/notes" })).unwrap(), json!({ "removed": false }));
	assert_eq!(desk.changes, 4);
}

#[test]
fn escape_drops_a_link_being_dragged() {
	let mut desk = Desk::editing(boxes());
	desk.set_tool(Tool::Link);
	desk.down(50.0, 50.0, NONE);
	desk.move_to(250.0, 50.0, NONE);
	desk.key("Escape", NONE);
	assert_eq!(desk.gesture(), "none");
	desk.up(250.0, 50.0, NONE);
	assert_eq!(desk.field("a", "links"), Value::Null);
	assert!(desk.overlay().lines.is_empty());
}
