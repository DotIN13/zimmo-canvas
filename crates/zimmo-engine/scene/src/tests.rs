use super::*;
use engine_doc::Change;
use layout::Estimate;
use serde_json::json;

fn doc(v: Value) -> Document {
	Document::from_json(v).unwrap()
}

fn rect_of(scene: &Scene, d: &Document, id: &str) -> Rect {
	for root in &scene.roots {
		if let Some(i) = root.tree.items.iter().position(|it| it.id == id) {
			return root.placed[i].rect;
		}
	}
	let _ = d;
	panic!("no {id}")
}

#[test]
fn rows_columns_and_fills() {
	let d = doc(json!({"children":[
		{"type":"frame","id":"row","x":10,"y":20,"width":300,"height":50,"gap":10,"padding":[5,10],"children":[
			{"type":"rectangle","id":"a","width":50,"height":40},
			{"type":"rectangle","id":"b","width":"fill_container","height":"fill_container"},
			{"type":"rectangle","id":"c","width":50,"height":20}
		]},
		{"type":"frame","id":"col","layout":"vertical","alignItems":"center","x":0,"y":200,"children":[
			{"type":"rectangle","id":"d","width":100,"height":10},
			{"type":"rectangle","id":"e","width":40,"height":10,"enabled":false},
			{"type":"rectangle","id":"f","width":20,"height":10}
		]}
	]}));
	let s = Scene::new(&d, false, &Estimate);
	assert_eq!(rect_of(&s, &d, "row"), Rect { x: 10.0, y: 20.0, w: 300.0, h: 50.0 });
	assert_eq!(rect_of(&s, &d, "a"), Rect { x: 20.0, y: 25.0, w: 50.0, h: 40.0 });
	// 300 - 20 padding - 100 fixed - 20 gaps = 160, and the full cross of 40.
	assert_eq!(rect_of(&s, &d, "b"), Rect { x: 80.0, y: 25.0, w: 160.0, h: 40.0 });
	assert_eq!(rect_of(&s, &d, "c").x, 250.0);
	assert_eq!(rect_of(&s, &d, "col").h, 20.0);
	assert_eq!(rect_of(&s, &d, "f"), Rect { x: 40.0, y: 210.0, w: 20.0, h: 10.0 });
}

#[test]
fn groups_are_their_childrens_box() {
	let d = doc(json!({"children":[{"type":"group","id":"g","x":100,"y":100,"children":[
		{"type":"rectangle","id":"a","x":10,"y":10,"width":10,"height":10},
		{"type":"ellipse","id":"b","x":50,"y":0,"width":20,"height":40}
	]}]}));
	let s = Scene::new(&d, false, &Estimate);
	assert_eq!(rect_of(&s, &d, "g"), Rect { x: 110.0, y: 100.0, w: 60.0, h: 40.0 });
}

#[test]
fn an_edit_lays_out_only_its_root() {
	let mut d = doc(json!({"children":[
		{"type":"rectangle","id":"a","width":10,"height":10},
		{"type":"rectangle","id":"b","x":100,"width":10,"height":10}
	]}));
	let mut s = Scene::new(&d, false, &Estimate);
	let applied = d.apply(&[Change::Set { id: "a".into(), key: "width".into(), value: Some(json!(30)) }]).unwrap();
	let up = s.update(&d, Some(&applied), &Estimate);
	assert_eq!(up.roots.len(), 1);
	assert_eq!(up.roots[0].0, d.handle("a").unwrap());
	assert_eq!(up.roots[0].1.unwrap().w, 10.0);
	assert_eq!(rect_of(&s, &d, "a").w, 30.0);
}

#[test]
fn editing_a_component_updates_its_instances() {
	let mut d = doc(json!({"children":[
		{"type":"rectangle","id":"comp","reusable":true,"width":10,"height":10},
		{"type":"ref","id":"i1","ref":"comp","x":100},
		{"type":"rectangle","id":"other","x":300}
	]}));
	let mut s = Scene::new(&d, false, &Estimate);
	let applied = d.apply(&[Change::Set { id: "comp".into(), key: "width".into(), value: Some(json!(44)) }]).unwrap();
	let up = s.update(&d, Some(&applied), &Estimate);
	let ids: Vec<&str> = up.roots.iter().map(|(h, _)| d.node(*h).unwrap().id.as_str()).collect();
	assert_eq!(ids, vec!["comp", "i1"]);
	assert_eq!(rect_of(&s, &d, "i1"), Rect { x: 100.0, y: 0.0, w: 44.0, h: 10.0 });
}

#[test]
fn removing_and_inserting_at_the_top() {
	let mut d = doc(json!({"children":[{"type":"rectangle","id":"a"},{"type":"rectangle","id":"b"}]}));
	let mut s = Scene::new(&d, false, &Estimate);
	let applied = d
		.apply(&[
			Change::Remove { id: "a".into() },
			Change::Insert {
				id: "n".into(),
				parent: None,
				pos: d.pos_last(None) + "V",
				props: serde_json::from_value(json!({"type":"ellipse"})).unwrap(),
				list: false,
			},
		])
		.unwrap();
	let up = s.update(&d, Some(&applied), &Estimate);
	assert_eq!(up.removed.len(), 1);
	assert_eq!(up.removed[0].0, "a");
	assert!(up.reordered);
	assert_eq!(s.roots.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["b", "n"]);
}

#[test]
fn picking_takes_the_topmost_and_respects_shapes_and_turns() {
	let d = doc(json!({"children":[
		{"type":"rectangle","id":"under","width":100,"height":100},
		{"type":"frame","id":"f","x":20,"y":20,"layout":"none","width":60,"height":60,"children":[
			{"type":"ellipse","id":"e","x":0,"y":0,"width":60,"height":60}
		]},
		{"type":"rectangle","id":"turned","x":200,"y":100,"width":100,"height":10,"rotation":90}
	]}));
	let s = Scene::new(&d, false, &Estimate);
	assert_eq!(s.pick(50.0, 50.0, 0.0).unwrap().path, vec!["f", "e"]);
	// The ellipse's corner is outside it: the frame under it answers.
	assert_eq!(s.pick(22.0, 22.0, 0.0).unwrap().id, "f");
	assert_eq!(s.pick(5.0, 5.0, 0.0).unwrap().id, "under");
	// Turned ninety degrees counter-clockwise about its corner, it stands up from (200, 100).
	assert_eq!(s.pick(205.0, 50.0, 0.0).unwrap().id, "turned");
	assert!(s.pick(250.0, 105.0, 0.0).is_none());
	let marquee_all = s.within(&Rect { x: -1.0, y: -1.0, w: 400.0, h: 400.0 });
	assert_eq!(marquee_all.len(), 4);
	let marquee = s.within(&Rect { x: 15.0, y: 15.0, w: 70.0, h: 70.0 });
	assert_eq!(marquee.len(), 2);
}

/// Every canvas under a folder of this Mac's lays out, and how long it takes.
#[test]
fn real_canvases_lay_out() {
	let Ok(root) = std::env::var("ENGINE_FIXTURES") else { return };
	let mut files = Vec::new();
	collect(std::path::Path::new(&root), &mut files);
	let (mut items, mut total, mut worst) = (0usize, 0.0f64, (0.0f64, String::new()));
	for path in files {
		let Ok(text) = std::fs::read_to_string(&path) else { continue };
		let Ok(d) = Document::parse(&text) else { continue };
		let start = std::time::Instant::now();
		let s = Scene::new(&d, false, &Estimate);
		let ms = start.elapsed().as_secs_f64() * 1000.0;
		items += s.roots.iter().map(|r| r.tree.items.len()).sum::<usize>();
		total += ms;
		if ms > worst.0 {
			worst = (ms, path.display().to_string());
		}
	}
	eprintln!("{items} items laid out in {total:.1} ms; slowest canvas {:.2} ms ({})", worst.0, worst.1);
}

fn collect(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
	if let Ok(read) = std::fs::read_dir(dir) {
		for e in read.flatten() {
			let p = e.path();
			if p.is_dir() {
				collect(&p, out);
			} else if p.extension().is_some_and(|x| x == "pen") {
				out.push(p);
			}
		}
	}
}

#[test]
fn a_turned_frame_turns_its_children() {
	let d = doc(json!({"children":[{"type":"frame","id":"f","x":100,"y":100,"width":100,"height":20,"rotation":90,"layout":"none","children":[
		{"type":"rectangle","id":"r","x":80,"y":0,"width":20,"height":20}
	]}]}));
	let s = Scene::new(&d, false, &Estimate);
	// The child's far end is 90 units along the frame, which now points up from (100, 100).
	assert_eq!(s.pick(110.0, 15.0, 0.0).unwrap().id, "r");
	assert_eq!(s.pick(110.0, 95.0, 0.0).unwrap().id, "f");
}

#[test]
fn a_hugs_number_is_its_floor() {
	// As pen lays out: empty, the number; holding less, still the number; holding more, what it holds.
	let d = doc(json!({"children":[
		{"type":"frame","id":"empty","layout":"vertical","width":200,"height":"fit_content(120)","children":[]},
		{"type":"frame","id":"small","layout":"vertical","width":200,"height":"fit_content(120)","children":[
			{"type":"rectangle","id":"s1","width":50,"height":40}
		]},
		{"type":"frame","id":"big","layout":"vertical","width":200,"height":"fit_content(120)","children":[
			{"type":"rectangle","id":"b1","width":50,"height":300}
		]}
	]}));
	let s = Scene::new(&d, false, &Estimate);
	assert_eq!(rect_of(&s, &d, "empty").h, 120.0);
	assert_eq!(rect_of(&s, &d, "small").h, 120.0);
	assert_eq!(rect_of(&s, &d, "big").h, 300.0);
}

/// One end of a fixture's arrow: a box by name, a box with the side it keeps to, or a point.
fn fixture_end(end: &Value, boxes: &dyn Fn(&str) -> Option<Rect>) -> Option<arrows::End> {
	if let Some(point) = end.as_array().filter(|a| a.len() == 2) {
		return Some(arrows::End::facing(Rect { x: point[0].as_f64()?, y: point[1].as_f64()?, w: 0.0, h: 0.0 }));
	}
	let name = end.as_str().or_else(|| end.get("item").and_then(Value::as_str))?;
	let side = match end.get("side").and_then(Value::as_str) {
		Some("top") => Some(arrows::Side::Top),
		Some("right") => Some(arrows::Side::Right),
		Some("bottom") => Some(arrows::Side::Bottom),
		Some("left") => Some(arrows::Side::Left),
		_ => None,
	};
	Some(arrows::End { rect: boxes(name)?, side, along: end.get("at").and_then(Value::as_f64) })
}

#[test]
fn arrows_match_pens_router() {
	// Cases pen's own router wrote: the same points to a thousandth of a pixel, and the same path,
	// character for character.
	let cases: Vec<Value> = serde_json::from_str(include_str!("../fixtures/arrows.json")).unwrap();
	assert!(cases.len() >= 1000);
	let rect = |v: &Value| Rect { x: v["x"].as_f64().unwrap(), y: v["y"].as_f64().unwrap(), w: v["w"].as_f64().unwrap(), h: v["h"].as_f64().unwrap() };
	for (n, case) in cases.iter().enumerate() {
		let (a, b) = (rect(&case["a"]), rect(&case["b"]));
		let find = |id: &str| match id {
			"a" => Some(a),
			"b" => Some(b),
			_ => None,
		};
		let said = &case["arrow"];
		let route = match said["route"].as_str() {
			Some("curved") => arrows::Route::Curved,
			Some("elbow") => arrows::Route::Elbow,
			_ => arrows::Route::Straight,
		};
		let heads = match said["heads"].as_str() {
			Some("both") => arrows::Heads::Both,
			Some("none") => arrows::Heads::None,
			_ => arrows::Heads::End,
		};
		let bend = match &said["bend"] {
			Value::Number(turn) => turn.as_f64().filter(|v| v.is_finite()).map(|v| arrows::Bend::Turn(v.clamp(0.0, 1.0))),
			Value::Array(pull) if pull.len() == 2 => Some(arrows::Bend::Pull(pull[0].as_f64().unwrap(), pull[1].as_f64().unwrap())),
			_ => None,
		};
		let ends = fixture_end(&said["from"], &find).zip(fixture_end(&said["to"], &find));
		let got = ends.map(|(from, to)| arrows::points(from, to, route, bend));
		let want = case["points"].as_array();
		assert_eq!(got.is_some(), want.is_some(), "case {n}: found");
		let (Some(got), Some(want)) = (got, want) else { continue };
		assert_eq!(got.len(), want.len(), "case {n}: {said}");
		for (g, w) in got.iter().zip(want) {
			for k in 0..2 {
				assert!((g[k] - w[k].as_f64().unwrap()).abs() < 1e-3, "case {n}: {got:?} vs {want:?} for {said}");
			}
		}
		let shape = arrows::shape(&got, case["stroke"].as_f64().unwrap(), route, heads);
		let s = &case["shape"];
		assert_eq!(shape.geometry, s["geometry"].as_str().unwrap(), "case {n}: {said}");
		assert_eq!([shape.x, shape.y, shape.width, shape.height], ["x", "y", "width", "height"].map(|k| s[k].as_f64().unwrap()), "case {n}");
	}
}

// ---- cards, apps and links (spec 7)

fn linked() -> Document {
	doc(json!({"children":[
		{"type":"rectangle","id":"a","x":0,"y":0,"width":100,"height":60,"links":[
			{"href":"b","label":"depends on"},
			{"href":"#card/pricing"},
			{"href":"#item/plan/gone"},
			{"href":"https://pen.dev","show":"none"}
		]},
		{"type":"rectangle","id":"b","x":300,"y":0,"width":100,"height":60,"links":[{"href":"#item/plan/a","show":"chip","label":"Back"}]},
		{"type":"link","id":"l","x":0,"y":200,"href":"#canvas/launch-plan"},
		{"type":"text","id":"t","x":0,"y":300,"content":"See [the plan](#item/plan/b) now"},
		{"type":"card","id":"c","url":"#card/pricing","x":0,"y":400,"width":320,"height":200},
		{"type":"frame","id":"f","x":600,"y":0,"width":400,"height":300,"layout":"none","children":[
			{"type":"browser","id":"app","url":"apps/notes/","x":10,"y":10,"width":300,"height":200},
			{"type":"browser","id":"site","url":"https://pen.dev","x":10,"y":220,"width":100,"height":60}
		]}
	]}))
}

fn joined() -> Document {
	doc(json!({"children":[
		{"type":"rectangle","id":"a","x":0,"y":0,"width":100,"height":60},
		{"type":"rectangle","id":"b","x":300,"y":0,"width":100,"height":60},
		{"type":"text","id":"t","x":0,"y":300,"content":"Words"},
		{"type":"path","id":"x","metadata":{"type":"arrow","start":{"item":"a"},"end":{"item":"b"},"label":"depends on"}}
	]}))
}

#[test]
fn an_arrow_item_is_routed_between_the_facing_sides_and_drawn_as_routed() {
	let d = joined();
	let s = Scene::named("plan", &d, false, &Estimate);
	assert!(s.links.arrows.is_empty(), "links draw no arrows: an arrow is an item");
	assert_eq!(s.arrows["x"].points, vec![[100.0, 30.0], [300.0, 30.0]]);
	// the path was written nothing; it is drawn with the line baked into it
	let (r, i) = s.find("x").unwrap();
	let item = &s.roots[r].tree.items[i as usize];
	assert_eq!(item.get("x"), Some(&json!(98.5)));
	assert!(item.get("geometry").and_then(Value::as_str).unwrap().starts_with("M1.5 "));
	// pressed along its line, not by the box round it
	assert_eq!(s.pick_reaching(200.0, 34.0, 1.0, 6.0).map(|hit| hit.id), Some("x".into()));
	assert_eq!(s.pick_reaching(200.0, 40.0, 1.0, 6.0).map(|hit| hit.id), None);
}

#[test]
fn an_arrow_follows_both_items_as_they_move() {
	let mut d = joined();
	let mut s = Scene::named("plan", &d, false, &Estimate);
	let applied = d.apply(&[Change::Set { id: "b".into(), key: "y".into(), value: Some(json!(400)) }]).unwrap();
	let updated = s.update(&d, Some(&applied), &Estimate);
	// b is now below a: the arrow leaves a's bottom and meets b's top, in the same update
	assert_eq!(s.arrows["x"].points, vec![[50.0, 60.0], [350.0, 400.0]]);
	assert!(updated.roots.iter().any(|(h, _)| d.node(*h).is_some_and(|n| n.id == "x")), "the arrow's root is painted again");
	let applied = d.apply(&[Change::Set { id: "a".into(), key: "x".into(), value: Some(json!(300)) }]).unwrap();
	s.update(&d, Some(&applied), &Estimate);
	assert_eq!(s.arrows["x"].points, vec![[350.0, 60.0], [350.0, 400.0]]);
	// an unrelated change lays out no arrow again
	let applied = d.apply(&[Change::Set { id: "t".into(), key: "y".into(), value: Some(json!(900)) }]).unwrap();
	let updated = s.update(&d, Some(&applied), &Estimate);
	assert!(!updated.roots.iter().any(|(h, _)| d.node(*h).is_some_and(|n| n.id == "x")));
}

#[test]
fn any_other_link_is_a_chip_at_the_items_top_right_corner() {
	let d = linked();
	let s = Scene::named("plan", &d, false, &Estimate);
	let chips: Vec<(&str, &str, &str, bool)> = s.links.chips.iter().map(|c| (c.item.as_str(), c.href.as_str(), c.label.as_str(), c.missing)).collect();
	assert_eq!(
		chips,
		vec![
			("a", "b", "depends on", false),
			("a", "#card/pricing", "Pricing", false),
			("a", "#item/plan/gone", "Gone", true),
			("b", "#item/plan/a", "Back", false)
		]
	);
	let (first, second) = (s.links.chips[0].rect, s.links.chips[1].rect);
	// on the top edge, in from the right, the second to the left of the first
	assert_eq!(first.right(), 100.0 - links::CHIP_INSET);
	assert_eq!(first.cy(), 0.0);
	assert_eq!(second.right(), first.x - links::CHIP_GAP);
	// on another canvas the same hrefs name no item here: `b` alone is only a relative path
	let elsewhere = Scene::named("other", &d, false, &Estimate);
	assert!(elsewhere.links.chips.iter().all(|c| !c.missing));
}

#[test]
fn a_point_answers_which_href_it_is_on() {
	let d = linked();
	let s = Scene::named("plan", &d, false, &Estimate);
	let href = |x: f64, y: f64| s.href_at(x, y, 2.0, &Estimate).map(|hit| (hit.href, hit.item));
	// a chip
	let chip = s.links.chips[1].rect;
	assert_eq!(href(chip.cx(), chip.cy()), Some(("#card/pricing".into(), "a".into())));
	assert_eq!(href(150.0, 50.0), None);
	// the link item
	assert_eq!(href(10.0, 210.0), Some(("#canvas/launch-plan".into(), "l".into())));
	// linked words in a text: "See " is four letters of 0.55 em at 14 px, then "the plan"
	assert_eq!(href(4.0 * 7.7 + 5.0, 308.0), Some(("#item/plan/b".into(), "t".into())));
	assert_eq!(href(5.0, 308.0), None, "the words before the link are not it");
	// a plain item is no link
	assert_eq!(href(50.0, 40.0), None);
}

#[test]
fn text_is_measured_as_its_words_without_the_link() {
	let d = doc(json!({"children":[
		{"type":"text","id":"plain","content":"See the plan now"},
		{"type":"text","id":"linked","y":40,"content":"See [the plan](#item/plan/b) now"}
	]}));
	let s = Scene::new(&d, false, &Estimate);
	assert_eq!(rect_of(&s, &d, "plain").w, rect_of(&s, &d, "linked").w);
}

#[test]
fn a_link_item_is_as_big_as_its_chip() {
	let d = linked();
	let s = Scene::named("plan", &d, false, &Estimate);
	let r = rect_of(&s, &d, "l");
	assert_eq!(r.h, links::LINK_ITEM_HEIGHT);
	// "Launch plan": eleven letters of 0.55 em at 13 px, and the padding either side
	assert!((r.w - (11.0 * 13.0 * 0.55 + links::LINK_ITEM_PAD * 2.0)).abs() < 1e-9, "{}", r.w);
}

#[test]
fn cards_and_apps_are_laid_out_picked_and_listed_as_hosts() {
	let d = linked();
	let s = Scene::named("plan", &d, false, &Estimate);
	assert_eq!(rect_of(&s, &d, "c"), Rect { x: 0.0, y: 400.0, w: 320.0, h: 200.0 });
	assert_eq!(rect_of(&s, &d, "app"), Rect { x: 610.0, y: 10.0, w: 300.0, h: 200.0 });
	assert_eq!(s.pick(100.0, 500.0, 0.0).unwrap().id, "c");
	assert_eq!(s.pick(700.0, 100.0, 0.0).unwrap().path, vec!["f".to_string(), "app".to_string()]);
	let hosts: Vec<String> = s.hosts().map(|(r, i)| s.roots[r as usize].tree.items[i as usize].id.clone()).collect();
	assert_eq!(hosts, vec!["c", "app"], "a browser item that names no app is not a host");
	// a host's line lies outside its box, so its ink is a pixel wider all round
	let (r, i) = s.find("c").unwrap();
	assert_eq!(s.roots[r].ink[i as usize], Rect { x: -1.0, y: 399.0, w: 322.0, h: 202.0 });
}

#[test]
fn a_lifted_items_own_changes_are_left_out_of_what_is_painted_again() {
	let mut d = doc(json!({"children":[{"type":"frame","id":"f","x":0,"y":0,"width":400,"height":300,"layout":"none","children":[
		{"type":"rectangle","id":"a","x":10,"y":10,"width":50,"height":50},
		{"type":"rectangle","id":"b","x":200,"y":10,"width":50,"height":50}
	]}]}));
	let mut s = Scene::new(&d, false, &Estimate);
	let applied = d
		.apply(&[
			Change::Set { id: "a".into(), key: "x".into(), value: Some(json!(100)) },
			Change::Set { id: "b".into(), key: "y".into(), value: Some(json!(100)) },
		])
		.unwrap();
	let updated = s.update(&d, Some(&applied), &Estimate);
	let (now, was) = (&s.roots[0], &updated.old[0]);
	assert_eq!(now.changed_ink(was).unwrap().len(), 4, "both items, before and after");
	let but_a = now.changed_ink_but(was, &|id| id == "a").unwrap();
	assert_eq!(but_a.len(), 2);
	assert!(but_a.iter().all(|area| area.x == 200.0));
	// lifting the frame leaves out everything in it
	assert!(now.changed_ink_but(was, &|id| id == "f").unwrap().is_empty());
}

#[test]
fn only_a_top_level_frame_with_a_name_has_one_drawn() {
	let d = doc(json!({"children":[
		{"type":"frame","id":"named","name":" Launch ","x":100,"y":100,"width":300,"height":200,"layout":"none","children":[
			{"type":"frame","id":"inner","name":"Inner","x":10,"y":10,"width":50,"height":50,"layout":"none"}
		]},
		{"type":"frame","id":"plain","x":600,"y":100,"width":100,"height":100,"layout":"none"},
		{"type":"frame","id":"blank","name":"  ","x":600,"y":300,"width":100,"height":100,"layout":"none"},
		{"type":"rectangle","id":"box","name":"Box","x":800,"y":100,"width":100,"height":100}
	]}));
	let s = Scene::new(&d, false, &Estimate);
	let name = |id: &str| {
		let (r, i) = s.find(id).unwrap();
		frame_name(&s.roots[r].tree.items[i as usize]).map(str::to_owned)
	};
	assert_eq!(name("named").as_deref(), Some("Launch"));
	assert_eq!((name("inner"), name("plain"), name("blank"), name("box")), (None, None, None, None));
}

/// Not a check but a measure: a drag step on a big canvas with arrows on it. Run with
/// `cargo test -p engine-scene --release -- --ignored --nocapture big_canvas`.
#[test]
#[ignore]
fn big_canvas_drag_step_time() {
	let mut children = Vec::new();
	for i in 0..6000 {
		children.push(json!({"type":"rectangle","id":format!("r{i}"),"x":(i % 100) * 140,"y":(i / 100) * 120,"width":100,"height":80}));
	}
	for i in 0..60 {
		children.push(
			json!({"type":"path","id":format!("a{i}"),"metadata":{"type":"arrow","start":{"item":format!("r{}", i * 7)},"end":{"item":format!("r{}", i * 7 + 1)}}}),
		);
	}
	let mut d = doc(json!({ "children": children }));
	let mut s = Scene::named("big", &d, false, &Estimate);
	let steps = 60;
	let started = std::time::Instant::now();
	for step in 0..steps {
		let applied = d.apply(&[Change::Set { id: "r5000".into(), key: "x".into(), value: Some(json!(step)) }]).unwrap();
		s.update(&d, Some(&applied), &Estimate);
	}
	let per = started.elapsed().as_secs_f64() * 1000.0 / steps as f64;
	let started = std::time::Instant::now();
	for _ in 0..1000 {
		std::hint::black_box(s.find("r5999"));
	}
	let find = started.elapsed().as_secs_f64() * 1000.0 / 1000.0;
	println!("a drag step with 6,000 items and 60 arrows: {per:.2} ms; one find by id: {find:.3} ms");
}
