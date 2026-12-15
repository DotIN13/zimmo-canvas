//! The page's socket (spec A.4), as both of its servers speak it: a machine's core, and Zimmo
//! Cloud for its own pages (C.9).
//!
//! ```text
//! → { "type": "hello", "version": 1, "session": "…", "lastSeq": 4120 }
//! ← { "type": "welcome", "seq": 4120, "apiVersion": 1, "page": 7, "resumed": true }
//! → { "type": "call", "id": "c17", "name": "canvas.insert", "args": { … } }
//! ← { "type": "answer", "id": "c17", "ok": true, "value": { … } }
//! → { "type": "watch", "id": "w3", "url": "#canvas/launch-plan", "version": "<base64 version vector>" }
//! → { "type": "unwatch", "url": "#canvas/launch-plan" }
//! ← { "type": "event", "seq": 4121, "name": "agent.event", "data": { … } }
//! ⇄ binary: [1 byte kind][2 bytes length][canvas name][Loro update bytes]
//! ← { "type": "refused", "canvas": "launch-plan", "error": { "code": "…", "message": "…" } }   an update not taken
//! ← { "type": "replaced", "canvas": "home" }   another history took the canvas's name (B.7): open it again
//! ```
//!
//! Here are the shapes and the bookkeeping. Who a page is, what it may do, and what a call does
//! are its server's own.

use base64::Engine;
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;
use tokio::sync::{mpsc, watch};

/// How much may wait unread for one page. A page that stops reading is cut off past this; it
/// reconnects and reads what it shows again.
pub const MOST_UNREAD: usize = 8 * 1024 * 1024;

/// The kind of a binary frame: a Loro update for a canvas.
pub const UPDATE: u8 = 1;

/// How long a call's answer is kept, in milliseconds, so a call sent again after a reconnect
/// does not run twice.
pub const ANSWERS_KEPT: u64 = 60_000;

/// A ping this often keeps the connection open through anything between a page and its server.
pub const PING: Duration = Duration::from_secs(15);

/// The largest message a page may send: a canvas whole, as one frame.
pub const LARGEST_MESSAGE: usize = 64 * 1024 * 1024;

/// A binary frame: `[1 byte kind][2 bytes length][canvas name][Loro update bytes]`.
pub fn frame(kind: u8, canvas: &str, update: &[u8]) -> Vec<u8> {
	let name = canvas.as_bytes();
	let mut out = Vec::with_capacity(3 + name.len() + update.len());
	out.push(kind);
	out.extend_from_slice(&(name.len() as u16).to_be_bytes());
	out.extend_from_slice(name);
	out.extend_from_slice(update);
	out
}

/// The parts of a binary frame; None when it is not one.
pub fn unframe(bytes: &[u8]) -> Option<(u8, &str, &[u8])> {
	let (&kind, rest) = bytes.split_first()?;
	let (length, rest) = rest.split_at_checked(2)?;
	let (name, update) = rest.split_at_checked(u16::from_be_bytes([length[0], length[1]]) as usize)?;
	Some((kind, std::str::from_utf8(name).ok()?, update))
}

// ---- what a page says

/// One thing a page said in words.
#[derive(Clone, Debug, PartialEq)]
pub enum Said {
	/// It says who it is and how far it had heard: the session it names its calls by, and the
	/// last event it was sent.
	Hello {
		session: Option<String>,
		last_seq: Option<u64>,
	},
	/// A call of the API. `caller` is a card or an app the page speaks for: its kind and its URL.
	Call {
		id: Value,
		name: String,
		args: Value,
		caller: Option<(String, String)>,
	},
	/// It follows a URL. For a canvas, `version` is what it already holds of it.
	Watch {
		id: Value,
		url: String,
		version: Option<String>,
	},
	Unwatch {
		url: String,
	},
}

impl Said {
	/// What a text message says; None when it is not one of the socket's.
	pub fn read(text: &str) -> Option<Said> {
		let said: Value = serde_json::from_str(text).ok()?;
		let word = |key: &str| said[key].as_str().filter(|word| !word.is_empty()).map(str::to_string);
		match said["type"].as_str()? {
			"hello" => Some(Said::Hello { session: word("session"), last_seq: said["lastSeq"].as_u64() }),
			"call" => Some(Said::Call {
				id: said["id"].clone(),
				name: word("name").unwrap_or_default(),
				args: said.get("args").cloned().filter(|args| !args.is_null()).unwrap_or_else(|| json!({})),
				caller: match (said["caller"]["kind"].as_str(), said["caller"]["url"].as_str()) {
					(Some(kind @ ("card" | "app")), Some(url)) => Some((kind.to_string(), url.to_string())),
					_ => None,
				},
			}),
			"watch" => Some(Said::Watch { id: said["id"].clone(), url: word("url").unwrap_or_default(), version: word("version") }),
			"unwatch" => Some(Said::Unwatch { url: word("url").unwrap_or_default() }),
			_ => None,
		}
	}
}

/// What a watch says the page holds of a canvas: its version vector, from base64. None for a
/// page that holds nothing; an error when the words are not base64.
pub fn held(version: Option<&str>) -> Result<Option<Vec<u8>>, Problem> {
	version
		.filter(|version| !version.is_empty())
		.map(|version| {
			base64::engine::general_purpose::STANDARD
				.decode(version)
				.map_err(|_| Problem::new("bad-args", "version is the base64 of the page's version vector"))
		})
		.transpose()
}

/// The canvas a URL names, when it names one: `#canvas/<name>`, with the name as it is written.
pub fn canvas_of(url: &str) -> Option<&str> {
	url.strip_prefix("#canvas/").filter(|name| !name.is_empty() && !name.contains('/'))
}

// ---- what a page is told

/// Why something asked was not done: a code a page can act on, and words for the person.
#[derive(Clone, Debug, PartialEq)]
pub struct Problem {
	pub code: String,
	pub message: String,
}

impl Problem {
	pub fn new(code: impl Into<String>, message: impl Into<String>) -> Problem {
		Problem { code: code.into(), message: message.into() }
	}
}

/// The welcome that answers a hello. `more` is what a server adds of its own (the person, the
/// place the page is in).
pub fn welcome(seq: u64, api_version: u64, page: u64, resumed: bool, more: Value) -> String {
	let mut told = json!({ "type": "welcome", "seq": seq, "apiVersion": api_version, "page": page, "resumed": resumed });
	if let (Some(told), Some(more)) = (told.as_object_mut(), more.as_object()) {
		told.extend(more.iter().map(|(key, value)| (key.clone(), value.clone())));
	}
	told.to_string()
}

/// The answer to a call or a watch, by its id.
pub fn answer(id: &Value, answer: Result<Value, Problem>) -> String {
	match answer {
		Ok(value) => json!({ "type": "answer", "id": id, "ok": true, "value": value }),
		Err(problem) => json!({ "type": "answer", "id": id, "ok": false, "error": { "code": problem.code, "message": problem.message } }),
	}
	.to_string()
}

/// An event, with its place in the server's order.
pub fn event(seq: u64, name: &str, data: &Value, about: Option<&str>, time: u64) -> String {
	json!({ "type": "event", "seq": seq, "name": name, "data": data, "about": about, "time": time }).to_string()
}

/// An update the page sent was not taken.
pub fn refused(canvas: &str, problem: &Problem) -> String {
	json!({ "type": "refused", "canvas": canvas, "error": { "code": problem.code, "message": problem.message } }).to_string()
}

/// Another history took the name of a canvas the page follows (B.7): what it holds is of the
/// one that left, and it opens the canvas again.
pub fn replaced(canvas: &str) -> String {
	json!({ "type": "replaced", "canvas": canvas }).to_string()
}

// ---- what waits for each page

#[derive(Debug)]
pub enum Outgoing {
	Text(String),
	Binary(Vec<u8>),
	/// The server ends this connection.
	Close,
}

impl Outgoing {
	pub fn size(&self) -> usize {
		match self {
			Outgoing::Text(text) => text.len(),
			Outgoing::Binary(bytes) => bytes.len(),
			Outgoing::Close => 0,
		}
	}
}

struct Page {
	queue: mpsc::UnboundedSender<Outgoing>,
	unread: Arc<AtomicUsize>,
}

/// The pages connected to one server, each with a queue of what to send it.
#[derive(Default)]
pub struct Sockets {
	next: AtomicU64,
	pages: Mutex<HashMap<u64, Page>>,
}

impl Sockets {
	/// A new page: its number, what to send it as it comes, and the count of bytes waiting, which
	/// the sender lowers as it writes.
	pub fn add(&self) -> (u64, mpsc::UnboundedReceiver<Outgoing>, Arc<AtomicUsize>) {
		let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
		let (queue, receiver) = mpsc::unbounded_channel();
		let unread = Arc::new(AtomicUsize::new(0));
		self.pages.lock().insert(id, Page { queue, unread: unread.clone() });
		(id, receiver, unread)
	}

	pub fn remove(&self, id: u64) {
		self.pages.lock().remove(&id);
	}

	/// Queues something for one page. A page with too much waiting is cut off instead. True when
	/// it was queued.
	pub fn send(&self, id: u64, message: Outgoing) -> bool {
		let pages = self.pages.lock();
		let Some(page) = pages.get(&id) else { return false };
		let size = message.size();
		if page.unread.fetch_add(size, Ordering::SeqCst) + size > MOST_UNREAD {
			let _ = page.queue.send(Outgoing::Close);
			return false;
		}
		page.queue.send(message).is_ok()
	}
}

// ---- a call's answer, kept by its id

/// The answers to recent calls, by the caller's session and the call's id. A call sent again
/// after a reconnect is not run again: it gets the answer the first one got, or will get.
#[derive(Default)]
pub struct Answers {
	/// Each with when it was asked. The channel holds the answer once there is one.
	kept: Mutex<HashMap<String, (u64, watch::Receiver<Option<String>>)>>,
}

/// A call as the answers know it: already asked, with its answer to wait for, or new, with the
/// place to put its answer.
pub enum Claim {
	Known(watch::Receiver<Option<String>>),
	New(watch::Sender<Option<String>>),
}

impl Answers {
	/// The key a call is kept by.
	pub fn key(session: &str, id: &Value) -> String {
		format!("{session}:{id}")
	}

	/// The answer being worked out or already known for a call, or a place to put it. `now` is in
	/// epoch milliseconds.
	pub fn claim(&self, key: &str, now: u64) -> Claim {
		let mut kept = self.kept.lock();
		kept.retain(|_, (asked, answer)| now.saturating_sub(*asked) < ANSWERS_KEPT || answer.borrow().is_none());
		if let Some((_, known)) = kept.get(key) {
			return Claim::Known(known.clone());
		}
		let (sender, receiver) = watch::channel(None);
		kept.insert(key.to_string(), (now, receiver));
		Claim::New(sender)
	}
}

/// Waits for the answer to a call that was already asked.
pub async fn known(mut answer: watch::Receiver<Option<String>>, id: &Value) -> String {
	let waited = answer.wait_for(Option::is_some).await.ok().and_then(|answer| answer.clone());
	waited.unwrap_or_else(|| self::answer(id, Err(Problem::new("failed", "the call was lost"))))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_frame_reads_back() {
		let bytes = frame(UPDATE, "launch-plan", &[1, 2, 3]);
		assert_eq!(unframe(&bytes), Some((UPDATE, "launch-plan", &[1u8, 2, 3][..])));
		assert_eq!(unframe(&[1, 0]), None);
		// a name longer than the frame is not read past its end
		assert_eq!(unframe(&[1, 0, 9, b'a']), None);
	}

	#[test]
	fn what_a_page_says_is_read() {
		assert_eq!(
			Said::read(r#"{"type":"hello","version":1,"session":"ab12","lastSeq":7}"#),
			Some(Said::Hello { session: Some("ab12".into()), last_seq: Some(7) })
		);
		assert_eq!(Said::read(r#"{"type":"hello"}"#), Some(Said::Hello { session: None, last_seq: None }));
		let call = Said::read(r##"{"type":"call","id":"c1","name":"canvas.list","caller":{"kind":"card","url":"#card/a"}}"##);
		assert_eq!(call, Some(Said::Call { id: json!("c1"), name: "canvas.list".into(), args: json!({}), caller: Some(("card".into(), "#card/a".into())) }));
		// only a card or an app is spoken for
		let other = Said::read(r##"{"type":"call","id":2,"name":"x","args":{"a":1},"caller":{"kind":"agent","url":"#agent/a"}}"##);
		assert_eq!(other, Some(Said::Call { id: json!(2), name: "x".into(), args: json!({ "a": 1 }), caller: None }));
		assert_eq!(
			Said::read(r##"{"type":"watch","id":"w1","url":"#canvas/plan","version":""}"##),
			Some(Said::Watch { id: json!("w1"), url: "#canvas/plan".into(), version: None })
		);
		assert_eq!(Said::read(r##"{"type":"unwatch","url":"#canvas/plan"}"##), Some(Said::Unwatch { url: "#canvas/plan".into() }));
		assert_eq!(Said::read(r#"{"type":"dance"}"#), None);
		assert_eq!(Said::read("not json"), None);
	}

	#[test]
	fn a_watch_says_what_the_page_holds() {
		assert_eq!(held(None), Ok(None));
		assert_eq!(held(Some("")), Ok(None));
		assert_eq!(held(Some("AQID")), Ok(Some(vec![1, 2, 3])));
		assert_eq!(held(Some("not base64!")).unwrap_err().code, "bad-args");
		assert_eq!(canvas_of("#canvas/launch-plan"), Some("launch-plan"));
		assert_eq!(canvas_of("#card/pricing"), None);
		assert_eq!(canvas_of("#canvas/"), None);
	}

	#[test]
	fn what_a_page_is_told_reads_as_the_socket_says() {
		let told: Value = serde_json::from_str(&welcome(4, 1, 7, true, json!({ "person": "ada" }))).unwrap();
		assert_eq!(told, json!({ "type": "welcome", "seq": 4, "apiVersion": 1, "page": 7, "resumed": true, "person": "ada" }));
		let ok: Value = serde_json::from_str(&answer(&json!("c1"), Ok(json!([1])))).unwrap();
		assert_eq!(ok, json!({ "type": "answer", "id": "c1", "ok": true, "value": [1] }));
		let no: Value = serde_json::from_str(&answer(&json!("c1"), Err(Problem::new("not-found", "No such canvas")))).unwrap();
		assert_eq!(no["error"], json!({ "code": "not-found", "message": "No such canvas" }));
		let no: Value = serde_json::from_str(&refused("plan", &Problem::new("replaced", "Open it again"))).unwrap();
		assert_eq!(no, json!({ "type": "refused", "canvas": "plan", "error": { "code": "replaced", "message": "Open it again" } }));
		assert_eq!(serde_json::from_str::<Value>(&replaced("home")).unwrap(), json!({ "type": "replaced", "canvas": "home" }));
		let heard: Value = serde_json::from_str(&event(9, "canvas.changed", &json!({ "canvas": "plan" }), Some("#canvas/plan"), 50)).unwrap();
		assert_eq!((heard["seq"].as_u64(), heard["name"].as_str(), heard["about"].as_str()), (Some(9), Some("canvas.changed"), Some("#canvas/plan")));
	}

	#[tokio::test]
	async fn a_page_that_stops_reading_is_cut_off() {
		let sockets = Sockets::default();
		let (id, mut queue, _unread) = sockets.add();
		assert!(sockets.send(id, Outgoing::Binary(vec![0; MOST_UNREAD - 10])));
		assert!(!sockets.send(id, Outgoing::Text("more than fits".into())));
		assert!(matches!(queue.recv().await, Some(Outgoing::Binary(_))));
		assert!(matches!(queue.recv().await, Some(Outgoing::Close)));
		assert!(!sockets.send(id + 1, Outgoing::Close), "nobody is there");
	}

	#[tokio::test]
	async fn a_call_sent_twice_is_answered_once() {
		let answers = Answers::default();
		let key = Answers::key("ab12", &json!("c1"));
		let Claim::New(place) = answers.claim(&key, 1_000) else { panic!("a new call") };
		let Claim::Known(again) = answers.claim(&key, 1_500) else { panic!("the same call, sent again") };
		place.send(Some("the answer".into())).unwrap();
		assert_eq!(known(again, &json!("c1")).await, "the answer");
		// kept for a minute, then let go
		assert!(matches!(answers.claim(&key, 1_000 + ANSWERS_KEPT - 1), Claim::Known(_)));
		assert!(matches!(answers.claim(&key, 1_000 + ANSWERS_KEPT + 1), Claim::New(_)));
	}
}
