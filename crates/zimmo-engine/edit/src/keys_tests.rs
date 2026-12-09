//! The keys of edit mode.

use crate::desk::{ALT, Desk, META, NONE, SHIFT, boxes};
use crate::{Event, Input, Modifiers, Step, Tool};
use serde_json::json;

const CTRL: Modifiers = Modifiers { shift: false, alt: false, meta: false, ctrl: true };

#[test]
fn delete_and_backspace_remove_the_selection() {
	for key in ["Delete", "Backspace"] {
		let mut desk = Desk::editing(boxes());
		assert!(desk.key(key, NONE).taken, "the key is the editor's even with nothing to remove");
		assert_eq!(desk.changes, 0);
		desk.click(50.0, 50.0, NONE);
		desk.click(50.0, 450.0, SHIFT);
		let removed = desk.key(key, NONE);
		assert!(removed.taken && removed.commit);
		assert_eq!(desk.ids(None), ["b", "c"]);
		assert!(desk.selection().is_empty());
		assert_eq!(desk.changes, 1);
		desk.undo();
		assert_eq!(desk.ids(None), ["a", "b", "c", "page"]);
		assert_eq!(desk.ids(Some("page")), ["in", "title"], "a frame comes back with what was in it");
	}
}

#[test]
fn the_arrows_nudge_by_one_and_with_shift_by_ten() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	desk.key("ArrowRight", NONE);
	desk.key("ArrowDown", NONE);
	assert_eq!((desk.number("b", "x"), desk.number("b", "y")), (201.0, 1.0));
	desk.key("ArrowLeft", SHIFT);
	desk.key("ArrowUp", SHIFT);
	assert_eq!((desk.number("b", "x"), desk.number("b", "y")), (191.0, -9.0));
	assert_eq!(desk.changes, 4, "each nudge is a change of its own");
	// with nothing selected the key is still the editor's, and nothing changes
	desk.click(700.0, 50.0, NONE);
	assert!(desk.key("ArrowLeft", NONE).taken);
	assert_eq!(desk.changes, 4);
}

#[test]
fn a_nudge_is_a_step_on_the_screen_whatever_the_item_is_in() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"tilted","layout":"none","x":400,"y":400,"width":300,"height":300,"rotation":90,"children":[
			{"type":"rectangle","id":"r","x":100,"y":100,"width":40,"height":40}
		]}
	]}));
	desk.command("select", json!({ "ids": ["r"] })).unwrap();
	let before = desk.bounds("r");
	desk.key("ArrowRight", SHIFT);
	let after = desk.bounds("r");
	assert!((after.x - before.x - 10.0).abs() < 1e-6 && (after.y - before.y).abs() < 1e-6, "{before:?} to {after:?}");
	assert_eq!((desk.number("r", "x"), desk.number("r", "y")), (100.0, 110.0), "right on the screen is down inside the turned frame");
}

#[test]
fn command_a_selects_everything_a_press_could_take() {
	let mut desk = Desk::editing(boxes());
	assert!(desk.key("a", META).taken);
	assert_eq!(desk.selection(), ["a", "b", "c", "page"]);
	// gone into the page, everything is the page's children
	desk.double_click(50.0, 450.0);
	desk.key("a", CTRL);
	assert_eq!(desk.selection(), ["in", "title"]);
	assert_eq!(desk.changes, 0);
}

#[test]
fn command_d_duplicates_and_selects_the_copies() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	assert!(desk.key("d", META).commit);
	let copy = desk.selection()[0].to_string();
	assert_ne!(copy, "a");
	assert_eq!(desk.ids(None), ["a", copy.as_str(), "b", "c", "page"]);
	assert_eq!(desk.frame(&copy), (20.0, 20.0, 100.0, 100.0));
	assert_eq!(desk.changes, 1);
}

#[test]
fn command_g_groups_and_with_shift_ungroups() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.click(250.0, 50.0, SHIFT);
	assert!(desk.key("g", META).commit);
	let group = desk.selection()[0].to_string();
	assert_eq!(desk.field(&group, "type"), json!("group"));
	assert_eq!(desk.ids(Some(&group)), ["a", "b"]);
	assert!(desk.key("g", Modifiers { shift: true, meta: true, ..NONE }).commit);
	assert_eq!(desk.ids(None), ["a", "b", "c", "page"]);
	assert_eq!(desk.selection(), ["a", "b"]);
	assert_eq!(desk.changes, 2);
}

#[test]
fn the_brackets_reorder_one_step_and_with_option_all_the_way() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	assert!(desk.key("]", NONE).commit);
	assert_eq!(desk.ids(None), ["b", "a", "c", "page"]);
	desk.key("]", ALT);
	assert_eq!(desk.ids(None), ["b", "c", "page", "a"]);
	desk.key("[", NONE);
	assert_eq!(desk.ids(None), ["b", "c", "a", "page"]);
	desk.key("[", ALT);
	assert_eq!(desk.ids(None), ["a", "b", "c", "page"]);
	// with Command held they do the same, and on a Mac Option changes what the key says
	desk.key("]", META);
	assert_eq!(desk.ids(None), ["b", "a", "c", "page"]);
	desk.input(Input::KeyDown { key: "\u{2018}".into(), code: "BracketRight".into(), modifiers: ALT });
	assert_eq!(desk.ids(None), ["b", "c", "page", "a"]);
	assert_eq!(desk.changes, 6);
}

#[test]
fn undo_and_redo_are_the_history_s() {
	let mut desk = Desk::editing(boxes());
	let undo = desk.key("z", META);
	assert!(undo.taken && undo.edits.is_empty() && undo.step == Some(Step::Undo));
	assert_eq!(desk.key("z", Modifiers { shift: true, meta: true, ..NONE }).step, Some(Step::Redo));
	assert_eq!(desk.key("z", CTRL).step, Some(Step::Undo));
	assert_eq!(desk.key("y", CTRL).step, Some(Step::Redo));
	assert_eq!(desk.steps, [Step::Undo, Step::Redo, Step::Undo, Step::Redo]);
	assert_eq!(desk.key("z", NONE).step, None, "z alone is nobody's key");
}

#[test]
fn copy_cut_and_paste_are_left_to_the_shell_which_owns_the_clipboard() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	for key in ["c", "x", "v"] {
		assert!(!desk.key(key, META).taken, "Command {key}");
		assert!(!desk.key(key, CTRL).taken, "Control {key}");
	}
	assert!(desk.has("a"), "the key cut nothing: the shell runs the cut command when the browser says cut");
	assert_eq!(desk.editor.tool(), Tool::Select, "and Command V is not the V of the select tool");
}

#[test]
fn each_tool_has_its_letter() {
	let mut desk = Desk::editing(boxes());
	for (key, tool) in [
		("h", Tool::Hand),
		("f", Tool::Frame),
		("t", Tool::Text),
		("n", Tool::Note),
		("r", Tool::Rectangle),
		("o", Tool::Ellipse),
		("a", Tool::Arrow),
		("l", Tool::Link),
		("k", Tool::Card),
		("v", Tool::Select),
	] {
		desk.take_events();
		assert!(desk.key(key, NONE).taken, "{key}");
		assert_eq!(desk.editor.tool(), tool, "{key}");
		assert!(desk.take_events().contains(&Event::Tool(tool)), "{key}");
	}
	// a capital is the same key, and the key is the editor's even when the tool is already in hand
	assert!(desk.key("R", SHIFT).taken);
	assert_eq!(desk.editor.tool(), Tool::Rectangle);
	assert!(desk.key("r", NONE).taken);
	// with Option held it is another key altogether
	assert!(!desk.key("v", ALT).taken);
	assert!(!desk.key("q", NONE).taken, "a letter with no tool is passed on");
	assert_eq!(desk.editor.tool(), Tool::Rectangle);
}

#[test]
fn enter_goes_into_the_selected_item() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 450.0, NONE);
	desk.take_events();
	desk.key("Enter", NONE);
	assert_eq!(desk.selection(), ["in", "title"], "a frame: everything in it");
	assert!(desk.take_events().contains(&Event::Entered(Some("page".into()))));
	// with several selected, or a plain shape, there is nothing to go into
	desk.key("Enter", NONE);
	assert_eq!(desk.selection(), ["in", "title"]);
	desk.click(50.0, 50.0, NONE);
	assert!(desk.key("Enter", NONE).taken);
	assert_eq!(desk.selection(), ["a"]);
}

#[test]
fn a_key_does_not_interrupt_a_drag() {
	let mut desk = Desk::editing(boxes());
	desk.down(50.0, 50.0, META);
	desk.move_to(50.0, 150.0, META);
	let pressed = desk.key("Backspace", NONE);
	assert!(pressed.taken);
	assert_eq!(pressed.lifted, ["a"], "what is being dragged is still being dragged");
	assert!(desk.key("r", NONE).taken);
	assert!(desk.key("z", META).step.is_none());
	assert_eq!((desk.gesture(), desk.editor.tool()), ("move", Tool::Select));
	desk.up(50.0, 150.0, META);
	assert!(desk.has("a"));
	assert_eq!(desk.number("a", "y"), 100.0);
}

#[test]
fn a_key_let_go_is_only_the_editor_s_when_it_was_the_space_bar() {
	let mut desk = Desk::editing(boxes());
	assert!(!desk.key_up("v").taken);
	assert!(!desk.key_up(" ").taken, "it was never pressed");
	desk.key(" ", NONE);
	assert!(desk.key_up(" ").taken);
}
