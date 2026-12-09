//! One page's end of the WebSocket (spec A.4): calls answered by id, events, watches, and canvas
//! changes as binary Loro updates.
//!
//! ```text
//! → { "type": "hello", "version": 1, "session": "…", "lastSeq": 4120 }
//! ← { "type": "welcome", "seq": 4120, "apiVersion": 1, "page": 7, "resumed": true }
//! → { "type": "call", "id": "c17", "name": "canvas.insert", "args": { … } }
//! ← { "type": "answer", "id": "c17", "ok": true, "value": { … } }
//! → { "type": "watch", "id": "w3", "url": "#canvas/launch-plan", "version": "<base64 version vector>" }
//! ← { "type": "event", "seq": 4121, "name": "agent.event", "data": { … } }
//! ⇄ binary: [1 byte kind][2 bytes length][canvas name][Loro update bytes]
//! ```

use crate::api::{self, ApiError, Audience, Caller, Who};
use crate::events::Event;
use crate::sockets::{Outgoing, UPDATE, frame, unframe};
use crate::urls::Url;
use crate::{Core, now};
use axum::extract::ws::{Message, WebSocket};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::sync::watch;

/// How long a call's answer is kept, so a call sent again after a reconnect does not run twice.
const ANSWERS_KEPT: u64 = 60_000;

/// A ping this often keeps the connection open through anything between page and core.
const PING: Duration = Duration::from_secs(15);

/// The answers to recent calls, by the caller's session and the call's id.
#[derive(Default)]
pub struct Answers {
	/// Each with when it was asked. The channel holds the answer once there is one.
	kept: Mutex<HashMap<String, (u64, watch::Receiver<Option<String>>)>>,
}

impl Answers {
	/// The answer being worked out or already known for a call, or a place to put it.
	fn claim(&self, key: &str) -> Result<watch::Receiver<Option<String>>, watch::Sender<Option<String>>> {
		let mut kept = self.kept.lock();
		kept.retain(|_, (asked, answer)| now().saturating_sub(*asked) < ANSWERS_KEPT || answer.borrow().is_none());
		if let Some((_, known)) = kept.get(key) {
			return Ok(known.clone());
		}
		let (sender, receiver) = watch::channel(None);
		kept.insert(key.to_string(), (now(), receiver));
		Err(sender)
	}
}

/// True when an event is for this page: everyone's, the person's, or about something it watches.
fn hears(event: &Event, watches: &HashSet<String>) -> bool {
	match api::event(event.name).map(|info| info.audience) {
		Some(Audience::Watchers) => event.about.as_ref().is_some_and(|about| watches.contains(about)),
		Some(_) => true,
		None => false,
	}
}

fn event_text(event: &Event) -> String {
	json!({ "type": "event", "seq": event.seq, "name": event.name, "data": event.data, "about": event.about, "time": event.time }).to_string()
}

/// Serves one connection until it closes. `key` is what the connection showed to say who it is (a
/// server app's or an agent's key); a page shows none and is the person.
pub async fn serve(core: Arc<Core>, socket: WebSocket, key: Option<String>) {
	let (page, mut outgoing, unread) = core.sockets.add();
	let (mut sink, mut stream) = socket.split();
	let watches: Arc<Mutex<HashSet<String>>> = Arc::default();
	let who = key.as_deref().and_then(|key| core.keys.who(key)).unwrap_or_else(|| core.person());

	// what goes to the page: answers and updates queued for it, events it hears, and pings
	let mut heard = core.events.listen();
	let (writer_core, writer_watches) = (core.clone(), watches.clone());
	let writer = tokio::spawn(async move {
		let mut ping = tokio::time::interval(PING);
		ping.tick().await;
		loop {
			let message = tokio::select! {
				queued = outgoing.recv() => match queued {
					Some(Outgoing::Text(text)) => {
						unread.fetch_sub(text.len(), Ordering::SeqCst);
						Message::Text(text.into())
					}
					Some(Outgoing::Binary(bytes)) => {
						unread.fetch_sub(bytes.len(), Ordering::SeqCst);
						Message::Binary(bytes.into())
					}
					Some(Outgoing::Close) | None => break,
				},
				event = heard.recv() => match event {
					Ok(event) if hears(&event, &writer_watches.lock()) => Message::Text(event_text(&event).into()),
					Ok(_) => continue,
					// this page fell too far behind the events: it reconnects and reads again
					Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => break,
					Err(_) => break,
				},
				_ = ping.tick() => Message::Ping(Vec::new().into()),
			};
			if sink.send(message).await.is_err() {
				break;
			}
		}
		let _ = sink.close().await;
		writer_core.sockets.remove(page);
	});

	let mut session = format!("page-{page}");
	while let Some(Ok(message)) = stream.next().await {
		match message {
			Message::Text(text) => {
				let Ok(said) = serde_json::from_str::<Value>(text.as_str()) else { continue };
				match said["type"].as_str().unwrap_or_default() {
					"hello" => {
						if let Some(named) = said["session"].as_str().filter(|s| !s.is_empty()) {
							session = named.to_string();
						}
						// what it missed while away, when the core still remembers that far back
						let missed = said["lastSeq"].as_u64().map(|seq| core.events.since(seq));
						let resumed = !matches!(missed, Some(None));
						core.sockets.send(page, Outgoing::Text(json!({ "type": "welcome", "seq": core.events.seq(), "apiVersion": api::VERSION, "page": page, "resumed": resumed, "person": core.options.person }).to_string()));
						for event in missed.flatten().into_iter().flatten().filter(|event| hears(event, &watches.lock())) {
							core.sockets.send(page, Outgoing::Text(event_text(&event)));
						}
					}
					"call" => call(&core, page, &session, &who, said),
					"watch" => {
						let answer = watch_url(&core, page, &watches, &said);
						core.sockets.send(page, Outgoing::Text(answer_text(&said["id"], answer)));
					}
					"unwatch" => {
						let url = said["url"].as_str().unwrap_or_default();
						watches.lock().remove(url);
						if let Url::Canvas(name) = Url::parse(url) {
							core.canvases.unwatch(page, Some(&name));
						}
					}
					_ => {}
				}
			}
			// the page's own changes to a canvas, as its engine made them
			Message::Binary(bytes) => {
				if let Some((UPDATE, canvas, update)) = unframe(&bytes) {
					if let Err(error) = core.canvases.import(&core, canvas, update, page) {
						core.sockets.send(
							page,
							Outgoing::Text(
								json!({ "type": "refused", "canvas": canvas, "error": { "code": error.code, "message": error.message } }).to_string(),
							),
						);
					}
				}
			}
			Message::Close(_) => break,
			_ => {}
		}
	}
	core.sockets.send(page, Outgoing::Close);
	core.sockets.remove(page);
	core.canvases.unwatch(page, None);
	core.exposures.page_gone(&core, page);
	let _ = writer.await;
}

fn answer_text(id: &Value, answer: Result<Value, ApiError>) -> String {
	match answer {
		Ok(value) => json!({ "type": "answer", "id": id, "ok": true, "value": value }),
		Err(error) => json!({ "type": "answer", "id": id, "ok": false, "error": { "code": error.code, "message": error.message } }),
	}
	.to_string()
}

/// Runs a call and answers it by id. A call whose id this session already sent is not run again:
/// it gets the answer the first one got, or will get.
fn call(core: &Arc<Core>, page: u64, session: &str, who: &Caller, said: Value) {
	let id = said["id"].clone();
	let key = format!("{session}:{id}");
	// a card's or an app's call says so through its bridge (A.3); otherwise it is the connection's own
	let mut caller = match (said["caller"]["kind"].as_str(), said["caller"]["url"].as_str()) {
		(Some("card"), Some(url)) if who.kind == Who::Person => Caller::card(url, who.id.clone()),
		(Some("app"), Some(url)) if who.kind == Who::Person => Caller::app(url, who.id.clone()),
		_ => who.clone(),
	};
	if caller.kind == Who::Agent {
		caller.turn = core.agents.turn_of(caller.id.as_deref().unwrap_or_default());
	}
	caller.page = Some(page);
	let core = core.clone();
	tokio::spawn(async move {
		let text = match core.answers.claim(&key) {
			Ok(mut known) => {
				let waited = known.wait_for(Option::is_some).await.ok().and_then(|answer| answer.clone());
				waited.unwrap_or_else(|| answer_text(&id, Err(ApiError::failed("the call was lost"))))
			}
			Err(place) => {
				let name = said["name"].as_str().unwrap_or_default().to_string();
				let args = said.get("args").cloned().filter(|args| !args.is_null()).unwrap_or_else(|| json!({}));
				let text = answer_text(&id, core.call(&name, args, caller).await);
				let _ = place.send(Some(text.clone()));
				text
			}
		};
		core.sockets.send(page, Outgoing::Text(text));
	});
}

/// Starts following a URL. For a canvas the page says which changes it already has, and gets the
/// rest as one binary frame before this is answered.
fn watch_url(core: &Arc<Core>, page: u64, watches: &Mutex<HashSet<String>>, said: &Value) -> Result<Value, ApiError> {
	let url = said["url"].as_str().unwrap_or_default();
	let parsed = Url::parse(url);
	if matches!(parsed, Url::Relative(_) | Url::Outside(_)) {
		return Err(ApiError::bad_args(format!("{url} is not something to watch: a deck URL is")));
	}
	watches.lock().insert(url.to_string());
	if let Url::Canvas(name) = parsed {
		let has = said["version"]
			.as_str()
			.filter(|v| !v.is_empty())
			.map(|v| base64::engine::general_purpose::STANDARD.decode(v).map_err(|_| ApiError::bad_args("version is the base64 of the page's version vector")));
		let has = has.transpose()?;
		let missing = core.canvases.watch(core, &name, page, has.as_deref())?;
		core.sockets.send(page, Outgoing::Binary(frame(UPDATE, &name, &missing)));
	}
	Ok(json!({ "seq": core.events.seq() }))
}
