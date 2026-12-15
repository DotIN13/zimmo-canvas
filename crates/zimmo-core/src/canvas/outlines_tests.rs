use super::*;
use crate::testing::{call, core};
use engine_paint::look::Look;
use engine_paint::outline_of::MOST_BOXES;
use engine_scene::Rect;
use serde_json::json;
use std::sync::Arc;

/// A canvas called "plan" holding these top-level items, and its outline as `home.outlines` answers it.
async fn outline_of(core: &Arc<Core>, items: Value) -> Value {
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	for item in items.as_array().expect("a list of items") {
		call(core, "canvas.insert", json!({ "canvas": "plan", "item": item })).await;
	}
	call(core, "home.outlines", json!({})).await[0].clone()
}

/// The kind and the hue of each box, in order.
fn kinds_and_hues(outline: &Value) -> Vec<(String, i32)> {
	outline["boxes"]
		.as_array()
		.expect("boxes")
		.iter()
		.map(|one| (one[4].as_str().unwrap_or_default().to_string(), one[5].as_i64().unwrap_or(0) as i32))
		.collect()
}

/// A picture file of one colour, as PNG bytes.
fn png_of(colour: [u8; 4]) -> Vec<u8> {
	let mut file = std::io::Cursor::new(Vec::new());
	image::RgbaImage::from_pixel(8, 8, image::Rgba(colour)).write_to(&mut file, image::ImageFormat::Png).expect("a PNG");
	file.into_inner()
}

fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
	Rect { x, y, w, h }
}

#[test]
fn the_window_is_what_is_drawn_plus_a_margin_never_small_and_always_16_by_10() {
	// empty: a screen's worth about 0,0
	assert_eq!(window(None), rect(-800.0, -500.0, 1600.0, 1000.0));
	assert_eq!(window(Some(Rect::default())), rect(-800.0, -500.0, 1600.0, 1000.0));
	// small: still a screen's worth, about what is drawn
	assert_eq!(window(Some(rect(0.0, 0.0, 100.0, 100.0))), rect(-750.0, -450.0, 1600.0, 1000.0));
	// wide: 5% each way makes 4,400 across, and the height follows the shape
	assert_eq!(window(Some(rect(0.0, 0.0, 4000.0, 100.0))), rect(-200.0, -1325.0, 4400.0, 2750.0));
	// tall: 3,300 down, and the width follows
	assert_eq!(window(Some(rect(0.0, 0.0, 100.0, 3000.0))), rect(-2590.0, -150.0, 5280.0, 3300.0));
	// already 16:10 and large: only the margin is added
	assert_eq!(window(Some(rect(1000.0, 1000.0, 3200.0, 2000.0))), rect(840.0, 900.0, 3520.0, 2200.0));
}

#[test]
fn a_hue_is_the_colours_own_in_oklch_and_a_grey_has_none() {
	let of = |written: &str| named_hue(written);
	assert!((255..=265).contains(&of("#3b82f6")), "a clear blue is near 260: {}", of("#3b82f6"));
	assert!((25..=33).contains(&of("#ff0000")), "red is near 29: {}", of("#ff0000"));
	assert!((138..=146).contains(&of("#00ff00")), "green is near 142: {}", of("#00ff00"));
	assert_eq!((of("#888888"), of("#ffffff"), of("#000000"), of("#f3f4f6")), (-1, -1, -1, -1));
	assert_eq!(of("not a colour"), -1);
}

#[test]
fn a_pictures_main_colour_is_that_of_its_vivid_pixels() {
	assert!((25..=33).contains(&main_hue(&png_of([230, 20, 20, 255]))));
	assert_eq!(main_hue(&png_of([128, 128, 128, 255])), -1, "a grey picture has no hue");
	assert_eq!(main_hue(&png_of([255, 0, 0, 255])), -1, "glare is left out: its brightest channel is past 248");
	assert_eq!(main_hue(b"not a picture"), -1);
	// a grey picture with a blue patch over a sixteenth of it: the patch is its colour
	let mut patched = image::RgbaImage::from_pixel(8, 8, image::Rgba([128, 128, 128, 255]));
	for (x, y) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
		patched.put_pixel(x, y, image::Rgba([40, 80, 220, 255]));
	}
	let mut file = std::io::Cursor::new(Vec::new());
	patched.write_to(&mut file, image::ImageFormat::Png).expect("a PNG");
	assert!((255..=270).contains(&main_hue(&file.into_inner())));
}

#[tokio::test]
async fn a_box_is_fitted_to_the_window_in_65535ths() {
	let scratch = core();
	let core = &scratch.core;
	// 1,600 by 1,000 at 0,0: the window is 1,760 by 1,100 from -80,-50
	let outline = outline_of(core, json!([{ "type": "rectangle", "x": 0, "y": 0, "width": 1600, "height": 1000, "fill": "#3b82f6" }])).await;
	assert_eq!(outline["canvas"], "plan");
	assert_eq!(outline["window"], json!({ "x": -80.0, "y": -50.0, "width": 1760.0, "height": 1100.0 }));
	// its left edge is 80 of 1,760 across (2,979 of 65,535) and its right 1,680 (62,556)
	assert_eq!(outline["boxes"], json!([[2979, 2979, 59577, 59577, "shape", 260]]));
	assert_eq!(
		Some(outline["version"].as_str().unwrap_or_default()),
		core.canvases.revisions(core, "plan", 1).unwrap().first().map(|newest| newest.version.as_str())
	);
}

#[tokio::test]
async fn each_item_is_a_box_of_its_kind() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Pricing" })).await;
	std::fs::create_dir_all(scratch.root.join("assets/launch")).unwrap();
	std::fs::write(scratch.root.join("assets/launch/sea.png"), png_of([40, 80, 220, 255])).unwrap();
	let outline = outline_of(
		core,
		json!([
			{ "type": "card", "id": "card", "url": "#card/pricing", "x": 0, "y": 0, "width": 400, "height": 250 },
			{ "type": "card", "id": "app-card", "url": "#app/notes", "x": 500, "y": 0, "width": 400, "height": 250 },
			{ "type": "browser", "id": "browser", "url": "#app/notes", "x": 1000, "y": 0, "width": 400, "height": 250 },
			{ "type": "note", "id": "note", "content": "Ship it", "x": 0, "y": 300 },
			{ "type": "text", "id": "words", "content": "Launch plan", "x": 500, "y": 300, "fill": "#3b82f6" },
			{ "type": "rectangle", "id": "photo", "x": 0, "y": 600, "width": 200, "height": 100, "fill": { "type": "image", "url": "#asset/launch/sea.png" } },
			{ "type": "ellipse", "id": "dot", "x": 300, "y": 600, "width": 100, "height": 100, "fill": "#888888" },
			{ "type": "frame", "id": "panel", "x": 500, "y": 600, "width": 300, "height": 200, "layout": "none", "fill": "#ff0000", "children": [] },
			{ "type": "path", "id": "stroke", "x": 900, "y": 600, "width": 100, "height": 50, "geometry": "M0 0L100 50", "stroke": "#000000", "strokeWidth": 2 },
			{ "type": "path", "id": "blob", "x": 1100, "y": 600, "width": 100, "height": 50, "geometry": "M0 0L100 50L0 50Z", "fill": "#00ff00" },
			{ "type": "rectangle", "id": "hidden", "x": 0, "y": 900, "width": 100, "height": 100, "fill": "#ff0000", "enabled": false },
			{ "type": "rectangle", "id": "speck", "x": 200, "y": 900, "width": 0.5, "height": 0.5, "fill": "#ff0000" },
			{ "type": "rectangle", "id": "from", "x": 0, "y": 1100, "width": 100, "height": 100 },
			{ "type": "rectangle", "id": "to", "x": 600, "y": 1100, "width": 100, "height": 100 },
			{ "type": "path", "id": "join", "metadata": { "type": "arrow", "start": { "item": "from" }, "end": { "item": "to" } } }
		]),
	)
	.await;
	let note = hue(&Look::of(false).note);
	assert!((95..=110).contains(&note), "a note's own paper is yellow: {note}");
	let sea = kinds_and_hues(&outline)[5].1;
	assert!((255..=270).contains(&sea), "the picture's blue: {sea}");
	assert_eq!(
		kinds_and_hues(&outline),
		[
			("card", -1),
			("app", -1),
			("app", -1),
			("note", note),
			("text", -1),
			("image", sea),
			("shape", -1),
			("frame", 29),
			("line", -1),
			("shape", 142),
			// the hidden one and the speck are left out; then the two ends of the arrow, and the arrow
			("shape", -1),
			("shape", -1),
			("line", -1)
		]
		.map(|(kind, hue)| (kind.to_string(), hue))
	);
	// the arrow runs between its two items
	let boxes = outline["boxes"].as_array().unwrap();
	let (from, to, arrow) = (&boxes[10], &boxes[11], &boxes[12]);
	assert!(
		arrow[0].as_u64() >= from[0].as_u64() && arrow[0].as_u64().unwrap() + arrow[2].as_u64().unwrap() <= to[0].as_u64().unwrap() + to[2].as_u64().unwrap()
	);
}

#[tokio::test]
async fn an_outline_is_two_levels_deep_and_a_frame_that_draws_nothing_is_no_level() {
	let scratch = core();
	let core = &scratch.core;
	let square = |id: &str, fill: &str| json!({ "type": "rectangle", "id": id, "x": 10, "y": 10, "width": 20, "height": 20, "fill": fill });
	let outline = outline_of(
		core,
		json!([
			// a filled frame, a filled frame in it, and a square in that: the square is a third level
			{ "type": "frame", "id": "outer", "x": 0, "y": 0, "width": 400, "height": 300, "layout": "none", "fill": "#ffffff", "children": [
				{ "type": "frame", "id": "inner", "x": 20, "y": 20, "width": 200, "height": 100, "layout": "none", "fill": "#3b82f6", "children": [square("deep", "#ff0000")] },
				{ "type": "text", "id": "label", "x": 20, "y": 200, "content": "Second level" }
			] },
			// a frame with neither fill nor stroke, and a group: no boxes, and their children take their place
			{ "type": "frame", "id": "bare", "x": 500, "y": 0, "width": 400, "height": 300, "layout": "none", "children": [
				{ "type": "frame", "id": "ruled", "x": 0, "y": 0, "width": 100, "height": 100, "layout": "none", "stroke": "#00ff00", "strokeWidth": 1, "children": [square("under", "#ff0000")] },
				{ "type": "group", "id": "pair", "x": 200, "y": 0, "children": [square("first", "#ff0000"), square("second", "#00ff00")] }
			] }
		]),
	)
	.await;
	assert_eq!(
		kinds_and_hues(&outline),
		[("frame", -1), ("frame", 260), ("text", -1), ("frame", -1), ("shape", 29), ("shape", 29), ("shape", 142)].map(|(kind, hue)| (kind.to_string(), hue))
	);
}

#[tokio::test]
async fn a_fills_hue_is_its_first_colour_wherever_it_is_written() {
	let scratch = core();
	let core = &scratch.core;
	let filled = |x: f64, fill: Value| json!({ "type": "rectangle", "x": x, "y": 0, "width": 100, "height": 100, "fill": fill });
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	// a variable with a light and a dark value: the light one counts
	std::fs::write(
		scratch.root.join("canvases/plan/canvas.pen"),
		json!({ "version": "2.26", "name": "Plan",
			"themes": { "mode": ["light", "dark"] },
			"variables": { "brand": { "type": "color", "value": [{ "value": "#3b82f6", "theme": { "mode": "light" } }, { "value": "#ff0000", "theme": { "mode": "dark" } }] } },
			"children": [
				filled(0.0, json!("$brand")),
				filled(200.0, json!([{ "type": "color", "color": "#ff0000", "enabled": false }, { "type": "color", "color": "#00ff00" }, "#3b82f6"])),
				filled(400.0, json!({ "type": "gradient", "colors": [{ "color": "#00ff00", "position": 1 }, { "color": "#3b82f6", "position": 0 }] })),
				filled(600.0, json!("#88888800")),
				filled(800.0, json!("#8a8a8a"))
			] })
		.to_string(),
	)
	.unwrap();
	core.canvases.file_changed(core, "plan", &core.person()).unwrap();
	let outline = call(core, "home.outlines", json!({})).await[0].clone();
	let hues: Vec<i32> = kinds_and_hues(&outline).into_iter().map(|(_, hue)| hue).collect();
	assert_eq!(hues, [260, 142, 260, -1, -1]);
}

#[tokio::test]
async fn a_cards_hue_is_the_colour_it_names_else_its_pictures() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "card.create", json!({ "title": "Pricing" })).await;
	let placed = json!([{ "type": "card", "url": "#card/pricing", "x": 0, "y": 0, "width": 400, "height": 250 }]);
	assert_eq!(kinds_and_hues(&outline_of(core, placed).await), [("card".to_string(), -1)], "no colour named and no picture kept: grey");
	// a picture of it is kept (as the pictures' worker keeps one): its main colour is the card's
	let pictures = crate::pictures::folder(core);
	std::fs::create_dir_all(&pictures).unwrap();
	let mut webp = std::io::Cursor::new(Vec::new());
	image::RgbaImage::from_pixel(8, 8, image::Rgba([40, 80, 220, 255])).write_to(&mut webp, image::ImageFormat::WebP).unwrap();
	std::fs::write(pictures.join("abc.webp"), webp.into_inner()).unwrap();
	core.db.keep("picture:#card/pricing:512:light", "abc");
	let mut heard = core.events.listen();
	card_changed(core, "pricing");
	core.outlines.remake_waiting(core);
	let told = std::iter::from_fn(|| heard.try_recv().ok()).find(|event| event.name == "outline.changed").expect("the canvas that places the card is told");
	let from_picture = told.data["boxes"][0][5].as_i64().unwrap();
	assert!((255..=270).contains(&from_picture), "the picture's blue: {from_picture}");
	// card.json names a colour: that one counts, and the canvas is told when the file is taken in
	let manifest = scratch.root.join("cards/pricing/card.json");
	let mut named: Value = serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
	named["color"] = json!("#ff0000");
	std::fs::write(&manifest, named.to_string()).unwrap();
	core.cards.files_changed(core, "pricing", &core.person()).unwrap();
	tokio::time::sleep(std::time::Duration::from_millis(REMADE_EVERY + 20)).await;
	core.outlines.remake_waiting(core);
	let told = std::iter::from_fn(|| heard.try_recv().ok()).find(|event| event.name == "outline.changed").expect("told again");
	// 400 by 250 in a window of 1,600 by 1,000 about its middle: a quarter of it each way
	assert_eq!(told.data["boxes"][0], json!([24576, 24576, 16383, 16383, "card", 29]));
}

#[tokio::test]
async fn home_outlines_answers_one_outline_a_canvas_and_follows_its_changes() {
	let scratch = core();
	let core = &scratch.core;
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	call(core, "canvas.create", json!({ "title": "Research" })).await;
	let all = call(core, "home.outlines", json!({})).await;
	let names: Vec<&str> = all.as_array().unwrap().iter().filter_map(|outline| outline["canvas"].as_str()).collect();
	assert_eq!(names, ["plan", "research"], "every canvas, and not Home");
	// an empty canvas: a screen's worth about 0,0, and no boxes
	assert_eq!((&all[0]["window"], &all[0]["boxes"]), (&json!({ "x": -800.0, "y": -500.0, "width": 1600.0, "height": 1000.0 }), &json!([])));
	// kept in the database, at the canvas's version
	assert_eq!(core.db.outline("plan").map(|(version, _)| json!(version)), Some(all[0]["version"].clone()));
	// the canvas changes: whoever asks gets the outline of what is there now
	call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "content": "Ship it", "x": 0, "y": 0 } })).await;
	let after = call(core, "home.outlines", json!({})).await;
	assert_ne!(after[0]["version"], all[0]["version"]);
	assert_eq!(after[0]["boxes"].as_array().map(Vec::len), Some(1));
	assert_eq!(after[1], all[1], "the other canvas's is as it was kept");
	// a removed canvas has none
	call(core, "canvas.remove", json!({ "canvas": "research" })).await;
	assert_eq!(call(core, "home.outlines", json!({})).await.as_array().map(Vec::len), Some(1));
	assert_eq!(core.db.outline("research"), None);
}

#[tokio::test]
async fn pages_are_told_of_a_new_outline_at_most_every_500_ms_a_canvas() {
	let scratch = core();
	let core = &scratch.core;
	let mut heard = core.events.listen();
	let mut outlines_heard = move || std::iter::from_fn(|| heard.try_recv().ok()).filter(|event| event.name == "outline.changed").collect::<Vec<_>>();
	call(core, "canvas.create", json!({ "title": "Plan" })).await;
	core.outlines.remake_waiting(core);
	let first = outlines_heard();
	assert_eq!(first.len(), 1, "a new canvas's empty outline");
	assert_eq!((first[0].data["canvas"].as_str(), first[0].about.as_deref()), (Some("plan"), Some("#canvas/plan")));
	// two changes straight after: nothing is sent until 500 ms have passed, then one outline of both
	for x in [0, 300] {
		call(core, "canvas.insert", json!({ "canvas": "plan", "item": { "type": "note", "content": "Ship it", "x": x, "y": 0 } })).await;
		core.outlines.remake_waiting(core);
	}
	assert_eq!(outlines_heard().len(), 0);
	tokio::time::sleep(std::time::Duration::from_millis(REMADE_EVERY + 20)).await;
	core.outlines.remake_waiting(core);
	let then = outlines_heard();
	assert_eq!(then.len(), 1);
	assert_eq!(then[0].data["boxes"].as_array().map(Vec::len), Some(2));
	// nothing waits now, and Home's own changes make no outline
	core.outlines.remake_waiting(core);
	assert_eq!(outlines_heard().len(), 0);
}

#[tokio::test]
async fn an_outline_holds_at_most_2000_boxes_the_largest() {
	let scratch = core();
	let core = &scratch.core;
	let specks: Vec<Value> = (0..MOST_BOXES + 50)
		.map(|n| json!({ "type": "rectangle", "x": (n % 100) * 10, "y": (n / 100) * 10, "width": 4, "height": 4, "fill": "#888888" }))
		.collect();
	let outline = outline_of(
		core,
		json!([
			{ "type": "frame", "x": 0, "y": 0, "width": 1000, "height": 300, "layout": "none", "children": specks },
			{ "type": "rectangle", "x": 0, "y": 400, "width": 500, "height": 500, "fill": "#3b82f6" }
		]),
	)
	.await;
	let boxes = outline["boxes"].as_array().unwrap();
	assert_eq!(boxes.len(), MOST_BOXES);
	assert_eq!(boxes.last().map(|last| last[5].clone()), Some(json!(260)), "the large one stays, in its place at the end");
}
