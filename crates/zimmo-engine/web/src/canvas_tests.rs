//! The canvas's engine against a second history standing in for the core, and against the worker's
//! half taking its notes.

use super::*;
use crate::hosts::{ACTIVE, FAR, HOST_NUMBERS, SHOWN};
use crate::painter::TilePainter;
use engine_edit::{Modifiers, Pointer, Step as EditorStep};
use engine_text::atlas::Atlas;
use zimmo_history::{CanvasHistory, Edit, Meta};

const NOW: u64 = 1_765_150_300_000;

fn fonts() -> Vec<Vec<u8>> {
	engine_paint::fixtures::FONTS
		.iter()
		.map(|file| std::fs::read(format!("{}/../../../public/fonts/{file}", env!("CARGO_MANIFEST_DIR"))).expect("the fonts in public/fonts"))
		.collect()
}

/// The core's history of a small canvas.
fn core() -> CanvasHistory {
	CanvasHistory::create(
		&json!({ "version": "2.26", "children": [
			{ "type": "text", "id": "title", "x": 40, "y": 40, "fontSize": 24, "content": "Launch plan" },
			{ "type": "rectangle", "id": "box", "x": 40, "y": 120, "width": 200, "height": 100, "fill": "#dde3ee", "links": [{ "href": "card", "label": "feeds" }] },
			{ "type": "card", "id": "card", "url": "#card/pricing", "x": 400, "y": 120, "width": 320, "height": 200 },
			{ "type": "browser", "id": "app", "url": "apps/notes/", "x": 400, "y": 400, "width": 320, "height": 200 }
		] }),
		&Meta { caller: json!({ "kind": "agent", "id": "a1" }), time: 1, ..Meta::default() },
	)
	.unwrap()
}

/// The page's engine for that canvas, on a screen 1000 by 700.
fn open(core: &CanvasHistory) -> Canvas {
	let mut canvas = Canvas::new("plan", fonts(), false, &core.export_all(), Box::new(|| NOW)).unwrap();
	canvas.resize(1000.0, 700.0, 1.0);
	canvas
}

fn pointer(x: f64, y: f64, touch: bool) -> Pointer {
	Pointer { pointer: 1, x, y, button: 0, clicks: 1, modifiers: Modifiers::default(), touch }
}

fn wheel(x: f64, y: f64, delta_x: f64, delta_y: f64, zoom: bool) -> Input {
	Input::Wheel { x, y, delta_x, delta_y, modifiers: Modifiers { meta: zoom, ..Modifiers::default() }, pinch: false }
}

fn kinds(notes: &[Value]) -> Vec<&str> {
	notes.iter().map(|note| note["type"].as_str().unwrap()).collect()
}

/// A worker's half, fed every note the page has for it.
fn feed(painter: &mut TilePainter, canvas: &mut Canvas) {
	for note in canvas.take_notes() {
		painter.take(&note).unwrap_or_else(|why| panic!("{why}: {note}"));
	}
}

/// Paints every tile the worker has to paint, handing each to the page as the worker does.
fn paint(painter: &mut TilePainter, canvas: &mut Canvas) -> usize {
	let mut count = 0;
	loop {
		let mut keys = Vec::new();
		painter.paint(12, &mut |key, _, _| keys.push(key));
		if keys.is_empty() {
			break;
		}
		for key in keys {
			painter.sent(key);
			canvas.tile_texture(key);
			count += 1;
		}
	}
	let landed = painter.take_landed();
	if !landed.is_empty() {
		canvas.painter_said(&json!({ "type": "landed", "ids": landed }));
	}
	count
}

#[test]
fn the_engine_opens_with_the_cores_canvas_and_tells_the_worker_all_of_it() {
	let core = core();
	let mut canvas = open(&core);
	assert_eq!(canvas.document().len(), 4);
	assert_eq!(canvas.mode(), Mode::Browse, "browse is the default");
	let notes = canvas.take_notes();
	assert_eq!(kinds(&notes), ["document", "marks"]);
	assert_eq!((notes[0]["dark"].clone(), notes[0]["generation"].clone()), (json!(false), json!(0)));
	assert_eq!(notes[0]["pen"]["children"][2]["url"], "#card/pricing");
	// a snapshot that is no canvas opens nothing
	assert!(Canvas::new("plan", vec![], false, b"not a history", Box::new(|| NOW)).is_err());
}

#[test]
fn the_persons_change_goes_to_the_core_as_theirs() {
	let mut core = core();
	let mut canvas = open(&core);
	canvas.take_notes();
	canvas.set_caller(r#"{"kind":"person","id":"p1"}"#);
	assert!(canvas.take_changes().is_none());
	// the text field gives its words back: one change, at once in the document
	canvas.set_text("title", "Launch plan, second draft");
	assert_eq!(canvas.document().get("title").unwrap().get("content"), Some(&json!("Launch plan, second draft")));
	let notes = canvas.take_notes();
	assert_eq!(kinds(&notes), ["changes"]);
	assert_eq!((notes[0]["generation"].clone(), notes[0]["changes"][0]["key"].clone()), (json!(1), json!("content")));
	let update = canvas.take_changes().expect("the change, as a Loro update");
	assert!(canvas.take_changes().is_none());
	let edits = core.import(&update).unwrap();
	assert_eq!(edits, vec![Edit::Set { id: "title".into(), key: "content".into(), value: Some(json!("Launch plan, second draft")) }]);
	let made = &core.revisions(1)[0];
	assert_eq!((made.caller.clone(), made.time, made.kind.as_str()), (json!({ "kind": "person", "id": "p1" }), NOW, "canvas"));
}

#[test]
fn the_cores_changes_show_and_the_page_hears_of_new_hosts() {
	let mut core = core();
	let mut canvas = open(&core);
	canvas.take_notes();
	canvas.take_events();
	let have = core.have();
	let fields = json!({ "type": "card", "url": "#card/roadmap", "x": 800, "y": 120, "width": 320, "height": 200 });
	core.edit(
		&[
			Edit::Insert { id: "card2".into(), parent: None, index: 4, fields: fields.as_object().unwrap().clone() },
			Edit::Set { id: "box".into(), key: "x".into(), value: Some(json!(60)) },
		],
		&Meta { caller: json!({ "kind": "agent", "id": "a1" }), time: 2, kind: "canvas".into(), ..Meta::default() },
	)
	.unwrap();
	canvas.apply(&core.updates_since(Some(&have)).unwrap());
	assert_eq!(canvas.document().get("box").unwrap().get("x"), Some(&json!(60)));
	assert_eq!(canvas.take_events(), vec![json!({ "hostsChanged": true })]);
	let info = canvas.host_info();
	assert_eq!(info.as_array().unwrap().len(), 3);
	assert_eq!(info[2], json!({ "host": 3, "id": "card2", "kind": "card", "url": "#card/roadmap", "radii": [12.0, 12.0, 12.0, 12.0] }));
	assert_eq!(info[1]["kind"], "app");
	assert_eq!(kinds(&canvas.take_notes()), ["changes"]);
	assert!(canvas.take_changes().is_none(), "the core's own changes are not sent back to it");
	// an update that is not this canvas's: the page is told the engine is lost
	canvas.apply(b"rubbish");
	assert!(canvas.take_events()[0].get("lost").is_some());
}

#[test]
fn what_the_editor_decides_is_carried_out() {
	let mut core = core();
	let mut canvas = open(&core);
	canvas.take_notes();
	// a drag: edits that show at once, the item lifted, one change when it ends
	let set = |x: i64| Edit::Set { id: "box".into(), key: "x".into(), value: Some(json!(x)) };
	canvas.carry_out(Outcome { taken: true, edits: vec![set(50)], lifted: vec!["box".into()], redraw: true, ..Outcome::default() }, false);
	canvas.carry_out(
		Outcome { taken: true, edits: vec![set(90)], lifted: vec!["box".into()], events: vec![Event::Cursor("grabbing".into())], ..Outcome::default() },
		false,
	);
	assert_eq!(canvas.document().get("box").unwrap().get("x"), Some(&json!(90)));
	assert_eq!(kinds(&canvas.take_notes()), ["changes", "lifted", "changes"]);
	assert_eq!(canvas.take_events(), vec![json!({ "cursor": "grabbing" })]);
	canvas.carry_out(Outcome { taken: true, commit: true, events: vec![Event::Selection(vec!["box".into()])], ..Outcome::default() }, false);
	assert_eq!(canvas.take_notes(), vec![json!({ "type": "lifted", "ids": [] })]);
	assert_eq!(core.import(&canvas.take_changes().unwrap()).unwrap(), vec![set(90)], "the whole drag is one change");
	// every outcome names what is lifted: one that names nothing ends it, taken or not
	canvas.carry_out(Outcome { taken: true, lifted: vec!["box".into()], ..Outcome::default() }, false);
	canvas.carry_out(Outcome { lifted: vec!["box".into()], ..Outcome::passed() }, false);
	assert_eq!(kinds(&canvas.take_notes()), ["lifted"]);
	canvas.carry_out(Outcome::passed(), false);
	assert_eq!(canvas.take_notes(), vec![json!({ "type": "lifted", "ids": [] })]);
	// undo and redo step through the person's own changes
	canvas.carry_out(Outcome { taken: true, step: Some(EditorStep::Undo), ..Outcome::default() }, false);
	assert_eq!(canvas.document().get("box").unwrap().get("x"), Some(&json!(40)));
	canvas.carry_out(Outcome { taken: true, step: Some(EditorStep::Redo), ..Outcome::default() }, false);
	assert_eq!(canvas.document().get("box").unwrap().get("x"), Some(&json!(90)));
	core.import(&canvas.take_changes().unwrap()).unwrap();
	assert_eq!(zimmo_history::pen::find(core.pen(), "box").unwrap()["x"], 90);
	// the camera goes where the editor says, within the limits
	canvas.carry_out(Outcome { taken: true, camera: Some(Camera { x: 5.0, y: 6.0, zoom: 100.0 }), ..Outcome::default() }, false);
	assert_eq!(canvas.camera(), Camera { x: 5.0, y: 6.0, zoom: 8.0 });
	// an edit the history refuses changes nothing and is said aloud
	canvas.carry_out(Outcome { taken: true, edits: vec![Edit::Remove { id: "nobody".into() }], ..Outcome::default() }, false);
	assert_eq!(canvas.warnings.len(), 1);
}

#[test]
fn the_wheel_pans_and_zooms_about_the_pointer() {
	let mut canvas = open(&core());
	assert!(canvas.input(&wheel(500.0, 350.0, 30.0, 60.0, false)));
	assert_eq!(canvas.camera(), Camera { x: 30.0, y: 60.0, zoom: 1.0 });
	let under = |camera: Camera| (camera.x + 500.0 / camera.zoom, camera.y + 350.0 / camera.zoom);
	let before = under(canvas.camera());
	assert!(canvas.input(&wheel(500.0, 350.0, 0.0, -400.0, true)));
	assert_eq!(canvas.camera().zoom, 1.3, "one notch is held to the most a step may be");
	let after = under(canvas.camera());
	assert!((before.0 - after.0).abs() < 1e-9 && (before.1 - after.1).abs() < 1e-9);
	// a pinch arrives flagged, with no key held
	let pinch = Input::Wheel { x: 0.0, y: 0.0, delta_x: 0.0, delta_y: -6.4, modifiers: Modifiers::default(), pinch: true };
	canvas.input(&pinch);
	assert!((canvas.camera().zoom - 1.3 * 0.1f64.exp()).abs() < 1e-9);
	// set from outside, the camera is held to the same limits
	canvas.set_camera(Camera { x: 0.0, y: 0.0, zoom: 0.0001 });
	assert_eq!(canvas.camera().zoom, 0.02);
	canvas.set_camera(Camera { x: f64::NAN, y: 0.0, zoom: 1.0 });
	assert_eq!(canvas.camera().zoom, 0.02, "a camera that is not numbers is not taken");
}

#[test]
fn a_zoom_wants_coarse_tiles_while_it_moves_and_exact_ones_at_rest() {
	let mut canvas = open(&core());
	canvas.frame(0.0);
	canvas.take_notes();
	canvas.input(&wheel(0.0, 0.0, 0.0, -400.0, true));
	let frame = canvas.frame(16.0);
	assert!(frame.out.moving);
	let notes = canvas.take_notes();
	assert_eq!((notes[0]["type"].clone(), notes[0]["zooming"].clone(), notes[0]["zoom"].clone()), (json!("camera"), json!(true), json!(1.3)));
	// still within the rest time: nothing new to tell
	canvas.frame(100.0);
	assert!(canvas.take_notes().is_empty());
	// at rest: the same camera, no longer zooming, so the worker paints the exact scale
	canvas.frame(16.0 + 151.0);
	let notes = canvas.take_notes();
	assert_eq!((notes.len(), notes[0]["zooming"].clone()), (1, json!(false)));
}

#[test]
fn a_frame_lays_the_tiles_then_the_hosts_pictures() {
	let mut canvas = open(&core());
	let mut painter = TilePainter::new("plan", &json!({ "children": [] }), false).unwrap();
	for bytes in fonts() {
		painter.add_font(bytes);
	}
	// the first frame: nothing painted yet, so the ground alone, and more frames wanted
	let first = canvas.frame(0.0);
	assert_eq!(first.out, FrameOut { drew: true, moving: true, hosts: 2 });
	let list = first.drawing.unwrap();
	assert_eq!(list.clear, Color::straight(Look::of(false).desk, 1.0));
	assert!(list.ops.is_empty());
	// the worker paints what the camera needs; the page lays the tiles down
	feed(&mut painter, &mut canvas);
	assert!(paint(&mut painter, &mut canvas) >= 2);
	let second = canvas.frame(16.0);
	assert_eq!(second.out, FrameOut { drew: true, moving: false, hosts: 2 });
	let pictures = |list: &DrawList| list.ops.iter().filter(|op| matches!(op, Op::Picture { .. })).count();
	assert_eq!(pictures(second.drawing.as_ref().unwrap()), 4, "1000 by 700 is two tiles by two");
	// nothing changed: nothing is drawn, and the page may rest
	assert_eq!(canvas.frame(32.0).out, FrameOut { drew: false, moving: false, hosts: 2 });
	// a host's picture is drawn in its box, in its corners, over the tiles
	let texture = canvas.put_picture("#card/pricing", 640, 400);
	let third = canvas.frame(48.0).drawing.unwrap();
	let Some(Op::Shape { shape, transform, paint: Paint::Image { texture: drawn, .. }, .. }) = third.ops.last() else { panic!("{:?}", third.ops.last()) };
	assert_eq!((*drawn, shape.w, shape.h, shape.radii, transform.0[4], transform.0[5]), (texture, 320.0, 200.0, [12.0; 4], 400.0, 120.0));
	canvas.drop_picture("#card/pricing");
	assert_eq!(pictures(&canvas.frame(64.0).drawing.unwrap()), 4);
	assert_eq!(canvas.screen.freed, [texture]);
}

#[test]
fn what_a_drag_carries_is_drawn_live_until_its_tiles_come_back() {
	let mut canvas = open(&core());
	let mut painter = TilePainter::new("plan", &json!({ "children": [] }), false).unwrap();
	canvas.frame(0.0);
	feed(&mut painter, &mut canvas);
	paint(&mut painter, &mut canvas);
	let live = |canvas: &mut Canvas, now: f64| canvas.frame(now).drawing.map(|list| list.ops.iter().filter(|op| !matches!(op, Op::Picture { .. })).count());
	assert_eq!(live(&mut canvas, 16.0), Some(0));
	// lifted: the box, and the arrow that leaves it, are drawn by the page, over the tiles
	canvas.carry_out(
		Outcome {
			taken: true,
			edits: vec![Edit::Set { id: "box".into(), key: "y".into(), value: Some(json!(300)) }],
			lifted: vec!["box".into()],
			..Outcome::default()
		},
		false,
	);
	assert!(live(&mut canvas, 32.0).unwrap() >= 3, "the box, the arrow's line and its head");
	feed(&mut painter, &mut canvas);
	paint(&mut painter, &mut canvas);
	// put down: still drawn live, and frames still wanted, until the worker has painted it in
	canvas.carry_out(Outcome { taken: true, commit: true, ..Outcome::default() }, false);
	let frame = canvas.frame(48.0);
	assert!(frame.out.moving && frame.drawing.unwrap().ops.iter().any(|op| !matches!(op, Op::Picture { .. })));
	feed(&mut painter, &mut canvas);
	assert!(paint(&mut painter, &mut canvas) > 0);
	let frame = canvas.frame(64.0);
	assert!(!frame.out.moving);
	assert!(frame.drawing.unwrap().ops.iter().all(|op| matches!(op, Op::Picture { .. })), "landed: the tiles have it");
}

#[test]
fn each_frame_places_the_hosts() {
	let mut canvas = open(&core());
	let frame = canvas.frame(0.0);
	assert_eq!(frame.out.hosts, 2);
	let table = canvas.hosts().to_vec();
	assert_eq!(table.len(), 2 * HOST_NUMBERS);
	assert_eq!(&table[..11], &[1.0, SHOWN, 1.0, 0.0, 0.0, 1.0, 400.0, 120.0, 320.0, 200.0, 0.0]);
	// panned and zoomed, the matrix follows; far off, the card is no longer mounted
	canvas.set_camera(Camera { x: 200.0, y: 20.0, zoom: 2.0 });
	canvas.frame(16.0);
	assert_eq!(&canvas.hosts()[2..8], &[2.0, 0.0, 0.0, 2.0, 400.0, 200.0]);
	canvas.set_camera(Camera { x: 50_000.0, y: 0.0, zoom: 1.0 });
	canvas.frame(32.0);
	assert_eq!(canvas.hosts()[1], FAR);
	// selected, or entered, a host is active wherever it is
	canvas.carry_out(
		Outcome { taken: true, events: vec![Event::Selection(vec!["card".into()]), Event::Entered(Some("app".into()))], ..Outcome::default() },
		false,
	);
	canvas.frame(48.0);
	assert_eq!((canvas.hosts()[1], canvas.hosts()[HOST_NUMBERS + 1]), (ACTIVE, ACTIVE));
}

#[test]
fn a_thrown_pan_coasts_to_a_stop_and_a_press_stops_it() {
	let mut canvas = open(&core());
	canvas.frame(0.0);
	// a finger's pan moved the drawing 32 pixels left in a frame of 16 ms: 2 pixels a millisecond
	canvas.panned = (-32.0, 0.0);
	canvas.frame(16.0);
	canvas.input(&Input::PointerUp(pointer(300.0, 300.0, true)));
	let mut last = canvas.camera().x;
	let mut now = 16.0;
	let mut frames = 0;
	loop {
		now += 16.0;
		let frame = canvas.frame(now);
		if canvas.camera().x == last {
			assert!(!frame.out.moving || canvas.coast.is_none());
			break;
		}
		assert!(canvas.camera().x > last, "the drawing goes on the way it was thrown");
		last = canvas.camera().x;
		frames += 1;
	}
	assert!(frames > 30 && (last - 2.0 * 325.0).abs() < 40.0, "{frames} frames to {last}");
	// thrown again, a press stops it where it is
	canvas.panned = (-32.0, 0.0);
	canvas.frame(now + 16.0);
	canvas.input(&Input::PointerUp(pointer(300.0, 300.0, true)));
	canvas.frame(now + 32.0);
	let at = canvas.camera();
	canvas.input(&Input::PointerDown(pointer(300.0, 300.0, true)));
	canvas.frame(now + 48.0);
	assert_eq!(canvas.camera(), at);
	// a mouse's release throws nothing
	canvas.panned = (-32.0, 0.0);
	canvas.frame(now + 64.0);
	canvas.input(&Input::PointerUp(pointer(300.0, 300.0, false)));
	assert!(canvas.coast.is_none());
}

/// The events of the kinds named, in order: the editor may say more of its own (a cursor) at any input.
fn events_of(canvas: &mut Canvas, kinds: &[&str]) -> Vec<Value> {
	canvas.take_events().into_iter().filter(|event| event.as_object().is_some_and(|fields| fields.keys().any(|key| kinds.contains(&key.as_str())))).collect()
}

#[test]
fn the_page_hears_which_text_the_pointer_rests_on_in_browse_mode() {
	let mut canvas = open(&core());
	let hover = ["textReady", "textGone"];
	canvas.take_events();
	canvas.input(&Input::PointerMove(pointer(60.0, 55.0, false)));
	assert_eq!(events_of(&mut canvas, &hover), vec![json!({ "textReady": "title" })]);
	canvas.input(&Input::PointerMove(pointer(70.0, 55.0, false)));
	assert!(events_of(&mut canvas, &hover).is_empty(), "still on it");
	canvas.input(&Input::PointerMove(pointer(60.0, 160.0, false)));
	assert_eq!(events_of(&mut canvas, &hover), vec![json!({ "textGone": "title" })]);
	// in edit mode text is an object to select, not words to read
	canvas.input(&Input::PointerMove(pointer(60.0, 55.0, false)));
	canvas.set_mode(Mode::Edit);
	assert_eq!(
		events_of(&mut canvas, &["textReady", "textGone", "mode"]),
		vec![json!({ "textReady": "title" }), json!({ "mode": "edit" }), json!({ "textGone": "title" })]
	);
	canvas.input(&Input::PointerMove(pointer(60.0, 55.0, false)));
	assert!(events_of(&mut canvas, &hover).is_empty());
	canvas.set_tool(Tool::Rectangle);
	assert_eq!(events_of(&mut canvas, &["tool"]), vec![json!({ "tool": "rectangle" })]);
}

#[test]
fn a_search_is_marked_and_the_camera_goes_to_the_match_shown() {
	let mut core = core();
	core.edit(
		&[Edit::Insert {
			id: "far".into(),
			parent: None,
			index: 9,
			fields: json!({ "type": "text", "x": 5000, "y": 4000, "content": "The plan, far away" }).as_object().unwrap().clone(),
		}],
		&Meta { time: 3, kind: "canvas".into(), ..Meta::default() },
	)
	.unwrap();
	let mut canvas = open(&core);
	// looked at from a little up and to the left, so the title is well inside the screen
	let start = Camera { x: -200.0, y: -200.0, zoom: 1.0 };
	canvas.set_camera(start);
	canvas.frame(0.0);
	let found: Vec<(String, usize, usize)> = canvas.find("plan").iter().map(|m| (m.item.clone(), m.offset, m.length)).collect();
	assert_eq!(found, [("title".to_string(), 7, 4), ("far".to_string(), 4, 4)]);
	canvas.frame(16.0);
	let washes = |list: &DrawList| list.ops.iter().filter(|op| matches!(op, Op::Shape { stroke: None, .. })).count();
	assert_eq!(washes(&canvas.overlays()), 1, "the one in view");
	// the first is in view: shown stronger and outlined, the camera stays
	canvas.show_match(0);
	canvas.frame(32.0);
	let list = canvas.overlays();
	assert!(list.ops.iter().any(|op| matches!(op, Op::Shape { stroke: Some((width, Align::Outside)), .. } if (*width - 1.5).abs() < 1e-6)));
	assert_eq!(canvas.camera(), start);
	// the second is not: the camera glides until it is in the middle of the screen
	canvas.show_match(1);
	let mut now = 32.0;
	loop {
		now += 16.0;
		assert!(canvas.frame(now).out.moving, "frames are wanted while it glides");
		if canvas.glide.is_none() {
			break;
		}
	}
	let (camera, target) = (canvas.camera(), canvas.found[1].rect);
	assert!((camera.x + 500.0 - target.cx()).abs() < 1e-6 && (camera.y + 350.0 - target.cy()).abs() < 1e-6, "{camera:?}");
	assert!(now < 32.0 + 400.0, "a short glide: {now}");
	// the document changing under a search searches again
	canvas.set_text("title", "Launch day");
	assert_eq!(canvas.found.len(), 1);
	assert!(canvas.find("").is_empty());
	assert_eq!(washes(&canvas.overlays()), 0);
}

#[test]
fn agents_at_work_are_outlined_in_their_colour_with_their_name() {
	let mut canvas = open(&core());
	canvas.frame(0.0);
	// at rest, only what must show above a card: the head of the arrow that ends on one
	assert!(matches!(canvas.overlays().ops.as_slice(), [Op::Mesh { .. }]));
	canvas.set_presence(vec![Presence {
		agent: "#agent/7f3c".into(),
		name: "Atelier".into(),
		color: "#17a673".into(),
		items: vec!["box".into(), "gone".into()],
		position: Some((140.0, 170.0)),
	}]);
	assert!(canvas.frame(16.0).out.drew);
	let mut list = canvas.overlays();
	list.ops.retain(|op| !matches!(op, Op::Mesh { .. }));
	let green = Color::straight(parse_color("#17a673").unwrap(), 1.0);
	// a square outline round the box it is changing, its cursor, its name on a tag
	let Op::Shape { shape, transform, stroke, paint: Paint::Solid(colour) } = &list.ops[0] else { panic!() };
	assert_eq!(
		(shape.w, shape.h, shape.radii, transform.0[4], transform.0[5], *stroke, *colour),
		(200.0, 100.0, [0.0; 4], 40.0, 120.0, Some((1.5, Align::Outside)), green)
	);
	assert_eq!(list.ops.iter().filter(|op| matches!(op, Op::Shape { paint: Paint::Solid(colour), .. } if *colour == green)).count(), 3);
	assert!(list.ops.iter().any(|op| matches!(op, Op::Glyphs { .. })), "its name");
	assert!(list.ops.iter().all(|op| !matches!(op, Op::Shape { shape, .. } if shape.radii != [0.0; 4] || shape.ellipse)), "square, all of it");
	assert_eq!(list.clear, Color::TRANSPARENT, "the cards show through the overlays");
}

#[test]
fn broken_links_muted_words_and_the_theme_reach_the_worker() {
	let mut canvas = open(&core());
	canvas.take_notes();
	canvas.set_broken(vec!["card".into()]);
	canvas.set_broken(vec!["card".into()]);
	assert_eq!(canvas.take_notes(), vec![json!({ "type": "marks", "mute": [], "broken": ["card"], "captions": {} })]);
	// a text field open over a text: its drawn words are left out until the field gives them back
	canvas.carry_out(
		Outcome {
			taken: true,
			events: vec![Event::EditText {
				id: "title".into(),
				rect: Rect { x: 40.0, y: 40.0, w: 150.0, h: 30.0 },
				style: String::new(),
				text: "Launch plan".into(),
			}],
			..Outcome::default()
		},
		false,
	);
	assert_eq!(canvas.take_notes(), vec![json!({ "type": "marks", "mute": ["title"], "broken": ["card"], "captions": {} })]);
	canvas.set_text("title", "Launch");
	assert_eq!(kinds(&canvas.take_notes()), ["changes", "marks"]);
	// the other theme: the whole document again, in it, and no tile of the old one kept
	canvas.tile_texture(Key { scale: 1f32.to_bits(), x: 0, y: 0 });
	canvas.set_theme(true);
	let notes = canvas.take_notes();
	assert_eq!((kinds(&notes), notes[0]["dark"].clone()), (vec!["document"], json!(true)));
	assert_eq!(canvas.screen.tile_count(), 0);
	assert_eq!(canvas.frame(0.0).drawing.unwrap().clear, Color::straight(Look::of(true).desk, 1.0));
	// the worker lost its place: it is sent everything again
	canvas.take_notes();
	canvas.painter_said(&json!({ "type": "resend" }));
	assert_eq!(kinds(&canvas.take_notes()), ["document"]);
}

#[test]
fn the_worker_stays_in_step_through_every_kind_of_change() {
	let mut core = core();
	let mut canvas = open(&core);
	let mut painter = TilePainter::new("plan", &json!({ "children": [] }), false).unwrap();
	canvas.frame(0.0);
	feed(&mut painter, &mut canvas);
	paint(&mut painter, &mut canvas);
	// the person's edits, an undo, the core's changes, a search, a theme: each note is taken in turn
	canvas.set_text("title", "One");
	canvas.carry_out(Outcome { taken: true, step: Some(EditorStep::Undo), ..Outcome::default() }, false);
	let have = core.have();
	core.import(&canvas.take_changes().unwrap()).unwrap();
	core.edit(
		&[Edit::Remove { id: "app".into() }, Edit::Place { id: "card".into(), parent: None, index: 0 }],
		&Meta { time: 5, kind: "canvas".into(), ..Meta::default() },
	)
	.unwrap();
	canvas.apply(&core.updates_since(Some(&have)).unwrap());
	canvas.set_broken(vec!["card".into()]);
	canvas.frame(16.0);
	feed(&mut painter, &mut canvas);
	assert!(paint(&mut painter, &mut canvas) > 0);
	canvas.set_theme(true);
	feed(&mut painter, &mut canvas);
	assert!(paint(&mut painter, &mut canvas) > 0);
	assert_eq!(painter.window_left(), 0);
	assert_eq!(canvas.pen(), core.pen());
}

#[test]
fn an_input_is_read_as_the_face_writes_it() {
	let down = input_of(&json!({ "type": "pointerdown", "pointer": 3, "x": 10.5, "y": 20, "button": 2, "clicks": 2, "shift": true, "alt": false, "meta": false, "ctrl": false, "touch": true })).unwrap();
	assert_eq!(
		down,
		Input::PointerDown(Pointer {
			pointer: 3,
			x: 10.5,
			y: 20.0,
			button: 2,
			clicks: 2,
			modifiers: Modifiers { shift: true, ..Modifiers::default() },
			touch: true
		})
	);
	assert_eq!(
		input_of(&json!({ "type": "wheel", "x": 1, "y": 2, "deltaX": 3, "deltaY": -4, "ctrl": true, "meta": false, "pinch": true })).unwrap(),
		Input::Wheel { x: 1.0, y: 2.0, delta_x: 3.0, delta_y: -4.0, modifiers: Modifiers { ctrl: true, ..Modifiers::default() }, pinch: true }
	);
	assert_eq!(
		input_of(&json!({ "type": "keydown", "key": "e", "code": "KeyE", "shift": false, "alt": false, "meta": true, "ctrl": false })).unwrap(),
		Input::KeyDown { key: "e".into(), code: "KeyE".into(), modifiers: Modifiers { meta: true, ..Modifiers::default() } }
	);
	assert_eq!(input_of(&json!({ "type": "pointercancel", "pointer": 3 })).unwrap(), Input::PointerCancel { pointer: 3 });
	assert_eq!(input_of(&json!({ "type": "scroll" })), None);
}

// ---- fonts, icons and portals

fn more_font(file: &str) -> Vec<u8> {
	std::fs::read(format!("{}/../../../public/fonts/{file}", env!("CARGO_MANIFEST_DIR"))).expect("the fonts in public/fonts")
}

/// A canvas with Chinese words, an emoji, an icon, and nothing else.
fn worldly() -> CanvasHistory {
	CanvasHistory::create(
		&json!({ "version": "2.26", "children": [
			{ "type": "text", "id": "zh", "x": 40, "y": 40, "fontSize": 20, "content": "发布计划" },
			{ "type": "text", "id": "party", "x": 40, "y": 100, "fontSize": 20, "content": "Done 🎉" },
			{ "type": "icon", "id": "icon", "x": 40, "y": 160, "width": 48, "height": 48, "library": "lucide", "icon": "house" }
		] }),
		&Meta { time: 1, ..Meta::default() },
	)
	.unwrap()
}

#[test]
fn the_engine_says_which_scripts_it_has_no_font_for_and_draws_them_once_it_does() {
	let mut canvas = open(&worldly());
	assert_eq!(canvas.wanted_fonts(), ["chinese", "emoji"]);
	let width = |canvas: &Canvas, id: &str| {
		let (root, index) = canvas.scene().find(id).unwrap();
		canvas.scene().roots[root].placed[index as usize].rect.w
	};
	let before = width(&canvas, "zh");
	canvas.frame(0.0);
	// the Chinese file arrives: laid out again with it, drawn again, and no longer wanted
	canvas.add_font("chinese", more_font("noto-sans-sc/chinese-simplified-400-normal.ttf"));
	assert_eq!(canvas.wanted_fonts(), ["emoji"]);
	assert!((width(&canvas, "zh") - 80.0).abs() < 2.0, "four full-width letters at 20 px: {} (was {before})", width(&canvas, "zh"));
	assert!(canvas.frame(16.0).out.drew);
	canvas.add_font("emoji", more_font("noto-color-emoji/NotoColorEmoji.ttf"));
	assert!(canvas.wanted_fonts().is_empty());
	// new words in a script it has call for nothing; a file that is no font is not asked for twice
	canvas.set_text("zh", "新的计划 ✅");
	assert!(canvas.wanted_fonts().is_empty());
	let mut other = open(&worldly());
	other.add_font("chinese", b"not a font".to_vec());
	assert_eq!(other.wanted_fonts(), ["emoji"]);
	assert_eq!(other.warnings.len(), 1);
	// an agent's name counts too
	let mut plain = open(&core());
	assert!(plain.wanted_fonts().is_empty());
	plain.set_presence(vec![Presence { agent: "#agent/1".into(), name: "小助手".into(), color: "#17a673".into(), items: vec![], position: None }]);
	assert_eq!(plain.wanted_fonts(), ["chinese"]);
}

#[test]
fn chinese_words_and_emoji_are_drawn_as_glyphs_not_boxes() {
	let mut text = Text::new();
	for bytes in fonts() {
		text.add_font_file(bytes);
	}
	let style = TextStyle { family: "Inter".into(), size: 20.0, weight: 400.0, italic: false, letter_spacing: 0.0, line_height: None };
	let glyphs = |text: &Text, words: &str| {
		text.lay(&[Span::plain(words, &style)], None, engine_text::Align::Left)
			.runs
			.iter()
			.flat_map(|run| run.glyphs.iter().map(|glyph| glyph.0))
			.collect::<Vec<u32>>()
	};
	// without the files, every letter is the font's missing glyph
	assert!(glyphs(&text, "发布").iter().all(|glyph| *glyph == 0));
	assert!(scripts::add_font(&mut text, "chinese", more_font("noto-sans-sc/chinese-simplified-400-normal.ttf")));
	assert!(scripts::add_font(&mut text, "emoji", more_font("noto-color-emoji/NotoColorEmoji.ttf")));
	assert!(!scripts::add_font(&mut text, "chinese", b"not a font".to_vec()) && !scripts::add_font(&mut text, "klingon", vec![]));
	// a text may ask for the Chinese face by its name
	let named = TextStyle { family: "Noto Sans SC".into(), ..style.clone() };
	assert!(text.lay(&[Span::plain("计划", &named)], None, engine_text::Align::Left).width > 30.0);
	assert!(glyphs(&text, "发布计划").iter().all(|glyph| *glyph != 0));
	assert!(glyphs(&text, "🎉").iter().all(|glyph| *glyph != 0));
	// an emoji is cut into the colour texture, a letter into the mask
	let laid = text.lay(&[Span::plain("计🎉", &style)], None, engine_text::Align::Left);
	let mut atlas = Atlas::new();
	let slots: Vec<bool> = laid
		.runs
		.iter()
		.flat_map(|run| run.glyphs.iter().map(|glyph| atlas.glyph(run, glyph.0, 40.0, 0.0).expect("a glyph").0.color).collect::<Vec<_>>())
		.collect();
	assert_eq!(slots, [false, true]);
}

#[test]
fn an_icon_is_asked_for_by_its_key_and_drawn_when_its_paths_come() {
	let mut canvas = open(&worldly());
	let mut painter = TilePainter::new("plan", &json!({ "children": [] }), false).unwrap();
	canvas.frame(0.0);
	feed(&mut painter, &mut canvas);
	let meshes = |painter: &mut TilePainter| {
		let mut count = 0;
		let mut keys = Vec::new();
		painter.paint(64, &mut |key, list, _| {
			count += list.ops.iter().filter(|op| matches!(op, Op::Mesh { .. })).count();
			keys.push(key);
		});
		for key in keys {
			painter.sent(key);
		}
		count
	};
	assert_eq!(meshes(&mut painter), 0, "no paths yet: nothing drawn for it");
	assert_eq!(painter.take_wanted_icons(), ["lucide|house|400"]);
	assert!(painter.take_wanted_icons().is_empty() && painter.take_wanted().is_empty());
	// its two paths arrive: the tile it is on is painted again, with them
	painter.put_icon(
		"lucide|house|400",
		&[
			"M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8".to_string(),
			"M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z".to_string(),
		],
	);
	assert!(meshes(&mut painter) >= 2);
	assert!(painter.take_wanted_icons().is_empty());
	// a name the file does not have is given no paths, and is not asked for again
	canvas.carry_out(
		Outcome {
			taken: true,
			edits: vec![Edit::Set { id: "icon".into(), key: "icon".into(), value: Some(json!("no-such-icon")) }],
			commit: true,
			..Outcome::default()
		},
		false,
	);
	feed(&mut painter, &mut canvas);
	meshes(&mut painter);
	assert_eq!(painter.take_wanted_icons(), ["lucide|no-such-icon|400"]);
	painter.put_icon("lucide|no-such-icon|400", &[]);
	assert_eq!(meshes(&mut painter), 0);
	assert!(painter.take_wanted_icons().is_empty());
	// lifted, the page draws it itself, from the paths it was handed too
	canvas.put_icon("lucide|house|400", &["M3 10h18".to_string()]);
	canvas.carry_out(
		Outcome {
			taken: true,
			edits: vec![Edit::Set { id: "icon".into(), key: "icon".into(), value: Some(json!("house")) }],
			lifted: vec!["icon".into()],
			..Outcome::default()
		},
		false,
	);
	assert!(canvas.frame(16.0).drawing.unwrap().ops.iter().any(|op| matches!(op, Op::Mesh { .. })));
}

/// Home, as B.3 lays it out: a group holding two portals.
fn home() -> Canvas {
	let core = CanvasHistory::create(
		&json!({ "version": "2.26", "children": [{ "type": "frame", "id": "launch", "name": "Launch", "layout": "none", "x": 0, "y": 0, "width": 1400, "height": 420, "children": [
			{ "type": "card", "id": "p-launch-plan", "url": "#canvas/launch-plan", "x": 0, "y": 0, "width": 640, "height": 400 },
			{ "type": "card", "id": "p-roadmap", "url": "#canvas/roadmap", "x": 700, "y": 0, "width": 640, "height": 400 }
		] }] }),
		&Meta { time: 1, ..Meta::default() },
	)
	.unwrap();
	let mut canvas = Canvas::new("home", fonts(), false, &core.export_all(), Box::new(|| NOW)).unwrap();
	canvas.resize(1200.0, 800.0, 1.0);
	canvas
}

#[test]
fn a_portal_is_a_host_of_its_own_kind_drawn_with_its_title_and_what_the_page_says_of_it() {
	let mut canvas = home();
	assert_eq!(canvas.host_info()[0], json!({ "host": 1, "id": "p-launch-plan", "kind": "portal", "url": "#canvas/launch-plan", "radii": [12.0, 12.0, 12.0, 12.0] }));
	canvas.take_notes();
	canvas.set_caption("#canvas/launch-plan", Some(Caption { title: Some("Launch plan".into()), detail: Some("Changed 2 hours ago".into()) }));
	canvas.set_caption("#canvas/launch-plan", Some(Caption { title: Some("Launch plan".into()), detail: Some("Changed 2 hours ago".into()) }));
	let notes = canvas.take_notes();
	assert_eq!(
		notes,
		vec![
			json!({ "type": "marks", "mute": [], "broken": [], "captions": { "#canvas/launch-plan": { "title": "Launch plan", "detail": "Changed 2 hours ago" } } })
		],
		"told once"
	);
	// the worker paints the tile's foot with those words: a line over it, and two runs of glyphs
	let mut painter = TilePainter::new("home", &json!({ "children": [] }), false).unwrap();
	for bytes in fonts() {
		painter.add_font(bytes);
	}
	canvas.painter_said(&json!({ "type": "resend" }));
	canvas.frame(0.0);
	feed(&mut painter, &mut canvas);
	let glyphs = |painter: &mut TilePainter| {
		let mut runs = 0;
		let mut keys = Vec::new();
		painter.paint(64, &mut |key, list, _| {
			if key.scale == 1f32.to_bits() && (key.x, key.y) == (0, 0) {
				runs = list.ops.iter().filter(|op| matches!(op, Op::Glyphs { .. })).count();
			}
			keys.push(key);
		});
		for key in keys {
			painter.sent(key);
		}
		runs
	};
	assert_eq!(glyphs(&mut painter), 1, "its title alone, made from its url, until the page says more");
	for note in notes {
		painter.take(&note).unwrap();
	}
	assert_eq!(glyphs(&mut painter), 2, "the title and when it changed");
	// its picture is drawn above its foot, in the tile's top corners only
	let texture = canvas.put_picture("#canvas/launch-plan", 1280, 800);
	let list = canvas.frame(16.0).drawing.unwrap();
	let Some(Op::Shape { shape, paint: Paint::Image { texture: drawn, .. }, .. }) =
		list.ops.iter().find(|op| matches!(op, Op::Shape { paint: Paint::Image { .. }, .. }))
	else {
		panic!()
	};
	assert_eq!((*drawn, shape.w, shape.h, shape.radii), (texture, 640.0, 400.0 - host_paint::PORTAL_FOOT as f32, [12.0, 12.0, 0.0, 0.0]));
	// a portal is never mounted: it is a picture
	assert_eq!(canvas.hosts()[1], FAR);
	canvas.set_caption("#canvas/launch-plan", None);
	assert_eq!(canvas.take_notes().last().unwrap()["captions"], json!({}));
}

#[test]
fn zooming_into_a_portal_enters_its_canvas_and_zooming_out_of_a_canvas_leaves_it() {
	let mut canvas = home();
	canvas.take_events();
	let crossings = |canvas: &mut Canvas| events_of(canvas, &["enter", "leave"]);
	// the wheel, zooming about the middle of the first portal
	canvas.set_camera(Camera { x: -280.0, y: -200.0, zoom: 1.0 });
	for _ in 0..3 {
		canvas.input(&wheel(600.0, 400.0, 0.0, -400.0, true));
	}
	assert_eq!(crossings(&mut canvas), vec![json!({ "enter": "launch-plan" })], "once it fills most of the screen, and once only");
	for _ in 0..3 {
		canvas.input(&wheel(600.0, 400.0, 0.0, -400.0, true));
	}
	assert!(crossings(&mut canvas).is_empty());
	// Home is never left, however far out
	for _ in 0..30 {
		canvas.input(&wheel(600.0, 400.0, 0.0, 400.0, true));
	}
	assert!(crossings(&mut canvas).is_empty());
	// a camera set from outside enters nothing
	canvas.set_camera(Camera { x: 0.0, y: 0.0, zoom: 1.9 });
	assert!(crossings(&mut canvas).is_empty());
	// any other canvas: zoomed out until everything on it is small, it is left
	let mut plan = open(&core());
	plan.take_events();
	for _ in 0..2 {
		plan.input(&wheel(500.0, 350.0, 0.0, 400.0, true));
	}
	assert!(crossings(&mut plan).is_empty(), "at {} it still fills more than a third", plan.camera().zoom);
	for _ in 0..4 {
		plan.input(&wheel(500.0, 350.0, 0.0, 400.0, true));
	}
	assert_eq!(crossings(&mut plan), vec![json!({ "leave": true })]);
	// panning with the wheel crosses nothing
	plan.input(&wheel(500.0, 350.0, 0.0, 400.0, false));
	assert!(crossings(&mut plan).is_empty());
}

// ---- joined to the editor (docs/EDITOR.md)

/// An engine whose clock the test moves.
fn open_at(core: &CanvasHistory, clock: &std::rc::Rc<std::cell::Cell<u64>>) -> Canvas {
	let time = clock.clone();
	let mut canvas = Canvas::new("plan", fonts(), false, &core.export_all(), Box::new(move || time.get())).unwrap();
	canvas.resize(1000.0, 700.0, 1.0);
	canvas
}

#[test]
fn a_cancelled_gesture_is_abandoned_and_the_core_never_hears_of_it() {
	let mut core = core();
	let mut canvas = open(&core);
	let before = canvas.document().to_json();
	let set = |x: i64| Edit::Set { id: "box".into(), key: "x".into(), value: Some(json!(x)) };
	canvas.carry_out(Outcome { taken: true, edits: vec![set(70)], lifted: vec!["box".into()], ..Outcome::default() }, false);
	canvas.carry_out(Outcome { taken: true, edits: vec![set(120)], lifted: vec!["box".into()], ..Outcome::default() }, false);
	assert!(canvas.take_changes().is_none(), "a drag still open has sent nothing");
	// Escape: the edits that put it back, abandoned
	canvas.carry_out(Outcome { taken: true, edits: vec![set(40)], abandon: true, redraw: true, ..Outcome::default() }, false);
	assert_eq!(canvas.document().to_json(), before);
	assert!(canvas.take_changes().is_none(), "nothing to send: no change that comes to nothing");
	assert_eq!(canvas.pen(), core.pen());
	// the next change is its own alone, and undo takes back that one
	canvas.carry_out(Outcome { taken: true, edits: vec![set(55)], commit: true, ..Outcome::default() }, false);
	assert_eq!(core.import(&canvas.take_changes().unwrap()).unwrap(), vec![set(55)]);
	canvas.carry_out(Outcome { taken: true, step: Some(EditorStep::Undo), ..Outcome::default() }, false);
	assert_eq!(canvas.document().to_json(), before);
	canvas.carry_out(Outcome { taken: true, step: Some(EditorStep::Undo), ..Outcome::default() }, false);
	assert_eq!(canvas.document().to_json(), before, "there is no abandoned drag to step back into");
}

#[test]
fn a_real_drag_with_the_editor_is_one_change_and_escape_leaves_none() {
	let mut core = core();
	let mut canvas = open(&core);
	canvas.set_session("s7");
	canvas.set_mode(Mode::Edit);
	let mouse = |x: f64, y: f64| pointer(x, y, false);
	// press on the box, drag it, let go
	canvas.input(&Input::PointerDown(mouse(100.0, 170.0)));
	for step in 1..=10 {
		canvas.input(&Input::PointerMove(mouse(100.0 + step as f64 * 7.0, 170.0 + step as f64 * 5.0)));
	}
	assert!(canvas.take_changes().is_none());
	assert!(canvas.lifted.contains("box"), "the box is drawn live while it is dragged");
	canvas.input(&Input::PointerUp(mouse(170.0, 220.0)));
	assert!(canvas.lifted.is_empty());
	let edits = core.import(&canvas.take_changes().expect("one change")).unwrap();
	assert!(!edits.is_empty() && edits.iter().all(|edit| matches!(edit, Edit::Set { id, key, .. } if id == "box" && (key == "x" || key == "y"))), "{edits:?}");
	assert!(edits.len() <= 2, "one value a field, not one a step: {edits:?}");
	let revisions = core.revisions(100).len();
	assert!(canvas.take_changes().is_none());
	// drag again and press Escape in the middle: back where it was, and nothing for the core
	let moved = canvas.document().to_json();
	canvas.input(&Input::PointerDown(mouse(180.0, 230.0)));
	canvas.input(&Input::PointerMove(mouse(260.0, 300.0)));
	canvas.input(&Input::PointerMove(mouse(300.0, 340.0)));
	assert_ne!(canvas.document().to_json(), moved);
	canvas.input(&Input::KeyDown { key: "Escape".into(), code: "Escape".into(), modifiers: Modifiers::default() });
	assert_eq!(canvas.document().to_json(), moved);
	canvas.input(&Input::PointerUp(mouse(300.0, 340.0)));
	assert!(canvas.take_changes().is_none());
	assert_eq!(core.revisions(100).len(), revisions);
	// a rectangle drawn with the tool has an id that starts with this engine's own word
	canvas.set_tool(Tool::Rectangle);
	canvas.input(&Input::PointerDown(mouse(800.0, 500.0)));
	canvas.input(&Input::PointerMove(mouse(900.0, 600.0)));
	canvas.input(&Input::PointerUp(mouse(900.0, 600.0)));
	let made = core.import(&canvas.take_changes().expect("the rectangle")).unwrap();
	assert!(made.iter().any(|edit| matches!(edit, Edit::Insert { id, .. } if id.starts_with("s7"))), "{made:?}");
}

#[test]
fn a_finger_held_still_is_sent_to_the_editor_as_a_long_press() {
	let clock = std::rc::Rc::new(std::cell::Cell::new(NOW));
	let mut canvas = open_at(&core(), &clock);
	canvas.set_mode(Mode::Edit);
	canvas.frame(0.0);
	canvas.take_events();
	// a finger comes down on the box and rests: frames are wanted while the engine watches the clock
	canvas.input(&Input::PointerDown(pointer(100.0, 170.0, true)));
	clock.set(NOW + 300);
	assert!(canvas.frame(300.0).out.moving);
	assert!(events_of(&mut canvas, &["selection"]).is_empty(), "not yet");
	clock.set(NOW + 480);
	canvas.frame(480.0);
	assert_eq!(events_of(&mut canvas, &["selection"]), vec![json!({ "selection": ["box"] })], "the long press selects what is under the finger");
	canvas.input(&Input::PointerUp(pointer(100.0, 170.0, true)));
	// a finger that moves off is a pan, never a long press
	canvas.carry_out(Outcome { taken: true, events: vec![Event::Selection(vec![])], ..Outcome::default() }, false);
	canvas.take_events();
	canvas.input(&Input::PointerDown(pointer(600.0, 600.0, true)));
	canvas.input(&Input::PointerMove(pointer(600.0, 640.0, true)));
	clock.set(NOW + 2_000);
	canvas.frame(2_000.0);
	canvas.input(&Input::PointerUp(pointer(600.0, 640.0, true)));
	assert!(!canvas.holds.waiting());
	// a mouse press held still is not one either
	canvas.input(&Input::PointerDown(pointer(100.0, 170.0, false)));
	assert!(!canvas.holds.waiting());
}

#[test]
fn the_wheel_is_left_to_a_card_that_was_gone_into() {
	let mut canvas = open(&core());
	canvas.set_mode(Mode::Edit);
	// a double press on the card goes into it: its own buttons work, and it scrolls itself
	let twice = Pointer { clicks: 2, ..pointer(500.0, 200.0, false) };
	canvas.input(&Input::PointerDown(pointer(500.0, 200.0, false)));
	canvas.input(&Input::PointerUp(pointer(500.0, 200.0, false)));
	canvas.input(&Input::PointerDown(twice));
	canvas.input(&Input::PointerUp(twice));
	assert_eq!(events_of(&mut canvas, &["entered"]).last(), Some(&json!({ "entered": "card" })));
	let before = canvas.camera();
	assert!(!canvas.input(&wheel(500.0, 200.0, 0.0, 60.0, false)), "over the card, the wheel is the card's");
	assert_eq!(canvas.camera(), before);
	// anywhere else it is the canvas's, as ever
	assert!(canvas.input(&wheel(100.0, 600.0, 0.0, 60.0, false)));
	assert_eq!(canvas.camera().y, before.y + 60.0);
	// entered, the card is active wherever it is
	canvas.frame(0.0);
	assert_eq!(canvas.hosts()[1], ACTIVE);
}

#[test]
fn frame_names_show_in_edit_mode_and_always_on_home() {
	let mut core = core();
	core.edit(
		&[Edit::Insert {
			id: "group".into(),
			parent: None,
			index: 9,
			fields: json!({ "type": "frame", "name": "Budget", "x": 40, "y": 400, "width": 300, "height": 200, "layout": "none" }).as_object().unwrap().clone(),
		}],
		&Meta { time: 9, kind: "canvas".into(), ..Meta::default() },
	)
	.unwrap();
	let mut canvas = open(&core);
	let names = |canvas: &mut Canvas| {
		canvas.frame(0.0);
		canvas
			.overlays()
			.ops
			.iter()
			.filter_map(|op| if let Op::Glyphs { quads, color, .. } = op { Some((quads[0].x, quads[0].y, quads[0].h, *color)) } else { None })
			.collect::<Vec<_>>()
	};
	assert!(names(&mut canvas).is_empty(), "browse mode, on a canvas that is not Home: no names");
	canvas.set_mode(Mode::Edit);
	let shown = names(&mut canvas);
	let [(x, y, height, colour)] = shown.as_slice() else { panic!("{shown:?}") };
	// just above the frame's top-left corner (40, 400), in the muted colour
	assert!((*x - 40.0).abs() < 3.0 && *y + *height <= 400.0 && *y > 400.0 - 22.0, "{shown:?}");
	assert_eq!(*colour, Color::straight(Look::of(false).muted, 1.0));
	// zoomed out, the name is the same size on the screen, still at the frame's corner
	canvas.set_camera(Camera { x: 0.0, y: 0.0, zoom: 0.5 });
	let small = names(&mut canvas);
	assert!((small[0].0 - 20.0).abs() < 3.0 && small[0].1 + small[0].2 <= 200.0 && (small[0].2 - *height).abs() < 1.0, "{small:?}");
	canvas.set_mode(Mode::Browse);
	assert!(names(&mut canvas).is_empty());
	// on Home the names are the groups', in browse mode too
	let mut home = home();
	assert_eq!(names(&mut home).len(), 1);
}

#[test]
fn chips_on_cards_and_arrow_heads_into_them_are_drawn_over_the_cards() {
	let mut core = core();
	core.edit(
		&[Edit::Set { id: "card".into(), key: "links".into(), value: Some(json!([{ "href": "#canvas/roadmap" }])) }],
		&Meta { time: 9, kind: "canvas".into(), ..Meta::default() },
	)
	.unwrap();
	let mut canvas = open(&core);
	let mut painter = TilePainter::new("plan", &json!({ "children": [] }), false).unwrap();
	canvas.frame(0.0);
	feed(&mut painter, &mut canvas);
	// the tiles, under the cards: the arrow's line (one mesh), but neither its head nor the card's chip
	let mut meshes = 0;
	let mut keys = Vec::new();
	painter.paint(64, &mut |key, list, _| {
		if key.scale == 1f32.to_bits() {
			meshes += list.ops.iter().filter(|op| matches!(op, Op::Mesh { .. })).count();
		}
		keys.push(key);
	});
	assert_eq!(meshes, 1);
	// the overlays, over the cards: that head, and the chip (its paper and its line)
	let over = canvas.overlays();
	assert_eq!(over.ops.iter().filter(|op| matches!(op, Op::Mesh { .. })).count(), 1);
	let chip = canvas.scene().links.chips[0].rect;
	assert!(
		over.ops.iter().any(|op| matches!(op, Op::Shape { shape, transform, stroke: None, .. } if shape.w == chip.w as f32 && transform.0[4] == chip.x as f32)),
		"{chip:?}"
	);
}

#[test]
fn a_hosts_corners_are_its_cornerradius_or_twelve() {
	let mut core = core();
	let card = |id: &str, x: i64, corners: Value| {
		let mut fields = json!({ "type": "card", "url": format!("#card/{id}"), "x": x, "y": 900, "width": 300, "height": 200 });
		if !corners.is_null() {
			fields["cornerRadius"] = corners;
		}
		Edit::Insert { id: id.into(), parent: None, index: 0, fields: fields.as_object().unwrap().clone() }
	};
	core.edit(&[card("round", 0, json!(28)), card("some", 400, json!([16, 16, 0, 0])), card("plain", 800, Value::Null)], &Meta { caller: json!({ "kind": "person", "id": "you" }), time: 2, kind: "canvas".into(), ..Meta::default() }).unwrap();
	let canvas = open(&core);
	let info = canvas.host_info();
	let radii = |id: &str| info.as_array().unwrap().iter().find(|host| host["id"] == id).map(|host| host["radii"].clone());
	assert_eq!(radii("round"), Some(json!([28.0, 28.0, 28.0, 28.0])));
	assert_eq!(radii("some"), Some(json!([16.0, 16.0, 0.0, 0.0])));
	assert_eq!(radii("plain"), Some(json!([12.0, 12.0, 12.0, 12.0])), "12 when it says nothing, as its frame is drawn");
}
