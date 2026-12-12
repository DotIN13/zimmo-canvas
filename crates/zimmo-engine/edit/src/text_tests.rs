//! Typing in a text or a note through the shell's field.

use super::*;
use crate::Event;
use crate::desk::{Desk, META, NONE, boxes};
use serde_json::json;

fn field_asked(events: &[Event]) -> Option<(String, Rect, String, String)> {
	events
		.iter()
		.find_map(|event| if let Event::EditText { id, rect, style, text } = event { Some((id.clone(), *rect, style.clone(), text.clone())) } else { None })
}

#[test]
fn a_double_press_on_a_text_asks_the_shell_for_a_field_over_it() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"text","id":"t","x":100,"y":100,"content":"Launch plan","fontSize":20,"fontWeight":"700","fontFamily":"Georgia","textAlign":"center","fill":"#112233","letterSpacing":1,"lineHeight":1.5}
	]}));
	desk.double_click(110.0, 110.0);
	assert_eq!(desk.selection(), ["t"]);
	let (id, rect, style, text) = field_asked(&desk.take_events()).expect("the shell is asked for a field");
	assert_eq!((id.as_str(), text.as_str()), ("t", "Launch plan"));
	assert_eq!((rect.x, rect.y), (100.0, 100.0));
	assert!(rect.w > 100.0 && rect.h == 30.0, "the box of the words as they are drawn: {rect:?}");
	assert_eq!(style, "font: 700 20px/1.5 \"Georgia\"; letter-spacing: 1px; text-align: center; color: #112233");
	assert_eq!(desk.gesture(), "none", "a double press on a text is not the start of a move");
}

#[test]
fn a_double_press_anywhere_on_a_frame_holding_only_words_types_them() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"button","x":0,"y":0,"width":200,"height":100,"layout":"none","fill":"#dde","children":[{"type":"text","id":"label","x":20,"y":40,"content":"OK"}]}
	]}));
	// the empty corner of the frame, far from its label
	desk.double_click(180.0, 90.0);
	assert_eq!(desk.selection(), ["label"]);
	let (id, _, _, text) = field_asked(&desk.take_events()).expect("the shell is asked for a field");
	assert_eq!((id.as_str(), text.as_str()), ("label", "OK"));
}

#[test]
fn the_words_come_back_as_one_change() {
	let mut desk = Desk::editing(boxes());
	desk.click(120.0, 430.0, META);
	desk.double_click(120.0, 430.0);
	assert_eq!(desk.selection(), ["title"]);
	assert!(field_asked(&desk.take_events()).is_some());
	let typed = desk.set_text("title", "Pricing");
	assert!(typed.taken && typed.commit);
	assert_eq!(desk.field("title", "content"), json!("Pricing"));
	assert_eq!(desk.changes, 1);
	desk.undo();
	assert_eq!(desk.field("title", "content"), json!("Title"));
}

#[test]
fn words_given_back_unchanged_change_nothing() {
	let mut desk = Desk::editing(boxes());
	desk.click(120.0, 430.0, META);
	desk.key("Enter", NONE);
	assert!(field_asked(&desk.take_events()).is_some(), "Enter on a selected text types in it");
	let typed = desk.set_text("title", "Title");
	assert!(typed.edits.is_empty() && !typed.commit);
	assert_eq!(desk.changes, 0);
}

#[test]
fn a_text_emptied_is_removed_and_a_note_emptied_stays() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"text","id":"t","x":100,"y":100,"content":"Old words"},
		{"type":"note","id":"n","x":100,"y":300,"width":240,"content":"Remember"}
	]}));
	desk.click(110.0, 105.0, NONE);
	desk.set_text("t", "");
	assert!(!desk.has("t") && desk.selection().is_empty());
	desk.set_text("n", "");
	assert_eq!(desk.field("n", "content"), json!(""));
	assert_eq!(desk.changes, 2);
	// words for an item that is gone are nothing to the editor
	assert!(!desk.set_text("t", "late").taken);
}

#[test]
fn a_note_s_field_sits_inside_its_paper() {
	let mut desk = Desk::editing(json!({"children":[{"type":"note","id":"n","x":100,"y":300,"width":240,"content":"Remember"}]}));
	desk.double_click(150.0, 320.0);
	let (id, rect, style, _) = field_asked(&desk.take_events()).unwrap();
	assert_eq!((id.as_str(), rect.x, rect.w), ("n", 100.0, 240.0));
	assert!(style.ends_with("padding: 16px"), "{style}");
	assert!(!style.contains("color"), "a note's words take the paper's own ink");
}

#[test]
fn while_a_text_is_typed_in_the_keyboard_is_the_field_s() {
	let mut desk = Desk::editing(boxes());
	desk.click(120.0, 430.0, META);
	desk.key("Enter", NONE);
	assert!(!desk.key("Backspace", NONE).taken, "the field deletes a letter; the editor does not delete the text");
	assert!(!desk.key("v", NONE).taken);
	assert!(desk.has("title"));
	// there are no handles on a text being typed in
	assert!(desk.overlay().dots.is_empty());
	// Escape ends the typing as far as the editor knows, and the keys are its own again
	assert!(desk.key("Escape", NONE).taken);
	assert!(desk.has("title") && desk.selection() == ["title"]);
	assert!(desk.key("Backspace", NONE).taken);
	assert!(!desk.has("title"));
}

#[test]
fn the_label_of_a_button_is_two_presses_away() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"button","x":100,"y":100,"width":160,"height":48,"padding":12,"fill":"#2563eb","children":[{"type":"text","id":"label","content":"Continue"}]}
	]}));
	desk.double_click(130.0, 124.0);
	assert_eq!(desk.selection(), ["label"]);
	assert_eq!(field_asked(&desk.take_events()).map(|field| field.0).as_deref(), Some("label"));
}

#[test]
fn the_field_s_style_is_css() {
	let plain = TextStyle { family: "Inter".into(), size: 14.0, weight: 400.0, italic: false, letter_spacing: 0.0, line_height: None };
	assert_eq!(field_style(&plain, "left", None, 0.0), "font: 400 14px/normal \"Inter\"; letter-spacing: 0px; text-align: left");
	let slanted = TextStyle { italic: true, size: 12.5, line_height: Some(1.4), ..plain };
	assert_eq!(
		field_style(&slanted, "right", Some("#000000"), 16.0),
		"font: italic 400 12.5px/1.4 \"Inter\"; letter-spacing: 0px; text-align: right; color: #000000; padding: 16px"
	);
}
