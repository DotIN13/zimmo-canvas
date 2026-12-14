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

mod json;
mod unapply;

pub mod canvas;
pub mod card;
pub mod file;
pub mod log;
pub mod notifications;
pub mod pen;
pub mod text;

pub use canvas::CanvasHistory;
pub use card::{CardHistory, FileChange, Include, Opened};
pub use file::FileHistory;
pub use log::{HistoryError, Meta, Revision};
pub use notifications::NotificationHistory;
pub use pen::Edit;
pub use text::{TextHistory, TextPiece};
