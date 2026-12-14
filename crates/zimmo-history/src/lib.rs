//! Histories on Loro.
//!
//! - `canvas`: a canvas as the spec's B.4 lays it out: a Loro tree with one node per pen item, the
//!   document's own fields in a map, and pen ids mapped to tree nodes. The core keeps one per canvas;
//!   the engine in the page keeps a replica, and the two exchange Loro updates.
//! - `card`: a card as the spec's D.8 lays it out: its files as merging texts and its state as a
//!   map, in one history.
//! - `log`: what both share: who made each change (kept in Loro's own commit messages), the list
//!   of revisions, versions to read back at, names for versions, and the file's framing.
//! - `text`: a document's text (D.11) as one merging LoroText, with what each page is missing
//!   answered as pieces, a write from outside marked with who made it.
//! - `pen`: a pen document as plain JSON: items by id, and the edits that turn one document into
//!   another.
//! - `unapply`: taking one change back out of a state that has moved on since.
//! - `manifest`: a folder's files as the line carries them (B.7): each path's fingerprint, size and
//!   time, and the fingerprints whose bytes a machine has asked for.
//! - `replica`: a history as the line between machines sees it (B.7): any history's document, what
//!   it has, what another lacks, and taking an update in.
//! - `tree`: a JSON value kept leaf by leaf, for what a machine keeps as one JSON file (B.7).

mod json;
mod unapply;

pub mod canvas;
pub mod card;
pub mod file;
pub mod log;
pub mod manifest;
pub mod notifications;
pub mod pen;
pub mod replica;
pub mod text;
pub mod tree;

pub use canvas::CanvasHistory;
pub use card::{CardHistory, FileChange, Include, Opened};
pub use file::FileHistory;
pub use log::{HistoryError, Meta, Revision};
pub use manifest::ManifestHistory;
pub use notifications::NotificationHistory;
pub use pen::Edit;
pub use replica::{Replica, Synced};
pub use text::{TextHistory, TextPiece};
pub use tree::TreeHistory;
