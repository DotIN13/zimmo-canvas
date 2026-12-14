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
//! GET    /s/<id>                                             a plain page: what it is, who shared it
//! GET    /s/<id>/<path>                                      a file of the version shown now
//! GET    /s/<id>/v/<n>/<path>                                a file of an earlier version still kept
//! GET    /look/<id>                                          lets a signed-in person named on a share look at it
//! GET    /report/<id>                                        a page to say what is wrong with a share
//! POST   /report/<id>                why=…                   says it
//! ```
//!
//! What is read under `/s/` is somebody's canvas, so it is handed out as something to look at and
//! nothing more: every answer says it may run nothing (a sandbox with no script), may not be
//! guessed to be another kind of file, and tells no other site where the reader came from. A
//! share by link is anyone's who has the link, so any page may fetch it; a share for named
//! people is read by their machine's key, or in a browser after `/look/<id>` has checked their
//! sign-in and handed the browser a word that opens that one share and nothing else.
//!
//! When the cloud is given an address of its own for shares, `/s/` is answered there alone and
//! nothing else is: a shared page is then no part of the site that accounts are kept on.

use crate::shares::{Refused, Shares, is_id, rule};
use crate::web::{Shared, body, cookie_named, machine_of, not_signed_in, said, signed_in};
use crate::{Cloud, now};
use axum::Router;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;

pub fn routes() -> Router<Arc<Cloud>> {
	Router::new()
		.route("/api/shares", post(create).get(list))
		.route("/api/shares/{id}", post(set).delete(revoke))
		.route("/api/shares/{id}/files/{*path}", put(put_file).layer(DefaultBodyLimit::max(rule("/copy/fileMost") as usize + 1024)))
		.route("/api/shares/{id}/publish", post(publish))
		.route("/s/{id}", get(front))
		.route("/s/{id}/{*path}", get(file))
		.route("/look/{id}", get(look))
		.route("/report/{id}", get(report_page).post(report))
}

/// The host an address names: what a request's Host says when it came to that address.
fn host_of(address: &str) -> &str {
	address.split_once("://").map(|(_, rest)| rest).unwrap_or(address).split('/').next().unwrap_or_default()
}

/// Shared canvases are answered at their own address, and nothing else is answered there.
pub async fn hosts(State(cloud): Shared, request: Request, next: Next) -> Response {
	if let Some(shared) = &cloud.shared {
		let asked = request
			.headers()
			.get(header::HOST)
			.and_then(|host| host.to_str().ok())
			.or_else(|| request.uri().authority().map(|authority| authority.as_str()))
			.unwrap_or_default();
		let at_shares = asked.eq_ignore_ascii_case(host_of(shared));
		if at_shares != request.uri().path().starts_with("/s/") {
			return nothing();
		}
	}
	next.run(request).await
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
		told.insert("address".into(), json!(format!("{}/s/{id}", cloud.share_address())));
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

/// The cookie that holds a reader's word for one share.
const LOOK: &str = "zc_look";

/// The share someone asks to look at, when they may. Someone who may not is told the same as
/// when there is none, so a link tells nothing to who it was not for.
fn looked_at(cloud: &Cloud, headers: &HeaderMap, id: &str) -> Option<Value> {
	let record = cloud.shares.record(id).filter(|record| record["version"].as_u64().unwrap_or(0) > 0)?;
	// one taken down is shown to nobody, its owner included
	if cloud.shares.is_down(id) {
		return None;
	}
	if record["who"] == "link" {
		return Some(record);
	}
	if cookie_named(headers, LOOK).is_some_and(|word| cloud.shares.may_look_with(id, &word, false, now())) {
		return Some(record);
	}
	let account = signed_in(cloud, headers).or_else(|| cloud.accounts.account(&machine_of(cloud, headers)?.account));
	Shares::may_look(&record, account.as_ref().map(|account| account.email.as_str()), account.as_ref().map(|account| account.id.as_str())).then_some(record)
}

fn to(address: &str) -> Response {
	let mut response = StatusCode::SEE_OTHER.into_response();
	if let Ok(value) = HeaderValue::from_str(address) {
		response.headers_mut().insert(header::LOCATION, value);
	}
	response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	response
}

/// A person signed in at the accounts' address asks to look at a share they are named on:
/// their browser is sent to the share with a word that is good once and for a minute.
async fn look(State(cloud): Shared, headers: HeaderMap, Path(id): Path<String>) -> Response {
	if !is_id(&id) {
		return nothing();
	}
	let Some(account) = signed_in(&cloud, &headers) else {
		let page = format!(
			"<!doctype html><meta charset=\"utf-8\"><title>Sign in to look</title><style>{STYLE}</style><main><h1>Sign in to look</h1><p>This canvas is shared with named people. <a href=\"{}/\">Sign in</a>, then open the link again.</p></main>",
			escaped(&cloud.address)
		);
		let mut response = (StatusCode::UNAUTHORIZED, page).into_response();
		response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
		response
			.headers_mut()
			.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"));
		return response;
	};
	let allowed = cloud.shares.record(&id).filter(|record| !cloud.shares.is_down(&id) && Shares::may_look(record, Some(&account.email), Some(&account.id)));
	if allowed.is_none() {
		return nothing();
	}
	let word = cloud.shares.let_look(&id, true, now());
	to(&format!("{}/s/{id}?look={word}", cloud.share_address()))
}

fn kind_of(path: &str) -> &'static str {
	match path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase().as_str() {
		"json" | "pen" => "application/json",
		"html" => "text/html; charset=utf-8",
		"png" => "image/png",
		"jpg" | "jpeg" => "image/jpeg",
		"webp" => "image/webp",
		"gif" => "image/gif",
		"svg" => "image/svg+xml",
		"css" => "text/css; charset=utf-8",
		"js" | "jsx" | "mjs" => "text/plain; charset=utf-8",
		"woff2" => "font/woff2",
		_ => "application/octet-stream",
	}
}

/// What every answer under /s/ carries: it runs nothing, is no other kind of file than it says,
/// and tells no other site where its reader came from.
fn fenced(mut response: Response, record: &Value, kind: &'static str) -> Response {
	let headers = response.headers_mut();
	headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
	headers.insert(
		header::CONTENT_SECURITY_POLICY,
		HeaderValue::from_static(
			"sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'",
		),
	);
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
	let kind = kind_of(&path);
	let read = {
		let cloud = cloud.clone();
		let (id, path) = (id.clone(), path.clone());
		tokio::task::spawn_blocking(move || cloud.shares.read(&id, version, &path)).await
	};
	match read {
		Ok(Some(bytes)) => {
			if path == "share.json" && version.is_none() {
				let _ = tokio::task::spawn_blocking(move || cloud.shares.seen(&id, now())).await;
			}
			fenced((StatusCode::OK, bytes).into_response(), &record, kind)
		}
		_ => nothing(),
	}
}

fn escaped(text: &str) -> String {
	text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The page a link opens in a browser: what the canvas is, who shared it, its cards as
/// pictures, and how to open it in ZimmoCanvas. No script: it is words and pictures.
async fn front(State(cloud): Shared, headers: HeaderMap, Path(id): Path<String>, Query(asked): Query<HashMap<String, String>>) -> Response {
	if !is_id(&id) {
		return nothing();
	}
	// a word carried here from the accounts' address is swapped for one the browser keeps, for
	// this share alone; the address is then shown without it
	if let Some(carried) = asked.get("look") {
		if !cloud.shares.may_look_with(&id, carried, true, now()) {
			return nothing();
		}
		let word = cloud.shares.let_look(&id, false, now());
		let mut response = to(&format!("{}/s/{id}", cloud.share_address()));
		// sent with the pictures a shared page asks for, which a page that runs nothing asks as a stranger would
		let cookie = format!("{LOOK}={word}; Path=/s/{id}; HttpOnly; Secure; SameSite=None; Max-Age={}", crate::shares::rule("/cloud/lookLasts") / 1000);
		if let Ok(value) = HeaderValue::from_str(&cookie) {
			response.headers_mut().insert(header::SET_COOKIE, value);
		}
		return response;
	}
	let Some(record) = looked_at(&cloud, &headers, &id) else {
		// a share for named people: the accounts' address checks who asks, then sends them back
		let named =
			cloud.shares.record(&id).is_some_and(|record| record["who"] != "link" && record["version"].as_u64().unwrap_or(0) > 0 && !cloud.shares.is_down(&id));
		return if named { to(&format!("{}/look/{id}", cloud.address)) } else { nothing() };
	};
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
	let mut pictures = String::new();
	for card in share["cards"].as_object().into_iter().flatten().map(|(_, card)| card) {
		let Some(picture) = card["picture"].as_str().filter(|picture| crate::shares::is_path(picture)) else { continue };
		pictures.push_str(&format!(
			"<figure><img src=\"{id}/{}\" alt=\"\"><figcaption>{}</figcaption></figure>",
			escaped(picture),
			escaped(card["title"].as_str().unwrap_or_default())
		));
	}
	// the canvas as one picture, when the copy holds one
	let whole = share["picture"]
		.as_str()
		.filter(|picture| crate::shares::is_path(picture))
		.map(|picture| format!("<p><img class=\"whole\" src=\"{id}/{}\" alt=\"The canvas\"></p>", escaped(picture)))
		.unwrap_or_default();
	let fork = if record["fork"] == true { "<p>To make it your own, open ZimmoCanvas and fork this address.</p>" } else { "" };
	let licence = record["licence"].as_str().map(|line| format!("<p class=\"quiet\">{}</p>", escaped(line))).unwrap_or_default();
	let report = format!("<p class=\"quiet\"><a href=\"{}/report/{id}\">Report this canvas</a></p>", escaped(&cloud.address));
	let page = format!(
		"<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>{title}</title><style>{STYLE}</style></head><body><main><h1>{title}</h1><p class=\"quiet\">A canvas shared by {owner}, version {version}.</p>{fork}{licence}{whole}<section>{pictures}</section>{report}</main></body></html>",
		title = escaped(title),
		owner = escaped(record["owner"].as_str().unwrap_or("someone")),
		version = record["version"].as_u64().unwrap_or(0),
	);
	let _ = tokio::task::spawn_blocking(move || cloud.shares.seen(&id, now())).await;
	fenced((StatusCode::OK, page).into_response(), &record, "text/html; charset=utf-8")
}

// ---- saying what is wrong with a share

fn plain_page(status: StatusCode, body: String) -> Response {
	let mut response = (status, format!("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>Report a shared canvas</title><style>{STYLE}</style></head><body><main>{body}</main></body></html>")).into_response();
	let headers = response.headers_mut();
	headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
	// a form that goes back here and nowhere else; no script
	headers.insert(
		header::CONTENT_SECURITY_POLICY,
		HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"),
	);
	headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
	response
}

async fn report_page(Path(id): Path<String>) -> Response {
	if !is_id(&id) {
		return nothing();
	}
	plain_page(
		StatusCode::OK,
		format!(
			"<h1>Report a shared canvas</h1><p class=\"quiet\">Say what is wrong with it. Whoever runs this cloud reads what you write and can take the canvas down. Nothing about you is kept with it.</p><form method=\"post\" action=\"/report/{id}\"><textarea name=\"why\" rows=\"6\" maxlength=\"1000\" required></textarea><p><button>Send</button></p></form>"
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
	let _ = tokio::task::spawn_blocking(move || cloud.shares.report(&id, why.trim(), now())).await;
	plain_page(StatusCode::OK, "<h1>Thank you</h1><p class=\"quiet\">What you wrote was kept for whoever runs this cloud.</p>".into())
}

const STYLE: &str = "body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#f6f5f2;color:#1d1c1a}main{max-width:960px;margin:0 auto;padding:40px 24px}h1{font-size:28px;margin:0 0 4px}.quiet{color:#6b6862}section{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px;margin-top:24px}figure{margin:0;background:#fff;border:1px solid #e2dfd8;border-radius:10px;overflow:hidden}img{display:block;width:100%}figcaption{padding:8px 12px;font-size:14px}.whole{margin-top:24px;border:1px solid #e2dfd8;border-radius:10px;background:#fff}a{color:inherit}textarea{width:100%;box-sizing:border-box;font:inherit;padding:8px;border-radius:8px;border:1px solid #c9c5bc;background:transparent;color:inherit}button{font:inherit;padding:6px 16px;border-radius:8px;border:1px solid #c9c5bc;background:transparent;color:inherit}@media(prefers-color-scheme:dark){body{background:#161614;color:#eceae5}figure{background:#1f1f1c;border-color:#33322e}.quiet{color:#9a968e}}";

#[cfg(test)]
#[path = "web_shares_tests.rs"]
mod tests;
