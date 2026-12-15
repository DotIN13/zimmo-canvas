//! The figures of sync, read once from `rules/sync.json` (built into the program).

use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Debug, Deserialize)]
pub struct Rules {
	pub push: Push,
	pub names: Names,
	pub changes: Changes,
	pub gone: Gone,
	pub files: Files,
	pub line: Line,
	pub check: Check,
	pub keep: Keep,
	pub code: Code,
	pub account: Account,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
	/// Rounds of PBKDF2 a password is put through before it is kept.
	pub rounds: u32,
	/// The fewest characters a password may have.
	pub password_least: usize,
	/// Days a sign-in in a browser lasts.
	pub session_days: u64,
	/// Wrong passwords in a row before sign-in is refused for `wrong_wait` milliseconds.
	pub wrong_tries: u32,
	pub wrong_wait: u64,
	/// The most machines an account may have. (It has one deck: there is no figure for decks.)
	pub machines: usize,
	/// The most bytes an account may keep on the cloud: its files and its shares together.
	pub bytes: u64,
}

/// The cloud's own housekeeping.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Keep {
	/// Milliseconds between two sweeps of files nothing names any more.
	pub sweep_every: u64,
	/// Milliseconds between two backups, when the cloud is told where to keep one.
	pub backup_every: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Push {
	/// Milliseconds a history rests before it is pushed.
	pub settle: u64,
	/// The most bytes one push may carry.
	pub largest: usize,
	/// The most pushes a machine may make in a minute.
	pub a_minute: u32,
}

#[derive(Debug, Deserialize)]
pub struct Names {
	/// The most bytes a history's name may have.
	pub longest: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
	/// Bytes of change list past which the cell folds it into each history's whole state.
	pub fold_past: u64,
	/// How many changes are sent in one go while a machine catches up.
	pub at_once: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gone {
	/// Days a history taken away is still held, to come back.
	pub kept_days: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Files {
	/// Bytes in one part of a file.
	pub part: u64,
	/// Bytes past which a file stays on its machine until asked for; each machine may set its own.
	pub waits_past: u64,
	/// Days a file's bytes are kept after nothing names them.
	pub kept_days: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
	/// Messages that may wait for a slow machine before it is dropped to catch up later.
	pub queue: usize,
	/// Milliseconds before the first try to join again, doubled each time up to `retry_most`.
	pub retry_first: u64,
	pub retry_most: u64,
	/// Milliseconds of nothing said before a side asks whether the other is there.
	pub quiet: u64,
}

#[derive(Debug, Deserialize)]
pub struct Check {
	/// Milliseconds between two comparisons of a machine's histories with the cell's.
	pub every: u64,
}

#[derive(Debug, Deserialize)]
pub struct Code {
	/// Letters in the code a machine shows to be signed in.
	pub letters: usize,
	/// Milliseconds the code is good for.
	pub lasts: u64,
}

/// The rules, read once.
pub fn rules() -> &'static Rules {
	static RULES: OnceLock<Rules> = OnceLock::new();
	RULES.get_or_init(|| match serde_json::from_str(include_str!("../../../rules/sync.json")) {
		Ok(rules) => rules,
		// the file is built in, and the test below reads it: this cannot be reached in a build that passed
		Err(e) => panic!("rules/sync.json could not be read: {e}"),
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn the_rules_read_and_say_what_the_spec_says() {
		let rules = rules();
		assert_eq!(rules.push.settle, 300);
		assert_eq!(rules.push.largest, 16 * 1024 * 1024);
		assert_eq!(rules.files.part, 8 * 1024 * 1024);
		assert_eq!(rules.files.waits_past, 50 * 1024 * 1024);
		assert_eq!((rules.gone.kept_days, rules.files.kept_days), (30, 30));
		assert!(rules.line.retry_first < rules.line.retry_most);
	}
}
