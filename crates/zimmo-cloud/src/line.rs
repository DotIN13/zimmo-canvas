//! One machine's line to its deck (spec B.7): a WebSocket, a frame a message.
//!
//! The machine says Hello first, naming its deck. It is welcomed, sent what it was away for, and
//! from then on what it says is done on the deck and answered, and what the deck's other machines
//! change is sent to it from its queue. The line ends when the socket does, when the machine is
//! too slow to follow, or when it is removed from its account.

use crate::Cloud;
use crate::accounts::Machine;
use crate::rooms::{Room, queue, unreadable};
use axum::extract::ws::{Message, WebSocket};
use parking_lot::Mutex;
use std::sync::Arc;
use std::time::Duration;
use zimmo_sync::message::Framed;
use zimmo_sync::{FromCell, ToCell, Why, rules};

/// How long a machine may take to say Hello.
const HELLO_WITHIN: Duration = Duration::from_secs(10);

pub async fn serve(cloud: Arc<Cloud>, mut socket: WebSocket, machine: Machine) {
	let hello = match tokio::time::timeout(HELLO_WITHIN, said(&mut socket)).await {
		Ok(Some(Ok(hello @ ToCell::Hello { .. }))) => hello,
		_ => return close(socket, &FromCell::Refused { id: 0, why: Why::Hello, text: "Say Hello first".into() }).await,
	};
	let ToCell::Hello { deck, name, generation, after } = hello else { return };
	if let Err(problem) = cloud.accounts.deck(&machine.account, &deck, &name, crate::now()) {
		// a deck that is not the account's is said apart, so the machine asks which is and joins that
		let why = if problem == crate::accounts::Problem::OtherDeck { Why::Deck } else { Why::Hello };
		return close(socket, &FromCell::Refused { id: 0, why, text: problem.text() }).await;
	}
	let line = cloud.rooms.next_line();
	let (sender, mut waiting) = queue();
	// the room's work reads and writes the disk: it is done away from the threads that serve sockets
	let joined = {
		let cloud = cloud.clone();
		let (account, machine) = (machine.account.clone(), machine.id.clone());
		tokio::task::spawn_blocking(move || {
			let room = cloud.rooms.room(&account, &deck).map_err(|e| e.to_string())?;
			let sent = room.lock().join(line, &machine, generation.as_deref(), after, sender).map_err(|refusal| refusal.text)?;
			Ok::<_, String>((room, sent))
		})
		.await
	};
	let (room, sent) = match joined {
		Ok(Ok(joined)) => joined,
		Ok(Err(text)) => return close(socket, &FromCell::Refused { id: 0, why: Why::Trouble, text }).await,
		Err(_) => return,
	};
	for message in sent {
		if socket.send(Message::Binary(message.frame().into())).await.is_err() {
			room.lock().leave(line);
			return;
		}
	}

	// how many pushes this minute, and when the minute began
	let mut pushes = (0u32, crate::now());
	loop {
		tokio::select! {
			heard = socket.recv() => {
				let frame = match heard {
					Some(Ok(Message::Binary(frame))) => frame,
					Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
					// pings are answered by the socket itself; words are not part of the line
					Some(Ok(_)) => continue,
				};
				let message = match ToCell::unframe(&frame) {
					Ok(message) => message,
					Err(e) => {
						let _ = socket.send(Message::Binary(unreadable(e.0).frame().into())).await;
						continue;
					}
				};
				if let ToCell::Push { id, .. } = &message {
					let now = crate::now();
					if now.saturating_sub(pushes.1) >= 60_000 {
						pushes = (0, now);
					}
					pushes.0 += 1;
					if pushes.0 > rules().push.a_minute {
						let slow = FromCell::Refused { id: *id, why: Why::Limit, text: "More pushes than a machine may make in a minute".into() };
						let _ = socket.send(Message::Binary(slow.frame().into())).await;
						continue;
					}
				}
				act(room.clone(), line, message).await;
			}
			frame = waiting.recv() => {
				// the queue closes when the room lets this machine go: too slow, or removed
				let Some(frame) = frame else { break };
				if socket.send(Message::Binary(frame.into())).await.is_err() {
					break;
				}
			}
		}
	}
	room.lock().leave(line);
	let _ = socket.send(Message::Close(None)).await;
}

/// The next message a machine says; None when the socket ended.
async fn said(socket: &mut WebSocket) -> Option<Result<ToCell, String>> {
	loop {
		match socket.recv().await? {
			Ok(Message::Binary(frame)) => return Some(ToCell::unframe(&frame).map_err(|e| e.0)),
			Ok(Message::Close(_)) | Err(_) => return None,
			Ok(_) => continue,
		}
	}
}

/// Does what a machine said on its deck. The answer goes into the machine's own queue while the
/// room is still held, so it follows every change the room passed to that machine before it.
async fn act(room: Arc<Mutex<Room>>, line: u64, message: ToCell) {
	let done = tokio::task::spawn_blocking(move || {
		let mut room = room.lock();
		let now = crate::now();
		let answer = match message {
			ToCell::Push { id, history, first, update } => room.push(line, id, &history, &update, first, now),
			ToCell::Moved { id, history, name } => room.moved(line, id, &history, &name, now),
			ToCell::Gone { id, history } => room.gone(line, id, &history, now),
			ToCell::Want { history } => room.want(&history),
			ToCell::Same { histories } => room.same(&histories),
			ToCell::Presence { presence } => return room.presence(line, presence),
			ToCell::Hello { .. } => FromCell::Refused { id: 0, why: Why::Hello, text: "Hello is said once".into() },
		};
		room.answer(line, &answer);
	})
	.await;
	if done.is_err() {
		eprintln!("zimmo-cloud: a room's work stopped half way");
	}
}

/// Says why and ends the line.
async fn close(mut socket: WebSocket, why: &FromCell) {
	let _ = socket.send(Message::Binary(why.frame().into())).await;
	let _ = socket.send(Message::Close(None)).await;
}
