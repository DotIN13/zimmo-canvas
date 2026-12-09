//! Browse mode: links follow, cards take the pointer, and nothing moves.

use crate::desk::{Desk, NONE, boxes};
use crate::{Event, Input, Mode, Pointer};
use serde_json::{Value, json};

/// A canvas with one of everything that can be followed.
fn linked() -> Value {
	json!({"version":"2.26","children":[
		{"type":"rectangle","id":"plan","x":0,"y":0,"width":200,"height":100,"links":[{"href":"#card/pricing","label":"Pricing"},{"href":"budget","show":"arrow"}]},
		{"type":"rectangle","id":"budget","x":500,"y":0,"width":200,"height":100},
		{"type":"link","id":"docs","href":"https://pen.dev/docs","label":"Docs","x":0,"y":300},
		{"type":"text","id":"words","x":0,"y":400,"content":"See [the plan](#item/desk/plan) first","fontSize":20},
		{"type":"rectangle","id":"quiet","x":0,"y":500,"width":100,"height":100,"links":[{"href":"#asset/launch/brief.pdf","show":"none"}]},
		{"type":"card","id":"pricing","url":"#card/pricing","x":300,"y":500,"width":200,"height":150},
		{"type":"browser","id":"notes","url":"apps/notes/","x":600,"y":500,"width":200,"height":150},
		{"type":"card","id":"door","url":"#canvas/launch","x":300,"y":300,"width":200,"height":150}
	]})
}

fn follows(desk: &mut Desk) -> Vec<Event> {
	desk.take_events().into_iter().filter(|event| matches!(event, Event::Follow(_) | Event::Open(_))).collect()
}

#[test]
fn nothing_moves_when_pressed_and_nothing_is_selected() {
	let mut desk = Desk::new(boxes());
	let before = desk.file();
	assert_eq!(desk.editor.mode(), Mode::Browse, "a canvas opens in browse mode");
	let press = desk.down(50.0, 50.0, NONE);
	assert!(!press.taken, "a press on a drawing is left to the shell, which makes its text real for selecting");
	assert!(!desk.move_to(50.0, 250.0, NONE).taken);
	assert!(!desk.up(50.0, 250.0, NONE).taken);
	assert_eq!(desk.gesture(), "none");
	assert!(desk.selection().is_empty());
	assert_eq!(desk.file(), before);
	assert_eq!(desk.changes, 0);
	// and there are no outlines and no handles
	desk.move_to(50.0, 50.0, NONE);
	assert!(desk.overlay().is_empty());
	assert_eq!(desk.editor.hover, None);
}

#[test]
fn the_keys_of_edit_mode_do_nothing_in_browse_mode() {
	let mut desk = Desk::new(boxes());
	for key in ["Delete", "Backspace", "ArrowLeft", "v", "r", "]", "Enter"] {
		assert!(!desk.key(key, NONE).taken, "{key}");
	}
	assert!(!desk.key("a", crate::desk::META).taken);
	assert!(!desk.key("z", crate::desk::META).taken);
	assert_eq!(desk.ids(None).len(), 4);
	assert!(desk.steps.is_empty());
	assert!(!desk.key("Escape", NONE).taken, "there is nothing to step out of");
}

#[test]
fn a_press_on_a_chip_follows_its_link_on_release() {
	let mut desk = Desk::new(linked());
	let chip = desk.scene.links.chips[0].rect;
	let press = desk.down(chip.cx(), chip.cy(), NONE);
	assert!(press.taken && press.events.iter().all(|event| !matches!(event, Event::Follow(_))));
	assert_eq!(desk.gesture(), "follow");
	desk.up(chip.cx(), chip.cy(), NONE);
	assert_eq!(follows(&mut desk), [Event::Follow("#card/pricing".into())]);
}

#[test]
fn an_arrow_a_link_item_and_linked_words_follow_too() {
	let mut desk = Desk::new(linked());
	// the arrow from plan to budget crosses the gap between them
	desk.click(350.0, 50.0, NONE);
	assert_eq!(follows(&mut desk), [Event::Follow("budget".into())]);
	desk.click(10.0, 310.0, NONE);
	assert_eq!(follows(&mut desk), [Event::Follow("https://pen.dev/docs".into())]);
	// "See " is four letters of 11: the linked words start at 44
	desk.click(60.0, 410.0, NONE);
	assert_eq!(follows(&mut desk), [Event::Follow("#item/desk/plan".into())]);
	// the words that are not linked follow nothing
	assert!(!desk.down(20.0, 410.0, NONE).taken);
	desk.up(20.0, 410.0, NONE);
	assert!(follows(&mut desk).is_empty());
}

#[test]
fn an_item_whose_link_is_hidden_is_itself_the_way_to_follow_it() {
	let mut desk = Desk::new(linked());
	desk.click(50.0, 550.0, NONE);
	assert_eq!(follows(&mut desk), [Event::Follow("#asset/launch/brief.pdf".into())]);
	// an item whose links are drawn is not: its chip and its arrow are
	assert!(!desk.down(100.0, 50.0, NONE).taken);
}

#[test]
fn a_press_that_travels_follows_nothing() {
	let mut desk = Desk::new(linked());
	desk.down(10.0, 310.0, NONE);
	desk.move_to(40.0, 330.0, NONE);
	assert_eq!(desk.gesture(), "none");
	desk.up(40.0, 330.0, NONE);
	assert!(follows(&mut desk).is_empty());
}

#[test]
fn a_card_and_an_app_take_the_pointer_themselves() {
	let mut desk = Desk::new(linked());
	for (x, url) in [(400.0, "#card/pricing"), (700.0, "#app/notes")] {
		let press = desk.down(x, 575.0, NONE);
		assert!(!press.taken && press.events.is_empty(), "{url}: the card's own page has the press");
		desk.up(x, 575.0, NONE);
		assert!(follows(&mut desk).is_empty());
		// two presses that reach the editor ask for the card or app itself, in a window
		let twice = desk.input(Input::PointerDown(Pointer { clicks: 2, ..Desk::pointer(x, 575.0, NONE) }));
		assert!(twice.taken);
		assert_eq!(follows(&mut desk), [Event::Open(url.into())]);
	}
}

#[test]
fn a_press_on_a_portal_opens_its_canvas() {
	let mut desk = Desk::new(linked());
	desk.click(400.0, 375.0, NONE);
	assert_eq!(follows(&mut desk), [Event::Open("#canvas/launch".into())]);
}

#[test]
fn the_cursor_points_over_what_can_be_followed() {
	let mut desk = Desk::new(linked());
	let mut cursor_at = |x: f64, y: f64| {
		let outcome = desk.move_to(x, y, NONE);
		assert!(!outcome.taken);
		desk.take_events().into_iter().find_map(|event| if let Event::Cursor(cursor) = event { Some(cursor) } else { None })
	};
	assert_eq!(cursor_at(10.0, 310.0).as_deref(), Some("pointer"));
	assert_eq!(cursor_at(12.0, 312.0), None);
	assert_eq!(cursor_at(900.0, 700.0).as_deref(), Some("default"));
	assert_eq!(cursor_at(50.0, 550.0).as_deref(), Some("pointer"));
	assert_eq!(cursor_at(400.0, 575.0).as_deref(), Some("default"), "a card shows its own cursor");
}

#[test]
fn e_turns_edit_mode_on_and_escape_turns_it_off() {
	let mut desk = Desk::new(boxes());
	let on = desk.key("e", NONE);
	assert!(on.taken && on.redraw);
	assert_eq!(desk.editor.mode(), Mode::Edit);
	assert_eq!(desk.take_events(), [Event::Mode(Mode::Edit)]);
	desk.click(50.0, 50.0, NONE);
	assert_eq!(desk.selection(), ["a"]);
	desk.take_events();
	// Escape steps out of the selection first, then out of edit mode
	desk.key("Escape", NONE);
	assert!(desk.selection().is_empty());
	assert_eq!(desk.editor.mode(), Mode::Edit);
	desk.take_events();
	assert!(desk.key("Escape", NONE).taken);
	assert_eq!(desk.editor.mode(), Mode::Browse);
	assert_eq!(desk.take_events(), [Event::Mode(Mode::Browse)]);
	// Command E is someone else's key
	assert!(!desk.key("e", crate::desk::META).taken);
	assert_eq!(desk.editor.mode(), Mode::Browse);
}

#[test]
fn leaving_edit_mode_lets_go_of_everything_it_held() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 450.0, NONE);
	desk.set_tool(crate::Tool::Rectangle);
	desk.take_events();
	let outcome = desk.editor.set_mode(Mode::Browse);
	assert!(outcome.taken);
	assert!(outcome.events.contains(&Event::Mode(Mode::Browse)));
	assert!(outcome.events.contains(&Event::Tool(crate::Tool::Select)));
	assert!(outcome.events.contains(&Event::Selection(vec![])));
	assert_eq!(desk.editor.tool(), crate::Tool::Select);
	assert!(desk.selection().is_empty());
	assert!(desk.overlay().is_empty());
	assert!(!desk.editor.set_mode(Mode::Browse).taken, "already there");
}
