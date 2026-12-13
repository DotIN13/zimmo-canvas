//! PDFs for Preview (spec D.13): the file's form and the calls.
//!
//! A PDF is kept as it came (`base.pdf` in its folder, documents.rs), and what people and agents
//! put on it lives in the file's history: marks, fields (form values), turns (by page) and gone
//! (annotations of the PDF taken away). The file on disk is made from the two here: the PDF as it
//! came, untouched, then one comment line, then one incremental update carrying each mark as a
//! real annotation with its picture (pdf_draw.rs), the form values and the pages' turns.
//!
//! ```text
//! <the PDF as it came>
//! %ZIMMO-MARKS <1, or 2 when sealed> <where the original ends> <the whole file's length> <the state, base64>
//! <one PDF update>
//! ```
//!
//! The line holds the exact state the file was written from, so a file read back is no change
//! (`lift`), and a copy made elsewhere keeps its marks as marks. A file whose length no longer
//! matches was changed by another program: it is then a PDF as it came. A locked PDF gets nothing
//! added until its password is known here; then the update is enciphered with the PDF's own key and
//! the line's state sealed with a key made from the password.
//!
//! A mark is in the page's own points with its top left at 0,0, as the page stands unturned; the
//! update says it in the PDF's units (y upward from the media box's bottom).

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, text};
use crate::documents::{self, canonical, folder, id_of, keep_version, writable};
use crate::pdf_draw::{annotation, annots_of, bad, fill, inherited};
use crate::{Core, deck, files};
use base64::Engine;
use lopdf::{Document, IncrementalDocument, Object, ObjectId};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::sync::Arc;

const LINE: &[u8] = b"\n%ZIMMO-MARKS ";
const DIGITS: usize = 12;

// ---- the file's form

/// Is this PDF locked? (It says so where it names how it is enciphered.)
pub fn locked(base: &[u8]) -> bool {
	base.windows(8).any(|w| w == b"/Encrypt")
}

/// Does this password open the PDF?
pub fn opens(base: &[u8], password: &str) -> bool {
	Document::load_mem_with_options(base, lopdf::LoadOptions::with_password(password)).is_ok_and(|doc| !doc.is_encrypted())
}

/// Does this PDF carry a signature? (A signature field's value has a /ByteRange.)
pub fn signed(base: &[u8]) -> bool {
	base.windows(10).any(|w| w == b"/ByteRange")
}

/// The key the line's state is sealed with, for a locked PDF: from its password and its own bytes.
fn line_key(base: &[u8], password: &str) -> [u8; 32] {
	use sha2::{Digest, Sha256};
	let mut hash = Sha256::new();
	hash.update(b"zimmo pdf marks\0");
	hash.update(password.as_bytes());
	hash.update(b"\0");
	hash.update(Sha256::digest(base));
	hash.finalize().into()
}

fn seal(key: &[u8; 32], plain: &[u8]) -> Vec<u8> {
	use chacha20poly1305::aead::{Aead, KeyInit};
	let cipher = chacha20poly1305::ChaCha20Poly1305::new(key.into());
	let nonce: [u8; 12] = rand::random();
	let mut out = nonce.to_vec();
	out.extend(cipher.encrypt((&nonce).into(), plain).unwrap_or_default());
	out
}

fn unseal(key: &[u8; 32], sealed: &[u8]) -> Option<Vec<u8>> {
	use chacha20poly1305::aead::{Aead, KeyInit};
	if sealed.len() < 12 {
		return None;
	}
	let cipher = chacha20poly1305::ChaCha20Poly1305::new(key.into());
	cipher.decrypt(sealed[..12].into(), &sealed[12..]).ok()
}

/// The file on disk for what is put on a PDF whose bytes as it came are `base`. `password` is the
/// PDF's, when it is locked and the person has opened it here.
pub fn file(base: &[u8], state: &Map<String, Value>, password: Option<&str>) -> Vec<u8> {
	let extras: Map<String, Value> = state.iter().filter(|(_, v)| v.as_object().is_some_and(|m| !m.is_empty())).map(|(k, v)| (k.clone(), v.clone())).collect();
	if extras.is_empty() {
		return base.to_vec();
	}
	let sealed = locked(base);
	let said = Value::Object(extras.clone()).to_string();
	let payload = match (sealed, password) {
		(false, _) => said.into_bytes(),
		(true, Some(password)) => seal(&line_key(base, password), said.as_bytes()),
		// locked, and never opened here: nothing is put beside it in the clear
		(true, None) => return base.to_vec(),
	};
	let mut head = base.to_vec();
	head.extend_from_slice(LINE);
	head.extend_from_slice(format!("{} {} ", if sealed { 2 } else { 1 }, base.len()).as_bytes());
	let whole_at = head.len();
	head.extend_from_slice(format!("{:0DIGITS$} ", 0).as_bytes());
	head.extend_from_slice(base64::engine::general_purpose::STANDARD.encode(payload).as_bytes());
	head.push(b'\n');
	// a PDF this cannot take apart still keeps its marks: they ride in the line alone
	let mut out = match append(base, head.clone(), &extras, password) {
		Ok(bytes) => bytes,
		Err(why) => {
			eprintln!("[core] marks could not be written into a PDF as annotations: {}", why.message);
			head
		}
	};
	let whole = format!("{:0DIGITS$}", out.len());
	out[whole_at..whole_at + DIGITS].copy_from_slice(whole.as_bytes());
	out
}

/// A file read back: where the PDF as it came ends, and the state written after it. None for a
/// PDF nothing was added to here, one another program changed since, or a locked one whose
/// password `password_of` (asked with the PDF as it came) does not know.
pub fn lift(bytes: &[u8], password_of: impl Fn(&[u8]) -> Option<String>) -> Option<(usize, Map<String, Value>)> {
	let at = bytes.windows(LINE.len()).rposition(|w| w == LINE)?;
	let end = at + LINE.len() + bytes[at + LINE.len()..].iter().position(|b| *b == b'\n')?;
	let line = std::str::from_utf8(&bytes[at + LINE.len()..end]).ok()?;
	let mut parts = line.split(' ');
	let (version, base, whole, state) = (parts.next()?, parts.next()?.parse::<usize>().ok()?, parts.next()?.parse::<usize>().ok()?, parts.next()?);
	if base != at || whole != bytes.len() {
		return None;
	}
	let payload = base64::engine::general_purpose::STANDARD.decode(state).ok()?;
	let text = match version {
		"1" => payload,
		"2" => unseal(&line_key(&bytes[..at], &password_of(&bytes[..at])?), &payload)?,
		_ => return None,
	};
	match serde_json::from_slice::<Value>(&text).ok()? {
		Value::Object(extras) => Some((base, extras)),
		_ => None,
	}
}

/// A number from a mark's box: `{ x, y, w, h }`.
fn edge(b: &Value, key: &str) -> f64 {
	b.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

/// D.13's mark as the drawing takes it: in the PDF's units, under the short names it reads.
fn drawn(mark: &Value, media: [f64; 4]) -> Option<Value> {
	let x = |v: f64| media[0] + v;
	let y = |v: f64| media[3] - v;
	let kind = mark["kind"].as_str()?;
	let mut out = json!({
		"p": mark["page"], "c": mark["color"],
		"k": match kind { "pen" | "signature" => "ink", "box" => "rect", "oval" => "ellipse", other => other },
	});
	if let Some(width) = mark["width"].as_f64() {
		out["w"] = json!(width);
	} else if kind == "signature" {
		out["w"] = json!(1.6);
	}
	if let Some(name) = mark["caller"]["name"].as_str().or(mark["caller"]["id"].as_str()) {
		out["as"] = json!(name);
	}
	if let Some(time) = mark["time"].as_i64() {
		out["at"] = json!(time);
	}
	if let Some(comment) = mark["comment"].as_str() {
		out["note"] = json!(comment);
	}
	let flip = |pts: &Value| -> Vec<f64> {
		pts.as_array().into_iter().flatten().filter_map(Value::as_f64).enumerate().map(|(i, v)| if i % 2 == 0 { x(v) } else { y(v) }).collect()
	};
	match kind {
		"highlight" | "underline" | "strike" => {
			let quads: Vec<Vec<f64>> = mark["rects"]
				.as_array()?
				.iter()
				.map(|r| {
					let (rx, ry, rw, rh) = (edge(r, "x"), edge(r, "y"), edge(r, "w"), edge(r, "h"));
					vec![x(rx), y(ry), x(rx + rw), y(ry), x(rx), y(ry + rh), x(rx + rw), y(ry + rh)]
				})
				.collect();
			out["q"] = json!(quads);
			out["mul"] = json!(kind == "highlight");
		}
		"pen" | "signature" => out["paths"] = json!(mark["points"].as_array()?.iter().map(flip).collect::<Vec<_>>()),
		"line" | "arrow" => out["l"] = json!(flip(mark["points"].get(0)?)),
		"box" | "oval" | "text" => {
			let b = &mark["box"];
			out["r"] = json!([x(edge(b, "x")), y(edge(b, "y") + edge(b, "h")), x(edge(b, "x") + edge(b, "w")), y(edge(b, "y"))]);
			if kind == "text" {
				out["text"] = mark["text"].clone();
				out["size"] = json!(mark["size"].as_f64().unwrap_or(14.0));
				if let Some(lines) = mark["lines"].as_array() {
					out["lines"] = json!(lines);
				}
			}
		}
		"note" => {
			let b = &mark["box"];
			out["r"] = json!([x(edge(b, "x")), y(edge(b, "y") + edge(b, "h"))]);
		}
		_ => return None,
	}
	Some(out)
}

/// The PDF as it came (with the line after it) and one incremental update carrying the state.
fn append(base: &[u8], head: Vec<u8>, extras: &Map<String, Value>, password: Option<&str>) -> ApiResult<Vec<u8>> {
	let prev = match password {
		Some(password) if locked(base) => Document::load_mem_with_options(base, lopdf::LoadOptions::with_password(password)),
		_ => Document::load_mem(base),
	}
	.map_err(bad)?;
	if prev.is_encrypted() {
		return Err(ApiError::refused("That PDF is locked, and its password is not known here"));
	}
	let pages: BTreeMap<u32, ObjectId> = prev.get_pages().values().map(|id| (id.0, *id)).collect();
	let media = |page: ObjectId| -> [f64; 4] {
		// the box pdf.js draws from: the crop box when there is one, else the media box
		let found = inherited(&prev, page, b"CropBox").or_else(|| inherited(&prev, page, b"MediaBox")).and_then(|o| {
			o.as_array()
				.ok()
				.map(|a| a.iter().filter_map(|v| v.as_float().ok().map(f64::from).or_else(|| v.as_i64().ok().map(|i| i as f64))).collect::<Vec<_>>())
		});
		match found.as_deref() {
			Some([a, b, c, d]) => [*a, *b, *c, *d],
			_ => [0.0, 0.0, 612.0, 792.0],
		}
	};
	let mut by_page: BTreeMap<u32, Vec<(String, Value)>> = BTreeMap::new();
	if let Some(marks) = extras.get("marks").and_then(Value::as_object) {
		for (id, mark) in marks {
			let Some(page) = mark["page"].as_u64().map(|p| p as u32).filter(|p| pages.contains_key(p)) else { continue };
			if let Some(shape) = drawn(mark, media(pages[&page])) {
				by_page.entry(page).or_default().push((id.clone(), shape));
			}
		}
	}
	for marks in by_page.values_mut() {
		marks.sort_by(|a, b| (a.1["at"].as_i64().unwrap_or(0), &a.0).cmp(&(b.1["at"].as_i64().unwrap_or(0), &b.0)));
	}
	let gone: BTreeSet<u32> = extras.get("gone").and_then(Value::as_object).map(|g| g.keys().filter_map(|k| k.parse().ok()).collect()).unwrap_or_default();
	let turns: BTreeMap<u32, i64> = extras
		.get("turns")
		.and_then(Value::as_object)
		.map(|t| t.iter().filter_map(|(k, v)| Some((k.parse().ok()?, v.as_i64()?))).collect())
		.unwrap_or_default();
	let mut inc = IncrementalDocument::create_from(head, prev);

	let touched: BTreeSet<u32> = by_page.keys().chain(turns.keys()).copied().filter(|p| pages.contains_key(p)).collect();
	let with_gone: Vec<u32> = if gone.is_empty() { vec![] } else { pages.keys().copied().collect() };
	for page in touched.iter().chain(with_gone.iter()) {
		let page_id = pages[page];
		let before = annots_of(inc.get_prev_documents(), page_id);
		let mut list: Vec<Object> = before.iter().filter(|o| !matches!(o, Object::Reference(id) if gone.contains(&id.0))).cloned().collect();
		let dropped = list.len() != before.len();
		let mut added = false;
		for (id, mark) in by_page.get(page).map(Vec::as_slice).unwrap_or_default() {
			if let Some(annot) = annotation(&mut inc.new_document, page_id, id, mark) {
				list.push(inc.new_document.add_object(annot).into());
				added = true;
			}
		}
		let turn = turns.get(page).copied().filter(|t| t.rem_euclid(360) != 0 && t % 90 == 0);
		if !added && !dropped && turn.is_none() {
			continue;
		}
		let was = turn.map(|_| inherited(inc.get_prev_documents(), page_id, b"Rotate").and_then(|o| o.as_i64().ok()).unwrap_or(0));
		inc.opt_clone_object_to_new_document(page_id).map_err(bad)?;
		let dict = inc.new_document.get_object_mut(page_id).and_then(Object::as_dict_mut).map_err(bad)?;
		if added || dropped {
			dict.set("Annots", list);
		}
		if let (Some(turn), Some(was)) = (turn, was) {
			dict.set("Rotate", (was + turn).rem_euclid(360));
		}
	}
	if let Some(fields) = extras.get("fields").and_then(Value::as_object).filter(|f| !f.is_empty()) {
		fill(&mut inc, fields)?;
	}
	let mut out = Vec::new();
	inc.save_to(&mut out).map_err(bad)?;
	Ok(out)
}

// ---- the calls

pub fn bind(table: &mut Table) {
	table.now("pdf.open", open);
	table.now("pdf.change", change);
	table.now("pdf.unlock", unlock);
	table.now("pdf.rebase", rebase);
	table.now("pdf.extract", extract);
	table.now("pdf.versions", versions);
	table.now("pdf.restore", restore);
}

fn base_path(core: &Core, id: &str) -> std::path::PathBuf {
	folder(core, id).join("base.pdf")
}

/// Takes the file on disk in: the PDF as it came, and what a line says was put on it. Answers its id.
fn take_in(core: &Arc<Core>, url: &str) -> ApiResult<String> {
	let (path, said) = files::located(core, url)?;
	let id = id_of(&path);
	core.documents.watch(core, url, &path, noticed);
	// the file as it was when last taken in: nothing to read again
	let stamp = fs::metadata(&path).map_err(|_| ApiError::not_found(format!("the file {said}")))?;
	let stamp = (stamp.len(), stamp.modified().ok());
	if base_path(core, &id).exists() && core.documents.with(core, url, |f| Ok(f.seen == Some(stamp)))? {
		return Ok(id);
	}
	let bytes = fs::read(&path).map_err(|_| ApiError::not_found(format!("the file {said}")))?;
	let ours = core.documents.with(core, url, |f| Ok(f.written.clone()))?.is_some_and(|w| w == deck::hash(&bytes));
	let kept = base_path(core, &id);
	let remember = || {
		core.documents.with(core, url, |f| {
			let _: () = f.seen = Some(stamp);
			Ok(())
		})
	};
	if ours && kept.exists() {
		remember()?;
		return Ok(id);
	}
	let key = core.documents.key(core, &id);
	let (base, state) = match lift(&bytes, |_| key.clone()) {
		Some((at, state)) => (bytes[..at].to_vec(), Some(state)),
		None => (bytes.clone(), None),
	};
	if fs::read(&kept).ok().as_deref() != Some(base.as_slice()) {
		fs::create_dir_all(folder(core, &id))?;
		fs::write(&kept, &base)?;
	}
	// a file not written here: what it says is put on it is the truth, and nothing when it says nothing
	// (another program wrote it, and what was added before is part of the PDF as it came now, D.13)
	let wanted = state.unwrap_or_default();
	let holds = core.documents.with(core, url, |f| Ok(f.history.state()))?;
	if holds != wanted {
		core.documents.change(core, url, &Caller::core(), "Changed by another program", "outside", |h, meta| {
			h.replace(&wanted, meta).map_err(|e| ApiError::failed(e.0))
		})?;
	}
	remember()?;
	Ok(id)
}

fn open(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let url = canonical(text(args, "url"));
	let id = take_in(core, &url)?;
	let (path, _) = files::located(core, &url)?;
	let key = core.documents.key(core, &id);
	let meta = fs::metadata(base_path(core, &id))?;
	let stamp = (meta.len(), meta.modified().ok());
	let known =
		core.documents.facts.lock().get(&id).filter(|(at, facts)| *at == stamp && facts["key"].as_str() == key.as_deref()).map(|(_, facts)| facts.clone());
	let facts = match known {
		Some(facts) => facts,
		None => {
			let base = fs::read(base_path(core, &id))?;
			let is_locked = locked(&base);
			let opened = is_locked && key.as_deref().is_some_and(|k| opens(&base, k));
			let pages = match (is_locked, &key) {
				(false, _) => Document::load_mem(&base).ok().map(|d| d.get_pages().len()),
				(true, Some(k)) => Document::load_mem_with_options(&base, lopdf::LoadOptions::with_password(k)).ok().map(|d| d.get_pages().len()),
				(true, None) => None,
			};
			let facts = json!({ "locked": is_locked, "opened": opened, "pages": pages, "signed": signed(&base), "bytes": base.len(), "key": key });
			core.documents.facts.lock().insert(id.clone(), (stamp, facts.clone()));
			facts
		}
	};
	let (is_locked, opened, pages) = (facts["locked"] == true, facts["opened"] == true, facts["pages"].clone());
	let (version, state) = core.documents.with(core, &url, |f| Ok((f.history.version(), f.history.state())))?;
	Ok(json!({
		"title": path.file_name().and_then(|n| n.to_str()).unwrap_or(&url),
		"pages": pages, "readOnly": !writable(&path), "locked": is_locked, "opened": opened, "signed": facts["signed"],
		"version": version, "base": format!("/documents/{id}/base.pdf"), "bytes": facts["bytes"], "state": state,
		"versions": documents::versions(core, &id).len(),
	}))
}

/// Writes the file from its history: the PDF as it came and the update. A file that cannot be
/// written keeps its marks in the history alone.
pub fn write(core: &Arc<Core>, url: &str) -> ApiResult<()> {
	let (id, path, state) = core.documents.with(core, url, |f| Ok((f.id.clone(), f.path.clone(), f.history.state())))?;
	if !writable(&path) {
		return Ok(());
	}
	let base = fs::read(base_path(core, &id))?;
	let key = core.documents.key(core, &id);
	let bytes = file(&base, &state, key.as_deref());
	if fs::read(&path).ok().as_deref() != Some(bytes.as_slice()) {
		fs::write(&path, &bytes)?;
	}
	core.documents.wrote(core, &id, &deck::hash(&bytes));
	Ok(())
}

fn changed(core: &Arc<Core>, url: &str, version: &str, state: &Map<String, Value>, caller: &Caller, rebased: bool) {
	core.emit("pdf.changed", json!({ "url": url, "state": state, "version": version, "caller": caller.to_json(), "rebased": rebased }), Some(url));
	// every page showing an instance on this file hears on("open") (D.10)
	core.emit("open.changed", json!({ "url": url, "version": version, "caller": caller.to_json() }), Some(url));
	documents::write_soon(core, url, write);
}

/// A file Preview has open was written: by another program, unless it is the core's own write.
/// What it now holds is taken in, and the pages showing it hear on("open").
pub fn noticed(core: &Arc<Core>, url: &str) {
	let before = core.documents.with(core, url, |f| Ok(f.history.version())).unwrap_or_default();
	if take_in(core, url).is_err() {
		return;
	}
	let after = core.documents.with(core, url, |f| Ok(f.history.version())).unwrap_or_default();
	if after != before {
		core.emit("open.changed", json!({ "url": url, "version": after, "caller": { "kind": "file", "path": url } }), Some(url));
	}
}

fn change(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let url = canonical(text(args, "url"));
	let Some(set) = args["set"].as_object() else { return Err(ApiError::bad_args("set holds what changes: { marks, fields, turns, gone }")) };
	let summary = args["summary"].as_str().map(str::to_string).unwrap_or_else(|| zimmo_history::file::summary_of(set));
	take_in(core, &url)?;
	let (did, version, state) =
		core.documents.change(core, &url, caller, &summary, "marks", |h, meta| h.set(set, meta).map_err(|e| ApiError::bad_args(e.0)))?;
	if did {
		changed(core, &url, &version, &state, caller, false);
	}
	Ok(json!({ "version": version }))
}

fn unlock(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let url = canonical(text(args, "url"));
	let id = take_in(core, &url)?;
	let base = fs::read(base_path(core, &id))?;
	let password = text(args, "password");
	if !opens(&base, password) {
		return Ok(json!({ "opened": false }));
	}
	core.documents.keep_key(core, &id, password)?;
	// the marks made while it was locked can now be written, enciphered
	write(core, &url)?;
	Ok(json!({ "opened": true }))
}

fn rebase(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let url = canonical(text(args, "url"));
	let id = take_in(core, &url)?;
	let bytes =
		base64::engine::general_purpose::STANDARD.decode(text(args, "bytes").trim()).map_err(|_| ApiError::bad_args("bytes holds the new PDF as base64"))?;
	if !bytes.starts_with(b"%PDF") {
		return Err(ApiError::bad_args("those bytes are not a PDF"));
	}
	let (path, _) = files::located(core, &url)?;
	let now = fs::read(&path)?;
	let kept = keep_version(core, &id, &now, caller)?;
	fs::write(base_path(core, &id), &bytes)?;
	// a turn written into the new pages is the pages' own now
	let (_, version, state) = core.documents.change(core, &url, caller, "Pages rewritten", "pages", |h, meta| {
		let turns: Map<String, Value> =
			h.state().get("turns").and_then(Value::as_object).map(|t| t.keys().map(|k| (k.clone(), Value::Null)).collect()).unwrap_or_default();
		h.set(&Map::from_iter([("turns".to_string(), Value::Object(turns))]), meta).map_err(|e| ApiError::failed(e.0))?;
		Ok(true)
	})?;
	write(core, &url)?;
	changed(core, &url, &version, &state, caller, true);
	Ok(json!({ "version": version, "kept": kept }))
}

fn extract(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let url = canonical(text(args, "url"));
	let id = take_in(core, &url)?;
	let base = fs::read(base_path(core, &id))?;
	let mut doc = match core.documents.key(core, &id) {
		Some(k) => Document::load_mem_with_options(&base, lopdf::LoadOptions::with_password(&k)),
		None => Document::load_mem(&base),
	}
	.map_err(bad)?;
	let all = doc.get_pages().len() as u32;
	let wanted: BTreeSet<u32> =
		args["pages"].as_array().into_iter().flatten().filter_map(Value::as_u64).map(|p| p as u32).filter(|p| (1..=all).contains(p)).collect();
	if wanted.is_empty() {
		return Err(ApiError::bad_args(format!("pages are counted from 1 to {all}")));
	}
	let drop: Vec<u32> = (1..=all).filter(|p| !wanted.contains(p)).collect();
	doc.delete_pages(&drop);
	doc.prune_objects();
	let new_url = canonical(text(args, "newUrl"));
	let (to, said) = files::located(core, &new_url)?;
	if to.exists() {
		return Err(ApiError::taken(format!("a file at {said}")));
	}
	if let Some(parent) = to.parent() {
		fs::create_dir_all(parent)?;
	}
	// what was put on the pages taken out goes with them: marks, form values and turns (D.13)
	let kept: BTreeMap<u32, ObjectId> = doc.get_pages().values().map(|id| (id.0, *id)).collect();
	let named: BTreeSet<String> = kept.values().flat_map(|page| fields_on(&doc, *page)).collect();
	let source = core.documents.with(core, &url, |f| Ok(f.history.state()))?;
	let on_kept = |v: &Value| v["page"].as_u64().is_some_and(|p| kept.contains_key(&(p as u32)));
	let mut state = Map::new();
	let part = |name: &str, keep: &dyn Fn(&String, &Value) -> bool| -> Option<Value> {
		let entries: Map<String, Value> = source.get(name)?.as_object()?.iter().filter(|(k, v)| keep(k, v)).map(|(k, v)| (k.clone(), v.clone())).collect();
		(!entries.is_empty()).then_some(Value::Object(entries))
	};
	if let Some(marks) = part("marks", &|_, v| on_kept(v)) {
		state.insert("marks".into(), marks);
	}
	if let Some(fields) = part("fields", &|k, _| named.contains(k)) {
		state.insert("fields".into(), fields);
	}
	if let Some(turns) = part("turns", &|k, _| k.parse::<u32>().is_ok_and(|p| kept.contains_key(&p))) {
		state.insert("turns".into(), turns);
	}
	if let Some(gone) = part("gone", &|k, _| k.parse::<u32>().is_ok_and(|o| doc.objects.contains_key(&(o, 0)))) {
		state.insert("gone".into(), gone);
	}
	// a new PDF of its own: not locked, whatever the one it came from was
	doc.trailer.remove(b"Encrypt");
	let mut out = Vec::new();
	doc.save_to(&mut out).map_err(bad)?;
	// written as Preview writes any PDF: the pages as they came, then what is put on them, so any reader shows it
	fs::write(&to, file(&out, &state, None))?;
	// and taken in: its history holds the marks, lifted from its own line
	take_in(core, &new_url)?;
	Ok(json!({ "url": new_url }))
}

/// The whole names of the form fields whose boxes are on a page.
fn fields_on(doc: &Document, page: ObjectId) -> Vec<String> {
	let mut out = vec![];
	for annot in annots_of(doc, page) {
		let Ok(id) = annot.as_reference() else { continue };
		let Ok(dict) = doc.get_dictionary(id) else { continue };
		if dict.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"Widget".as_slice()) {
			continue;
		}
		let mut parts = vec![];
		let mut at = id;
		for _ in 0..16 {
			let Ok(d) = doc.get_dictionary(at) else { break };
			if let Ok(Object::String(t, _)) = d.get(b"T") {
				parts.push(String::from_utf8_lossy(t).to_string());
			}
			match d.get(b"Parent").and_then(Object::as_reference) {
				Ok(parent) => at = parent,
				Err(_) => break,
			}
		}
		parts.reverse();
		if !parts.is_empty() {
			out.push(parts.join("."));
		}
	}
	out
}

fn versions(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let url = canonical(text(args, "url"));
	let id = core.documents.with(core, &url, |f| Ok(f.id.clone()))?;
	Ok(Value::Array(documents::versions(core, &id)))
}

fn restore(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let url = canonical(text(args, "url"));
	let id = take_in(core, &url)?;
	let number = args["number"].as_u64().ok_or_else(|| ApiError::bad_args("number names the version"))?;
	let old = fs::read(folder(core, &id).join("versions").join(format!("{number}.pdf"))).map_err(|_| ApiError::not_found(format!("version {number}")))?;
	let (path, _) = files::located(core, &url)?;
	keep_version(core, &id, &fs::read(&path)?, caller)?;
	let (base, state) = match lift(&old, |_| core.documents.key(core, &id)) {
		Some((at, state)) => (old[..at].to_vec(), state),
		None => (old.clone(), Map::new()),
	};
	fs::write(base_path(core, &id), &base)?;
	let (_, version, state) = core.documents.change(core, &url, caller, &format!("Version {number} put back"), "pages", |h, meta| {
		h.replace(&state, meta).map(|_| true).map_err(|e| ApiError::failed(e.0))
	})?;
	write(core, &url)?;
	changed(core, &url, &version, &state, caller, true);
	Ok(json!({ "version": version }))
}

#[cfg(test)]
#[path = "pdf_tests.rs"]
mod tests;
