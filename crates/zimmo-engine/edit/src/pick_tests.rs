//! What is under a point, in a box, and ready to take a drop.

use super::*;
use crate::desk::{Desk, boxes};
use crate::{Camera, View};
use engine_scene::layout::Estimate;
use serde_json::json;

fn view(desk: &Desk) -> View<'_> {
	View { document: &desk.document, scene: &desk.scene, measure: &Estimate, camera: Camera { x: 0.0, y: 0.0, zoom: 1.0 }, width: 1000.0, height: 800.0 }
}

#[test]
fn a_press_takes_what_it_touches_however_deep() {
	let desk = Desk::new(boxes());
	let view = view(&desk);
	assert_eq!(path_at(&view, (50.0, 450.0)), Some(vec!["page".to_string(), "in".to_string()]));
	// on a child of a filled frame: the child, not the frame round it
	assert_eq!(pick(&view, (50.0, 450.0)).as_deref(), Some("in"));
	// on the frame's own fill, with nothing on it: the frame
	assert_eq!(pick(&view, (250.0, 650.0)).as_deref(), Some("page"));
	assert_eq!(pick(&view, (50.0, 50.0)).as_deref(), Some("a"));
	assert_eq!(pick(&view, (700.0, 50.0)), None);
}

#[test]
fn a_press_takes_a_child_of_a_group_and_looks_through_a_region() {
	let desk = Desk::new(json!({"children":[
		{"type":"group","id":"g","x":0,"y":0,"children":[{"type":"rectangle","id":"one","x":0,"y":0,"width":50,"height":50},{"type":"rectangle","id":"two","x":100,"y":0,"width":50,"height":50}]},
		{"type":"frame","id":"region","layout":"none","x":300,"y":0,"width":300,"height":300,"children":[
			{"type":"frame","id":"card","layout":"none","fill":"#ffffff","x":20,"y":20,"width":200,"height":200,"children":[{"type":"text","id":"words","content":"hi","x":10,"y":10,"width":80,"height":30}]}
		]}
	]}));
	let view = view(&desk);
	assert_eq!(pick(&view, (20.0, 20.0)).as_deref(), Some("one"));
	assert_eq!(pick(&view, (120.0, 20.0)).as_deref(), Some("two"));
	// the gap between a group's children is nothing
	assert_eq!(pick(&view, (75.0, 20.0)), None);
	assert_eq!(pick(&view, (335.0, 35.0)).as_deref(), Some("words"));
	assert_eq!(pick(&view, (400.0, 150.0)).as_deref(), Some("card"));
	assert_eq!(pick(&view, (580.0, 280.0)), None);
}

#[test]
fn a_thin_item_is_taken_from_a_few_pixels_away_at_any_zoom() {
	let desk = Desk::new(json!({"children":[{"type":"rectangle","id":"hair","x":100,"y":100,"width":200,"height":1}]}));
	let mut view = view(&desk);
	assert_eq!(pick(&view, (150.0, 103.0)).as_deref(), Some("hair"));
	assert_eq!(pick(&view, (150.0, 106.0)), None);
	// zoomed out four times, three screen pixels are twelve canvas units
	view.camera.zoom = 0.25;
	assert_eq!(pick(&view, (150.0, 110.0)).as_deref(), Some("hair"));
}

#[test]
fn a_part_of_a_copy_stands_for_the_copy() {
	let desk = Desk::new(json!({"children":[
		{"type":"frame","id":"button","reusable":true,"x":0,"y":0,"width":100,"height":40,"layout":"none","children":[{"type":"rectangle","id":"face","x":10,"y":10,"width":50,"height":20}]},
		{"type":"ref","id":"copy","ref":"button","x":200,"y":0}
	]}));
	let view = view(&desk);
	assert_eq!(path_at(&view, (220.0, 20.0)), Some(vec!["copy".to_string()]));
	assert_eq!(pick(&view, (220.0, 20.0)).as_deref(), Some("copy"));
	// nothing is dropped into a copy: it is one item
	assert_eq!(frame_at(&view, (220.0, 20.0), &[]), None);
	assert_eq!(frame_at(&view, (20.0, 20.0), &[]).as_deref(), Some("button"));
}

#[test]
fn a_marquee_takes_what_it_touches_but_a_filled_frame_only_whole() {
	let desk = Desk::new(boxes());
	let view = view(&desk);
	let area = |x: f64, y: f64, w: f64, h: f64| Rect { x, y, w, h };
	assert_eq!(in_box(&view, &area(50.0, 50.0, 200.0, 20.0)), ["a", "b"]);
	// it touches the page, which holds things, and does not take it
	assert_eq!(in_box(&view, &area(250.0, 250.0, 300.0, 200.0)), ["c"]);
	assert!(in_box(&view, &area(10.0, 410.0, 50.0, 50.0)).is_empty());
	assert_eq!(in_box(&view, &area(-10.0, 390.0, 400.0, 400.0)), ["page"]);
}

#[test]
fn a_drop_goes_into_the_deepest_frame_that_is_not_moving() {
	let desk = Desk::new(json!({"children":[
		{"type":"frame","id":"outer","layout":"none","x":0,"y":0,"width":400,"height":400,"children":[
			{"type":"frame","id":"inner","layout":"none","x":50,"y":50,"width":200,"height":200,"children":[{"type":"rectangle","id":"r","x":10,"y":10,"width":20,"height":20}]}
		]},
		{"type":"frame","id":"hidden","enabled":false,"x":500,"y":0,"width":100,"height":100}
	]}));
	let view = view(&desk);
	assert_eq!(frame_at(&view, (100.0, 100.0), &[]).as_deref(), Some("inner"));
	assert_eq!(frame_at(&view, (300.0, 300.0), &[]).as_deref(), Some("outer"));
	// a moving frame is not dropped into itself, nor into what is in it
	assert_eq!(frame_at(&view, (100.0, 100.0), &["inner".to_string()]).as_deref(), Some("outer"));
	assert_eq!(frame_at(&view, (100.0, 100.0), &["outer".to_string()]), None);
	assert_eq!(frame_at(&view, (550.0, 50.0), &[]), None);
	assert_eq!(frame_at(&view, (900.0, 700.0), &[]), None);
}

#[test]
fn a_point_in_a_row_falls_at_a_place_among_its_children() {
	let desk = Desk::new(json!({"children":[
		{"type":"frame","id":"row","x":100,"y":100,"width":400,"height":100,"gap":10,"padding":10,"children":[
			{"type":"rectangle","id":"one","width":80,"height":80},
			{"type":"rectangle","id":"two","width":80,"height":80},
			{"type":"rectangle","id":"three","width":80,"height":80}
		]},
		{"type":"frame","id":"column","layout":"vertical","x":100,"y":300,"width":100,"height":300,"children":[
			{"type":"rectangle","id":"top","width":80,"height":80},
			{"type":"rectangle","id":"under","width":80,"height":80}
		]},
		{"type":"frame","id":"free","layout":"none","x":600,"y":100,"width":100,"height":100}
	]}));
	let found = |id: &str| find(&desk.scene, id).unwrap();
	let row = found("row");
	// before the middle of the first, between the first two, and past the last
	assert_eq!(slot_in(&row, (120.0, 150.0), &[]).unwrap().index, 0);
	let between = slot_in(&row, (205.0, 150.0), &[]).unwrap();
	assert_eq!(between.index, 1);
	assert_eq!(between.line, [(198.0, 104.0), (198.0, 196.0)], "a line down the gap, just before the second");
	assert_eq!(slot_in(&row, (480.0, 150.0), &[]).unwrap().index, 3);
	// the item being moved is not counted
	assert_eq!(slot_in(&row, (480.0, 150.0), &["one".to_string()]).unwrap().index, 2);
	// a column counts downwards, and its line lies across
	let column = slot_in(&found("column"), (150.0, 390.0), &[]).unwrap();
	assert_eq!(column.index, 1);
	assert_eq!(column.line[0].1, column.line[1].1);
	assert_eq!(slot_in(&found("free"), (650.0, 150.0), &[]), None);
}

#[test]
fn a_card_an_app_and_a_portal_are_hosts() {
	let desk = Desk::new(json!({"children":[
		{"type":"card","id":"pricing","url":"#card/pricing","x":0,"y":0,"width":200,"height":100},
		{"type":"browser","id":"notes","url":"apps/notes/","x":300,"y":0,"width":200,"height":100},
		{"type":"card","id":"door","url":"#canvas/launch","x":600,"y":0,"width":200,"height":100},
		{"type":"rectangle","id":"plain","x":0,"y":300,"width":100,"height":100}
	]}));
	let view = view(&desk);
	let at = |x: f64| host_at(&view, (x, 50.0)).map(|(id, host)| (id, host.url));
	assert_eq!(at(100.0), Some(("pricing".to_string(), "#card/pricing".to_string())));
	assert_eq!(at(400.0), Some(("notes".to_string(), "#app/notes".to_string())));
	assert_eq!(at(700.0), Some(("door".to_string(), "#canvas/launch".to_string())));
	assert!(host_at(&view, (50.0, 350.0)).is_none() && host_at(&view, (900.0, 700.0)).is_none());
}
