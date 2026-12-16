//! The line to the deck's cell (spec B.7): one WebSocket, kept up for as long as sync is on and
//! this machine is signed in.
//!
//! Joined, the machine says how far it has the deck's changes and is sent the rest, in order;
//! each is taken into the history it is for. When it has caught up, every history is asked
//! whether it holds anything the cloud has not confirmed, and what does is pushed. From then on
//! a history touched on this machine is pushed once it has rested a moment, and what other
//! machines change arrives as it happens.
//!
//! When the line goes down nothing is lost and nothing waits on it: the deck goes on working,
//! and the line is tried again, a little later each time. What was in the air is sent again,
//! which the cell merges to nothing if it had arrived.

use super::{Phase, histories};
use crate::{Core, now};
use futures_util::{SinkExt, StreamExt};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use zimmo_history::replica::{reach_of, related};
use zimmo_sync::message::Framed;
use zimmo_sync::{Change, FromCell, Kind, ToCell, Why, rules};

type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// How a spell on the line ended.
enum Ended {
	/// Sync was switched off, signed out or pointed elsewhere: look again at what is wanted.
	Stopped,
	/// The line went down or never came up: try again later.
	Lost(String),
	/// The cloud will not have this machine or this deck: trying again alone would not help.
	Refused(String),
	/// The deck this machine named is not the account's: the cloud is asked which is, and that
	/// one is joined, at once.
	OtherDeck,
}

/// Starts the task that keeps the line. It sleeps until sync is on and signed in.
pub fn start(core: Arc<Core>) {
	tokio::spawn(async move {
		let rule = &rules().line;
		let mut wait = rule.retry_first;
		// how many times in a row the cloud said the deck named was not the account's
		let mut other_decks = 0;
		loop {
			let Some((cloud, key, deck)) = core.sync.ready(&core) else {
				core.sync.set_phase(&core, Phase::Idle);
				core.sync.wake.notified().await;
				continue;
			};
			core.sync.set_phase(&core, Phase::Joining);
			// an account has one deck: which it is is asked of the cloud before the first Hello
			let ended = if core.sync.ask_deck.load(Ordering::SeqCst) {
				match super::claim(&core, &cloud, &key).await {
					Ok(deck) => follow(&core, &cloud, &key, &deck, &mut wait).await,
					Err(super::NoDeck::Lost(why)) => Ended::Lost(why),
					Err(super::NoDeck::Refused(why)) => Ended::Refused(why),
				}
			} else {
				follow(&core, &cloud, &key, &deck, &mut wait).await
			};
			let ended = match ended {
				Ended::OtherDeck if other_decks < 2 => {
					other_decks += 1;
					core.sync.ask_deck.store(true, Ordering::SeqCst);
					continue;
				}
				Ended::OtherDeck => Ended::Refused("The cloud keeps another deck for this account than the one it names. Sign in again".into()),
				other => {
					other_decks = 0;
					other
				}
			};
			match ended {
				Ended::OtherDeck => {}
				Ended::Stopped => wait = rule.retry_first,
				Ended::Lost(why) => {
					// said once, when the line first goes down, not at every try
					if wait == rule.retry_first {
						eprintln!("zimmod: the line to the cloud is down: {why}");
					}
					core.sync.ledger.lock().lost();
					core.sync.set_phase(&core, Phase::Offline);
					tokio::select! {
						() = tokio::time::sleep(Duration::from_millis(wait)) => {}
						() = core.sync.wake.notified() => {}
					}
					wait = (wait * 2).min(rule.retry_most);
				}
				Ended::Refused(why) => {
					core.sync.ledger.lock().lost();
					core.sync.problem(&core, why);
					core.sync.set_phase(&core, Phase::Offline);
					// until the person changes something, and a long while otherwise
					tokio::select! {
						() = tokio::time::sleep(Duration::from_millis(rule.retry_most)) => {}
						() = core.sync.wake.notified() => {}
					}
				}
			}
		}
	});
}

/// One spell on the line: joins and follows until it ends.
async fn follow(core: &Arc<Core>, cloud: &str, key: &str, deck: &str, wait: &mut u64) -> Ended {
	let address = format!("{}/line", cloud.replacen("http", "ws", 1));
	let mut request = match address.as_str().into_client_request() {
		Ok(request) => request,
		Err(e) => return Ended::Refused(format!("The cloud's address cannot be used: {e}")),
	};
	match format!("Bearer {key}").parse() {
		Ok(bearer) => request.headers_mut().insert("authorization", bearer),
		Err(_) => return Ended::Refused("This machine's key cannot be sent. Sign in again".into()),
	};
	// one message holds one push at most, and a little for its head
	let room = rules().push.largest + 65_536;
	let config = WebSocketConfig::default().max_message_size(Some(room)).max_frame_size(Some(room));
	let mut socket = match tokio_tungstenite::connect_async_with_config(request, Some(config), false).await {
		Ok((socket, _)) => socket,
		Err(tokio_tungstenite::tungstenite::Error::Http(answer)) if answer.status() == 401 => {
			return Ended::Refused("The cloud does not know this machine any more. Sign in again".into());
		}
		Err(e) => return Ended::Lost(e.to_string()),
	};
	let hello = core.sync.ledger.lock().hello(deck, &core.deck.name);
	if let Err(e) = say(&mut socket, &hello).await {
		return Ended::Lost(e);
	}

	let rule = rules();
	let mut tick = tokio::time::interval(crate::pause(100));
	let mut ticks: u64 = 0;
	let mut quiet_since = now();
	let mut caught = false;
	// the first comparison comes an hour after joining, unless one is asked for
	let mut compared_at = now();
	loop {
		tokio::select! {
			heard = socket.next() => {
				let frame = match heard {
					Some(Ok(Message::Binary(frame))) => frame,
					Some(Ok(Message::Close(_))) | None => return Ended::Lost("the cloud ended the line".into()),
					Some(Err(e)) => return Ended::Lost(e.to_string()),
					Some(Ok(_)) => {
						quiet_since = now();
						continue;
					}
				};
				quiet_since = now();
				let Ok(message) = FromCell::unframe(&frame) else { continue };
				match message {
					FromCell::Welcome { generation, .. } => {
						let first = core.sync.ledger.lock().welcome(&generation);
						core.sync.unwritten.store(true, Ordering::SeqCst);
						// this machine's first time in this deck: what it holds is merged into it
						if first {
							super::join::begin(core);
						}
					}
					FromCell::Change(change) => {
						super::join::met(core);
						let want = take(core, &change);
						// two histories found made apart after the join was settled are told then
						if caught {
							super::join::settled(core);
						}
						if let Some(want) = want
							&& let Err(e) = say(&mut socket, &want).await {
								return Ended::Lost(e);
							}
					}
					FromCell::Caught { number } => {
						core.sync.ledger.lock().caught(number);
						core.sync.unwritten.store(true, Ordering::SeqCst);
						super::join::settled(core);
						// every history is asked once whether the cloud lacks any of it
						for history in histories::names(core) {
							core.sync.look_at(&history);
						}
						caught = true;
						*wait = rule.line.retry_first;
						core.sync.clear_problems();
						core.sync.set_phase(core, Phase::Live);
					}
					FromCell::Pushed { id, number, version, name, .. } => {
						let history = core.sync.ledger.lock().pushed(id, number, &version);
						core.sync.unwritten.store(true, Ordering::SeqCst);
						if let Some(history) = history {
							if let Some(name) = name {
								core.sync.ledger.lock().moved(&history, &name);
							}
							// it changed again while that push was in the air: looked at once more
							core.sync.look_at(&history);
						}
					}
					FromCell::Done { .. } | FromCell::Presence { .. } => {}
					FromCell::Differ { compared, histories } => {
						let differed = differed(core, &histories);
						*core.sync.checked.lock() = Some((now(), compared, differed));
						core.sync.tell(core);
					}
					FromCell::Refused { id, why, text } => {
						let history = core.sync.ledger.lock().refused(id);
						match (why, history) {
							(Why::Hello, _) => return Ended::Refused(text),
							(Why::Deck, _) => return Ended::OtherDeck,
							(Why::Trouble | Why::Limit, Some(history)) => {
								// the cloud could not take it now: tried again when it is next touched or the line next joins
								core.sync.touched(&history);
								core.sync.problem(core, text);
							}
							// another history, made apart, took the name first: it is on its way here as a
							// change, and taking that in settles which one stands
							(Why::Taken, _) => {}
							(_, Some(history)) => core.sync.problem(core, format!("{history}: {text}")),
							(_, None) => {}
						}
					}
				}
			}
			_ = tick.tick() => {
				ticks += 1;
				let elsewhere = core.sync.ask_deck.load(Ordering::SeqCst);
				if elsewhere || core.sync.ready(core).is_none_or(|(now_cloud, now_key, now_deck)| now_cloud != cloud || now_key != key || now_deck != deck) {
					let _ = socket.close(None).await;
					return Ended::Stopped;
				}
				if caught {
					if let Err(e) = send_waiting(core, &mut socket, ticks).await {
						return Ended::Lost(e);
					}
					// a history whose copy here was put aside is asked for whole
					let wants: Vec<String> = std::mem::take(&mut *core.sync.wants.lock());
					for history in wants {
						if let Err(e) = say(&mut socket, &ToCell::Want { history }).await {
							return Ended::Lost(e);
						}
					}
					// once an hour, or when asked: is what this machine holds what the cloud holds
					if core.sync.check_now.swap(false, Ordering::SeqCst) || now().saturating_sub(compared_at) >= rule.check.every {
						compared_at = now();
						if let Err(e) = say(&mut socket, &ToCell::Same { histories: held_now(core) }).await {
							return Ended::Lost(e);
						}
					}
				}
				if ticks.is_multiple_of(20) {
					core.sync.write_ledger(core);
				}
				// nothing heard for a while: ask whether the cloud is there; twice as long, and it is not
				let quiet = now().saturating_sub(quiet_since);
				if quiet > rule.line.quiet * 2 {
					return Ended::Lost("the cloud went quiet".into());
				}
				if quiet > rule.line.quiet && ticks.is_multiple_of(50) && socket.send(Message::Ping(Vec::new().into())).await.is_err() {
					return Ended::Lost("the line went down".into());
				}
			}
		}
	}
}

async fn say(socket: &mut Socket, message: &ToCell) -> Result<(), String> {
	socket.send(Message::Binary(message.frame().into())).await.map_err(|e| e.to_string())
}

/// Sends what waits: what was taken away here, and each history that has rested since it was
/// touched and holds something the cloud has not confirmed.
async fn send_waiting(core: &Arc<Core>, socket: &mut Socket, ticks: u64) -> Result<(), String> {
	for history in core.sync.taken_away() {
		let id = {
			let mut ledger = core.sync.ledger.lock();
			ledger.gone(&history);
			ledger.next_id()
		};
		core.sync.unwritten.store(true, Ordering::SeqCst);
		say(socket, &ToCell::Gone { id, history }).await?;
	}
	// a history the ledger has never heard of was made here since: looked at every two seconds,
	// whoever made it and however
	if ticks.is_multiple_of(20) {
		let known: Vec<String> = core.sync.ledger.lock().known().map(str::to_string).collect();
		for history in histories::names(core) {
			if !known.contains(&history) {
				core.sync.look_at(&history);
			}
		}
	}
	let rested = core.sync.rested(crate::pause(rules().push.settle).as_millis() as u64);
	let any = !rested.is_empty();
	for history in rested {
		if !histories::exists(core, &history) {
			continue;
		}
		let push = histories::on_line(core, &history, |held| core.sync.ledger.lock().push(&history, held));
		match push {
			Ok(Ok(Some(push))) => say(socket, &push).await?,
			Ok(Ok(None)) => {}
			Ok(Err(e)) => core.sync.problem(core, e.to_string()),
			Err(e) => core.sync.problem(core, format!("{history} could not be read to sync: {e}")),
		}
	}
	if any {
		core.sync.tell(core);
	}
	Ok(())
}

/// Takes one change from the cell into the deck. Gives what to say back, when the change could
/// not be taken as it came: a history asked for whole.
fn take(core: &Arc<Core>, change: &Change) -> Option<ToCell> {
	let history = change.history.as_str();
	let mut ledger_takes = true;
	let mut want = None;
	match change.kind {
		Kind::Update | Kind::Whole => {
			let here = histories::exists(core, history);
			let mine = if here { histories::on_line(core, history, |held| held.have()).unwrap_or_default() } else { vec![] };
			// a history made apart from the cloud's, under the same name, is not merged with it: the
			// cloud's takes the name, and this machine's is kept beside it or put aside (`join.rs`).
			// Asked of a whole history always, and of an update when the cloud has confirmed nothing
			// of this one yet.
			let asked = change.kind == Kind::Whole || !core.sync.ledger.lock().knows(history);
			let mut arrives = !here || mine.is_empty();
			if here && asked && !mine.is_empty() {
				let same = reach_of(&change.update).and_then(|reach| related(&mine, &reach)).unwrap_or(true);
				if !same {
					if let Err(e) = super::join::made_apart(core, history) {
						core.sync.problem(core, format!("{history} could not make room for the one in your deck: {e}"));
						return None;
					}
					arrives = true;
				}
			}
			let ahead = !arrives && histories::on_line(core, history, |held| core.sync.ledger.lock().ahead(history, held)).unwrap_or(false);
			match histories::take(core, history, &change.update, arrives, ahead) {
				Ok(both) if !both.is_empty() => merged_code(core, history, &both),
				Ok(_) => {}
				Err(e) if e.code == "behind" => {
					ledger_takes = false;
					want = Some(ToCell::Want { history: history.to_string() });
				}
				Err(e) => {
					ledger_takes = false;
					core.sync.problem(core, format!("{history} could not take a change from the cloud: {e}"));
				}
			}
		}
		Kind::Gone => {
			// a history with changes the cloud has not seen is not let go: it is pushed, and comes back
			let ahead =
				histories::exists(core, history) && histories::on_line(core, history, |held| core.sync.ledger.lock().ahead(history, held)).unwrap_or(false);
			if ahead {
				ledger_takes = false;
				core.sync.look_at(history);
			} else if let Err(e) = histories::let_go(core, history) {
				core.sync.problem(core, format!("{history} could not be put in the trash: {e}"));
			}
		}
		// nothing in a deck changes its name yet: the name on the line is the folder's, which stays
		Kind::Moved => {}
	}
	let mut ledger = core.sync.ledger.lock();
	if ledger_takes {
		ledger.took(change);
	} else {
		ledger.caught(change.number);
	}
	core.sync.unwritten.store(true, Ordering::SeqCst);
	want
}

/// What this machine holds of each history it has nothing to send of: which changes, and the
/// name of its state, for the cell to compare with its own.
fn held_now(core: &Arc<Core>) -> Vec<zimmo_sync::same::Held> {
	let waiting = core.sync.waiting_now();
	let mut held = vec![];
	for history in histories::names(core) {
		if waiting.contains(&history) || !core.sync.ledger.lock().knows(&history) {
			continue;
		}
		let read = histories::on_line(core, &history, |one| {
			let ahead = core.sync.ledger.lock().ahead(&history, one);
			(!ahead).then(|| (zimmo_sync::ledger::hex(&one.have()), zimmo_sync::same::sameness(&one.state())))
		});
		if let Ok(Some((version, state))) = read {
			held.push(zimmo_sync::same::Held { history, version, state });
		}
	}
	held
}

/// Histories this machine and the cloud hold the same changes of, and hold differently: one of
/// the two copies is damaged (B.7). This machine's is put in the trash, where it can be got
/// back, the cloud's is asked for whole, and the person is told. Gives the ones it was done to.
pub(crate) fn differed(core: &Arc<Core>, histories: &[String]) -> Vec<String> {
	let mut done = vec![];
	for history in histories {
		// changed here since it was compared: it is compared again next time
		let changed = histories::on_line(core, history, |one| core.sync.ledger.lock().ahead(history, one)).unwrap_or(true);
		if changed || !histories::exists(core, history) {
			continue;
		}
		if let Err(e) = histories::set_aside(core, history) {
			core.sync.problem(core, format!("{history} on this machine does not match the cloud's copy, and could not be put aside: {e}"));
			continue;
		}
		core.sync.wants.lock().push(history.clone());
		let (kind, name) = (zimmo_sync::name::kind_of(history), zimmo_sync::name::rest_of(history));
		let place = match kind {
			"canvas" if name != crate::canvas::canvases::HOME => format!("#canvas/{name}"),
			"card" => format!("#card/{name}"),
			_ => String::new(),
		};
		let sent = crate::notifications::post(
			core,
			crate::notifications::Post {
				kind: "review".into(),
				from: serde_json::json!({ "kind": "core" }),
				key: Some(format!("sync/differed/{history}")),
				title: format!("{name} did not match the cloud's copy"),
				text: Some("This machine and the cloud held the same changes and showed them differently, so one copy was damaged. The cloud's copy is here now; this machine's is in the trash.".into()),
				place,
				..Default::default()
			},
		);
		if sent.is_err() {
			core.sync
				.problem(core, format!("{history} on this machine did not match the cloud's copy. The cloud's is here now; this machine's is in the trash"));
		}
		done.push(history.clone());
	}
	done
}

/// A card's code was changed on two machines while apart, and the merge kept both: the person
/// is asked to look at it, where the card is, since it may not run as either meant (B.7, B.9).
/// Sent again for the same card, the one already waiting is changed, never repeated.
fn merged_code(core: &Arc<Core>, history: &str, files: &[String]) {
	let name = zimmo_sync::name::rest_of(history);
	let title = crate::canvas::cards::manifest(core, name).get("title").and_then(serde_json::Value::as_str).unwrap_or(name).to_string();
	let sent = crate::notifications::post(
		core,
		crate::notifications::Post {
			kind: "review".into(),
			from: serde_json::json!({ "kind": "core" }),
			key: Some(format!("sync/merged/{history}")),
			title: format!("{title} was changed on two machines"),
			text: Some(format!("Both changes to {} were kept. Look that it still runs; its history holds each version.", files.join(", "))),
			place: format!("#card/{name}"),
			..Default::default()
		},
	);
	if let Err(e) = sent {
		core.sync
			.problem(core, format!("The card {name} was changed on two machines at once ({}), and the notification could not be sent: {e}", files.join(", ")));
	}
}
