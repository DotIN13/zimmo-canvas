//! What the cloud's viewer is served over HTTP (spec C.9): the page that draws and edits a deck
//! in a browser, on the same stage and with the same engine as on a machine.
//!
//! ```text
//! GET /                           the viewer, for a signed-in person when the viewer is installed
//! GET /view/<file>                the viewer's own files: its script and styles, the engine's wasm, the fonts
//! GET /ws                         the page's socket (page.rs)
//! GET /assets/<project>/<path>    a file of the account's deck by its path, as a machine's core serves it:
//!                                 the project's list names its fingerprint, and the bytes are kept by that
//! GET /cards/<name>/<part>        a part of one of the deck's own cards, at the address a machine's core
//!                                 serves it: the card host loads a card from either the same way (D.9)
//! ```
//!
//! The viewer is a folder beside the program (`--viewer`), as the shell is a folder beside the
//! core: the cloud has no engine of its own, and its server draws nothing. Started without it, the
//! cloud serves the deck as a list.
//!
//! A deck's file goes out as bytes of its kind and never as a page: HTML is answered as plain
//! text, and a picture that is a document when opened alone (SVG) runs nothing there. The one
//! thing answered as a script is a part of the person's own card, which the viewer runs in the
//! page as a machine does: a card's page is read as text and placed, and the scripts written into
//! it are asked for as files, `index.html.m<n>.js`, so the page itself never holds one.

use crate::kinds::{Whose, kind, needs_building, plain};
use crate::web::{Shared, not_signed_in, signed_in};
use crate::{Cloud, page};
use axum::Router;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use std::sync::Arc;
use zimmo_logic::page::LARGEST_MESSAGE;

/// The largest file of a deck answered whole to a page.
const LARGEST_FILE: u64 = 256 * 1024 * 1024;

/// What the viewer's page may do (spec B.10, C.9): it runs script files from the cloud's own
/// address and nothing else, so words written into a page and handlers on elements never run
/// there; it talks to the cloud alone; and it is shown inside no other page.
const POLICY: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

pub fn routes() -> Router<Arc<Cloud>> {
	Router::new()
		.route("/ws", get(socket))
		.route("/view/{*path}", get(viewer_file))
		.route("/assets/{project}/{*path}", get(asset))
		.route("/cards/{name}/{*path}", get(card_part))
}

/// The viewer's page, when the viewer is installed; None when it is not, or cannot be read.
pub async fn index(cloud: &Cloud) -> Option<Response> {
	let folder = cloud.viewer.as_ref()?;
	let html = tokio::fs::read(folder.join("index.html")).await.ok()?;
	let mut response = html.into_response();
	let headers = response.headers_mut();
	headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
	headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(POLICY));
	headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
	Some(response)
}

/// A page's socket. Who asks comes first: someone not signed in learns nothing else of it.
///
/// `?share=<id>` asks for one canvas of someone else's deck: a share of the second kind, Edit
/// together (spec C.9). It is answered only to the people the share names and its owner; anyone
/// else is told there is nothing there.
async fn socket(
	State(cloud): Shared,
	headers: HeaderMap,
	Query(asked): Query<std::collections::HashMap<String, String>>,
	upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
	let Some(account) = signed_in(&cloud, &headers) else { return not_signed_in() };
	let guest = match asked.get("share") {
		None => None,
		Some(id) => {
			let record = cloud.shares.record(id).filter(|record| {
				crate::shares::is_id(id) && !cloud.shares.is_down(id) && crate::shares::Shares::may_edit(record, Some(&account.email), Some(&account.id))
			});
			let Some(record) = record else { return StatusCode::NOT_FOUND.into_response() };
			let word = |key: &str| record[key].as_str().unwrap_or_default().to_string();
			Some(page::Guest { share: id.clone(), owner: word("account"), canvas: word("canvas"), title: word("title"), owner_name: word("owner") })
		}
	};
	let upgrade = match upgrade {
		Ok(upgrade) => upgrade,
		Err(rejection) => return rejection.into_response(),
	};
	upgrade.max_message_size(LARGEST_MESSAGE).on_upgrade(move |socket| page::serve(cloud, socket, account, guest))
}

/// One of the viewer's own files, from the folder it was built into.
async fn viewer_file(State(cloud): Shared, Path(path): Path<String>) -> Response {
	let Some(folder) = cloud.viewer.as_ref() else { return StatusCode::NOT_FOUND.into_response() };
	if !plain(&path) {
		return StatusCode::NOT_FOUND.into_response();
	}
	let Ok(bytes) = tokio::fs::read(folder.join(&path)).await else { return StatusCode::NOT_FOUND.into_response() };
	let mut response = bytes.into_response();
	let headers = response.headers_mut();
	headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind(&path, Whose::Viewer)));
	headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
	// a file the build named by its fingerprint never changes; the rest are asked for again
	let kept = if path.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
	headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(kept));
	response
}

/// Dresses a file of a deck to go out: its kind, no guessing of another, and nothing run when
/// it is opened alone.
pub(crate) fn as_file(body: impl IntoResponse, kind: &'static str) -> Response {
	let mut response = body.into_response();
	let headers = response.headers_mut();
	headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
	headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
	headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"));
	headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-cache"));
	response
}

/// A file of the signed-in account's deck, by the path a canvas names it with.
async fn asset(State(cloud): Shared, headers: HeaderMap, Path((project, path)): Path<(String, String)>) -> Response {
	let Some(account) = signed_in(&cloud, &headers) else { return not_signed_in() };
	if !plain(&project) || !plain(&path) {
		return StatusCode::NOT_FOUND.into_response();
	}
	let Some(kept) = cloud.accounts.deck_of(&account.id) else { return StatusCode::NOT_FOUND.into_response() };
	let (reads, named) = (cloud.clone(), path.clone());
	// reading a deck and a file reads the disk: done away from the threads that serve sockets
	let read = tokio::task::spawn_blocking(move || {
		let room = reads.rooms.room(&account.id, &kept.id).ok()?;
		let (fingerprint, size) = room.lock().deck().file(&project, &named).ok()??;
		if size > LARGEST_FILE {
			return None;
		}
		reads.blobs.read(&account.id, &fingerprint, 0, size).ok()
	})
	.await;
	match read {
		Ok(Some(bytes)) => as_file(bytes, kind(&path, Whose::Deck)),
		_ => StatusCode::NOT_FOUND.into_response(),
	}
}

/// A part of one of the signed-in account's own cards, as the deck holds it now.
async fn card_part(State(cloud): Shared, headers: HeaderMap, Path((name, path)): Path<(String, String)>) -> Response {
	let Some(account) = signed_in(&cloud, &headers) else { return not_signed_in() };
	if !plain(&name) || !plain(&path) {
		return StatusCode::NOT_FOUND.into_response();
	}
	// its page is text for the card host to read; its scripts and styles are what they are; a
	// part only a machine can make ready is not answered here
	if needs_building(&path) {
		return (StatusCode::NOT_FOUND, "This part is made ready on one of your machines").into_response();
	}
	let kind = kind(&path, Whose::Card);
	let Some(kept) = cloud.accounts.deck_of(&account.id) else { return StatusCode::NOT_FOUND.into_response() };
	let reads = cloud.clone();
	let read = tokio::task::spawn_blocking(move || {
		let room = reads.rooms.room(&account.id, &kept.id).ok()?;
		let mut room = room.lock();
		// the nth script written into a page, as a file of its own
		match zimmo_logic::cards::module_of(&path) {
			Some((page, nth)) => zimmo_logic::cards::module_scripts(&room.card_part(&name, page).ok()??).into_iter().nth(nth),
			None => room.card_part(&name, &path).ok()?,
		}
	})
	.await;
	let Ok(Some(text)) = read else { return StatusCode::NOT_FOUND.into_response() };
	as_file(text, kind)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_decks_page_or_script_goes_out_as_plain_text() {
		let response = as_file(b"<script>alert(1)</script>".to_vec(), kind("index.html", Whose::Deck));
		assert_eq!(response.headers()[header::CONTENT_TYPE], "text/plain; charset=utf-8");
		assert_eq!(response.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
		let policy = response.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
		assert!(policy.starts_with("default-src 'none'") && !policy.contains("script-src") && !policy.contains("sandbox"), "{policy}");
	}
}
