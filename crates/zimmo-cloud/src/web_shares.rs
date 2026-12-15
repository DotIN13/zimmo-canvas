//! Shared canvases over HTTP (spec B.10): how an owner's machine sends a copy, and how whoever
//! may look reads it.
//!
//! ```text
//! POST   /api/shares                 { canvas?, title?, who?, fork?, live?, follows?, licence? }   makes one
//! GET    /api/shares                                         the account's shares
//! POST   /api/shares/<id>            the same fields         changes how it stands
//! DELETE /api/shares/<id>                                    takes it away: its link opens nothing
//! PUT    /api/shares/<id>/files/<path>                       one file of the version being sent
//! POST   /api/shares/<id>/publish    { files: { path: { size, fingerprint } } }   it is whole: shown
//! GET    /s/<id>                                             the viewer, opened on the share; words and pictures where no viewer is installed
//! GET    /s/font/<name>                                      a font the page of words and pictures is set in
//! GET    /s/<id>/<path>                                      a file of the version shown now
//! GET    /s/<id>/canvas.update                               its canvas as an update the engine takes, made from canvas.pen
//! GET    /s/<id>/v/<n>/<path>                                a file of an earlier version still kept
//! GET    /report/<id>                                        a page to say what is wrong with a share
//! POST   /report/<id>                why=…                   says it
//! ```
//!
//! A share is read at the cloud's one address, in the same viewer a person's own canvases open
//! in (spec C.9), and it stands in one of two states. Not trusted, it runs no code: the viewer
//! draws the canvas, shows each card as its picture and its still page, and loads nothing of the
//! share as a script. Trusted, by the person pressing Trust, its cards run in the page as their
//! own do. There is no state between, no frame and no second address.
//!
//! What is read under `/s/` is somebody's canvas, so the cloud never answers it as a page: HTML
//! goes out as plain text, nothing may be guessed to be another kind of file, a picture that is a
//! document when opened alone (SVG) runs nothing there, and no other site is told where the
//! reader came from. The only files answered as scripts are a share's live cards' own, under
//! `live/`, which exist only when the owner sent them and which the viewer loads only once the
//! person trusts the canvas. A share by link is anyone's who has the link; a share for named
//! people is read by their machine's key, or in a browser by their sign-in.

use crate::kinds::{Whose, kind};
use crate::shares::{Refused, Shares, is_id, rule};
use crate::web::{Shared, body, icon, look as look_of, machine_of, not_signed_in, said, signed_in};
use crate::{Cloud, now};
use axum::Router;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use serde_json::{Value, json};
use std::sync::Arc;

pub fn routes() -> Router<Arc<Cloud>> {
	Router::new()
		.route("/api/shares", post(create).get(list))
		.route("/api/shares/{id}", post(set).delete(revoke))
		.route("/api/shares/{id}/files/{*path}", put(put_file).layer(DefaultBodyLimit::max(rule("/copy/fileMost") as usize + 1024)))
		.route("/api/shares/{id}/publish", post(publish))
		.route("/s/font/{name}", get(crate::web::font))
		.route("/s/{id}", get(front))
		.route("/s/{id}/{*path}", get(file))
		.route("/report/{id}", get(report_page).post(report))
}

/// Who asks, as the account's id and the name it shares under.
fn owner(cloud: &Cloud, headers: &HeaderMap) -> Option<(String, String)> {
	let account = match signed_in(cloud, headers) {
		Some(account) => account,
		None => cloud.accounts.account(&machine_of(cloud, headers)?.account)?,
	};
	let name = if account.name.trim().is_empty() { account.email.split('@').next().unwrap_or_default().to_string() } else { account.name.clone() };
	Some((account.id, name))
}

fn refused(refused: Refused) -> Response {
	match refused {
		Refused::Missing => said(StatusCode::NOT_FOUND, json!({ "error": "No such share" })),
		Refused::Bad(why) => said(StatusCode::BAD_REQUEST, json!({ "error": why })),
		Refused::Limit(why) => said(StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": why })),
		Refused::Trouble(_) => said(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "The share could not be kept" })),
	}
}

/// A share as its owner is told of it.
fn told(cloud: &Cloud, record: &Value) -> Value {
	let mut told = record.clone();
	if let Some(told) = told.as_object_mut() {
		told.remove("account");
		let id = record["id"].as_str().unwrap_or_default();
		told.insert("address".into(), json!(format!("{}/s/{id}", cloud.address)));
		told.insert("down".into(), json!(cloud.shares.is_down(id)));
	}
	told
}

async fn create(State(cloud): Shared, headers: HeaderMap, text: String) -> Response {
	let Some((account, name)) = owner(&cloud, &headers) else { return not_signed_in() };
	let Some(asked) = body(&headers, &text) else { return said(StatusCode::BAD_REQUEST, json!({ "error": "Ask with JSON" })) };
	match cloud.shares.create(&account, &name, &asked, now()) {
		Ok(record) => said(StatusCode::OK, told(&cloud, &record)),
		Err(why) => refused(why),
	}
}

async fn list(State(cloud): Shared, headers: HeaderMap) -> Response {
	let Some((account, _)) = owner(&cloud, &headers) else { return not_signed_in() };
	let shares: Vec<Value> = cloud.shares.of(&account).iter().map(|record| told(&cloud, record)).collect();
	said(StatusCode::OK, json!({ "shares": shares }))
}

async fn set(State(cloud): Shared, headers: HeaderMap, Path(id): Path<String>, text: String) -> Response {
	let Some((account, _)) = owner(&cloud, &headers) else { return not_signed_in() };
	let Some(asked) = body(&headers, &text) else { return said(StatusCode::BAD_REQUEST, json!({ "error": "Ask with JSON" })) };
	match cloud.shares.set(&account, &id, &asked, now()) {
		Ok(record) => said(StatusCode::OK, told(&cloud, &record)),
		Err(why) => refused(why),
	}
}

async fn revoke(State(cloud): Shared, headers: HeaderMap, Path(id): Path<String>) -> Response {
	let Some((account, _)) = owner(&cloud, &headers) else { return not_signed_in() };
	match cloud.shares.revoke(&account, &id) {
		Ok(()) => said(StatusCode::OK, json!({})),
		Err(why) => refused(why),
	}
}

async fn put_file(State(cloud): Shared, headers: HeaderMap, Path((id, path)): Path<(String, String)>, bytes: Bytes) -> Response {
	// a copy is sent by the machine that made it, never from a page
	let Some(machine) = machine_of(&cloud, &headers) else { return not_signed_in() };
	match tokio::task::spawn_blocking(move || cloud.shares.put(&machine.account, &id, &path, &bytes)).await {
		Ok(Ok(())) => said(StatusCode::OK, json!({})),
		Ok(Err(why)) => refused(why),
		Err(_) => said(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "The file could not be kept" })),
	}
}

async fn publish(State(cloud): Shared, headers: HeaderMap, Path(id): Path<String>, text: String) -> Response {
	let Some(machine) = machine_of(&cloud, &headers) else { return not_signed_in() };
	let Some(Value::Object(files)) = body(&headers, &text).map(|mut asked| asked["files"].take()) else {
		return said(StatusCode::BAD_REQUEST, json!({ "error": "Name the copy's files" }));
	};
	let shares = cloud.clone();
	let published = tokio::task::spawn_blocking(move || {
		let room = zimmo_sync::rules().account.bytes.saturating_sub(crate::keep::bytes_of(&shares, &machine.account));
		shares.shares.publish(&machine.account, &id, &files, room, now())
	})
	.await;
	match published {
		Ok(Ok(record)) => said(StatusCode::OK, told(&cloud, &record)),
		Ok(Err(why)) => refused(why),
		Err(_) => said(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "The copy could not be kept" })),
	}
}

// ---- reading a share: anyone who may look

/// The share someone asks to look at, when they may. Someone who may not is told the same as
/// when there is none, so a link tells nothing to who it was not for.
fn looked_at(cloud: &Cloud, headers: &HeaderMap, id: &str) -> Option<Value> {
	// a copy is there once a version of it is whole; a canvas edited together is the canvas itself
	let record = cloud.shares.record(id).filter(|record| record["version"].as_u64().unwrap_or(0) > 0 || record["edit"] == true)?;
	// one taken down is shown to nobody, its owner included
	if cloud.shares.is_down(id) {
		return None;
	}
	if record["who"] == "link" {
		return Some(record);
	}
	let account = signed_in(cloud, headers).or_else(|| cloud.accounts.account(&machine_of(cloud, headers)?.account));
	Shares::may_look(&record, account.as_ref().map(|account| account.email.as_str()), account.as_ref().map(|account| account.id.as_str())).then_some(record)
}

/// What every answer under /s/ carries: it is no other kind of file than it says, it runs
/// nothing when opened alone, and it tells no other site where its reader came from.
fn guarded(mut response: Response, record: &Value, kind: &'static str) -> Response {
	let headers = response.headers_mut();
	headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
	headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(ALONE));
	headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
	headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
	if record["who"] == "link" {
		// anyone's who has the link: any page may fetch it, and it may be kept a minute
		headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
		headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=60"));
	} else {
		headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
	}
	response
}

/// What a share's file may do when a browser opens it alone, and what the page of words and
/// pictures may: run nothing, load pictures and fonts of the cloud's own address, be shown
/// inside no other page.
const ALONE: &str =
	"default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// A page of the cloud: its name on a pill over the desk, then what the page is for. `title` is
/// already safe to write into a page; `fonts` is where this page's address answers its fonts.
fn page_of(cloud: &Cloud, title: &str, fonts: &str, body: &str) -> String {
	format!(
		"<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>{title}</title><link rel=\"icon\" type=\"image/svg+xml\" href=\"{fonts}mark.svg\"><style>{look}</style></head><body><header class=\"c-bar\"><a class=\"c-pill\" href=\"{home}/\"><span class=\"c-mark\">{mark}</span>Zimmo Cloud</a></header>{body}</body></html>",
		look = look_of(fonts),
		home = escaped(&cloud.address),
		mark = icon("cloud", 18),
	)
}

/// What a link that opens nothing shows a person: said as a page, since a person followed it here.
fn gone(cloud: &Cloud) -> Response {
	let body = format!(
		"<main class=\"c-main c-main-narrow\"><section class=\"c-window c-center c-rise\"><span class=\"c-tile\">{}</span><h1>Nothing is shared here</h1><p class=\"c-muted\">The link may be mistyped, or its owner stopped sharing.</p></section></main>",
		icon("link", 18)
	);
	let mut response = (StatusCode::NOT_FOUND, page_of(cloud, "Nothing is shared here", "/s/font/", &body)).into_response();
	let headers = response.headers_mut();
	headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
	headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(ALONE));
	headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
	headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
	response
}

fn nothing() -> Response {
	let mut response = (StatusCode::NOT_FOUND, "Nothing is shared here.").into_response();
	response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	response.headers_mut().insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
	response
}

async fn file(State(cloud): Shared, headers: HeaderMap, Path((id, path)): Path<(String, String)>) -> Response {
	if !is_id(&id) {
		return nothing();
	}
	let Some(record) = looked_at(&cloud, &headers, &id) else { return nothing() };
	// v/<n>/… names an earlier version still kept
	let (version, path) = match path.strip_prefix("v/").and_then(|rest| rest.split_once('/')) {
		Some((n, rest)) => match n.parse::<u64>() {
			Ok(n) => (Some(n), rest.to_string()),
			Err(_) => return nothing(),
		},
		None => (None, path),
	};
	// a canvas edited together has no copy: its page asks what it is, then opens the canvas itself over the socket
	if record["edit"] == true {
		if path != "share.json" || version.is_some() {
			return nothing();
		}
		let told = json!({ "id": id, "edit": true, "title": record["title"], "owner": record["owner"], "canvas": record["canvas"] });
		return guarded(said(StatusCode::OK, told), &record, "application/json");
	}
	// a page is plain text wherever it lies: the viewer reads it and places what it keeps, and a
	// tab opened on it shows words. A script is one only under `live/`, a card's own files
	let kind = kind(&path, Whose::Share { live: path.starts_with("live/") });
	let read = {
		let cloud = cloud.clone();
		let (id, path) = (id.clone(), path.clone());
		tokio::task::spawn_blocking(move || read_of(&cloud, &id, version, &path)).await
	};
	match read {
		Ok(Some(bytes)) => {
			if path == "share.json" && version.is_none() {
				let _ = tokio::task::spawn_blocking(move || cloud.shares.seen(&id, now())).await;
			}
			guarded((StatusCode::OK, bytes).into_response(), &record, kind)
		}
		_ => nothing(),
	}
}

/// A file of a share as it is asked for. Two are made from what the copy holds: `canvas.update`,
/// the canvas as an update the engine takes; and `live/<card>/index.html.m<n>.js`, the nth
/// script written into a live card's page, as a machine's core answers it (spec D.9).
fn read_of(cloud: &Cloud, id: &str, version: Option<u64>, path: &str) -> Option<Vec<u8>> {
	if path == "canvas.update" {
		let pen: Value = serde_json::from_slice(&cloud.shares.read(id, version, "canvas.pen")?).ok()?;
		let meta = zimmo_history::Meta { kind: "canvas".into(), ..zimmo_history::Meta::default() };
		return Some(zimmo_history::CanvasHistory::create(&pen, &meta).ok()?.export_all());
	}
	if let Some((page, nth)) = zimmo_logic::cards::module_of(path).filter(|_| path.starts_with("live/")) {
		let html = String::from_utf8(cloud.shares.read(id, version, page)?).ok()?;
		return zimmo_logic::cards::module_scripts(&html).into_iter().nth(nth).map(String::into_bytes);
	}
	cloud.shares.read(id, version, path)
}

fn escaped(text: &str) -> String {
	text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// What a share for named people shows someone who is not signed in.
fn sign_in_first(cloud: &Cloud) -> Response {
	let body = format!(
		"<main class=\"c-main c-main-narrow\"><section class=\"c-window c-center c-rise\"><span class=\"c-tile c-tile-accent\">{}</span><h1>Sign in to look</h1><p class=\"c-muted\">This canvas is shared with named people. Sign in, then open the link again.</p><a class=\"c-button c-primary\" href=\"{}/account\">Sign in</a></section></main>",
		icon("lock", 18),
		escaped(&cloud.address)
	);
	let mut response = (StatusCode::UNAUTHORIZED, page_of(cloud, "Sign in to look", "/s/font/", &body)).into_response();
	let headers = response.headers_mut();
	headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
	headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(ALONE));
	headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
	headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
	response
}

/// What a share's link opens in a browser: the viewer, which draws the canvas with the engine
/// and reads the share's files from here (spec C.9). A cloud with no viewer installed answers a
/// page of words and pictures instead: what the canvas is and who shared it, the canvas as one
/// picture, its cards as pictures, and how to make it one's own in ZimmoCanvas. No script.
async fn front(State(cloud): Shared, headers: HeaderMap, Path(id): Path<String>) -> Response {
	if !is_id(&id) {
		return gone(&cloud);
	}
	let Some(record) = looked_at(&cloud, &headers, &id) else {
		// a share for named people is theirs once they have signed in; anyone else learns nothing more
		let named = cloud.shares.record(&id).is_some_and(|record| {
			record["who"] != "link" && (record["version"].as_u64().unwrap_or(0) > 0 || record["edit"] == true) && !cloud.shares.is_down(&id)
		});
		return if named && signed_in(&cloud, &headers).is_none() { sign_in_first(&cloud) } else { gone(&cloud) };
	};
	if let Some(viewer) = crate::view::index(&cloud).await {
		return viewer;
	}
	// a canvas edited together is drawn by the viewer and nothing else: there is no copy to show in words
	if record["edit"] == true {
		return gone(&cloud);
	}
	let share: Value = {
		let cloud = cloud.clone();
		let id = id.clone();
		tokio::task::spawn_blocking(move || cloud.shares.read(&id, None, "share.json"))
			.await
			.ok()
			.flatten()
			.and_then(|bytes| serde_json::from_slice(&bytes).ok())
			.unwrap_or(Value::Null)
	};
	let title = record["title"].as_str().filter(|title| !title.is_empty()).unwrap_or("A shared canvas");
	let (mut cards, mut count) = (String::new(), 0);
	for card in share["cards"].as_object().into_iter().flatten().map(|(_, card)| card) {
		let Some(picture) = card["picture"].as_str().filter(|picture| crate::shares::is_path(picture)) else { continue };
		count += 1;
		cards.push_str(&format!(
			"<figure class=\"c-card\"><img src=\"{id}/{}\" alt=\"\"><figcaption><span>{}</span></figcaption></figure>",
			escaped(picture),
			escaped(card["title"].as_str().unwrap_or_default())
		));
	}
	// the canvas as one picture, when the copy holds one
	let whole = share["picture"]
		.as_str()
		.filter(|picture| crate::shares::is_path(picture))
		.map(|picture| {
			format!("<section class=\"c-window c-flat c-stage\"><img class=\"whole\" src=\"{id}/{}\" alt=\"The canvas\"></section>", escaped(picture))
		})
		.unwrap_or_default();
	let fork = if record["fork"] == true {
		format!(
			"<aside class=\"c-window c-flat c-side\"><span class=\"c-tile c-tile-accent\">{}</span><h2>Make it your own</h2><ol class=\"c-steps\"><li><span>In ZimmoCanvas, open your menu and choose <b>Open a shared canvas</b>.</span></li><li><span>Paste this address and press <b>Fork</b>.</span></li></ol><code class=\"c-address\">{}/s/{id}</code><p class=\"c-small c-muted\">Your copy is yours to change. This one stays as its owner shared it.</p></aside>",
			icon("fork", 18),
			escaped(&cloud.address)
		)
	} else {
		String::new()
	};
	let shown = match (whole.is_empty(), fork.is_empty()) {
		(false, false) => format!("<div class=\"c-share\">{whole}{fork}</div>"),
		(true, true) => String::new(),
		_ => format!("<div class=\"c-share c-share-one\">{whole}{fork}</div>"),
	};
	let mut chips = format!("<span class=\"c-chip c-chip-good\">{}Runs no code</span>", icon("shield", 14));
	if count > 0 {
		chips.push_str(&format!("<span class=\"c-chip\">{}{count} {}</span>", icon("layers", 14), if count == 1 { "card" } else { "cards" }));
	}
	if let Some(line) = record["licence"].as_str().filter(|line| !line.trim().is_empty()) {
		chips.push_str(&format!("<span class=\"c-chip\">{}</span>", escaped(line)));
	}
	let cards = if count > 0 { format!("<h2 class=\"c-label\">Cards</h2><section class=\"c-cards\">{cards}</section>") } else { String::new() };
	let body = format!(
		"<main class=\"c-main\"><div class=\"c-share-head\"><h1>{title}</h1><p class=\"c-muted\">A canvas shared by {owner}, version {version}.</p><div class=\"c-chips\">{chips}</div></div>{shown}{cards}<footer class=\"c-foot\"><span>Kept on Zimmo Cloud. Nothing on this page runs code.</span><a href=\"{home}/report/{id}\">Report this canvas</a></footer></main>",
		title = escaped(title),
		owner = escaped(record["owner"].as_str().unwrap_or("someone")),
		version = record["version"].as_u64().unwrap_or(0),
		home = escaped(&cloud.address),
	);
	let page = page_of(&cloud, &escaped(title), "/s/font/", &body);
	let _ = tokio::task::spawn_blocking(move || cloud.shares.seen(&id, now())).await;
	guarded((StatusCode::OK, page).into_response(), &record, "text/html; charset=utf-8")
}

// ---- saying what is wrong with a share

fn plain_page(cloud: &Cloud, status: StatusCode, body: String) -> Response {
	let page = page_of(cloud, "Report a shared canvas", "/fonts/", &format!("<main class=\"c-main c-main-mid\">{body}</main>"));
	let mut response = (status, page).into_response();
	let headers = response.headers_mut();
	headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
	// a form that goes back here and nowhere else; no script
	headers.insert(
		header::CONTENT_SECURITY_POLICY,
		HeaderValue::from_static(
			"default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
		),
	);
	headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
	response
}

async fn report_page(State(cloud): Shared, Path(id): Path<String>) -> Response {
	if !is_id(&id) {
		return nothing();
	}
	plain_page(
		&cloud,
		StatusCode::OK,
		format!(
			"<section class=\"c-window c-stack c-rise\"><span class=\"c-tile c-tile-bad\">{}</span><div><h1>Report a shared canvas</h1><p class=\"c-lead\">Say what is wrong with it. Whoever runs this cloud reads what you write and can take the canvas down. Nothing about you is kept with it.</p></div><form method=\"post\" class=\"c-stack\" action=\"/report/{id}\"><label class=\"c-field\">What is wrong with it<textarea class=\"c-input\" name=\"why\" rows=\"6\" maxlength=\"1000\" required></textarea></label><div class=\"c-end\"><button class=\"c-button c-primary\">Send the report</button></div></form></section>",
			icon("flag", 18)
		),
	)
}

/// One field of a form as a browser sends it.
fn field(form: &str, name: &str) -> Option<String> {
	let value = form.split('&').filter_map(|pair| pair.split_once('=')).find(|(found, _)| *found == name)?.1.replace('+', " ");
	let (mut out, bytes, mut at) = (vec![], value.as_bytes(), 0);
	while at < bytes.len() {
		let hex = (bytes[at] == b'%').then(|| value.get(at + 1..at + 3).and_then(|hex| u8::from_str_radix(hex, 16).ok())).flatten();
		out.push(hex.unwrap_or(bytes[at]));
		at += if hex.is_some() { 3 } else { 1 };
	}
	Some(String::from_utf8_lossy(&out).into_owned())
}

async fn report(State(cloud): Shared, Path(id): Path<String>, text: String) -> Response {
	let why = field(&text, "why").unwrap_or_default();
	if !is_id(&id) || why.trim().is_empty() {
		return nothing();
	}
	// said the same whether or not there is such a share: a report is no way to learn which ids are real
	let kept = cloud.clone();
	let _ = tokio::task::spawn_blocking(move || kept.shares.report(&id, why.trim(), now())).await;
	plain_page(
		&cloud,
		StatusCode::OK,
		format!(
			"<section class=\"c-window c-center c-rise\"><span class=\"c-tile c-tile-good\">{}</span><h1>Thank you</h1><p class=\"c-muted\">What you wrote was kept for whoever runs this cloud.</p></section>",
			icon("check", 18)
		),
	)
}

#[cfg(test)]
#[path = "web_shares_tests.rs"]
pub(crate) mod tests;
