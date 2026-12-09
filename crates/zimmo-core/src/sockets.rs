//! The pages connected to the core, each by one WebSocket (spec A.4): a queue of what to send
//! each, and the shape of the binary frames that carry a canvas's Loro updates.
//!
//! A page that stops reading is cut off once more than 8 MB waits for it; it reconnects and reads
//! what it shows again.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use tokio::sync::mpsc;

/// How much may wait unread for one page.
pub const MOST_UNREAD: usize = 8 * 1024 * 1024;

/// The kind of a binary frame: a Loro update for a canvas.
pub const UPDATE: u8 = 1;

#[derive(Debug)]
pub enum Outgoing {
	Text(String),
	Binary(Vec<u8>),
	/// The core ends this connection.
	Close,
}

struct Page {
	queue: mpsc::UnboundedSender<Outgoing>,
	unread: Arc<AtomicUsize>,
}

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

	/// Queues something for one page. A page with too much waiting is cut off instead.
	pub fn send(&self, id: u64, message: Outgoing) {
		let pages = self.pages.lock();
		let Some(page) = pages.get(&id) else { return };
		let size = match &message {
			Outgoing::Text(text) => text.len(),
			Outgoing::Binary(bytes) => bytes.len(),
			Outgoing::Close => 0,
		};
		if page.unread.fetch_add(size, Ordering::SeqCst) + size > MOST_UNREAD {
			let _ = page.queue.send(Outgoing::Close);
			return;
		}
		let _ = page.queue.send(message);
	}

	pub fn connected(&self) -> Vec<u64> {
		self.pages.lock().keys().copied().collect()
	}
}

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

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_frame_reads_back() {
		let bytes = frame(UPDATE, "launch-plan", &[1, 2, 3]);
		assert_eq!(unframe(&bytes), Some((UPDATE, "launch-plan", &[1u8, 2, 3][..])));
		assert_eq!(unframe(&[1, 0]), None);
	}

	#[tokio::test]
	async fn a_page_that_stops_reading_is_cut_off() {
		let sockets = Sockets::default();
		let (id, mut queue, _unread) = sockets.add();
		sockets.send(id, Outgoing::Binary(vec![0; MOST_UNREAD - 10]));
		sockets.send(id, Outgoing::Text("more than fits".into()));
		assert!(matches!(queue.recv().await, Some(Outgoing::Binary(_))));
		assert!(matches!(queue.recv().await, Some(Outgoing::Close)));
	}
}
