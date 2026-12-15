//! One page's end of the WebSocket (spec A.4): calls answered by id, events, watches, and canvas
//! changes as binary Loro updates.
//!
//! The socket's shapes (its frames, the words each way, an answer kept by its id) are
//! `zimmo_logic::page`, the same code Zimmo Cloud serves its own pages with (C.9). Here is what
//! is the core's own: who a page is, what a call does, which events it hears, and where a
//! canvas's changes go.

use crate::api::{self, ApiError, Audience, Caller, Who};
use crate::events::Event;
use crate::urls::Url;
use crate::{Core, now};
use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use zimmo_logic::page::{self, Answers, Claim, Outgoing, PING, Problem, Said, UPDATE, frame, unframe};

/// True when an event is for this page: everyone's, the person's, or about something it watches.
fn hears(event: &Event, watches: &HashSet<String>) -> bool {
	match api::event(event.name).map(|info| info.audience) {
		Some(Audience::Watchers) => event.about.as_ref().is_some_and(|about| watches.contains(about)),
		Some(_) => true,
		None => false,
	}
}

fn event_text(event: &Event) -> String {
	page::event(event.seq, event.name, &event.data, event.about.as_deref(), event.time)
}

impl From<ApiError> for Problem {
	fn from(error: ApiError) -> Problem {
		Problem::new(error.code, error.message)
	}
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
			Message::Text(text) => match Said::read(text.as_str()) {
				Some(Said::Hello { session: named, last_seq }) => {
					if let Some(named) = named {
						session = named;
					}
					// what it missed while away, when the core still remembers that far back
					let missed = last_seq.map(|seq| core.events.since(seq));
					let resumed = !matches!(missed, Some(None));
					core.sockets.send(
						page,
						Outgoing::Text(page::welcome(core.events.seq(), api::VERSION as u64, page, resumed, json!({ "person": core.options.person }))),
					);
					for event in missed.flatten().into_iter().flatten().filter(|event| hears(event, &watches.lock())) {
						core.sockets.send(page, Outgoing::Text(event_text(&event)));
					}
				}
				Some(Said::Call { id, name, args, caller }) => call(&core, page, &session, &who, id, name, args, caller),
				Some(Said::Watch { id, url, version }) => {
					let answer = watch_url(&core, page, &watches, &url, version.as_deref());
					core.sockets.send(page, Outgoing::Text(page::answer(&id, answer.map_err(Problem::from))));
				}
				Some(Said::Unwatch { url }) => {
					watches.lock().remove(&url);
					if let Url::Canvas(name) = Url::parse(&url) {
						core.canvases.unwatch(page, Some(&name));
					}
				}
				None => {}
			},
			// the page's own changes to a canvas, as its engine made them
			Message::Binary(bytes) => {
				if let Some((UPDATE, canvas, update)) = unframe(&bytes)
					&& let Err(error) = core.canvases.import(&core, canvas, update, Some(page))
				{
					core.sockets.send(page, Outgoing::Text(page::refused(canvas, &error.into())));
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

/// Runs a call and answers it by id. A call whose id this session already sent is not run again:
/// it gets the answer the first one got, or will get.
#[allow(clippy::too_many_arguments)]
fn call(core: &Arc<Core>, page: u64, session: &str, who: &Caller, id: Value, name: String, args: Value, speaks_for: Option<(String, String)>) {
	let key = Answers::key(session, &id);
	// a card's or an app's call says so through its bridge (A.3); otherwise it is the connection's own
	let mut caller = match speaks_for {
		Some((kind, url)) if who.kind == Who::Person && kind == "card" => Caller::card(url, who.id.clone()),
		Some((kind, url)) if who.kind == Who::Person && kind == "app" => Caller::app(url, who.id.clone()),
		_ => who.clone(),
	};
	if caller.kind == Who::Agent {
		caller.turn = core.agents.turn_of(caller.id.as_deref().unwrap_or_default());
	}
	caller.page = Some(page);
	let core = core.clone();
	tokio::spawn(async move {
		let text = match core.answers.claim(&key, now()) {
			Claim::Known(known) => page::known(known, &id).await,
			Claim::New(place) => {
				let text = page::answer(&id, core.call(&name, args, caller).await.map_err(Problem::from));
				let _ = place.send(Some(text.clone()));
				text
			}
		};
		core.sockets.send(page, Outgoing::Text(text));
	});
}

/// Starts following a URL. For a canvas the page says which changes it already has, and gets the
/// rest as one binary frame before this is answered.
fn watch_url(core: &Arc<Core>, page: u64, watches: &Mutex<HashSet<String>>, url: &str, version: Option<&str>) -> Result<Value, ApiError> {
	let parsed = Url::parse(url);
	if matches!(parsed, Url::Relative(_) | Url::Outside(_)) {
		return Err(ApiError::bad_args(format!("{url} is not something to watch: a deck URL is")));
	}
	watches.lock().insert(url.to_string());
	if let Url::Canvas(name) = parsed {
		let has = page::held(version).map_err(|problem| ApiError::bad_args(problem.message))?;
		let missing = core.canvases.watch(core, &name, page, has.as_deref())?;
		core.sockets.send(page, Outgoing::Binary(frame(UPDATE, &name, &missing)));
	}
	Ok(json!({ "seq": core.events.seq() }))
}
