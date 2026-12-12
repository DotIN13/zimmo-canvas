//! What is drawn over the canvas, state by state.

use crate::desk::{Desk, META, NONE, SHIFT, boxes};
use engine_paint::list::Op;
use engine_paint::overlay::{Overlay, paint_overlay};
use serde_json::json;

fn kinds(overlay: &Overlay) -> Vec<&str> {
	overlay.boxes.iter().map(|outline| outline.kind.as_str()).collect()
}

#[test]
fn hover_follows_the_item_s_own_shape_and_nothing_else() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"ellipse","id":"round","x":0,"y":0,"width":100,"height":60},
		{"type":"rectangle","id":"soft","x":200,"y":0,"width":100,"height":100,"cornerRadius":12}
	]}));
	assert!(desk.overlay().is_empty(), "edit mode with nothing under the pointer draws nothing");
	desk.move_to(50.0, 30.0, NONE);
	let overlay = desk.overlay();
	assert!(overlay.boxes.is_empty() && overlay.dots.is_empty() && overlay.lines.is_empty());
	assert_eq!(overlay.paths.len(), 1);
	let hover = &overlay.paths[0];
	assert_eq!((hover.kind.as_str(), hover.x, hover.y), ("hover", 0.0, 0.0));
	assert!(hover.d.contains('A'), "round on a round item: {}", hover.d);
	desk.move_to(250.0, 50.0, NONE);
	assert!(desk.overlay().paths[0].d.starts_with("M12 0"), "its own rounded corners");
	// the corner of the ellipse's box is not the ellipse: nothing lights there
	desk.move_to(4.0, 4.0, NONE);
	assert!(desk.overlay().is_empty());
}

#[test]
fn a_selected_item_has_its_outline_four_round_handles_and_four_side_dots() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	let overlay = desk.overlay();
	assert_eq!(kinds(&overlay), ["selection"], "square to its box, and what is selected is not also outlined as hovered");
	let handles: Vec<(f64, f64)> = overlay.dots.iter().filter(|dot| dot.kind == "handle").map(|dot| (dot.x, dot.y)).collect();
	assert_eq!(handles, [(200.0, 0.0), (300.0, 0.0), (300.0, 100.0), (200.0, 100.0)]);
	assert!(overlay.dots.iter().filter(|dot| dot.kind == "handle").all(|dot| dot.px == 10.0), "10 across at any zoom");
	let dots: Vec<(f64, f64, f32)> = overlay.dots.iter().filter(|dot| dot.kind == "dot").map(|dot| (dot.x, dot.y, dot.px)).collect();
	assert_eq!(dots, [(250.0, -14.0, 8.0), (314.0, 50.0, 8.0), (250.0, 114.0, 8.0), (186.0, 50.0, 8.0)]);
	assert!(overlay.labels.is_empty(), "the size shows only while it is resized");
	// the handle under the pointer fills, and the dot under it grows to 12
	desk.move_to(300.0, 100.0, NONE);
	assert_eq!(desk.overlay().dots.iter().filter(|dot| dot.kind == "handle-on").count(), 1);
	desk.move_to(314.0, 50.0, NONE);
	let grown: Vec<f32> = desk.overlay().dots.iter().filter(|dot| dot.kind == "dot-on").map(|dot| dot.px).collect();
	assert_eq!(grown, [12.0]);
	// under any tool but select, no handles at all
	desk.set_tool(crate::Tool::Note);
	assert!(desk.overlay().dots.is_empty());
}

#[test]
fn the_painter_draws_no_glow_and_no_shadow_and_round_handles() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"ellipse","id":"round","x":0,"y":0,"width":100,"height":100},
		{"type":"rectangle","id":"soft","x":200,"y":0,"width":100,"height":100,"cornerRadius":40}
	]}));
	desk.click(50.0, 50.0, NONE);
	desk.move_to(250.0, 50.0, NONE);
	let overlay = desk.overlay();
	assert_eq!(kinds(&overlay), ["selection"]);
	assert_eq!(overlay.paths.iter().map(|path| path.kind.as_str()).collect::<Vec<_>>(), ["hover"]);
	let mut ops = Vec::new();
	paint_overlay(&overlay, 0.0, 0.0, 1.0, 1.0, &mut ops);
	assert!(!ops.is_empty());
	for op in &ops {
		assert!(matches!(op, Op::Shape { .. }), "only plain shapes: no mesh, no glow, no shadow: {op:?}");
	}
	let selection: Vec<f32> = ops
		.iter()
		.filter_map(|op| if let Op::Shape { stroke: Some((width, _)), shape, .. } = op { (shape.w == 100.0 && !shape.ellipse).then_some(*width) } else { None })
		.collect();
	assert_eq!(selection, [1.5], "the selection is 1.5 px, square to its box");
	let rings = ops.iter().filter(|op| matches!(op, Op::Shape { shape, stroke: Some((width, _)), .. } if shape.ellipse && shape.w == 10.0 && *width == 1.5)).count();
	assert_eq!(rings, 4, "four round handles in a 1.5 px ring");
}

#[test]
fn the_handles_stay_the_same_size_and_keep_their_distance_at_any_zoom() {
	let mut desk = Desk::editing(boxes());
	desk.click(250.0, 50.0, NONE);
	desk.camera = crate::Camera { x: 0.0, y: -200.0, zoom: 4.0 };
	let overlay = desk.overlay();
	let top = overlay.dots.iter().find(|dot| dot.kind == "dot").unwrap();
	assert_eq!((top.x, top.y, top.px), (250.0, -3.5, 8.0), "14 screen pixels above the box is 3.5 canvas units at four times");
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
	assert_eq!(overlay.dots.iter().filter(|dot| dot.kind == "handle").count(), 4);
	assert!(overlay.dots.iter().all(|dot| dot.kind != "dot"), "side dots are for one selected item");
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
	assert_eq!(overlay.dots.iter().filter(|dot| dot.kind == "handle").count(), 4);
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
	assert_eq!(desk.overlay().dots.len(), 8, "and has its four handles and four dots again when it lands");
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
		for piece in &overlay.paths {
			let before = ops.len();
			paint_overlay(&Overlay { paths: vec![piece.clone()], ..Overlay::default() }, 0.0, 0.0, 1.0, 1.0, &mut ops);
			assert!(ops.len() > before, "the painter draws no path of kind {}", piece.kind);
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
fn the_selections_size_is_said_under_the_middle_of_its_foot_while_it_is_resized() {
	let mut desk = Desk::editing(json!({"children":[
		{"type":"rectangle","id":"a","x":0,"y":0,"width":470,"height":310},
		{"type":"rectangle","id":"b","x":600,"y":0,"width":100.5,"height":40.6},
		{"type":"rectangle","id":"turned","x":300,"y":600,"width":200,"height":50,"rotation":90}
	]}));
	let label = |desk: &Desk| desk.overlay().labels.iter().map(|label| (label.kind.clone(), label.text.clone(), label.x, label.y)).collect::<Vec<_>>();
	assert!(label(&desk).is_empty(), "nothing selected, nothing said");
	desk.click(50.0, 50.0, NONE);
	assert!(label(&desk).is_empty(), "selected, and not resized: no size");
	// while its corner is held, the size shows
	desk.down(470.0, 310.0, META);
	desk.move_to(470.0, 310.0, META);
	desk.move_to(470.5, 310.0, META);
	desk.move_to(470.0, 310.0, META);
	assert_eq!(label(&desk), [("size".to_string(), "470 × 310".to_string(), 235.0, 310.0)]);
	desk.up(470.0, 310.0, META);
	assert!(label(&desk).is_empty(), "and goes when it is let go");
	// browse mode has no overlay at all
	let browsing = desk.editor.set_mode(crate::Mode::Browse);
	assert!(browsing.taken && desk.overlay().is_empty());
}
