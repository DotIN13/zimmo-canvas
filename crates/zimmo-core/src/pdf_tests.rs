use super::*;
use crate::testing::{call, core};
use lopdf::{Stream, dictionary};
use serde_json::json;

/// A PDF of two blank pages, written by the library itself.
fn two_pages() -> Vec<u8> {
	let mut doc = Document::with_version("1.5");
	let pages_id = doc.new_object_id();
	let mut kids = vec![];
	for _ in 0..2 {
		let content = doc.add_object(Stream::new(dictionary! {}, b"BT ET".to_vec()));
		kids.push(
			doc.add_object(
				dictionary! { "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()], "Contents" => content },
			)
			.into(),
		);
	}
	doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => 2 }));
	let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
	doc.trailer.set("Root", catalog);
	let mut out = Vec::new();
	doc.save_to(&mut out).unwrap();
	out
}
fn first_page(bytes: &[u8]) -> u32 {
	Document::load_mem(bytes).unwrap().get_pages()[&1].0
}
fn state(value: Value) -> Map<String, Value> {
	value.as_object().cloned().unwrap()
}
fn kinds_of_page(bytes: &[u8], n: u32) -> Vec<String> {
	let read = Document::load_mem(bytes).unwrap();
	read.get_page_annotations(read.get_pages()[&n])
		.unwrap()
		.iter()
		.map(|a| String::from_utf8_lossy(a.get(b"Subtype").unwrap().as_name().unwrap()).to_string())
		.collect()
}
fn kinds(bytes: &[u8]) -> Vec<String> {
	let read = Document::load_mem(bytes).unwrap();
	read.get_page_annotations(read.get_pages()[&1])
		.unwrap()
		.iter()
		.map(|a| String::from_utf8_lossy(a.get(b"Subtype").unwrap().as_name().unwrap()).to_string())
		.collect()
}

#[test]
fn a_pdf_with_nothing_on_it_is_written_as_it_came() {
	let base = two_pages();
	assert_eq!(file(&base, &Map::new(), None), base);
	assert_eq!(file(&base, &state(json!({ "marks": {} })), None), base);
	assert!(lift(&base, |_| None).is_none());
}

#[test]
fn every_kind_of_mark_is_a_real_annotation_after_the_untouched_pdf() {
	let base = two_pages();
	let p = first_page(&base);
	let marks = json!({
		"m1": { "page": p, "kind": "highlight", "color": "#f5c400", "rects": [{ "x": 72, "y": 100, "w": 200, "h": 12 }], "comment": "why this matters", "caller": { "kind": "person", "name": "You" }, "time": 1 },
		"m2": { "page": p, "kind": "underline", "color": "#e5484d", "rects": [{ "x": 72, "y": 130, "w": 200, "h": 12 }], "time": 2 },
		"m3": { "page": p, "kind": "strike", "color": "#e5484d", "rects": [{ "x": 72, "y": 160, "w": 200, "h": 12 }], "time": 3 },
		"m4": { "page": p, "kind": "pen", "color": "#1f2430", "width": 2, "points": [[50, 50, 60, 70, 80, 60]], "time": 4 },
		"m5": { "page": p, "kind": "box", "color": "#2fb36d", "width": 2, "box": { "x": 300, "y": 300, "w": 100, "h": 80 }, "time": 5 },
		"m6": { "page": p, "kind": "oval", "color": "#2fb36d", "width": 2, "box": { "x": 420, "y": 300, "w": 100, "h": 80 }, "time": 6 },
		"m7": { "page": p, "kind": "line", "color": "#2f6fec", "width": 2, "points": [[100, 400, 200, 450]], "time": 7 },
		"m8": { "page": p, "kind": "arrow", "color": "#2f6fec", "width": 2, "points": [[100, 500, 200, 550]], "time": 8 },
		"m9": { "page": p, "kind": "text", "color": "#1f2430", "box": { "x": 100, "y": 600, "w": 200, "h": 40 }, "text": "Check “this”", "size": 12, "time": 9 },
		"m10": { "page": p, "kind": "note", "color": "#f5c400", "box": { "x": 500, "y": 80, "w": 20, "h": 20 }, "comment": "A sticky note", "time": 10 },
		"m11": { "page": p, "kind": "signature", "color": "#1f2430", "box": { "x": 300, "y": 700, "w": 150, "h": 40 }, "points": [[300, 720, 350, 700, 400, 730]], "time": 11 },
		"lost": { "page": 99999, "kind": "pen", "points": [[1, 1, 2, 2]] }
	});
	let out = file(&base, &state(json!({ "marks": marks })), None);
	assert!(out.starts_with(&base) && out.len() > base.len(), "the PDF as it came is untouched");
	assert_eq!(kinds(&out), ["Highlight", "Underline", "StrikeOut", "Ink", "Square", "Circle", "Line", "Line", "FreeText", "Text", "Ink"]);
	let read = Document::load_mem(&out).unwrap();
	let annots = read.get_page_annotations(read.get_pages()[&1]).unwrap();
	assert!(annots.iter().all(|a| a.has(b"AP") && a.has(b"Rect")), "each has its own picture");
	// the highlight is where the page said, in the PDF's units: y counted up from the bottom
	let rect: Vec<f32> = annots[0].get(b"Rect").unwrap().as_array().unwrap().iter().map(|v| v.as_float().unwrap()).collect();
	assert!((rect[1] - (792.0 - 112.0 - 1.0)).abs() < 0.5 && (rect[3] - (792.0 - 100.0 + 1.0)).abs() < 0.5, "{rect:?}");
	assert_eq!(annots[0].get(b"T").unwrap().as_str().unwrap(), b"You");
	assert_eq!(read.get_page_annotations(read.get_pages()[&2]).unwrap().len(), 0);
}

#[test]
fn a_file_read_back_gives_the_state_it_was_written_from() {
	let base = two_pages();
	let p = first_page(&base);
	let s = state(
		json!({ "marks": { "m1": { "page": p, "kind": "pen", "color": "#e5484d", "width": 1.5, "points": [[50.25, 50, 60, 70.125]] } }, "turns": { p.to_string(): 90 }, "fields": {} }),
	);
	let out = file(&base, &s, None);
	let (at, extras) = lift(&out, |_| None).expect("our own file");
	assert_eq!(at, base.len());
	assert_eq!(Value::Object(extras), json!({ "marks": s["marks"], "turns": s["turns"] }));
	let read = Document::load_mem(&out).unwrap();
	assert_eq!(read.get_dictionary(read.get_pages()[&1]).unwrap().get(b"Rotate").unwrap().as_i64().unwrap(), 90);
}

#[test]
fn a_file_another_program_appended_to_is_a_pdf_as_it_came() {
	let base = two_pages();
	let p = first_page(&base);
	let mut out = file(&base, &state(json!({ "marks": { "m1": { "page": p, "kind": "pen", "points": [[1, 1, 2, 2]] } } })), None);
	out.extend_from_slice(b"\n% something else wrote here\n");
	assert!(lift(&out, |_| None).is_none());
}

#[test]
fn an_annotation_of_the_pdf_can_be_taken_away() {
	let base = two_pages();
	let p = first_page(&base);
	let once = file(
		&base,
		&state(
			json!({ "marks": { "m1": { "page": p, "kind": "pen", "points": [[1, 1, 2, 2]] }, "m2": { "page": p, "kind": "pen", "points": [[5, 5, 9, 9]] } } }),
		),
		None,
	);
	let read = Document::load_mem(&once).unwrap();
	let first = annots_of(&read, read.get_pages()[&1])[0].as_reference().unwrap().0;
	let twice = file(&once, &state(json!({ "gone": { first.to_string(): true } })), None);
	let read = Document::load_mem(&twice).unwrap();
	assert_eq!(read.get_page_annotations(read.get_pages()[&1]).unwrap().len(), 1);
}

#[test]
fn a_file_that_is_not_a_pdf_keeps_its_marks_in_the_line() {
	let base = b"not a pdf at all".to_vec();
	let s = state(json!({ "marks": { "m1": { "page": 3, "kind": "pen", "points": [[1, 1, 2, 2]] } } }));
	let out = file(&base, &s, None);
	let (at, extras) = lift(&out, |_| None).unwrap();
	assert_eq!((at, Value::Object(extras)), (base.len(), json!({ "marks": s["marks"] })));
}

/// A small PDF locked with the password "tram28" (made by ZimmoOS's Preview check).
const LOCKED: &[u8] = include_bytes!("../tests/data/locked.pdf");

#[test]
fn a_locked_pdf_never_opened_here_is_written_as_it_came() {
	assert!(locked(LOCKED) && !locked(&two_pages()));
	assert!(opens(LOCKED, "tram28") && !opens(LOCKED, "wrong"));
	let p = Document::load_mem_with_options(LOCKED, lopdf::LoadOptions::with_password("tram28")).unwrap().get_pages()[&1].0;
	let s = state(
		json!({ "marks": { "m1": { "page": p, "kind": "highlight", "color": "#f5c400", "rects": [{ "x": 48, "y": 372, "w": 282, "h": 13 }], "text": "a secret passage", "comment": "private" } } }),
	);
	assert_eq!(file(LOCKED, &s, None), LOCKED);
}

#[test]
fn a_locked_pdf_opened_here_gets_its_marks_enciphered_with_it() {
	let p = Document::load_mem_with_options(LOCKED, lopdf::LoadOptions::with_password("tram28")).unwrap().get_pages()[&1].0;
	let s = state(
		json!({ "marks": { "m1": { "page": p, "kind": "highlight", "color": "#f5c400", "rects": [{ "x": 48, "y": 372, "w": 282, "h": 13 }], "text": "a secret passage", "comment": "private words" } } }),
	);
	let out = file(LOCKED, &s, Some("tram28"));
	assert!(out.starts_with(LOCKED) && out.len() > LOCKED.len());
	let added = &out[LOCKED.len()..];
	for clear in ["private words", "a secret passage"] {
		assert!(!added.windows(clear.len()).any(|w| w == clear.as_bytes()), "{clear} is not written in the clear");
	}
	let read = Document::load_mem_with_options(&out, lopdf::LoadOptions::with_password("tram28")).unwrap();
	let annots = read.get_page_annotations(read.get_pages()[&1]).unwrap();
	assert!(annots.iter().any(|a| a.get(b"Subtype").unwrap().as_name().unwrap() == b"Highlight"));
	let (at, extras) = lift(&out, |_| Some("tram28".into())).expect("lifted with its password");
	assert_eq!((at, Value::Object(extras)), (LOCKED.len(), json!({ "marks": s["marks"] })));
	assert!(lift(&out, |_| None).is_none());
	assert!(lift(&out, |_| Some("wrong".into())).is_none());
}

#[test]
fn a_signature_is_seen() {
	assert!(signed(b"... /ByteRange [0 10 20 30] ...") && !signed(&two_pages()));
}

#[tokio::test]
async fn a_pdf_opened_marked_and_written_through_the_calls() {
	let scratch = core();
	let core = &scratch.core;
	let base = two_pages();
	fs::create_dir_all(core.deck.assets().join("papers")).unwrap();
	let on_disk = core.deck.assets().join("papers/a.pdf");
	fs::write(&on_disk, &base).unwrap();
	let url = "#asset/papers/a.pdf";
	let opened = call(core, "pdf.open", json!({ "url": url })).await;
	assert_eq!((&opened["pages"], &opened["locked"], &opened["readOnly"], &opened["title"]), (&json!(2), &json!(false), &json!(false), &json!("a.pdf")));
	let p = first_page(&base);
	let mark = json!({ "page": p, "kind": "pen", "color": "#1f2430", "width": 2, "points": [[10, 10, 50, 50]], "caller": { "kind": "person", "name": "You" } });
	call(core, "pdf.change", json!({ "url": url, "set": { "marks": { "m1": mark }, "fields": {} } })).await;
	// written within 300 ms
	tokio::time::sleep(std::time::Duration::from_millis(600)).await;
	let written = fs::read(&on_disk).unwrap();
	assert!(written.starts_with(&base) && written.len() > base.len());
	assert_eq!(kinds(&written), ["Ink"]);
	// opened again it is the same state, and the PDF as it came is kept
	let again = call(core, "pdf.open", json!({ "url": url })).await;
	assert_eq!(again["state"]["marks"]["m1"]["kind"], "pen");
	assert_eq!(again["bytes"], json!(base.len()));
	// taken away, the file is the PDF as it came again
	call(core, "pdf.change", json!({ "url": url, "set": { "marks": { "m1": null } } })).await;
	tokio::time::sleep(std::time::Duration::from_millis(600)).await;
	assert_eq!(fs::read(&on_disk).unwrap(), base);
	// another program's change makes the file a PDF as it came
	let mut theirs = file(&base, &state(json!({ "marks": { "x": mark } })), None);
	theirs.extend_from_slice(b"\n% edited\n");
	fs::write(&on_disk, &theirs).unwrap();
	let outside = call(core, "pdf.open", json!({ "url": url })).await;
	assert_eq!((outside["state"].as_object().map(Map::len), &outside["bytes"]), (Some(0), &json!(theirs.len())));
}

#[tokio::test]
async fn pages_showing_a_pdf_hear_each_change_and_another_programs_write() {
	let scratch = core();
	let core = &scratch.core;
	let base = two_pages();
	fs::create_dir_all(core.deck.assets().join("papers")).unwrap();
	let on_disk = core.deck.assets().join("papers/heard.pdf");
	fs::write(&on_disk, &base).unwrap();
	let url = "#asset/papers/heard.pdf";
	call(core, "pdf.open", json!({ "url": url })).await;
	let mut heard = core.events.listen();
	let p = first_page(&base);
	call(core, "pdf.change", json!({ "url": url, "set": { "marks": { "m1": { "page": p, "kind": "pen", "points": [[1, 1, 9, 9]] } } } })).await;
	let event = heard.recv().await.unwrap();
	let event = if event.name == "open.changed" { event } else { heard.recv().await.unwrap() };
	assert_eq!((event.name, event.data["url"].as_str()), ("open.changed", Some(url)));
	// the core's own write is not a change from outside
	tokio::time::sleep(std::time::Duration::from_millis(900)).await;
	while let Ok(e) = heard.try_recv() {
		assert_ne!(e.name, "open.changed", "the core's own write was heard as another program's");
	}
	// another program writes the PDF as it came, over the marked file
	fs::write(&on_disk, &base).unwrap();
	let outside = tokio::time::timeout(std::time::Duration::from_secs(5), async {
		loop {
			let e = heard.recv().await.unwrap();
			if e.name == "open.changed" {
				return e;
			}
		}
	})
	.await
	.expect("another program's write is heard");
	assert_eq!(outside.data["caller"]["kind"], "file");
	assert!(call(core, "pdf.open", json!({ "url": url })).await["state"].as_object().unwrap().is_empty());
}

#[tokio::test]
async fn a_copy_made_elsewhere_keeps_its_marks_as_marks_and_pages_rewrite_with_a_version() {
	let scratch = core();
	let core = &scratch.core;
	let base = two_pages();
	let p = first_page(&base);
	let marked = file(&base, &state(json!({ "marks": { "m1": { "page": p, "kind": "pen", "points": [[1, 1, 9, 9]] } } })), None);
	fs::create_dir_all(core.deck.assets().join("papers")).unwrap();
	fs::write(core.deck.assets().join("papers/copy.pdf"), &marked).unwrap();
	let url = "#asset/papers/copy.pdf";
	let opened = call(core, "pdf.open", json!({ "url": url })).await;
	assert_eq!((opened["state"]["marks"]["m1"]["kind"].as_str(), &opened["bytes"]), (Some("pen"), &json!(base.len())));
	// a rewrite of the pages keeps the old file as a version
	let one = {
		let mut d = Document::load_mem(&base).unwrap();
		d.delete_pages(&[2]);
		let mut out = vec![];
		d.save_to(&mut out).unwrap();
		out
	};
	let answer = call(core, "pdf.rebase", json!({ "url": url, "bytes": base64::engine::general_purpose::STANDARD.encode(&one) })).await;
	assert_eq!(answer["kept"], 1);
	assert_eq!(call(core, "pdf.open", json!({ "url": url })).await["pages"], 1);
	assert_eq!(call(core, "pdf.versions", json!({ "url": url })).await[0]["number"], 1);
	call(core, "pdf.restore", json!({ "url": url, "number": 1 })).await;
	assert_eq!(call(core, "pdf.open", json!({ "url": url })).await["pages"], 2);
	// pages taken out as a PDF of their own, with the marks on them; the one they came from keeps its own
	let second = Document::load_mem(&base).unwrap().get_pages()[&2].0;
	call(
		core,
		"pdf.change",
		json!({ "url": url, "set": { "marks": { "on2": { "page": second, "kind": "box", "color": "#e5484d", "box": { "x": 10, "y": 10, "w": 40, "h": 20 } } } } }),
	)
	.await;
	call(core, "pdf.extract", json!({ "url": url, "pages": [2], "newUrl": "#asset/papers/two.pdf" })).await;
	let two = fs::read(core.deck.assets().join("papers/two.pdf")).unwrap();
	assert_eq!(Document::load_mem(&two).unwrap().get_pages().len(), 1);
	assert_eq!(kinds_of_page(&two, 1), ["Square"], "another reader shows the mark");
	let opened = call(core, "pdf.open", json!({ "url": "#asset/papers/two.pdf" })).await;
	assert_eq!(opened["state"]["marks"]["on2"]["kind"], "box");
	assert!(opened["state"]["marks"].get("m1").is_none(), "a mark on a page left behind stays behind");
	assert_eq!(call(core, "pdf.open", json!({ "url": url })).await["state"]["marks"]["on2"]["kind"], "box", "the source keeps its own");
}
