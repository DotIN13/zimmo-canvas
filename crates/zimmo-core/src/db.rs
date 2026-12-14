//! The core's own database, `.zc/core.sqlite` (spec 5.2): events, the log of calls, the link
//! index, and each canvas's outline. Lookups live here, never in JSON files. It can be deleted: everything in it is either a
//! log or rebuilt from the deck.

use crate::api::{ApiError, ApiResult};
use parking_lot::Mutex;
use rusqlite::{Connection, params};
use std::path::Path;

pub struct Db {
	connection: Mutex<Connection>,
}

/// One link as the index holds it.
#[derive(Clone, Debug, PartialEq)]
pub struct LinkRow {
	/// The item the link leaves: "#item/<canvas>/<id>".
	pub source: String,
	pub href: String,
	pub label: String,
	/// "arrow", "chip", "none", "text" for linked words, or "placed" for a card or app put on a canvas.
	pub show: String,
	/// The source item's title, to list links in without opening its canvas.
	pub title: String,
}

/// One message found in agents' conversations.
pub struct SaidRow {
	pub agent: String,
	pub seq: u64,
	pub turn: String,
	pub author: String,
	pub piece: String,
}

/// One item's words as the search index holds them.
#[derive(Clone, Debug, PartialEq)]
pub struct TextRow {
	/// "#item/<canvas>/<id>".
	pub url: String,
	/// The item's type: text, note, frame, card.
	pub kind: String,
	/// Its words, or its name.
	pub title: String,
	/// Its canvas's title, to say where it is.
	pub place: String,
}

/// Text as a LIKE pattern matches it letter for letter: `!` escapes what LIKE reads as wildcards.
fn like(text: &str) -> String {
	text.replace('!', "!!").replace('%', "!%").replace('_', "!_")
}

fn failed(e: rusqlite::Error) -> ApiError {
	ApiError::failed(format!("the core's database: {e}"))
}

impl Db {
	pub fn open(path: &Path) -> ApiResult<Db> {
		let connection = Connection::open(path).map_err(failed)?;
		connection
			.execute_batch(
				"PRAGMA journal_mode = WAL;
				PRAGMA synchronous = NORMAL;
				CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, time INTEGER NOT NULL, name TEXT NOT NULL, about TEXT, data TEXT NOT NULL);
				CREATE TABLE IF NOT EXISTS calls (seq INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, caller TEXT NOT NULL, name TEXT NOT NULL, ok INTEGER NOT NULL, took INTEGER NOT NULL, error TEXT);
				CREATE TABLE IF NOT EXISTS links (source TEXT NOT NULL, href TEXT NOT NULL, label TEXT NOT NULL, show TEXT NOT NULL, title TEXT NOT NULL, canvas TEXT NOT NULL);
				CREATE INDEX IF NOT EXISTS links_by_href ON links (href);
				CREATE INDEX IF NOT EXISTS links_by_canvas ON links (canvas);
				CREATE TABLE IF NOT EXISTS texts (url TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, place TEXT NOT NULL, canvas TEXT NOT NULL);
				CREATE INDEX IF NOT EXISTS texts_by_canvas ON texts (canvas);
				CREATE TABLE IF NOT EXISTS outlines (canvas TEXT PRIMARY KEY, version TEXT NOT NULL, outline TEXT NOT NULL);
				CREATE TABLE IF NOT EXISTS kept (key TEXT PRIMARY KEY, value TEXT NOT NULL);
				CREATE VIRTUAL TABLE IF NOT EXISTS said USING fts5(words, agent UNINDEXED, seq UNINDEXED, turn UNINDEXED, author UNINDEXED, tokenize = 'unicode61');",
			)
			.map_err(failed)?;
		Ok(Db { connection: Mutex::new(connection) })
	}

	// ---- events and calls: logs

	pub fn log_event(&self, seq: u64, time: u64, name: &str, about: Option<&str>, data: &str) {
		let _ = self.connection.lock().execute(
			"INSERT OR REPLACE INTO events (seq, time, name, about, data) VALUES (?1, ?2, ?3, ?4, ?5)",
			params![seq as i64, time as i64, name, about, data],
		);
	}

	/// The newest event's sequence number, so a new run of the core goes on from it.
	pub fn last_seq(&self) -> u64 {
		self.connection.lock().query_row("SELECT COALESCE(MAX(seq), 0) FROM events", [], |row| row.get::<_, i64>(0)).unwrap_or(0) as u64
	}

	pub fn log_call(&self, time: u64, caller: &str, name: &str, ok: bool, took: u64, error: Option<&str>) {
		let _ = self.connection.lock().execute(
			"INSERT INTO calls (time, caller, name, ok, took, error) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
			params![time as i64, caller, name, ok, took as i64, error],
		);
	}

	/// Logs older than a week go.
	pub fn thin(&self, now: u64) {
		let before = now.saturating_sub(7 * 24 * 60 * 60 * 1000) as i64;
		let connection = self.connection.lock();
		let _ = connection.execute("DELETE FROM events WHERE time < ?1", params![before]);
		let _ = connection.execute("DELETE FROM calls WHERE time < ?1", params![before]);
	}

	// ---- the link index

	/// Replaces everything the index holds for one canvas.
	pub fn set_links(&self, canvas: &str, rows: &[LinkRow]) -> ApiResult<()> {
		let mut connection = self.connection.lock();
		let transaction = connection.transaction().map_err(failed)?;
		transaction.execute("DELETE FROM links WHERE canvas = ?1", params![canvas]).map_err(failed)?;
		for row in rows {
			transaction
				.execute(
					"INSERT INTO links (source, href, label, show, title, canvas) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
					params![row.source, row.href, row.label, row.show, row.title, canvas],
				)
				.map_err(failed)?;
		}
		transaction.commit().map_err(failed)
	}

	/// What points at a URL: one lookup.
	pub fn links_to(&self, href: &str) -> Vec<LinkRow> {
		self.rows("SELECT source, href, label, show, title FROM links WHERE href = ?1 ORDER BY source", href)
	}

	/// What points at a URL or at anything under it (a card's state values with the card).
	pub fn links_under(&self, href: &str) -> Vec<LinkRow> {
		let connection = self.connection.lock();
		let Ok(mut statement) =
			connection.prepare("SELECT source, href, label, show, title FROM links WHERE href = ?1 OR href LIKE ?2 ESCAPE '!' ORDER BY source")
		else {
			return vec![];
		};

		statement.query_map(params![href, format!("{}/%", like(href))], row_of).map(|rows| rows.flatten().collect()).unwrap_or_default()
	}

	/// The links that leave an item.
	pub fn links_from(&self, source: &str) -> Vec<LinkRow> {
		self.rows("SELECT source, href, label, show, title FROM links WHERE source = ?1", source)
	}

	/// Every distinct URL any link points at.
	pub fn link_targets(&self) -> Vec<String> {
		let connection = self.connection.lock();
		let Ok(mut statement) = connection.prepare("SELECT DISTINCT href FROM links") else { return vec![] };

		statement.query_map([], |row| row.get::<_, String>(0)).map(|rows| rows.flatten().collect()).unwrap_or_default()
	}

	fn rows(&self, query: &str, key: &str) -> Vec<LinkRow> {
		let connection = self.connection.lock();
		let Ok(mut statement) = connection.prepare(query) else { return vec![] };

		statement.query_map(params![key], row_of).map(|rows| rows.flatten().collect()).unwrap_or_default()
	}

	// ---- the search index: the words on each canvas

	/// Replaces the words the index holds for one canvas.
	pub fn set_texts(&self, canvas: &str, rows: &[TextRow]) -> ApiResult<()> {
		let mut connection = self.connection.lock();
		let transaction = connection.transaction().map_err(failed)?;
		transaction.execute("DELETE FROM texts WHERE canvas = ?1", params![canvas]).map_err(failed)?;
		for row in rows {
			transaction
				.execute(
					"INSERT INTO texts (url, kind, title, place, canvas) VALUES (?1, ?2, ?3, ?4, ?5)",
					params![row.url, row.kind, row.title, row.place, canvas],
				)
				.map_err(failed)?;
		}
		transaction.commit().map_err(failed)
	}

	/// The items whose words hold a piece of text, whatever its case.
	pub fn find_texts(&self, piece: &str, limit: usize) -> Vec<TextRow> {
		let connection = self.connection.lock();
		let Ok(mut statement) = connection.prepare("SELECT url, kind, title, place FROM texts WHERE title LIKE ?1 ESCAPE '!' LIMIT ?2") else { return vec![] };

		statement
			.query_map(params![format!("%{}%", like(piece)), limit as i64], |row| {
				Ok(TextRow { url: row.get(0)?, kind: row.get(1)?, title: row.get(2)?, place: row.get(3)? })
			})
			.map(|rows| rows.flatten().collect())
			.unwrap_or_default()
	}

	// ---- the outlines: each canvas as boxes, for its tile on Home (C.7)

	/// Keeps a canvas's outline, as JSON, with the version of the canvas it was made from.
	pub fn set_outline(&self, canvas: &str, version: &str, outline: &str) {
		let _ =
			self.connection.lock().execute("INSERT OR REPLACE INTO outlines (canvas, version, outline) VALUES (?1, ?2, ?3)", params![canvas, version, outline]);
	}

	/// A canvas's outline as kept: the version of the canvas it was made from, and its JSON.
	pub fn outline(&self, canvas: &str) -> Option<(String, String)> {
		self.connection.lock().query_row("SELECT version, outline FROM outlines WHERE canvas = ?1", params![canvas], |row| Ok((row.get(0)?, row.get(1)?))).ok()
	}

	/// Forgets one canvas's outline, or (None) every canvas's.
	pub fn forget_outlines(&self, canvas: Option<&str>) {
		let _ = self.connection.lock().execute("DELETE FROM outlines WHERE ?1 IS NULL OR canvas = ?1", params![canvas]);
	}

	// ---- the search index of agents' conversations (3.22)

	/// Indexes one message of an agent's conversation.
	pub fn add_said(&self, agent: &str, seq: u64, turn: &str, author: &str, words: &str) {
		let _ = self
			.connection
			.lock()
			.execute("INSERT INTO said (words, agent, seq, turn, author) VALUES (?1, ?2, ?3, ?4, ?5)", params![words, agent, seq as i64, turn, author]);
	}

	/// Forgets an agent's messages: it was reset or removed.
	pub fn forget_said(&self, agent: &str) {
		let _ = self.connection.lock().execute("DELETE FROM said WHERE agent = ?1", params![agent]);
	}

	/// The messages holding every word typed (each as the start of a word), best first: agent, seq, turn, author, a piece around the match.
	pub fn find_said(&self, typed: &str, limit: usize) -> Vec<SaidRow> {
		let query: Vec<String> =
			typed.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()).map(|word| format!("\"{}\"*", word.replace('"', ""))).collect();
		if query.is_empty() {
			return vec![];
		}
		let connection = self.connection.lock();
		let Ok(mut statement) =
			connection.prepare("SELECT agent, seq, turn, author, snippet(said, 0, '', '', '…', 12) FROM said WHERE said MATCH ?1 ORDER BY rank LIMIT ?2")
		else {
			return vec![];
		};
		statement
			.query_map(params![query.join(" "), limit as i64], |row| {
				Ok(SaidRow { agent: row.get(0)?, seq: row.get::<_, i64>(1)? as u64, turn: row.get(2)?, author: row.get(3)?, piece: row.get(4)? })
			})
			.map(|rows| rows.flatten().collect())
			.unwrap_or_default()
	}

	// ---- small things kept between runs

	pub fn keep(&self, key: &str, value: &str) {
		let _ = self.connection.lock().execute("INSERT OR REPLACE INTO kept (key, value) VALUES (?1, ?2)", params![key, value]);
	}

	pub fn kept(&self, key: &str) -> Option<String> {
		self.connection.lock().query_row("SELECT value FROM kept WHERE key = ?1", params![key], |row| row.get(0)).ok()
	}
}

fn row_of(row: &rusqlite::Row<'_>) -> rusqlite::Result<LinkRow> {
	Ok(LinkRow { source: row.get(0)?, href: row.get(1)?, label: row.get(2)?, show: row.get(3)?, title: row.get(4)? })
}

#[cfg(test)]
mod tests {
	use super::*;

	fn link(source: &str, href: &str) -> LinkRow {
		LinkRow { source: source.into(), href: href.into(), label: "depends on".into(), show: "arrow".into(), title: "A note".into() }
	}

	#[test]
	fn who_points_here_is_one_lookup() {
		let db = Db::open(Path::new(":memory:")).unwrap();
		db.set_links("plan", &[link("#item/plan/note", "#item/plan/card"), link("#item/plan/note", "#card/pricing/state/seats")]).unwrap();
		db.set_links("research", &[link("#item/research/a", "#item/plan/card")]).unwrap();
		assert_eq!(db.links_to("#item/plan/card").len(), 2);
		assert_eq!(db.links_under("#card/pricing").len(), 1);
		assert_eq!(db.links_from("#item/plan/note").len(), 2);
		// a canvas's links are replaced whole
		db.set_links("plan", &[]).unwrap();
		assert_eq!(db.links_to("#item/plan/card").len(), 1);
	}

	#[test]
	fn the_sequence_goes_on_from_the_last_run() {
		let db = Db::open(Path::new(":memory:")).unwrap();
		assert_eq!(db.last_seq(), 0);
		db.log_event(41, 1_000, "deck.changed", None, "{}");
		assert_eq!(db.last_seq(), 41);
		db.keep("home.camera", "{}");
		assert_eq!(db.kept("home.camera").as_deref(), Some("{}"));
	}

	#[test]
	fn an_outline_is_kept_per_canvas_and_replaced_whole() {
		let db = Db::open(Path::new(":memory:")).unwrap();
		assert_eq!(db.outline("plan"), None);
		db.set_outline("plan", "v1", "{}");
		db.set_outline("plan", "v2", "{\"boxes\":[]}");
		db.set_outline("research", "v1", "{}");
		assert_eq!(db.outline("plan"), Some(("v2".to_string(), "{\"boxes\":[]}".to_string())));
		db.forget_outlines(Some("plan"));
		assert_eq!((db.outline("plan"), db.outline("research").is_some()), (None, true));
		db.forget_outlines(None);
		assert_eq!(db.outline("research"), None);
	}
}
