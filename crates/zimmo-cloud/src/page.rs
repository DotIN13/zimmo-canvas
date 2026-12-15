//! One page's socket on the cloud (spec C.9): the person's deck drawn and edited in a browser.
//!
//! The socket is the one a machine's core serves its shell (spec A.4), in the same shapes, from
//! the same code (`zimmo_logic::page`): a stage in a page cannot tell which holds its canvas.
//! What is the cloud's own is here: a page is known by its account's cookie, it is one more
//! listener in its deck's room, and the calls it may make are the few the cloud can answer.
//!
//! ```text
//! → hello                     ← welcome { page, person, place: "cloud-own", deck }
//! → watch #canvas/<name>      ← binary: what the page lacks of it, then each change of it
//! ⇄ binary                    a page's own change is merged, written, numbered and passed on
//!                             as a machine's push is; one not taken is answered `refused`
//! → call                      the calls the API marks as the cloud's (reading a canvas, making,
//!                             renaming and trashing one, a link's target); any other is `machine-only`
//! ← event                     canvas.changed, deck.changed
//! ```
//!
//! A change to a canvas is the page's own: the cloud merges and passes it on. What a call changes
//! (a canvas made, renamed, put in the trash) the cloud writes by the deck's rules, in the person's name.

use crate::accounts::Account;
use crate::deck::Refusal;
use crate::rooms::Room;
use crate::{Cloud, now};
use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::atomic::Ordering;
use std::sync::{Arc, OnceLock};
use zimmo_logic::deck::{self, history_of};
use zimmo_logic::page::{self, Answers, Claim, Outgoing, PING, Problem, Said, UPDATE, frame, unframe};
use zimmo_sync::Why;

/// The place a person's own deck is in, on the cloud (rules/places.json).
pub const OWN: &str = "cloud-own";

/// The API schema, as the cloud reads it: its version, and the calls it marks as the cloud's.
struct Schema {
	version: u64,
	served: HashSet<String>,
}

fn schema() -> &'static Schema {
	static SCHEMA: OnceLock<Schema> = OnceLock::new();
	SCHEMA.get_or_init(|| {
		let api: Value = serde_json::from_str(include_str!("../../../api/zimmo.api.json")).expect("api/zimmo.api.json reads as the API schema");
		let served = api["calls"].as_object().into_iter().flatten().filter(|(_, call)| call["cloud"] == true).map(|(name, _)| name.clone()).collect();
		Schema { version: api["version"].as_u64().unwrap_or(1), served }
	})
}

/// The calls the API schema marks as answered by the cloud.
pub fn served() -> &'static HashSet<String> {
	&schema().served
}

impl From<Refusal> for Problem {
	fn from(refusal: Refusal) -> Problem {
		let code = match refusal.why {
			Why::Missing => "not-found",
			Why::Large | Why::Limit => "too-large",
			Why::Name => "bad-args",
			Why::Taken => "taken",
			_ => "failed",
		};
		Problem::new(code, refusal.text)
	}
}

fn missing(what: impl std::fmt::Display) -> Problem {
	Problem::new("not-found", format!("There is no {what}"))
}

/// A page that has one canvas of someone else's deck: its owner shared it to be edited together
/// with the people they named (spec C.9). It is a listener in the owner's deck's room that may
/// follow and change that one canvas, and is told nothing of the rest.
pub struct Guest {
	/// The share that lets it in.
	pub share: String,
	/// The account whose deck holds the canvas.
	pub owner: String,
	/// The canvas's name in that deck.
	pub canvas: String,
	pub title: String,
	/// The owner's name, as the share says it.
	pub owner_name: String,
}

/// The place a guest's canvas opens in (rules/places.json): edited, with no Home and no deck around it.
pub const EDIT: &str = "cloud-edit";

/// True while a guest may still edit: the share is there, not taken down, and still names them.
fn still_in(cloud: &Cloud, guest: &Guest, account: &Account) -> bool {
	!cloud.shares.is_down(&guest.share)
		&& cloud.shares.record(&guest.share).is_some_and(|record| {
			record["canvas"] == guest.canvas.as_str() && crate::shares::Shares::may_edit(&record, Some(&account.email), Some(&account.id))
		})
}

/// A call from a guest's page: what the one canvas needs, and nothing of the deck it is in.
fn guest_call(room: Option<&Mutex<Room>>, guest: &Guest, name: &str, args: &Value, person: &str, caller: &Value) -> Result<Value, Problem> {
	let only = || Problem::new("not-shared", "Only this canvas is shared with you");
	match name {
		"canvas.list" => Ok(Value::Array(
			call(room, name, args, person, caller)?
				.as_array()
				.into_iter()
				.flatten()
				.filter(|canvas| canvas["name"] == guest.canvas.as_str())
				// which group its owner keeps it in on Home is the owner's
				.map(|canvas| json!({ "name": canvas["name"], "title": canvas["title"], "items": canvas["items"] }))
				.collect(),
		)),
		"canvas.read" if args["canvas"] == guest.canvas.as_str() => call(room, name, args, person, caller),
		// a link inside the canvas is looked up; one that leads elsewhere in the owner's deck is not this page's to ask about
		"link.resolve" => match args["url"].as_str() {
			Some(url) if url == format!("#canvas/{}", guest.canvas) || url.starts_with(&format!("#item/{}/", guest.canvas)) => {
				call(room, name, args, person, caller)
			}
			_ => Ok(json!({ "exists": true, "kind": "elsewhere" })),
		},
		"presence.set" => Ok(Value::Null),
		_ => Err(only()),
	}
}

/// The name a person goes by where others see it: their account's name, or the part of their address before the @.
fn shown_name(account: &Account) -> String {
	if account.name.trim().is_empty() { account.email.split('@').next().unwrap_or_default().to_string() } else { account.name.clone() }
}

/// Serves one page until its socket closes: a page of the person's own deck, or a guest's on one
/// canvas of someone else's.
pub async fn serve(cloud: Arc<Cloud>, socket: WebSocket, account: Account, guest: Option<Guest>) {
	let pages = cloud.rooms.pages().clone();
	let (page, mut outgoing, unread) = pages.add();
	let (mut sink, mut stream) = socket.split();
	let line = cloud.rooms.next_line();
	let guest = guest.map(Arc::new);
	// the account's one deck, once a machine has synced it; until then the page shows there is none.
	// A guest's page is in the deck of the canvas's owner.
	let holder = guest.as_ref().map(|guest| guest.owner.clone()).unwrap_or_else(|| account.id.clone());
	let kept = cloud.accounts.deck_of(&holder);
	let room = match &kept {
		Some(kept) => {
			let (cloud, holder, deck) = (cloud.clone(), holder.clone(), kept.id.clone());
			// opening a room reads the disk: done away from the threads that serve sockets
			let room = tokio::task::spawn_blocking(move || cloud.rooms.room(&holder, &deck).ok()).await.ok().flatten();
			if let Some(room) = &room {
				room.lock().join_page(line, page, &shown_name(&account), guest.as_ref().map(|guest| history_of(&guest.canvas)));
			}
			room
		}
		None => None,
	};

	// what goes to the page: answers, updates and events queued for it, and pings
	let writer_pages = pages.clone();
	let writer = tokio::spawn(async move {
		let mut ping = tokio::time::interval(PING);
		ping.tick().await;
		loop {
			let message = tokio::select! {
				queued = outgoing.recv() => match queued {
					Some(queued @ (Outgoing::Text(_) | Outgoing::Binary(_))) => {
						unread.fetch_sub(queued.size(), Ordering::SeqCst);
						match queued {
							Outgoing::Text(text) => Message::Text(text.into()),
							Outgoing::Binary(bytes) => Message::Binary(bytes.into()),
							Outgoing::Close => break,
						}
					}
					Some(Outgoing::Close) | None => break,
				},
				_ = ping.tick() => Message::Ping(Vec::new().into()),
			};
			if sink.send(message).await.is_err() {
				break;
			}
		}
		let _ = sink.close().await;
		writer_pages.remove(page);
	});

	let mut session = format!("page-{page}");
	while let Some(Ok(message)) = stream.next().await {
		// a guest whose share was stopped, or who is named on it no longer, is told so and let go:
		// its page says where it is every few seconds, so it hears of it soon
		if matches!(message, Message::Text(_) | Message::Binary(_)) && guest.as_ref().is_some_and(|guest| !still_in(&cloud, guest, &account)) {
			let canvas = guest.as_ref().map(|guest| guest.canvas.clone()).unwrap_or_default();
			pages.send(page, Outgoing::Text(page::refused(&canvas, &Problem::new("not-shared", "This canvas is no longer shared with you"))));
			break;
		}
		match message {
			Message::Text(text) => match Said::read(text.as_str()) {
				Some(Said::Hello { session: named, .. }) => {
					if let Some(named) = named {
						session = named;
					}
					// the cloud keeps no events to send again: a page that was away reads what it shows again
					let more = match &guest {
						Some(guest) => {
							json!({ "person": shown_name(&account), "place": EDIT, "deck": null, "canvas": guest.canvas, "title": guest.title, "owner": guest.owner_name })
						}
						None => json!({ "person": account.name, "place": OWN, "deck": kept.as_ref().map(|kept| kept.name.clone()) }),
					};
					pages.send(page, Outgoing::Text(page::welcome(0, schema().version, page, false, more)));
				}
				Some(Said::Call { id, name, args, caller }) => {
					// where the person is at work: said to the others on the canvas, by this page's place in the room
					if name == "presence.set"
						&& let Some(room) = &room
					{
						room.lock().page_presence(line, &args, now());
					}
					let key = Answers::key(&format!("{}:{session}", account.id), &id);
					let (cloud, room, pages, person, guest) = (cloud.clone(), room.clone(), pages.clone(), shown_name(&account), guest.clone());
					tokio::spawn(async move {
						let text = match cloud.answers.claim(&key, now()) {
							Claim::Known(known) => page::known(known, &id).await,
							Claim::New(place) => {
								// a call a card made is the card's; any other is the person's
								let made_by = match &caller {
									Some((kind, url)) if kind == "card" => json!({ "kind": "card", "url": url }),
									_ => json!({ "kind": "person", "id": person }),
								};
								let answered = tokio::task::spawn_blocking(move || match &guest {
									Some(guest) => guest_call(room.as_deref(), guest, &name, &args, &person, &made_by),
									None => call(room.as_deref(), &name, &args, &person, &made_by),
								})
								.await;
								let text = page::answer(&id, answered.unwrap_or_else(|_| Err(Problem::new("failed", "The cloud could not answer"))));
								let _ = place.send(Some(text.clone()));
								text
							}
						};
						pages.send(page, Outgoing::Text(text));
					});
				}
				Some(Said::Watch { id, url, version }) => {
					let answer = follow(room.clone(), line, &url, version.as_deref()).await;
					let answer = answer.map(|missing| {
						// what the page lacks goes before the answer: the canvas is there when the watch is
						if let (Some(missing), Some(canvas)) = (missing, page::canvas_of(&url)) {
							pages.send(page, Outgoing::Binary(frame(UPDATE, canvas, &missing)));
						}
						json!({ "seq": 0 })
					});
					pages.send(page, Outgoing::Text(page::answer(&id, answer)));
				}
				Some(Said::Unwatch { url }) => {
					if let (Some(room), Some(canvas)) = (&room, page::canvas_of(&url)) {
						room.lock().page_unfollow(line, &history_of(canvas));
					}
				}
				None => {}
			},
			// the page's own changes to a canvas, as its engine made them: taken one at a time, in order
			Message::Binary(bytes) => {
				let Some((UPDATE, canvas, update)) = unframe(&bytes) else { continue };
				let (canvas, update) = (canvas.to_string(), update.to_vec());
				let pushed = match room.clone() {
					Some(room) => {
						let history = history_of(&canvas);
						tokio::task::spawn_blocking(move || room.lock().page_push(line, &history, &update, now()).map_err(Problem::from))
							.await
							.unwrap_or_else(|_| Err(Problem::new("failed", "The cloud could not take this change")))
					}
					None => Err(missing("deck here yet")),
				};
				if let Err(problem) = pushed {
					pages.send(page, Outgoing::Text(page::refused(&canvas, &problem)));
				}
			}
			Message::Close(_) => break,
			_ => {}
		}
		// a page too slow to follow was let go by its room: it reconnects and catches up by version
		if room.as_ref().is_some_and(|room| !room.lock().listens(line)) {
			break;
		}
	}
	if let Some(room) = &room {
		room.lock().leave(line);
	}
	pages.send(page, Outgoing::Close);
	pages.remove(page);
	let _ = writer.await;
}

/// Starts following a URL. For a canvas the answer is what the page lacks of it, by the version
/// it says it holds; any other URL is followed without a word, since the cloud says nothing of it.
async fn follow(room: Option<Arc<Mutex<Room>>>, line: u64, url: &str, version: Option<&str>) -> Result<Option<Vec<u8>>, Problem> {
	if !url.starts_with('#') {
		return Err(Problem::new("bad-args", format!("{url} is not something to watch: a deck URL is")));
	}
	let Some(canvas) = page::canvas_of(url) else { return Ok(None) };
	let has = page::held(version)?;
	let Some(room) = room else { return Err(missing("deck here yet")) };
	let history = history_of(canvas);
	let missing = tokio::task::spawn_blocking(move || room.lock().page_follow(line, &history, has.as_deref())).await;
	missing.unwrap_or_else(|_| Err(Refusal { why: Why::Trouble, text: "The cloud could not read this canvas".into() })).map(Some).map_err(Problem::from)
}

/// Answers one call of the API, with the arguments and the answer it has on a machine. Only the
/// calls the schema marks as the cloud's are answered; any other needs a machine, and says so.
pub fn call(room: Option<&Mutex<Room>>, name: &str, args: &Value, person: &str, caller: &Value) -> Result<Value, Problem> {
	if !served().contains(name) {
		return Err(Problem::new("machine-only", "This needs one of your machines"));
	}
	let word = |key: &str| args[key].as_str().ok_or_else(|| Problem::new("bad-args", format!("{name} takes {key}")));
	// an account no machine has synced holds nothing yet
	let Some(room) = room else {
		return match name {
			"canvas.list" => Ok(json!([])),
			"link.resolve" => Ok(json!({ "exists": false, "reason": "missing" })),
			_ => Err(missing("deck here yet")),
		};
	};
	let mut room = room.lock();
	match name {
		"canvas.list" => Ok(Value::Array(room.deck().canvases()?)),
		"canvas.read" => {
			let canvas = word("canvas")?;
			let pen = room.deck().pen(&history_of(canvas))?.ok_or_else(|| missing(format!("canvas called {canvas}")))?;
			let item = match args["item"].as_str() {
				Some(id) => deck::find(&pen, id).ok_or_else(|| missing(format!("item {id} on {canvas}")))?,
				None => &pen,
			};
			Ok(args["depth"].as_u64().map(|depth| deck::to_depth(item, depth)).unwrap_or_else(|| item.clone()))
		}
		"link.resolve" => resolve(&mut room, word("url")?),
		// the deck's own rules, as a machine keeps them (zimmo_logic::home): the person is who did it
		"canvas.create" => {
			let made = room.make_canvas(word("title")?, args["group"].as_str(), person, now())?;
			listed(&mut room, &made)
		}
		"canvas.rename" => {
			let canvas = word("canvas")?;
			room.rename_canvas(canvas, word("title")?, person, now())?;
			listed(&mut room, canvas)
		}
		"canvas.remove" => {
			// canvas.delete takes an item off a canvas; this trashes the whole canvas, so a call naming an item is a slip
			if let Some(item) = args["item"].as_str() {
				return Err(Problem::new("bad-args", format!("canvas.remove trashes the whole canvas; to take the item {item} off it, change the canvas")));
			}
			room.trash_canvas(word("canvas")?, person, now())?;
			Ok(Value::Null)
		}
		"canvas.untrash" => {
			let canvas = word("canvas")?;
			room.untrash_canvas(canvas, person, now())?;
			listed(&mut room, canvas)
		}
		// a card the page runs (spec C.9): read from the deck, its state kept by the rule a machine keeps
		"card.read" => {
			if args.get("version").is_some_and(|version| !version.is_null()) {
				return Err(Problem::new("machine-only", "A card's earlier versions are read on one of your machines"));
			}
			Ok(room.card_read(&card_in(word("url")?)?)?)
		}
		"state.read" => {
			let state = room.card_read(&card_in(word("url")?)?)?["state"].take();
			Ok(match args["pointer"].as_str() {
				Some(pointer) => state.pointer(pointer).cloned().unwrap_or(Value::Null),
				None => state,
			})
		}
		"state.set" => {
			let value = args.get("value").cloned().ok_or_else(|| Problem::new("bad-args", "state.set takes value"))?;
			room.set_state(&card_in(word("url")?)?, word("key")?, Some(value), caller.clone(), now())?;
			Ok(Value::Null)
		}
		"state.delete" => {
			room.set_state(&card_in(word("url")?)?, word("key")?, None, caller.clone(), now())?;
			Ok(Value::Null)
		}
		// what a running card says of itself is for agents and the inspector, which are on machines: heard, and kept by nobody here
		"exposure.report" | "card.started" => Ok(Value::Null),
		// where the person is at work is said to the others by the page's own place in the room (serve)
		"presence.set" => Ok(Value::Null),
		_ => Err(Problem::new("machine-only", "This needs one of your machines")),
	}
}

/// The card a URL names: `#card/<name>`, and nothing under it. An app, or one instance of a card
/// or an app (D.12), runs on a machine.
fn card_in(url: &str) -> Result<String, Problem> {
	match url.strip_prefix("#card/") {
		Some(name) if !name.is_empty() && !name.contains('/') => Ok(percent_decoded(name)),
		_ => Err(Problem::new("machine-only", "This needs one of your machines")),
	}
}

/// One canvas as `canvas.list` answers it.
fn listed(room: &mut Room, canvas: &str) -> Result<Value, Problem> {
	room.deck().canvases()?.into_iter().find(|listed| listed["name"] == canvas).ok_or_else(|| missing(format!("canvas called {canvas}")))
}

/// What a URL points at, and whether it is still there, as far as the cloud holds it: canvases
/// and their items, cards, and the files its projects name.
fn resolve(room: &mut Room, url: &str) -> Result<Value, Problem> {
	let gone = |kind: &str| json!({ "exists": false, "kind": kind, "reason": "missing" });
	let decoded = |part: &str| percent_decoded(part);
	let Some(rest) = url.strip_prefix('#') else { return Ok(json!({ "exists": true, "kind": "web" })) };
	let (kind, rest) = rest.split_once('/').unwrap_or((rest, ""));
	Ok(match kind {
		"canvas" => {
			let name = decoded(rest);
			if name == deck::HOME {
				return Ok(json!({ "exists": true, "kind": "canvas", "title": "Home" }));
			}
			match room.deck().canvases()?.into_iter().find(|canvas| canvas["name"] == name.as_str()) {
				Some(canvas) => json!({ "exists": true, "kind": "canvas", "title": canvas["title"] }),
				None => gone("canvas"),
			}
		}
		"item" => {
			let Some((canvas, id)) = rest.split_once('/') else { return Ok(gone("item")) };
			let (canvas, id) = (decoded(canvas), decoded(id));
			let Some(pen) = room.deck().pen(&history_of(&canvas))? else { return Ok(gone("item")) };
			match deck::find(&pen, &id) {
				Some(item) => {
					let number = |key: &str| item[key].as_f64();
					let mut found = json!({ "exists": true, "kind": "item", "title": deck::title_of(item), "canvas": canvas, "type": item["type"] });
					if let (Some(x), Some(y)) = (number("x"), number("y")) {
						found["box"] = json!({ "x": x, "y": y, "width": number("width").unwrap_or(0.0), "height": number("height").unwrap_or(0.0) });
					}
					found
				}
				None => gone("item"),
			}
		}
		"card" => {
			// a card with an instance says what it is opened on after a question mark
			let name = decoded(rest.split('?').next().unwrap_or(rest));
			if room.deck().holds(&format!("card/{name}")) { json!({ "exists": true, "kind": "card", "title": name }) } else { gone("card") }
		}
		"asset" => {
			let (project, path) = rest.split_once('/').unwrap_or((rest, ""));
			match room.deck().file(&decoded(project), &decoded(path))? {
				Some(_) => json!({ "exists": true, "kind": "asset", "title": decoded(path.rsplit('/').next().unwrap_or(path)) }),
				None => gone("asset"),
			}
		}
		// what only a machine keeps (apps, agents, a state's value): not judged here, so not drawn as broken
		other => json!({ "exists": true, "kind": other }),
	})
}

/// A URL's part with its percent escapes read; as written when they do not read as words.
pub(crate) fn percent_decoded(part: &str) -> String {
	let bytes = part.as_bytes();
	let mut out = Vec::with_capacity(bytes.len());
	let mut at = 0;
	while at < bytes.len() {
		let hex = |byte: u8| (byte as char).to_digit(16);
		if bytes[at] == b'%'
			&& at + 2 < bytes.len()
			&& let (Some(high), Some(low)) = (hex(bytes[at + 1]), hex(bytes[at + 2]))
		{
			out.push((high * 16 + low) as u8);
			at += 3;
		} else {
			out.push(bytes[at]);
			at += 1;
		}
	}
	String::from_utf8(out).unwrap_or_else(|_| part.to_string())
}

#[cfg(test)]
#[path = "page_tests.rs"]
mod tests;
