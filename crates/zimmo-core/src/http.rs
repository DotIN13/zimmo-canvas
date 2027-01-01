//! What the core serves over HTTP: the page, the one WebSocket, the deck's files as cards and apps
//! load them, and the tools endpoint for agents. Calls do not come this way: they go over the
//! WebSocket (A.4) or, for an agent, through `/mcp`.
//!
//! The core listens on this machine only (127.0.0.1) and answers a browser only when the page is
//! its own, so no other site a person has open can reach the deck.

use crate::canvas::cards;
use crate::urls::decode;
use crate::{Core, apps, compile, deck, mcp, pictures, socket};
use axum::Router;
use axum::body::Body;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{FromRequestParts, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use std::collections::HashMap;
use std::path::{Path as FilePath, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

type Shared = State<Arc<Core>>;

pub fn router(core: Arc<Core>) -> Router {
	Router::new()
		.route("/", get(page))
		.route("/shell/{*path}", get(shell))
		.route(
			"/zimmo.js",
			get(|State(core): Shared, headers: HeaderMap| async move { file(&core.options.install.join("shell").join("zimmo.js"), &headers).await }),
		)
		.route("/zimmo/{file}", get(kit))
		.route("/ws", get(ws))
		.route("/cards/{name}/{*path}", get(card_part))
		.route("/assets/{*path}", get(asset))
		.route("/app/{name}", any(app))
		.route("/app/{name}/", any(app))
		.route("/app/{name}/{*path}", any(app))
		.route("/outside", get(outside))
		.route("/pictures/{name}", get(picture))
		.route("/pictures/held/{word}", get(picture_held))
		.route("/documents/{id}/base.pdf", get(document_base))
		.route("/mcp", post(mcp::serve))
		.route("/api/schema", get(|| async { ([(header::CONTENT_TYPE, "application/json")], crate::api::SCHEMA_JSON) }))
		.with_state(core)
}

/// Listens and serves until the core is told to stop. Answers the port it listens on through
/// `core.port()` once bound.
pub async fn serve(core: Arc<Core>, stop: impl Future<Output = ()> + Send + 'static) -> std::io::Result<()> {
	let listener = tokio::net::TcpListener::bind(("127.0.0.1", core.options.port)).await?;
	core.set_port(listener.local_addr()?.port());
	axum::serve(listener, router(core)).with_graceful_shutdown(stop).await
}

fn not_found(what: &str) -> Response {
	(StatusCode::NOT_FOUND, format!("{what} was not found")).into_response()
}

/// True when a request comes from the core's own page, or from no page at all (a program).
fn own_page(core: &Core, headers: &HeaderMap) -> bool {
	let Some(origin) = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok()) else { return true };
	let port = core.port();
	[format!("http://127.0.0.1:{port}"), format!("http://localhost:{port}")].iter().chain(&core.options.origins).any(|own| own == origin)
}

// ---- files

fn content_type(path: &FilePath) -> String {
	match path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase().as_str() {
		"js" | "mjs" | "jsx" | "ts" | "tsx" | "mts" => "text/javascript; charset=utf-8".to_string(),
		"pen" => "application/json; charset=utf-8".to_string(),
		"wasm" => "application/wasm".to_string(),
		_ => {
			let guessed = mime_guess::from_path(path).first_or_octet_stream();
			if guessed.type_() == "text" || guessed.subtype() == "json" { format!("{guessed}; charset=utf-8") } else { guessed.to_string() }
		}
	}
}

/// Bytes with their kind, never kept by the browser without asking: files of the deck change
/// under it, and what is the same comes back as "not modified" by its hash.
fn bytes(body: Vec<u8>, kind: &str, headers: &HeaderMap) -> Response {
	let tag = format!("\"{}\"", deck::hash(&body));
	if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(tag.as_str()) {
		return (StatusCode::NOT_MODIFIED, [(header::ETAG, tag)]).into_response();
	}
	([(header::CONTENT_TYPE, kind.to_string()), (header::CACHE_CONTROL, "no-cache".to_string()), (header::ETAG, tag)], body).into_response()
}

/// A file from disk, with when it last changed.
async fn file(path: &FilePath, headers: &HeaderMap) -> Response {
	let mut response = whole_or_part(path, headers).await;
	let changed = tokio::fs::metadata(path).await.ok().and_then(|meta| meta.modified().ok()).and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok());
	if let Some(value) = changed.and_then(|at| HeaderValue::from_str(&at.as_millis().to_string()).ok()) {
		response.headers_mut().insert("x-changed", value);
	}
	response
}

/// A file's bytes. A large one (a video) is sent in the ranges the browser asks for.
async fn whole_or_part(path: &FilePath, headers: &HeaderMap) -> Response {
	const WHOLE_UP_TO: u64 = 4 * 1024 * 1024;
	let Ok(meta) = tokio::fs::metadata(path).await else { return not_found("That file") };
	if !meta.is_file() {
		return not_found("That file");
	}
	let kind = content_type(path);
	let range = headers.get(header::RANGE).and_then(|r| r.to_str().ok()).and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.split_once('-'));
	if range.is_none() && meta.len() <= WHOLE_UP_TO {
		return match tokio::fs::read(path).await {
			Ok(body) => bytes(body, &kind, headers),
			Err(_) => not_found("That file"),
		};
	}
	let size = meta.len();
	let (start, end) = match range {
		Some((start, end)) => {
			let start: u64 = start.parse().unwrap_or(0);
			(start, end.parse::<u64>().unwrap_or(size.saturating_sub(1)).min(size.saturating_sub(1)))
		}
		None => (0, size.saturating_sub(1)),
	};
	if start > end || start >= size {
		return (StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{size}"))]).into_response();
	}
	let Ok(mut opened) = tokio::fs::File::open(path).await else { return not_found("That file") };
	if opened.seek(std::io::SeekFrom::Start(start)).await.is_err() {
		return not_found("That file");
	}
	let length = end - start + 1;
	let stream = tokio_stream(opened.take(length));
	let mut response = Response::new(Body::from_stream(stream));
	*response.status_mut() = if range.is_some() { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
	let out = response.headers_mut();
	out.insert(header::CONTENT_TYPE, HeaderValue::from_str(&kind).unwrap_or(HeaderValue::from_static("application/octet-stream")));
	out.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
	out.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
	if range.is_some()
		&& let Ok(value) = HeaderValue::from_str(&format!("bytes {start}-{end}/{size}"))
	{
		out.insert(header::CONTENT_RANGE, value);
	}
	response
}

/// A reader as a stream of chunks.
fn tokio_stream(reader: impl tokio::io::AsyncRead + Unpin + Send + 'static) -> impl futures_util::Stream<Item = std::io::Result<Vec<u8>>> + Send {
	futures_util::stream::unfold(reader, |mut reader| async move {
		let mut chunk = vec![0u8; 64 * 1024];
		match reader.read(&mut chunk).await {
			Ok(0) => None,
			Ok(read) => {
				chunk.truncate(read);
				Some((Ok(chunk), reader))
			}
			Err(error) => Some((Err(error), reader)),
		}
	})
}

/// A path inside a folder, from a URL's path; None when it would leave the folder.
fn inside(folder: &FilePath, path: &str) -> Option<PathBuf> {
	let mut out = folder.to_path_buf();
	for part in path.split('/').filter(|part| !part.is_empty()) {
		let part = decode(part);
		if part == ".." || part.contains('/') || part.contains('\\') || part.starts_with('.') {
			return None;
		}
		out.push(part);
	}
	Some(out)
}

// ---- the page

async fn page(State(core): Shared, headers: HeaderMap) -> Response {
	let index = core.options.install.join("shell").join("index.html");
	if !index.is_file() {
		return (StatusCode::SERVICE_UNAVAILABLE, "The page is not built yet. Run npm run build in the ZimmoCanvas folder.").into_response();
	}
	file(&index, &headers).await
}

async fn shell(State(core): Shared, Path(path): Path<String>, headers: HeaderMap) -> Response {
	match inside(&core.options.install.join("shell"), &path) {
		Some(found) => file(&found, &headers).await,
		None => not_found("That file"),
	}
}

async fn ws(State(core): Shared, headers: HeaderMap, Query(query): Query<HashMap<String, String>>, upgrade: WebSocketUpgrade) -> Response {
	if !own_page(&core, &headers) {
		return (StatusCode::FORBIDDEN, "This deck answers only its own page").into_response();
	}
	let key = query.get("key").cloned().or_else(|| headers.get("x-zimmo-key").and_then(|k| k.to_str().ok()).map(str::to_string));
	upgrade.max_message_size(zimmo_logic::page::LARGEST_MESSAGE).on_upgrade(move |socket| socket::serve(core, socket, key))
}

// ---- cards

/// A card's part: as it is on disk, or as it was at `?version=` from the card's history (D.8).
/// `index.html.m<n>.js` is the nth inline module script of its index.html, and a `.ts`, `.tsx` or `.jsx` part is
/// served as the JavaScript it turns into (D.9). Asked for at a version, a module imports the card's other parts at that version.
async fn card_part(
	State(core): Shared,
	Path((name, path)): Path<(String, String)>,
	Query(query): Query<HashMap<String, String>>,
	headers: HeaderMap,
) -> Response {
	if !core.cards.exists(&core, &name) {
		return not_found("That card");
	}
	let folder = cards::folder(&core, &name);
	// an inline module, by its place among the module scripts of the page it is in
	let (path, module) = match zimmo_logic::cards::module_of(&path) {
		Some((page, nth)) => (page.to_string(), Some(nth)),
		None => (path, None),
	};
	// an old version comes from the history; a part it does not keep is read as it is now
	let from_history = query.get("version").filter(|v| !v.is_empty()).and_then(|version| {
		let holder = crate::urls::Url::Card { name: name.clone(), part: None };
		core.cards
			.with(&core, &holder, |open| {
				Ok(if open.history.code_version() == *version {
					None
				} else {
					open.history.state_at(version).ok().and_then(|(files, _)| files.get(&path).cloned())
				})
			})
			.ok()
			.flatten()
	});
	let Some(found) = inside(&folder, &path) else { return not_found("That part") };
	let version = query.get("version").filter(|v| !v.is_empty());
	let javascript = |js: String| {
		bytes(version.map_or(js.clone(), |version| compile::with_version(&js, &path, version)).into_bytes(), "text/javascript; charset=utf-8", &headers)
	};
	let is_js = path.ends_with(".js") || path.ends_with(".mjs");
	let text = match from_history {
		Some(text) => Some(text),
		None if module.is_some() || compile::compiles(&path) || (is_js && version.is_some()) => tokio::fs::read_to_string(&found).await.ok(),
		None => None,
	};
	match (text, module) {
		(Some(html), Some(nth)) => match zimmo_logic::cards::module_scripts(&html).into_iter().nth(nth) {
			Some(script) => javascript(script),
			None => not_found("That script"),
		},
		// a part that will not compile fails where the card loads it, with why
		(Some(source), None) if compile::compiles(&path) => javascript(core.compile.module(&source, &path)),
		(Some(source), None) if is_js => javascript(source),
		(Some(text), None) => bytes(text.into_bytes(), &content_type(&found), &headers),
		(None, _) => file(&found, &headers).await,
	}
}

async fn asset(State(core): Shared, Path(path): Path<String>, headers: HeaderMap) -> Response {
	match inside(&core.deck.assets(), &path) {
		Some(found) => file(&found, &headers).await,
		None => not_found("That file"),
	}
}

/// A file outside the deck, too big to keep in it (D.3). Only one that some card's manifest lists
/// is served, or a picture, a video or a sound that an agent's record names in the event the request
/// points at (the Feed, 3.5): the core is not a way to read the whole disk.
async fn outside(State(core): Shared, Query(query): Query<HashMap<String, String>>, headers: HeaderMap) -> Response {
	let Some(path) = query.get("path") else { return not_found("That file") };
	let listed = core.cards.names(&core).iter().any(|name| {
		cards::listed(&cards::manifest(&core, name)).iter().any(|entry| entry.strip_prefix("file://").is_some_and(|written| decode(written) == *path))
	});
	let named = || {
		let (agent, seq) = (query.get("agent")?, query.get("seq")?.parse::<u64>().ok()?);
		Some(shows(path) && crate::agents::conversations::names_file(&core, agent, seq, path))
	};
	if !listed && named() != Some(true) {
		return (StatusCode::FORBIDDEN, "No card lists that file").into_response();
	}
	file(&crate::files::local_path(path), &headers).await
}

/// Whether a file is one that is looked at or listened to; an SVG can hold a script, so it is not one.
fn shows(path: &str) -> bool {
	crate::files::picture_type(path).is_some()
		|| matches!(
			path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase().as_str(),
			"mp4" | "webm" | "mov" | "m4v" | "mp3" | "wav" | "m4a" | "ogg" | "flac"
		)
}

/// The PDF as it came, kept for a file opened in Preview (D.13): the page reads it from here,
/// wherever the file itself is.
async fn document_base(State(core): Shared, Path(id): Path<String>, headers: HeaderMap) -> Response {
	if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
		return not_found("That file");
	}
	let found = crate::documents::folder(&core, &id).join("base.pdf");
	if !found.is_file() {
		return not_found("That file");
	}
	file(&found, &headers).await
}

async fn picture(State(core): Shared, Path(name): Path<String>, headers: HeaderMap) -> Response {
	match inside(&pictures::folder(&core), &name).filter(|found| pictures::is_picture(found)) {
		Some(found) => {
			let mut response = file(&found, &headers).await;
			// a picture's name is the hash of what it shows, so it never changes
			response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
			response
		}
		None => not_found("That picture"),
	}
}

/// The image that keeps the page of a card being pictured from having loaded, until that page asks
/// for it again with `?ready`.
async fn picture_held(State(core): Shared, Path(word): Path<String>, request: Request) -> StatusCode {
	if request.uri().query() == Some("ready") {
		core.pictures.release(&word);
	} else {
		core.pictures.held(&word).await;
	}
	StatusCode::NO_CONTENT
}

// ---- apps

/// An app: its folder's files for a static one, its own server for a server app (D.5). The
/// server is started by the first request and sees paths without the `/app/<name>` in front.
async fn app(State(core): Shared, Path(params): Path<Vec<String>>, request: Request) -> Response {
	let name = params.first().cloned().unwrap_or_default();
	let path = params.get(1).cloned().unwrap_or_default();
	if !apps::exists(&core, &name) {
		return not_found("That app");
	}
	if apps::is_server(&core, &name) {
		// the app's own WebSocket is passed through too, both ways, until either end closes
		if request.headers().get(header::UPGRADE).and_then(|u| u.to_str().ok()).is_some_and(|u| u.eq_ignore_ascii_case("websocket")) {
			let query = request.uri().query().map(|q| format!("?{q}")).unwrap_or_default();
			let (mut parts, _) = request.into_parts();
			return match (WebSocketUpgrade::from_request_parts(&mut parts, &()).await, core.apps.port(&core, &name).await) {
				(Ok(upgrade), Ok(port)) => upgrade.on_upgrade(move |socket| pipe(socket, format!("ws://127.0.0.1:{port}/{path}{query}"))),
				(Err(refused), _) => refused.into_response(),
				(_, Err(error)) => (StatusCode::BAD_GATEWAY, error.message).into_response(),
			};
		}
		// a page file in its serve folder is the core's to serve, compiled, while the process starts (D.14)
		if (request.method() == Method::GET || request.method() == Method::HEAD)
			&& let Some(root) = apps::serve_root(&core, &name)
		{
			if path.is_empty() && !request.uri().path().ends_with('/') {
				return (StatusCode::PERMANENT_REDIRECT, [(header::LOCATION, format!("/app/{name}/"))]).into_response();
			}
			if let Err(error) = core.apps.ready_to_serve(&core, &name).await {
				return (StatusCode::SERVICE_UNAVAILABLE, [(header::CONTENT_TYPE, "text/plain; charset=utf-8")], error).into_response();
			}
			let wanted = if path.is_empty() || path.ends_with('/') { format!("{path}index.html") } else { path.clone() };
			if let Some(found) = inside(&root, &wanted).filter(|found| found.is_file()) {
				return app_file(&core, &name, &found, &wanted, request.headers()).await;
			}
		}
		return proxy(&core, &name, &path, request).await;
	}
	if request.method() != Method::GET && request.method() != Method::HEAD {
		return (StatusCode::METHOD_NOT_ALLOWED, "A static app only serves files").into_response();
	}
	// an app that builds is served from what it built: its first build comes first (D.14)
	if let Err(error) = core.apps.ready_to_serve(&core, &name).await {
		return (StatusCode::SERVICE_UNAVAILABLE, [(header::CONTENT_TYPE, "text/plain; charset=utf-8")], error).into_response();
	}
	// an app's page loads its files beside itself, so its address ends in a slash
	if path.is_empty() && !request.uri().path().ends_with('/') {
		return (StatusCode::PERMANENT_REDIRECT, [(header::LOCATION, format!("/app/{name}/"))]).into_response();
	}
	let Some(root) = apps::root(&core, &name) else { return not_found("That app") };
	let wanted = if path.is_empty() || path.ends_with('/') { format!("{path}index.html") } else { path };
	match inside(&root, &wanted) {
		Some(found) => app_file(&core, &name, &found, &wanted, request.headers()).await,
		None => not_found("That file"),
	}
}

/// What every app page the core serves imports by bare name (D.14): the kit, and the names cards
/// import, as the shell's own page maps them (src/index.html).
const IMPORT_MAP: &str = r#"<script type="importmap">{"imports":{"zimmo/kit":"/zimmo/kit.js","zimmo/agents":"/zimmo/agents.js","zimmo/jsx":"/shell/lib/jsx.mjs","d3":"/shell/lib/d3.mjs","three":"https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.0/examples/jsm/","gsap":"https://cdn.jsdelivr.net/npm/gsap@3.15.0/+esm","chart.js":"https://cdn.jsdelivr.net/npm/chart.js@4.5.1/+esm"}}</script>"#;

/// An app page with the import map put first in its head, before any script can import.
pub fn with_import_map(html: &str) -> String {
	if html.contains("\"zimmo/kit\"") {
		return html.to_string();
	}
	let lower = html.to_ascii_lowercase();
	let at = ["<head>", "<head "]
		.iter()
		.filter_map(|tag| lower.find(tag).and_then(|start| lower[start..].find('>').map(|end| start + end + 1)))
		.min()
		.or_else(|| lower.find("<html").and_then(|start| lower[start..].find('>').map(|end| start + end + 1)))
		.unwrap_or(0);
	format!("{}{IMPORT_MAP}{}", &html[..at], &html[at..])
}

/// A file of an app that the core serves itself: TypeScript and JSX compiled, a page given the
/// import map, anything else as it is (D.14). ZimmoCanvas's own apps are served as built.
async fn app_file(core: &Arc<Core>, name: &str, found: &FilePath, wanted: &str, headers: &HeaderMap) -> Response {
	let own = apps::manifest(core, name).is_some_and(|m| m["builtin"] == true);
	if !own && compile::compiles(wanted) {
		return match tokio::fs::read_to_string(found).await {
			Ok(source) => bytes(core.compile.module(&source, &format!("{name}/{wanted}")).into_bytes(), "text/javascript; charset=utf-8", headers),
			Err(_) => not_found("That file"),
		};
	}
	if !own && (wanted.ends_with(".html") || wanted.ends_with(".htm")) {
		return match tokio::fs::read_to_string(found).await {
			Ok(html) => bytes(with_import_map(&html).into_bytes(), "text/html; charset=utf-8", headers),
			Err(_) => not_found("That file"),
		};
	}
	file(found, headers).await
}

/// The kits every app may use, built with the page: /zimmo/kit.js and /zimmo/kit.css (D.14), and
/// the agent kit, /zimmo/agents.js and /zimmo/agents.css (D.17).
async fn kit(State(core): Shared, Path(name): Path<String>, headers: HeaderMap) -> Response {
	if !matches!(name.as_str(), "kit.js" | "kit.css" | "agents.js" | "agents.css") {
		return not_found("That part of the kit");
	}
	file(&core.options.install.join("shell").join("kit").join(&name), &headers).await
}

/// Passes a request on to a server app and its answer back, body by body as it streams.
async fn proxy(core: &Arc<Core>, name: &str, path: &str, request: Request) -> Response {
	let port = match core.apps.port(core, name).await {
		Ok(port) => port,
		Err(error) => return (StatusCode::BAD_GATEWAY, error.message).into_response(),
	};
	let query = request.uri().query().map(|q| format!("?{q}")).unwrap_or_default();
	let target = format!("http://127.0.0.1:{port}/{path}{query}");
	let (parts, body) = request.into_parts();
	let mut passed = core.http.request(parts.method, &target);
	for (key, value) in
		parts.headers.iter().filter(|(key, _)| !matches!(key.as_str(), "host" | "connection" | "content-length" | "transfer-encoding" | "upgrade"))
	{
		passed = passed.header(key, value);
	}
	let answered = passed.body(reqwest::Body::wrap_stream(body.into_data_stream())).send().await;
	match answered {
		Ok(answer) => {
			let mut response = Response::builder().status(answer.status());
			for (key, value) in answer.headers().iter().filter(|(key, _)| !matches!(key.as_str(), "connection" | "transfer-encoding" | "content-length")) {
				response = response.header(key, value);
			}
			response.body(Body::from_stream(answer.bytes_stream())).unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
		}
		Err(error) => (StatusCode::BAD_GATEWAY, format!("{name} did not answer: {error}")).into_response(),
	}
}

/// Joins a page's WebSocket to a server app's own. Each message is sent on before the next is
/// read, so neither side can pile up what the other has not taken; when either closes, both do.
async fn pipe(page: axum::extract::ws::WebSocket, address: String) {
	use axum::extract::ws::Message as Ours;
	use futures_util::{SinkExt, StreamExt};
	use tokio_tungstenite::tungstenite::Message as Theirs;
	let Ok((app, _)) = tokio_tungstenite::connect_async(&address).await else { return };
	let (mut to_page, mut from_page) = page.split();
	let (mut to_app, mut from_app) = app.split();
	loop {
		tokio::select! {
			said = from_page.next() => {
				let passed = match said {
					Some(Ok(Ours::Text(text))) => to_app.send(Theirs::Text(text.as_str().into())).await,
					Some(Ok(Ours::Binary(bytes))) => to_app.send(Theirs::Binary(bytes)).await,
					Some(Ok(Ours::Ping(bytes))) => to_app.send(Theirs::Ping(bytes)).await,
					Some(Ok(Ours::Pong(bytes))) => to_app.send(Theirs::Pong(bytes)).await,
					_ => break,
				};
				if passed.is_err() {
					break;
				}
			}
			said = from_app.next() => {
				let passed = match said {
					Some(Ok(Theirs::Text(text))) => to_page.send(Ours::Text(text.as_str().into())).await,
					Some(Ok(Theirs::Binary(bytes))) => to_page.send(Ours::Binary(bytes)).await,
					Some(Ok(Theirs::Ping(bytes))) => to_page.send(Ours::Ping(bytes)).await,
					Some(Ok(Theirs::Pong(bytes))) => to_page.send(Ours::Pong(bytes)).await,
					_ => break,
				};
				if passed.is_err() {
					break;
				}
			}
		}
	}
	let _ = to_app.close().await;
	let _ = to_page.close().await;
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn an_app_page_gets_the_import_map_first_in_its_head() {
		let page =
			with_import_map("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><script src=\"/zimmo.js\"></script></head><body></body></html>");
		let map = page.find("type=\"importmap\"").expect("a map");
		assert!(map < page.find("/zimmo.js").unwrap() && map > page.find("<head>").unwrap(), "{page}");
		assert!(page.contains("\"zimmo/kit\":\"/zimmo/kit.js\""));
		assert!(page.contains("\"zimmo/agents\":\"/zimmo/agents.js\""));
		// a page with no head still gets it before anything else, and a page mapping the kit itself is left alone
		assert!(with_import_map("<script type=module src=main.ts></script>").starts_with("<script type=\"importmap\">"));
		let own = "<head><script type=\"importmap\">{\"imports\":{\"zimmo/kit\":\"./kit.js\"}}</script></head>";
		assert_eq!(with_import_map(own), own);
	}

	#[test]
	fn a_path_never_leaves_its_folder() {
		let folder = FilePath::new("/deck/assets");
		assert_eq!(inside(folder, "launch/logo.png"), Some(PathBuf::from("/deck/assets/launch/logo.png")));
		assert_eq!(inside(folder, "a%20b.png"), Some(PathBuf::from("/deck/assets/a b.png")));
		assert_eq!(inside(folder, "../deck.json"), None);
		assert_eq!(inside(folder, "x/%2e%2e/y"), None);
		assert_eq!(inside(folder, ".zc/keys/a"), None);
	}
}
