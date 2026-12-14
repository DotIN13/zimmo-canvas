//! The line between a machine and Zimmo Cloud (spec B.7).
//!
//! A machine keeps the whole deck and the cloud keeps a copy of every history in it. This crate
//! is what the two must do alike, and it reads and writes nothing itself:
//!
//! - `message`: what each side says, and how a message is laid out in one WebSocket frame.
//! - `name`: the names histories go by on the line.
//! - `rules`: the figures of `rules/sync.json`.
//! - `ledger`: what a machine keeps about the line: how far it has the deck's changes, and for
//!   each history what the cloud last confirmed, so what to send is asked of the history itself.
//!
//! The cloud's side is `zimmo-cloud`; the machine's side is the core's `sync` folder.

pub mod ledger;
pub mod message;
pub mod name;
pub mod rules;
pub mod same;

pub use ledger::Ledger;
pub use message::{Change, FromCell, Kind, ToCell, Why};
pub use rules::rules;
