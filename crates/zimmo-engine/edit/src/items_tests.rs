//! Finding items in the scene and the document.

use super::*;
use crate::desk::{Desk, boxes};
use serde_json::json;

#[test]
fn an_item_is_found_with_its_box_and_what_it_is_in() {
	let desk = Desk::new(boxes());
	let inner = find(&desk.scene, "in").unwrap();
	assert_eq!(inner.bounds(), Rect { x: 20.0, y: 420.0, w: 60.0, h: 60.0 });
	assert_eq!(inner.parent().unwrap().id(), "page");
	assert_eq!(inner.place_in_parent(), (20.0, 20.0));
	assert_eq!(inner.centre(), (50.0, 450.0));
	assert!(inner.in_document() && inner.visible());
	assert!(find(&desk.scene, "nobody").is_none());
	let page = find(&desk.scene, "page").unwrap();
	assert_eq!(page.children().map(|child| child.id().to_string()).collect::<Vec<_>>(), ["in", "title"]);
	assert!(inner.is_under(page.index) && !page.is_under(inner.index));
}

#[test]
fn a_frame_lays_out_unless_it_says_not_and_its_children_are_then_in_its_flow() {
	let desk = Desk::new(json!({"children":[
		{"type":"frame","id":"row","x":0,"y":0,"width":300,"height":100,"children":[
			{"type":"rectangle","id":"first","width":50,"height":50},
			{"type":"rectangle","id":"pinned","layoutPosition":"absolute","x":200,"y":10,"width":20,"height":20}
		]},
		{"type":"frame","id":"free","layout":"none","x":0,"y":200,"width":300,"height":100,"children":[{"type":"rectangle","id":"loose","x":5,"y":5,"width":50,"height":50}]},
		{"type":"group","id":"g","x":400,"y":0,"children":[{"type":"rectangle","id":"grouped","x":10,"y":10,"width":50,"height":50}]}
	]}));
	let found = |id: &str| find(&desk.scene, id).unwrap();
	assert!(found("row").lays_out() && !found("free").lays_out() && !found("g").lays_out());
	assert!(found("first").in_flow());
	assert!(!found("pinned").in_flow() && !found("loose").in_flow() && !found("grouped").in_flow() && !found("row").in_flow());
}

#[test]
fn a_part_of_a_copy_of_a_component_is_not_an_item_of_the_document() {
	let desk = Desk::new(json!({"children":[
		{"type":"frame","id":"button","reusable":true,"x":0,"y":0,"width":100,"height":40,"layout":"none","children":[{"type":"text","id":"label","content":"OK"}]},
		{"type":"ref","id":"copy","ref":"button","x":200,"y":0}
	]}));
	assert!(find(&desk.scene, "copy").unwrap().in_document());
	assert!(!find(&desk.scene, "copy/label").unwrap().in_document());
}

#[test]
fn a_place_under_a_parent_puts_the_corner_where_it_is_asked() {
	let desk = Desk::new(json!({"children":[
		{"type":"frame","id":"plain","layout":"none","x":100,"y":50,"width":300,"height":300,"children":[{"type":"rectangle","id":"p","x":10,"y":10,"width":10,"height":10}]},
		{"type":"frame","id":"turned","layout":"none","x":600,"y":300,"width":200,"height":200,"rotation":90,"children":[{"type":"rectangle","id":"t","x":30,"y":40,"width":10,"height":10}]},
		{"type":"group","id":"g","x":100,"y":500,"children":[{"type":"rectangle","id":"far","x":50,"y":60,"width":10,"height":10}]}
	]}));
	let found = |id: &str| find(&desk.scene, id).unwrap();
	assert_eq!(place_under(None, (7.0, 9.0)), (7.0, 9.0));
	assert_eq!(place_under(Some(&found("plain")), (150.0, 80.0)), (50.0, 30.0));
	// each child's own corner comes back as its own x and y, turned parent or not
	for (parent, child, at) in [("plain", "p", (10.0, 10.0)), ("turned", "t", (30.0, 40.0)), ("g", "far", (50.0, 60.0))] {
		let corner = found(child).world().apply(0.0, 0.0);
		let (x, y) = place_under(Some(&found(parent)), corner);
		assert!((x - at.0).abs() < 1e-9 && (y - at.1).abs() < 1e-9, "{child}: {x} {y}");
	}
	// a step right on the canvas is a step along the turned frame's own axes
	let (across, down) = step_in_parent(&found("t"), (10.0, 0.0));
	assert!(across.abs() < 1e-9 && (down - 10.0).abs() < 1e-9, "{across} {down}");
	assert_eq!(step_in_parent(&found("plain"), (10.0, 5.0)), (10.0, 5.0));
}

#[test]
fn the_document_says_what_is_in_what_and_in_which_order() {
	let desk = Desk::new(boxes());
	let document = &desk.document;
	assert_eq!(parent_id(document, "in").as_deref(), Some("page"));
	assert_eq!(parent_id(document, "a"), None);
	assert_eq!((index_of(document, "c"), index_of(document, "title"), index_of(document, "nobody")), (Some(2), Some(1), None));
	assert_eq!(child_ids(document, Some("page")), ["in", "title"]);
	assert_eq!(child_ids(document, None), ["a", "b", "c", "page"]);
	assert!(is_inside(document, "in", "page") && !is_inside(document, "page", "in") && !is_inside(document, "page", "page"));
	// in drawing order, without what lies inside another, and without what is not there
	let picked: Vec<String> = ["title", "page", "nobody", "c", "a"].iter().map(|id| id.to_string()).collect();
	assert_eq!(tops(document, &picked), ["a", "c", "page"]);
}

#[test]
fn places_are_written_against_the_list_as_each_edit_leaves_it() {
	let desk = Desk::new(json!({"children":[
		{"type":"rectangle","id":"a"},{"type":"rectangle","id":"b"},{"type":"rectangle","id":"c"},{"type":"rectangle","id":"d"},
		{"type":"frame","id":"f","children":[{"type":"rectangle","id":"x"}]}
	]}));
	let ids = |list: &[&str]| list.iter().map(|id| id.to_string()).collect::<Vec<String>>();
	let after = |moving: &[&str], parent: Option<&str>, index: usize| {
		let mut file = desk.file();
		zimmo_history::pen::apply(&mut file, &places(&desk.document, &ids(moving), parent, index)).unwrap();
		let list = match parent {
			Some(parent) => zimmo_history::pen::find(&file, parent).unwrap()["children"].clone(),
			None => file["children"].clone(),
		};
		list.as_array().unwrap().iter().map(|item| item["id"].as_str().unwrap().to_string()).collect::<Vec<_>>()
	};
	// two from the front, to just before what stays last
	assert_eq!(after(&["a", "b"], None, 2), ["c", "d", "a", "b", "f"]);
	// to the very front and the very back, keeping their order
	assert_eq!(after(&["c", "d"], None, 0), ["c", "d", "a", "b", "f"]);
	assert_eq!(after(&["a", "c"], None, usize::MAX), ["b", "d", "f", "a", "c"]);
	// into another parent, after what it holds
	assert_eq!(after(&["a", "d"], Some("f"), 1), ["x", "a", "d"]);
	assert_eq!(after(&["a", "d"], Some("f"), 0), ["a", "d", "x"]);
}
