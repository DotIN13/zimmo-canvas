//! What the cloud answers over HTTP (spec B.7): making an account and signing in, the code by
//! which a machine becomes a machine of an account, the machines and decks of an account, the
//! line itself, and the one page a person does these on.
//!
//! ```text
//! POST   /api/account           { email, password, name? }   makes one and signs in
//! POST   /api/session           { email, password }           signs in: a cookie for the page
//! DELETE /api/session                                         signs out
//! GET    /api/me                                              the account, its machines and decks
//! POST   /api/machine/start     { name }                      a machine asks: { code, secret, address, until }
//! GET    /api/machine/waiting?code=                           the name of the machine a code waits for
//! POST   /api/machine/approve   { code }                      the signed-in person says yes
//! POST   /api/machine/finish    { secret }                    the machine collects { machine, key, account }
//! DELETE /api/machines/<id>                                   removes a machine
//! POST   /api/blobs/have        { fingerprints }              which files are here whole, which parts of the rest
//! PUT    /api/blobs/<f>/<index>                               one part of a file's bytes
//! POST   /api/blobs/<f>         { size }                      the file is whole: joined and checked
//! GET    /api/blobs/<f>?part=<index>                          one part of a file kept whole
//! GET    /line                                                a machine's WebSocket (line.rs)
//! …      /api/shares…, /s/<id>/…                              shared canvases (web_shares.rs)
//! ```
//!
//! A page is known by its cookie and a machine by its key (`Authorization: Bearer <id>.<key>`).
//! What changes anything is asked with JSON, which no other site's form can send, and a request
//! that names another site as where it came from is refused.

use crate::accounts::{Account, Machine, Problem};
use crate::{Cloud, line, now};
use axum::Router;
use axum::body::Bytes;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use zimmo_sync::rules;

pub(crate) type Shared = State<Arc<Cloud>>;

const COOKIE: &str = "zc_session";

pub fn router(cloud: Arc<Cloud>) -> Router {
	Router::new()
		.route("/", get(page))
		.route("/health", get(health))
		.route("/api/account", post(make_account))
		.route("/api/session", post(sign_in).delete(sign_out))
		.route("/api/me", get(me))
		.route("/api/machine/start", post(start))
		.route("/api/machine/waiting", get(waiting))
		.route("/api/machine/approve", post(approve))
		.route("/api/machine/finish", post(finish))
		.route("/api/machines/{id}", delete(remove_machine))
		.route("/api/blobs/have", post(blobs_have))
		.route("/api/blobs/{fingerprint}", post(blob_whole).get(blob_part))
		// a part is larger than a request is let be otherwise
		.route("/api/blobs/{fingerprint}/{index}", put(blob_put).layer(DefaultBodyLimit::max(rules().files.part as usize + 1024)))
		.route("/line", get(the_line))
		.merge(crate::web_shares::routes())
		// shared canvases are answered at their own address and nothing else is, when they have one
		.layer(axum::middleware::from_fn_with_state(cloud.clone(), crate::web_shares::hosts))
		.with_state(cloud)
}

pub(crate) fn said(status: StatusCode, body: Value) -> Response {
	(status, [(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], body.to_string()).into_response()
}

fn problem(problem: Problem) -> Response {
	let status = match problem {
		Problem::Wrong | Problem::Code => StatusCode::FORBIDDEN,
		Problem::Wait | Problem::Limit => StatusCode::TOO_MANY_REQUESTS,
		Problem::Trouble(_) => StatusCode::INTERNAL_SERVER_ERROR,
		_ => StatusCode::BAD_REQUEST,
	};
	said(status, json!({ "error": problem.text() }))
}

pub(crate) fn not_signed_in() -> Response {
	said(StatusCode::UNAUTHORIZED, json!({ "error": "Not signed in" }))
}

/// The body as JSON; None when it is not, which also turns away another site's form.
pub(crate) fn body(headers: &HeaderMap, text: &str) -> Option<Value> {
	let json = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|kind| kind.starts_with("application/json"));
	if !json {
		return None;
	}
	serde_json::from_str(text).ok()
}

/// True when a request says it came from another site's page.
fn from_elsewhere(cloud: &Cloud, headers: &HeaderMap) -> bool {
	headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).is_some_and(|origin| origin != cloud.address)
}

fn cookie_of(headers: &HeaderMap) -> Option<String> {
	cookie_named(headers, COOKIE)
}

/// The value of one cookie a request carries.
pub(crate) fn cookie_named(headers: &HeaderMap, name: &str) -> Option<String> {
	let all = headers.get(header::COOKIE)?.to_str().ok()?;
	all.split(';').filter_map(|one| one.trim().split_once('=')).find(|(found, _)| *found == name).map(|(_, token)| token.to_string())
}

/// The account whose page asks.
pub(crate) fn signed_in(cloud: &Cloud, headers: &HeaderMap) -> Option<Account> {
	if from_elsewhere(cloud, headers) {
		return None;
	}
	cloud.accounts.session(&cookie_of(headers)?, now())
}

/// The machine that asks, by its key.
pub fn machine_of(cloud: &Cloud, headers: &HeaderMap) -> Option<Machine> {
	let bearer = headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")?;
	let (id, key) = bearer.split_once('.')?;
	cloud.accounts.machine(id, key, now())
}

/// The account that asks: a page's, or a machine's.
fn account_of(cloud: &Cloud, headers: &HeaderMap) -> Option<String> {
	signed_in(cloud, headers).map(|account| account.id).or_else(|| machine_of(cloud, headers).map(|machine| machine.account))
}

fn with_cookie(cloud: &Cloud, mut response: Response, token: &str, lasts: u64) -> Response {
	// the cookie is the page's alone: no script reads it, no other site sends it
	let secure = if cloud.address.starts_with("https://") { "; Secure" } else { "" };
	let cookie = format!("{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={lasts}{secure}");
	if let Ok(value) = HeaderValue::from_str(&cookie) {
		response.headers_mut().insert(header::SET_COOKIE, value);
	}
	response
}

fn account_json(account: &Account) -> Value {
	json!({ "id": account.id, "email": account.email, "name": account.name })
}

async fn health(State(cloud): Shared) -> Response {
	let (decks, machines) = cloud.rooms.counts();
	said(StatusCode::OK, json!({ "ok": true, "decks": decks, "machines": machines, "shares": cloud.share_address() }))
}

async fn make_account(State(cloud): Shared, headers: HeaderMap, text: String) -> Response {
	let Some(asked) = body(&headers, &text).filter(|_| !from_elsewhere(&cloud, &headers)) else {
		return said(StatusCode::BAD_REQUEST, json!({ "error": "Ask with JSON" }));
	};
	let field = |key: &str| asked.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
	let (email, password, name) = (field("email"), field("password"), field("name"));
	// stretching a password takes a moment: not on a thread that serves sockets
	let made = tokio::task::spawn_blocking(move || {
		let account = cloud.accounts.create(&email, &password, &name, now())?;
		let token = cloud.accounts.session_for(&account, now())?;
		Ok::<_, Problem>((cloud, account, token))
	})
	.await;
	match made {
		Ok(Ok((cloud, account, token))) => with_cookie(&cloud, said(StatusCode::OK, account_json(&account)), &token, rules().account.session_days * 86_400),
		Ok(Err(e)) => problem(e),
		Err(_) => problem(Problem::Trouble("it stopped half way".into())),
	}
}

async fn sign_in(State(cloud): Shared, headers: HeaderMap, text: String) -> Response {
	let Some(asked) = body(&headers, &text).filter(|_| !from_elsewhere(&cloud, &headers)) else {
		return said(StatusCode::BAD_REQUEST, json!({ "error": "Ask with JSON" }));
	};
	let field = |key: &str| asked.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
	let (email, password) = (field("email"), field("password"));
	let signed = tokio::task::spawn_blocking(move || cloud.accounts.sign_in(&email, &password, now()).map(|found| (cloud, found))).await;
	match signed {
		Ok(Ok((cloud, (account, token)))) => with_cookie(&cloud, said(StatusCode::OK, account_json(&account)), &token, rules().account.session_days * 86_400),
		Ok(Err(e)) => problem(e),
		Err(_) => problem(Problem::Trouble("it stopped half way".into())),
	}
}

async fn sign_out(State(cloud): Shared, headers: HeaderMap) -> Response {
	if let Some(token) = cookie_of(&headers).filter(|_| !from_elsewhere(&cloud, &headers)) {
		cloud.accounts.sign_out(&token);
	}
	with_cookie(&cloud, said(StatusCode::OK, json!({})), "", 0)
}

async fn me(State(cloud): Shared, headers: HeaderMap) -> Response {
	let here = machine_of(&cloud, &headers);
	let Some(account) = account_of(&cloud, &headers) else { return not_signed_in() };
	let machines: Vec<Value> = cloud
		.accounts
		.machines(&account)
		.iter()
		.map(|machine| json!({ "id": machine.id, "name": machine.name, "made": machine.made, "seen": machine.seen, "here": here.as_ref().is_some_and(|h| h.id == machine.id) }))
		.collect();
	let decks: Vec<Value> = cloud.accounts.decks(&account).iter().map(|(id, name)| json!({ "id": id, "name": name })).collect();
	let who = signed_in(&cloud, &headers).map(|account| account_json(&account)).unwrap_or_else(|| json!({ "id": account }));
	said(StatusCode::OK, json!({ "account": who, "machines": machines, "decks": decks }))
}

async fn start(State(cloud): Shared, headers: HeaderMap, text: String) -> Response {
	let Some(asked) = body(&headers, &text) else { return said(StatusCode::BAD_REQUEST, json!({ "error": "Ask with JSON" })) };
	match cloud.accounts.start(asked.get("name").and_then(Value::as_str).unwrap_or_default(), now()) {
		Ok(started) => {
			// the address carries the code, so the person has nothing to type when they open it on this machine
			let address = format!("{}/?code={}", cloud.address, started.code);
			said(StatusCode::OK, json!({ "code": started.code, "secret": started.secret, "address": address, "until": started.until }))
		}
		Err(e) => problem(e),
	}
}

async fn waiting(State(cloud): Shared, headers: HeaderMap, Query(asked): Query<HashMap<String, String>>) -> Response {
	if signed_in(&cloud, &headers).is_none() {
		return not_signed_in();
	}
	match cloud.accounts.waiting(asked.get("code").map(String::as_str).unwrap_or_default(), now()) {
		Some(name) => said(StatusCode::OK, json!({ "name": name })),
		None => problem(Problem::Code),
	}
}

async fn approve(State(cloud): Shared, headers: HeaderMap, text: String) -> Response {
	let Some(account) = signed_in(&cloud, &headers) else { return not_signed_in() };
	let Some(asked) = body(&headers, &text) else { return said(StatusCode::BAD_REQUEST, json!({ "error": "Ask with JSON" })) };
	match cloud.accounts.approve(&account.id, asked.get("code").and_then(Value::as_str).unwrap_or_default(), now()) {
		Ok(name) => said(StatusCode::OK, json!({ "name": name })),
		Err(e) => problem(e),
	}
}

async fn finish(State(cloud): Shared, headers: HeaderMap, text: String) -> Response {
	let Some(asked) = body(&headers, &text) else { return said(StatusCode::BAD_REQUEST, json!({ "error": "Ask with JSON" })) };
	match cloud.accounts.finish(asked.get("secret").and_then(Value::as_str).unwrap_or_default(), now()) {
		Ok(Some((machine, key, account))) => {
			said(StatusCode::OK, json!({ "machine": { "id": machine.id, "name": machine.name }, "key": key, "account": account_json(&account) }))
		}
		// not yet: the machine asks again in a moment
		Ok(None) => said(StatusCode::ACCEPTED, json!({ "waiting": true })),
		Err(e) => problem(e),
	}
}

async fn remove_machine(State(cloud): Shared, headers: HeaderMap, Path(id): Path<String>) -> Response {
	let Some(account) = account_of(&cloud, &headers) else { return not_signed_in() };
	if !cloud.accounts.remove_machine(&account, &id) {
		return said(StatusCode::NOT_FOUND, json!({ "error": "No such machine" }));
	}
	// its lines end now, not when it next says something
	cloud.rooms.drop_machine(&id);
	said(StatusCode::OK, json!({}))
}

// ---- the bytes of files: a machine's alone to send and fetch

async fn blobs_have(State(cloud): Shared, headers: HeaderMap, text: String) -> Response {
	let Some(machine) = machine_of(&cloud, &headers) else { return not_signed_in() };
	let Some(asked) = body(&headers, &text) else { return said(StatusCode::BAD_REQUEST, json!({ "error": "Ask with JSON" })) };
	let mut have = serde_json::Map::new();
	let mut parts = serde_json::Map::new();
	for fingerprint in asked.get("fingerprints").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).take(1000) {
		match cloud.blobs.size(&machine.account, fingerprint) {
			Some(size) => have.insert(fingerprint.to_string(), json!(size)),
			None => parts.insert(fingerprint.to_string(), json!(cloud.blobs.parts(&machine.account, fingerprint))),
		};
	}
	said(StatusCode::OK, json!({ "have": have, "parts": parts }))
}

async fn blob_put(State(cloud): Shared, headers: HeaderMap, Path((fingerprint, index)): Path<(String, u32)>, bytes: Bytes) -> Response {
	let Some(machine) = machine_of(&cloud, &headers) else { return not_signed_in() };
	let kept = tokio::task::spawn_blocking(move || cloud.blobs.put_part(&machine.account, &fingerprint, index, &bytes)).await;
	match kept {
		Ok(Ok(())) => said(StatusCode::OK, json!({})),
		Ok(Err(e)) if e.kind() == std::io::ErrorKind::InvalidInput => said(StatusCode::BAD_REQUEST, json!({ "error": e.to_string() })),
		_ => said(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "The part could not be kept" })),
	}
}

async fn blob_whole(State(cloud): Shared, headers: HeaderMap, Path(fingerprint): Path<String>, text: String) -> Response {
	let Some(machine) = machine_of(&cloud, &headers) else { return not_signed_in() };
	let Some(size) = body(&headers, &text).and_then(|asked| asked.get("size").and_then(Value::as_u64)) else {
		return said(StatusCode::BAD_REQUEST, json!({ "error": "Say the file's size" }));
	};
	let joined = tokio::task::spawn_blocking(move || {
		// a file the account already holds takes no more room
		if cloud.blobs.size(&machine.account, &fingerprint).is_none() && !crate::keep::has_room(&cloud, &machine.account, size) {
			return Ok(false);
		}
		cloud.blobs.finish(&machine.account, &fingerprint, size).map(|()| true)
	})
	.await;
	match joined {
		Ok(Ok(true)) => said(StatusCode::OK, json!({})),
		Ok(Ok(false)) => said(StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "This account keeps as much as it may: make room, then the file is sent" })),
		Ok(Err(e)) if e.kind() == std::io::ErrorKind::InvalidInput => said(StatusCode::BAD_REQUEST, json!({ "error": e.to_string() })),
		_ => said(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "The file could not be kept" })),
	}
}

async fn blob_part(State(cloud): Shared, headers: HeaderMap, Path(fingerprint): Path<String>, Query(asked): Query<HashMap<String, String>>) -> Response {
	let Some(machine) = machine_of(&cloud, &headers) else { return not_signed_in() };
	let part = rules().files.part;
	let index: u64 = asked.get("part").and_then(|index| index.parse().ok()).unwrap_or(0);
	let read = tokio::task::spawn_blocking(move || cloud.blobs.read(&machine.account, &fingerprint, index.saturating_mul(part), part)).await;
	match read {
		Ok(Ok(bytes)) => (StatusCode::OK, [(header::CONTENT_TYPE, "application/octet-stream"), (header::CACHE_CONTROL, "no-store")], bytes).into_response(),
		_ => said(StatusCode::NOT_FOUND, json!({ "error": "No such file" })),
	}
}

async fn the_line(State(cloud): Shared, headers: HeaderMap, upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>) -> Response {
	// who asks comes first: someone with no key learns nothing else about the line
	let Some(machine) = machine_of(&cloud, &headers) else { return not_signed_in() };
	let upgrade = match upgrade {
		Ok(upgrade) => upgrade,
		Err(rejection) => return rejection.into_response(),
	};
	// one message holds one push at most, and a little for its head
	upgrade
		.max_message_size(rules().push.largest + 65_536)
		.max_frame_size(rules().push.largest + 65_536)
		.on_upgrade(move |socket| line::serve(cloud, socket, machine))
}

async fn page() -> Response {
	let mut response = Html(PAGE).into_response();
	let headers = response.headers_mut();
	// the page runs its own script and nothing else, and is shown inside no other page
	headers.insert(
		header::CONTENT_SECURITY_POLICY,
		HeaderValue::from_static(
			"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
		),
	);
	headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	response
}

const PAGE: &str = include_str!("page.html");

#[cfg(test)]
#[path = "web_tests.rs"]
pub(crate) mod tests;
