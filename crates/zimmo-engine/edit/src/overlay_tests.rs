//! What is drawn over the canvas, state by state.

use crate::desk::{Desk, META, NONE, SHIFT, boxes};
use engine_paint::list::Op;
use engine_paint::overlay::{Overlay, paint_overlay};
use serde_json::json;

fn kinds(overlay: &Overlay) -> Vec<&str> {
	overlay.boxes.iter().map(|outline| outline.kind.as_str()).collect()
}

#[test]
fn hover_is_one_thin_outline_and_nothing_else() {
	let mut desk = Desk::editing(boxes());
	assert!(desk.overlay().is_empty(), "edit mode with nothing under the pointer draws nothing");
	desk.move_to(250.0, 50.0, NONE);
	let overlay = desk.overlay();
	assert_eq!(kinds(&overlay), ["hover"]);
	assert_eq!((overlay.boxes[0].x, overlay.boxes[0].y, overlay.boxes[0].w, overlay.boxes[0].h, overlay.boxes[0].r), (200.0, 0.0, 100.0, 100.0, 0.0));
	assert!(overlay.dots.is_empty() && overlay.lines.is_empty() && overlay.paths.is_empty());
}

#[test]
fn a_selected_item_has_its_outline_eight_handles_a_turn_handle_and_a_link_handle() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	let overlay = desk.overlay();
	assert_eq!(kinds(&overlay), ["selection"], "what is selected is not also outlined as hovered");
	let handles: Vec<(f64, f64)> = overlay.dots.iter().filter(|dot| dot.kind == "handle").map(|dot| (dot.x, dot.y)).collect();
	assert_eq!(handles, [(200.0, 0.0), (250.0, 0.0), (300.0, 0.0), (300.0, 50.0), (300.0, 100.0), (250.0, 100.0), (200.0, 100.0), (200.0, 50.0)]);
	assert!(overlay.dots.iter().all(|dot| dot.px == 8.0), "small squares, the same size at any zoom");
	let other: Vec<(&str, f64, f64)> = overlay.dots.iter().filter(|dot| dot.kind != "handle").map(|dot| (dot.kind.as_str(), dot.x, dot.y)).collect();
	assert_eq!(other, [("handle-round", 250.0, -24.0), ("side", 320.0, 50.0)]);
}

#[test]
fn the_painter_draws_it_thin_and_square() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"ellipse","id":"round","x":0,"y":0,"width":100,"height":100},
		{"type":"rectangle","id":"soft","x":200,"y":0,"width":100,"height":100,"cornerRadius":40}
	]}));
	desk.click(50.0, 50.0, NONE);
	desk.move_to(250.0, 50.0, NONE);
	let overlay = desk.overlay();
	assert_eq!(kinds(&overlay), ["hover", "selection"]);
	let mut ops = Vec::new();
	paint_overlay(&overlay, 0.0, 0.0, 1.0, 1.0, &mut ops);
	assert!(!ops.is_empty());
	for op in &ops {
		match op {
			Op::Shape { shape, .. } => assert!(shape.radii == [0.0; 4] && !shape.ellipse, "square even round the round items: {op:?}"),
			other => panic!("only plain boxes, no glow and no shadow: {other:?}"),
		}
	}
	let widths: Vec<f32> = ops
		.iter()
		.filter_map(|op| if let Op::Shape { stroke: Some((width, _)), shape, .. } = op { (shape.w == 100.0).then_some(*width) } else { None })
		.collect();
	assert_eq!(widths, [1.0, 1.5], "one pixel on hover, one and a half when selected");
}

#[test]
fn the_handles_stay_the_same_size_and_keep_their_distance_at_any_zoom() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	desk.camera = crate::Camera { x: 0.0, y: -200.0, zoom: 4.0 };
	let overlay = desk.overlay();
	let turn = overlay.dots.iter().find(|dot| dot.kind == "handle-round").unwrap();
	assert_eq!((turn.x, turn.y, turn.px), (250.0, -6.0, 8.0), "24 screen pixels above the box is 6 canvas units at four times");
	// zoomed far out the box is too small for handles in the middle of its edges
	desk.camera = crate::Camera { x: 0.0, y: 0.0, zoom: 0.25 };
	assert_eq!(desk.overlay().dots.iter().filter(|dot| dot.kind == "handle").count(), 4);
}

#[test]
fn several_selected_items_each_have_a_thin_outline_and_share_one_box() {
	let mut desk = Desk::editing(boxes());
	desk.click(50.0, 50.0, NONE);
	desk.click(250.0, 50.0, SHIFT);
	let overlay = desk.overlay();
	assert_eq!(kinds(&overlay), ["selection-thin", "selection-thin", "selection-box"]);
	let around = &overlay.boxes[2];
	assert_eq!((around.x, around.y, around.w, around.h), (0.0, 0.0, 300.0, 100.0));
	assert_eq!(overlay.dots.iter().filter(|dot| dot.kind == "handle").count(), 8);
	assert!(overlay.dots.iter().all(|dot| dot.kind != "side"), "a link is drawn from one item");
}

#[test]
fn a_turned_item_s_outline_turns_with_it() {
	let mut desk = Desk::editing(json!({"children":[{"type":"rectangle","id":"r","x":300,"y":300,"width":100,"height":40,"rotation":90}]}));
	desk.click(320.0, 250.0, NONE);
	let overlay = desk.overlay();
	assert!(overlay.boxes.is_empty(), "an upright box would not fit it");
	let edges: Vec<_> = overlay.lines.iter().filter(|line| line.kind == "selection").collect();
	assert_eq!(edges.len(), 4);
	let near = |value: f64, wanted: f64| (value - wanted).abs() < 1e-9;
	assert!(
		near(edges[0].x1, 300.0) && near(edges[0].y1, 300.0) && near(edges[0].x2, 300.0) && near(edges[0].y2, 200.0),
		"its own top edge now runs up the screen: {:?}",
		edges[0]
	);
	assert_eq!(overlay.dots.iter().filter(|dot| dot.kind == "handle").count(), 8);
}

#[test]
fn the_marquee_is_a_box_of_its_own_kind_from_the_press_to_the_pointer() {
	let mut desk = Desk::editing(boxes());
	desk.down(600.0, 200.0, NONE);
	desk.move_to(350.0, 120.0, NONE);
	let overlay = desk.overlay();
	assert_eq!(kinds(&overlay), ["marquee"]);
	assert_eq!((overlay.boxes[0].x, overlay.boxes[0].y, overlay.boxes[0].w, overlay.boxes[0].h), (350.0, 120.0, 250.0, 80.0));
	desk.up(350.0, 120.0, NONE);
	assert!(desk.overlay().is_empty());
}

#[test]
fn a_moving_item_keeps_its_outline_and_loses_its_handles() {
	let mut desk = Desk::editing(boxes());
	desk.down(50.0, 50.0, META);
	desk.move_to(80.0, 250.0, META);
	let overlay = desk.overlay();
	assert_eq!(kinds(&overlay), ["selection"]);
	assert_eq!((overlay.boxes[0].x, overlay.boxes[0].y), (30.0, 200.0), "the outline is where the item is now");
	assert!(overlay.dots.is_empty());
	desk.up(80.0, 250.0, META);
	assert_eq!(desk.overlay().dots.len(), 10, "and has them again when it lands");
}

#[test]
fn the_frame_gone_into_is_faintly_outlined() {
	let mut desk = Desk::editing(boxes());
	desk.double_click(50.0, 450.0);
	let overlay = desk.overlay();
	assert_eq!(kinds(&overlay), ["kin", "selection"]);
	assert_eq!((overlay.boxes[0].x, overlay.boxes[0].y, overlay.boxes[0].w), (0.0, 400.0, 300.0));
}

#[test]
fn the_colours_are_the_look_s_light_and_dark() {
	let mut desk = Desk::editing(boxes());
	let light = desk.overlay();
	desk.scene = engine_scene::Scene::named("desk", &desk.document, true, &engine_scene::layout::Estimate);
	let dark = desk.overlay();
	assert_ne!(light.accent, dark.accent);
	assert_ne!(light.panel, dark.panel);
	assert_eq!(light.panel, [1.0, 1.0, 1.0]);
	assert!(light.guide[0] > 0.8 && light.guide[2] < 0.4, "guides are red: {:?}", light.guide);
}

#[test]
fn every_kind_the_editor_sends_is_one_the_painter_draws() {
	// each state's overlay painted: a kind the painter did not know would paint nothing
	let paints = |overlay: &Overlay| {
		let mut ops = Vec::new();
		for piece in &overlay.boxes {
			let before = ops.len();
			paint_overlay(&Overlay { boxes: vec![piece.clone()], ..Overlay::default() }, 0.0, 0.0, 1.0, 1.0, &mut ops);
			assert!(ops.len() > before, "the painter draws no box of kind {}", piece.kind);
		}
		for piece in &overlay.dots {
			let before = ops.len();
			paint_overlay(&Overlay { dots: vec![piece.clone()], ..Overlay::default() }, 0.0, 0.0, 1.0, 1.0, &mut ops);
			assert!(ops.len() > before, "the painter draws no dot of kind {}", piece.kind);
		}
		for piece in overlay.lines.iter().filter(|line| (line.x1, line.y1) != (line.x2, line.y2)) {
			let before = ops.len();
			paint_overlay(&Overlay { lines: vec![piece.clone()], ..Overlay::default() }, 0.0, 0.0, 1.0, 1.0, &mut ops);
			assert!(ops.len() > before, "the painter draws no line of kind {}", piece.kind);
		}
	};
	let mut desk = Desk::editing(json!({"children":[
		{"type":"frame","id":"row","x":100,"y":400,"width":400,"height":100,"gap":10,"padding":10,"children":[
			{"type":"rectangle","id":"one","width":80,"height":80},
			{"type":"rectangle","id":"two","width":80,"height":80}
		]},
		{"type":"rectangle","id":"a","x":0,"y":0,"width":100,"height":100},
		{"type":"rectangle","id":"b","x":200,"y":0,"width":100,"height":100}
	]}));
	// hover, selection and handles
	desk.click(50.0, 50.0, NONE);
	desk.move_to(250.0, 50.0, NONE);
	paints(&desk.overlay());
	// a move with a snap guide, into a row: the frame marked and the place shown
	desk.down(50.0, 50.0, NONE);
	desk.move_to(147.0, 60.0, NONE);
	paints(&desk.overlay());
	desk.move_to(205.0, 450.0, NONE);
	let dropping = desk.overlay();
	assert!(dropping.boxes.iter().any(|piece| piece.kind == "slot-frame") && dropping.lines.iter().any(|piece| piece.kind == "insert"));
	paints(&dropping);
	desk.key("Escape", NONE);
	// a child of a row carried along: its faint box
	desk.double_click(150.0, 450.0);
	desk.down(150.0, 450.0, NONE);
	desk.move_to(300.0, 450.0, NONE);
	assert!(desk.overlay().boxes.iter().any(|piece| piece.kind == "kin"));
	paints(&desk.overlay());
	desk.key("Escape", NONE);
	// a marquee, each draft, and a link being dragged to a target
	desk.down(900.0, 700.0, NONE);
	desk.move_to(700.0, 600.0, NONE);
	paints(&desk.overlay());
	desk.up(700.0, 600.0, NONE);
	for tool in [crate::Tool::Rectangle, crate::Tool::Ellipse, crate::Tool::Frame, crate::Tool::Card, crate::Tool::Text, crate::Tool::Arrow] {
		desk.set_tool(tool);
		desk.down(600.0, 100.0, NONE);
		desk.move_to(800.0, 250.0, NONE);
		let overlay = desk.overlay();
		assert!(!overlay.is_empty(), "{tool:?} shows its draft");
		paints(&overlay);
		desk.key("Escape", NONE);
	}
	desk.set_tool(crate::Tool::Link);
	desk.down(50.0, 50.0, NONE);
	desk.move_to(250.0, 50.0, NONE);
	let linking = desk.overlay();
	assert!(linking.boxes.iter().any(|piece| piece.kind == "join") && linking.lines.iter().any(|piece| piece.kind == "draft"));
	paints(&linking);
}

#[test]
fn the_selections_size_is_said_under_the_middle_of_its_foot() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"rectangle","id":"a","x":0,"y":0,"width":470,"height":310},
		{"type":"rectangle","id":"b","x":600,"y":0,"width":100.5,"height":40.6},
		{"type":"rectangle","id":"turned","x":300,"y":600,"width":200,"height":50,"rotation":90}
	]}));
	let label = |desk: &Desk| desk.overlay().labels.iter().map(|label| (label.kind.clone(), label.text.clone(), label.x, label.y)).collect::<Vec<_>>();
	assert!(label(&desk).is_empty(), "nothing selected, nothing said");
	desk.click(50.0, 50.0, NONE);
	assert_eq!(label(&desk), [("size".to_string(), "470 × 310".to_string(), 235.0, 310.0)]);
	// a size that is not whole is said to one place
	desk.click(650.0, 20.0, NONE);
	assert_eq!(label(&desk)[0].1, "100.5 × 40.6");
	// several: the box round them all
	desk.click(50.0, 50.0, SHIFT);
	assert_eq!(label(&desk), [("size".to_string(), "700.5 × 310".to_string(), 350.25, 310.0)]);
	// a turned item says its own width and height, under the lowest point it reaches
	desk.key("Escape", NONE);
	let turned = crate::items::find(&desk.scene, "turned").unwrap().bounds();
	desk.click(turned.cx(), turned.cy(), NONE);
	let said = label(&desk);
	assert_eq!(said[0].1, "200 × 50");
	assert!((said[0].2 - turned.cx()).abs() < 1e-6 && (said[0].3 - turned.bottom()).abs() < 1e-6, "{said:?} {turned:?}");
	// browse mode has no overlay at all
	let browsing = desk.editor.set_mode(crate::Mode::Browse);
	assert!(browsing.taken && desk.overlay().is_empty());
}
