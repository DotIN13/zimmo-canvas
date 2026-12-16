//! What a machine's core and Zimmo Cloud must do alike for a page (spec C.9).
//!
//! A stage in a page is handed a holder, whoever keeps the canvas. The core is one and the cloud
//! is one, and a page must not be able to tell them apart by how they speak. What both do alike
//! is here, once:
//!
//! - `page`: the page's socket (spec A.4): its binary frames, the words that go each way, the
//!   queue of what waits for a page, and the answer to a call kept by its id.
//! - `place`: what each place a canvas opens in may do (rules/places.json).
//! - `deck`: the names histories go by, and what a pen tree holds: an item by its id, its title,
//!   its links.
//! - `share`: which paths the files of a shared copy may have.
//! - `home`: what a canvas may be named, making, renaming and trashing one, and its tile on Home.
//!
//! Nothing here opens a file or a connection. It is handed histories and words and answers
//! histories and words; the core then writes its folder, and the cloud numbers the change.

pub mod cards;
pub mod deck;
pub mod home;
pub mod page;
pub mod place;
pub mod share;
