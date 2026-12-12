//! The drawing tools.

use crate::desk::{ALT, Desk, META, NONE, SHIFT, boxes};
use crate::{Edit, Event, Tool};
use serde_json::{Value, json};

/// The id of the one item the top level did not have before.
fn new_item(desk: &Desk, had: &[&str]) -> String {
	let new: Vec<String> = desk.ids(None).into_iter().filter(|id| !had.contains(&id.as_str())).collect();
	assert_eq!(new.len(), 1, "{new:?}");
	new[0].clone()
}

#[test]
fn the_box_tools_draw_what_is_dragged_out_with_one_insert() {
	for (tool, kind) in [(Tool::Rectangle, "rectangle"), (Tool::Ellipse, "ellipse"), (Tool::Frame, "frame"), (Tool::Card, "card")] {
		let mut desk = Desk::editing(json!({"children":[]}));
		desk.set_tool(tool);
		desk.take_events();
		desk.down(100.0, 100.0, NONE);
		assert_eq!(desk.gesture(), "draw");
		let moved = desk.move_to(260.0, 190.0, NONE);
		assert!(moved.edits.is_empty(), "{kind}: nothing is made until the release");
		let release = desk.up(260.0, 190.0, NONE);
		assert!(matches!(release.edits.as_slice(), [Edit::Insert { .. }]), "{kind}: {:?}", release.edits);
		assert!(release.commit);
		let id = new_item(&desk, &[]);
		assert_eq!(desk.field(&id, "type"), json!(kind));
		assert_eq!(desk.frame(&id), (100.0, 100.0, 160.0, 90.0), "{kind}");
		assert_eq!(desk.selection(), [id.as_str()], "{kind}: what was drawn is selected");
		assert_eq!(desk.editor.tool(), Tool::Select, "{kind}: and the tool is select again");
		let events = desk.take_events();
		assert!(events.contains(&Event::Tool(Tool::Select)) && events.contains(&Event::Selection(vec![id.clone()])), "{kind}: {events:?}");
		assert_eq!(desk.changes, 1);
		desk.undo();
		assert!(desk.ids(None).is_empty() && desk.selection().is_empty());
	}
}

#[test]
fn a_new_frame_is_named_and_lets_its_children_sit_where_they_are_put() {
	let mut desk = Desk::editing(json!({"children":[{"type":"frame","id":"f","name":"Frame 4","x":600,"y":0,"width":50,"height":50}]}));
	desk.set_tool(Tool::Frame);
	desk.drag((100.0, 100.0), (300.0, 300.0), NONE);
	let id = new_item(&desk, &["f"]);
	assert_eq!(desk.field(&id, "name"), json!("Frame 5"));
	assert_eq!(desk.field(&id, "layout"), json!("none"));
	assert_eq!(desk.document.child_list(desk.document.handle(&id)).len(), 0);
	assert!(desk.document.has_children(desk.document.handle(&id).unwrap()), "a frame has a list of children from the start");
}

#[test]
fn a_press_with_no_drag_makes_one_of_a_usual_size() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.set_tool(Tool::Rectangle);
	desk.click(100.0, 100.0, NONE);
	let rectangle = new_item(&desk, &[]);
	assert_eq!(desk.frame(&rectangle), (100.0, 100.0, 100.0, 100.0));
	desk.set_tool(Tool::Card);
	desk.click(400.0, 100.0, NONE);
	let card = new_item(&desk, &[&rectangle]);
	assert_eq!(desk.frame(&card), (400.0, 100.0, 360.0, 240.0));
	assert_eq!(desk.field(&card, "url"), Value::Null, "which card it shows is for the shell to ask");
}

#[test]
fn shift_keeps_a_box_square_and_option_draws_it_from_its_middle() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.set_tool(Tool::Rectangle);
	desk.drag((100.0, 100.0), (220.0, 150.0), SHIFT);
	let square = new_item(&desk, &[]);
	assert_eq!(desk.frame(&square), (100.0, 100.0, 120.0, 120.0));
	desk.set_tool(Tool::Ellipse);
	desk.drag((600.0, 400.0), (650.0, 420.0), ALT);
	let round = new_item(&desk, &[&square]);
	assert_eq!(desk.frame(&round), (550.0, 380.0, 100.0, 40.0));
}

#[test]
fn a_box_can_be_dragged_out_backwards_and_at_any_zoom() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.camera = crate::Camera { x: 1000.0, y: 500.0, zoom: 2.0 };
	desk.set_tool(Tool::Rectangle);
	// screen (300, 200) is canvas (1150, 600); screen (100, 100) is canvas (1050, 550)
	desk.drag((300.0, 200.0), (100.0, 100.0), NONE);
	let id = new_item(&desk, &[]);
	assert_eq!(desk.frame(&id), (1050.0, 550.0, 100.0, 50.0));
}

#[test]
fn what_is_drawn_over_a_frame_is_its_child() {
	let mut desk = Desk::editing(boxes());
	desk.set_tool(Tool::Rectangle);
	desk.drag((150.0, 500.0), (250.0, 600.0), NONE);
	let inside = desk.ids(Some("page"));
	assert_eq!(inside.len(), 3);
	assert_eq!(desk.frame(&inside[2]), (150.0, 100.0, 100.0, 100.0), "its place is counted from the page's corner");
	assert_eq!(desk.selection(), [inside[2].as_str()]);
	// its siblings are one press away
	desk.click(50.0, 450.0, NONE);
	assert_eq!(desk.selection(), ["in"]);
}

#[test]
fn the_draft_is_shown_while_it_is_dragged() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.set_tool(Tool::Ellipse);
	desk.down(100.0, 100.0, NONE);
	assert!(desk.overlay().boxes.is_empty(), "a press is not yet a draft");
	desk.move_to(200.0, 160.0, NONE);
	let overlay = desk.overlay();
	assert_eq!(overlay.boxes.len(), 1);
	assert_eq!(
		(overlay.boxes[0].kind.as_str(), overlay.boxes[0].x, overlay.boxes[0].y, overlay.boxes[0].w, overlay.boxes[0].h),
		("draft-ellipse", 100.0, 100.0, 100.0, 60.0)
	);
	desk.key("Escape", NONE);
	assert_eq!(desk.gesture(), "none");
	assert!(desk.ids(None).is_empty() && desk.overlay().boxes.is_empty());
	assert_eq!(desk.changes, 0);
}

#[test]
fn an_arrow_that_joins_nothing_is_an_arrow_item_with_two_free_ends() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.set_tool(Tool::Arrow);
	desk.down(100.0, 100.0, NONE);
	desk.move_to(300.0, 100.0, NONE);
	assert!(desk.overlay().lines.iter().any(|line| line.kind == "draft" && (line.x1, line.x2) == (100.0, 300.0)));
	desk.up(300.0, 100.0, NONE);
	let id = new_item(&desk, &[]);
	assert_eq!(desk.field(&id, "type"), json!("path"));
	assert_eq!(desk.field(&id, "metadata"), json!({ "type": "arrow", "start": { "x": 100, "y": 100 }, "end": { "x": 300, "y": 100 } }));
	// the line baked into the path with the same change (B.8): a 1.5 line, its head 8 long
	assert_eq!(desk.frame(&id), (98.5, 93.7, 203.0, 12.6));
	assert!(desk.field(&id, "geometry").as_str().unwrap().starts_with("M1.5 6.3 L201.5 6.3"));
	assert_eq!(desk.field(&id, "stroke"), json!("#64748b"));
	assert_eq!(desk.changes, 1);
	assert_eq!(desk.selection(), [id]);
	assert_eq!(desk.editor.tool(), Tool::Select);
}

#[test]
fn an_arrow_drawn_from_one_item_to_another_joins_them() {
	let mut desk = Desk::editing(boxes());
	desk.set_tool(Tool::Arrow);
	desk.down(50.0, 50.0, NONE);
	desk.move_to(250.0, 50.0, NONE);
	assert!(desk.overlay().paths.iter().any(|join| join.kind == "join" && join.x == 200.0), "the item it would join is outlined");
	assert_eq!(desk.overlay().dots.iter().filter(|dot| dot.kind.starts_with("anchor")).count(), 4, "and the middles of its four sides marked");
	let release = desk.up(250.0, 50.0, NONE);
	assert!(release.commit);
	let id = new_item(&desk, &["a", "b", "c", "page"]);
	assert_eq!(desk.field(&id, "metadata"), json!({ "type": "arrow", "start": { "item": "a" }, "end": { "item": "b" } }));
	assert_eq!(desk.field("a", "links"), serde_json::Value::Null, "an arrow is an item, not a link");
	assert_eq!(desk.scene.arrows[&id].points, vec![[100.0, 50.0], [200.0, 50.0]], "from the sides that face each other");
	assert_eq!(desk.selection(), [id]);
	assert_eq!(desk.editor.tool(), Tool::Select);
}

#[test]
fn the_text_tool_makes_a_text_and_types_in_it_as_one_change() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.set_tool(Tool::Text);
	desk.take_events();
	let release = desk.click(100.0, 100.0, NONE);
	assert!(!release.commit, "the item waits for its words");
	let id = new_item(&desk, &[]);
	assert_eq!((desk.field(&id, "type"), desk.field(&id, "content")), (json!("text"), json!("")));
	assert_eq!((desk.number(&id, "x"), desk.number(&id, "y"), desk.field(&id, "width")), (100.0, 100.0, Value::Null));
	let events = desk.take_events();
	let field = events
		.iter()
		.find_map(|event| if let Event::EditText { id, rect, style, text } = event { Some((id.clone(), *rect, style.clone(), text.clone())) } else { None })
		.expect("the shell is asked to lay a field over it");
	assert_eq!((field.0.as_str(), field.1.x, field.1.y, field.3.as_str()), (id.as_str(), 100.0, 100.0, ""));
	assert!(field.2.contains("16px") && field.2.contains("Inter"), "{}", field.2);
	assert_eq!(desk.editor.tool(), Tool::Select);
	assert_eq!(desk.changes, 0);
	let typed = desk.set_text(&id, "Hello");
	assert!(typed.commit);
	assert_eq!(desk.field(&id, "content"), json!("Hello"));
	assert_eq!(desk.changes, 1, "the text and its words are one change");
	desk.undo();
	assert!(desk.ids(None).is_empty());
}

#[test]
fn a_text_left_with_no_words_is_taken_away_again() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.set_tool(Tool::Text);
	desk.click(100.0, 100.0, NONE);
	let id = new_item(&desk, &[]);
	let typed = desk.set_text(&id, "  ");
	assert!(typed.commit);
	assert!(desk.ids(None).is_empty() && desk.selection().is_empty());
}

#[test]
fn a_text_dragged_out_wraps_at_the_width_it_was_given() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.set_tool(Tool::Text);
	desk.drag((300.0, 100.0), (100.0, 130.0), NONE);
	let id = new_item(&desk, &[]);
	assert_eq!(
		(desk.field(&id, "textGrowth"), desk.number(&id, "width"), desk.number(&id, "x"), desk.number(&id, "y")),
		(json!("fixed-width"), 200.0, 100.0, 100.0)
	);
}

#[test]
fn the_note_tool_makes_a_note_and_types_in_it() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.set_tool(Tool::Note);
	desk.take_events();
	desk.click(100.0, 100.0, META);
	let id = new_item(&desk, &[]);
	assert_eq!((desk.field(&id, "type"), desk.number(&id, "width")), (json!("note"), 240.0));
	let style = desk.take_events().into_iter().find_map(|event| if let Event::EditText { style, .. } = event { Some(style) } else { None }).unwrap();
	assert!(style.contains("padding: 16px"), "the field sits inside the note's paper: {style}");
	desk.set_text(&id, "Remember");
	assert_eq!(desk.field(&id, "content"), json!("Remember"));
	// a note with no words stays: it is a slip of paper either way
	desk.set_tool(Tool::Note);
	desk.click(500.0, 100.0, NONE);
	let second = new_item(&desk, &[&id]);
	desk.set_text(&second, "");
	assert!(desk.has(&second));
}

#[test]
fn a_tool_key_or_another_tool_drops_a_draft() {
	let mut desk = Desk::editing(json!({"children":[]}));
	desk.set_tool(Tool::Rectangle);
	desk.down(100.0, 100.0, NONE);
	desk.move_to(200.0, 200.0, NONE);
	desk.set_tool(Tool::Ellipse);
	assert_eq!(desk.gesture(), "none");
	desk.up(200.0, 200.0, NONE);
	assert!(desk.ids(None).is_empty());
}

#[test]
fn a_text_whose_words_come_late_loses_nothing() {
	let mut desk = Desk::editing(boxes());
	desk.set_tool(Tool::Text);
	desk.click(700.0, 100.0, NONE);
	let id = new_item(&desk, &["a", "b", "c", "page"]);
	assert_eq!(desk.changes, 0);
	// the person presses elsewhere and drags before the field has given its words back
	desk.drag((50.0, 50.0), (50.0, 250.0), META);
	assert_eq!(desk.changes, 1, "the drag closes, and the new text with it");
	assert!(desk.has(&id));
	let typed = desk.set_text(&id, "Late words");
	assert!(typed.commit);
	assert_eq!(desk.field(&id, "content"), json!("Late words"));
	assert_eq!(desk.changes, 2);
}

#[test]
fn a_drawing_tool_draws_over_what_is_there_without_selecting_it() {
	let mut desk = Desk::editing(boxes());
	desk.set_tool(Tool::Ellipse);
	desk.drag((20.0, 20.0), (80.0, 80.0), NONE);
	let id = new_item(&desk, &["a", "b", "c", "page"]);
	assert_eq!(desk.frame(&id), (20.0, 20.0, 60.0, 60.0));
	assert_eq!(desk.frame("a"), (0.0, 0.0, 100.0, 100.0), "a was drawn on, not moved");
	assert_eq!(desk.ids(None).last().map(String::as_str), Some(id.as_str()), "the new item is in front");
}
