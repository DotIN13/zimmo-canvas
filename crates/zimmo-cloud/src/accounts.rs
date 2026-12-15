//! Who is let in (spec B.7): accounts, the machines of each, sign-ins in a browser, and the short
//! codes by which a machine becomes a machine of an account.
//!
//! ```text
//! accounts.sqlite
//!   accounts   id, email, name, password (pbkdf2$rounds$salt$hash), made
//!   machines   id, account, name, key (its SHA-256), made, seen
//!   sessions   token (its SHA-256), account, until
//!   codes      code, secret (its SHA-256), name, account?, until
//!   decks      account, id, name, made      one row an account: its deck
//! ```
//!
//! Nothing that lets anyone in is kept as it is: a password is put through PBKDF2, and a
//! machine's key, a session's token and a code's secret are kept as their SHA-256, which is
//! enough because each is 32 bytes of chance. A machine never sees the password and the browser
//! never sees a machine's key: the machine shows a code, the person signs in at the cloud's own
//! page and types it, and the machine, which alone holds the code's secret, collects its key.

use parking_lot::Mutex;
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::Path;
use zimmo_sync::rules;

/// Why someone was not let in, or something was not done.
#[derive(Clone, Debug, PartialEq)]
pub enum Problem {
	/// Not an email address.
	Email,
	/// A password shorter than the rules allow.
	Weak,
	/// An account with that email is there already.
	Taken,
	/// The email or the password is not right.
	Wrong,
	/// Too many wrong passwords: wait.
	Wait,
	/// No such code, or its time is up.
	Code,
	/// More machines than an account may have.
	Limit,
	/// The account's deck is another one than the deck named.
	OtherDeck,
	/// Not a name a deck may go by.
	Name,
	/// The books could not be read or written.
	Trouble(String),
}

impl Problem {
	/// The problem in words, for the person.
	pub fn text(&self) -> String {
		match self {
			Problem::Email => "That is not an email address".into(),
			Problem::Weak => format!("A password has at least {} characters", rules().account.password_least),
			Problem::Taken => "There is an account with that email already".into(),
			Problem::Wrong => "The email or the password is not right".into(),
			Problem::Wait => "Too many wrong passwords. Try again in a quarter of an hour".into(),
			Problem::Code => "That code is not waiting. Start again on the machine".into(),
			Problem::Limit => "This account has as many as it may".into(),
			Problem::Name => "That is not a name a deck may go by".into(),
			Problem::OtherDeck => "This account's deck is another one. The machine asks which, and joins that".into(),
			Problem::Trouble(e) => format!("The cloud could not do that: {e}"),
		}
	}
}

impl From<rusqlite::Error> for Problem {
	fn from(e: rusqlite::Error) -> Problem {
		Problem::Trouble(e.to_string())
	}
}

#[derive(Clone, Debug, PartialEq)]
pub struct Account {
	pub id: String,
	pub email: String,
	pub name: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Machine {
	pub id: String,
	pub account: String,
	pub name: String,
	pub made: u64,
	pub seen: u64,
}

/// What a machine is given when it asks to be signed in.
#[derive(Clone, Debug, PartialEq)]
pub struct Started {
	/// What the person types at the cloud's page.
	pub code: String,
	/// What the machine keeps to itself and collects its key with.
	pub secret: String,
	pub until: u64,
}

pub struct Accounts {
	db: Mutex<Connection>,
	/// Rounds of PBKDF2 for a new password; the rules' figure, fewer in tests.
	rounds: u32,
	/// Wrong passwords in a row, by email: how many, and when the last was.
	wrong: Mutex<HashMap<String, (u32, u64)>>,
}

impl Accounts {
	pub fn open(path: &Path, rounds: u32) -> Result<Accounts, Problem> {
		let db = Connection::open(path)?;
		db.execute_batch(
			"PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;
			CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password TEXT NOT NULL, made INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS machines (id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id), name TEXT NOT NULL, key TEXT NOT NULL, made INTEGER NOT NULL, seen INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id), until INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, secret TEXT NOT NULL UNIQUE, name TEXT NOT NULL, account TEXT, until INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS decks (account TEXT NOT NULL REFERENCES accounts(id), id TEXT NOT NULL, name TEXT NOT NULL, made INTEGER NOT NULL, PRIMARY KEY (account, id));",
		)?;
		Ok(Accounts { db: Mutex::new(db), rounds, wrong: Mutex::new(HashMap::new()) })
	}

	// ---- accounts and sign-ins

	/// Makes an account.
	pub fn create(&self, email: &str, password: &str, name: &str, now: u64) -> Result<Account, Problem> {
		let email = plain_email(email).ok_or(Problem::Email)?;
		if password.chars().count() < rules().account.password_least {
			return Err(Problem::Weak);
		}
		let name = match name.trim() {
			"" => email.split('@').next().unwrap_or("You").to_string(),
			given => given.chars().take(80).collect(),
		};
		let account = Account { id: format!("a{}", chance(8)), email, name };
		let kept = keep_password(password, self.rounds);
		let made = self.db.lock().execute(
			"INSERT INTO accounts (id, email, name, password, made) VALUES (?1, ?2, ?3, ?4, ?5)",
			params![account.id, account.email, account.name, kept, now as i64],
		);
		match made {
			Ok(_) => Ok(account),
			Err(rusqlite::Error::SqliteFailure(e, _)) if e.code == rusqlite::ErrorCode::ConstraintViolation => Err(Problem::Taken),
			Err(e) => Err(e.into()),
		}
	}

	/// Signs someone in by email and password. Gives the account and a token for the browser.
	pub fn sign_in(&self, email: &str, password: &str, now: u64) -> Result<(Account, String), Problem> {
		let email = plain_email(email).ok_or(Problem::Wrong)?;
		let rule = &rules().account;
		if let Some((tries, last)) = self.wrong.lock().get(&email).copied()
			&& tries >= rule.wrong_tries
			&& now.saturating_sub(last) < rule.wrong_wait
		{
			return Err(Problem::Wait);
		}
		let found: Option<(String, String, String)> = self
			.db
			.lock()
			.query_row("SELECT id, name, password FROM accounts WHERE email = ?1", params![email], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
			.optional()?;
		// the work of checking is done whether or not the account is there, so the time taken tells nothing
		let right = match &found {
			Some((_, _, kept)) => password_fits(password, kept),
			None => {
				let _ = password_fits(password, &keep_password("", self.rounds));
				false
			}
		};
		let Some((id, name, _)) = found.filter(|_| right) else {
			let mut wrong = self.wrong.lock();
			let entry = wrong.entry(email).or_insert((0, now));
			// a quarter of an hour of quiet starts the count again
			*entry = if now.saturating_sub(entry.1) >= rule.wrong_wait { (1, now) } else { (entry.0 + 1, now) };
			return Err(Problem::Wrong);
		};
		self.wrong.lock().remove(&email);
		let token = chance(32);
		let until = now + rule.session_days * 24 * 60 * 60 * 1000;
		let db = self.db.lock();
		db.execute("DELETE FROM sessions WHERE until < ?1", params![now as i64])?;
		db.execute("INSERT INTO sessions (token, account, until) VALUES (?1, ?2, ?3)", params![sha(&token), id, until as i64])?;
		Ok((Account { id, email, name }, token))
	}

	/// A session's token for an account just made, so making one signs in too.
	pub fn session_for(&self, account: &Account, now: u64) -> Result<String, Problem> {
		let token = chance(32);
		let until = now + rules().account.session_days * 24 * 60 * 60 * 1000;
		self.db.lock().execute("INSERT INTO sessions (token, account, until) VALUES (?1, ?2, ?3)", params![sha(&token), account.id, until as i64])?;
		Ok(token)
	}

	/// The account a browser's token is signed in to.
	pub fn session(&self, token: &str, now: u64) -> Option<Account> {
		let db = self.db.lock();
		db.query_row(
			"SELECT a.id, a.email, a.name FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.token = ?1 AND s.until > ?2",
			params![sha(token), now as i64],
			|row| Ok(Account { id: row.get(0)?, email: row.get(1)?, name: row.get(2)? }),
		)
		.optional()
		.ok()
		.flatten()
	}

	/// One account by its id.
	pub fn account(&self, id: &str) -> Option<Account> {
		let db = self.db.lock();
		db.query_row("SELECT id, email, name FROM accounts WHERE id = ?1", params![id], |row| {
			Ok(Account { id: row.get(0)?, email: row.get(1)?, name: row.get(2)? })
		})
		.optional()
		.ok()
		.flatten()
	}

	/// Writes the whole of what is kept here to another file, as it stands at one moment.
	pub fn copy_to(&self, file: &Path) -> Result<(), Problem> {
		let _ = std::fs::remove_file(file);
		let db = self.db.lock();
		db.execute("VACUUM INTO ?1", params![file.to_string_lossy()])?;
		Ok(())
	}

	/// The ids of every account.
	pub fn ids(&self) -> Vec<String> {
		let db = self.db.lock();
		let Ok(mut rows) = db.prepare("SELECT id FROM accounts") else { return vec![] };
		rows.query_map([], |row| row.get(0)).map(|rows| rows.flatten().collect()).unwrap_or_default()
	}

	pub fn sign_out(&self, token: &str) {
		let _ = self.db.lock().execute("DELETE FROM sessions WHERE token = ?1", params![sha(token)]);
	}

	// ---- a machine becomes a machine of an account

	/// A machine asks to be signed in: it is given a code to show and a secret to keep.
	pub fn start(&self, name: &str, now: u64) -> Result<Started, Problem> {
		let rule = &rules().code;
		// letters and digits that are not taken for one another when read aloud or typed
		const LETTERS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
		let code: String = (0..rule.letters).map(|_| LETTERS[rand::random_range(0..LETTERS.len())] as char).collect();
		let started = Started { code, secret: chance(32), until: now + rule.lasts };
		let name: String = match name.trim() {
			"" => "A machine".into(),
			given => given.chars().take(80).collect(),
		};
		let db = self.db.lock();
		db.execute("DELETE FROM codes WHERE until < ?1", params![now as i64])?;
		db.execute(
			"INSERT INTO codes (code, secret, name, account, until) VALUES (?1, ?2, ?3, NULL, ?4)",
			params![started.code, sha(&started.secret), name, started.until as i64],
		)?;
		Ok(started)
	}

	/// The name of the machine a code is waiting for, to show before the person says yes.
	pub fn waiting(&self, code: &str, now: u64) -> Option<String> {
		let db = self.db.lock();
		db.query_row("SELECT name FROM codes WHERE code = ?1 AND until > ?2 AND account IS NULL", params![plain_code(code), now as i64], |row| row.get(0))
			.optional()
			.ok()
			.flatten()
	}

	/// The signed-in person says the machine showing this code is theirs.
	pub fn approve(&self, account: &str, code: &str, now: u64) -> Result<String, Problem> {
		let db = self.db.lock();
		let code = plain_code(code);
		let name: Option<String> = db
			.query_row("SELECT name FROM codes WHERE code = ?1 AND until > ?2 AND account IS NULL", params![code, now as i64], |row| row.get(0))
			.optional()?;
		let name = name.ok_or(Problem::Code)?;
		let machines: i64 = db.query_row("SELECT COUNT(*) FROM machines WHERE account = ?1", params![account], |row| row.get(0))?;
		if machines as usize >= rules().account.machines {
			return Err(Problem::Limit);
		}
		db.execute("UPDATE codes SET account = ?1 WHERE code = ?2", params![account, code])?;
		Ok(name)
	}

	/// The machine collects its key with its secret: None while the person has not said yes. The
	/// key is given once; the code is gone with it.
	pub fn finish(&self, secret: &str, now: u64) -> Result<Option<(Machine, String, Account)>, Problem> {
		let mut db = self.db.lock();
		let found: Option<(String, Option<String>)> = db
			.query_row("SELECT name, account FROM codes WHERE secret = ?1 AND until > ?2", params![sha(secret), now as i64], |row| {
				Ok((row.get(0)?, row.get(1)?))
			})
			.optional()?;
		let (name, account) = found.ok_or(Problem::Code)?;
		let Some(account) = account else { return Ok(None) };
		let owner = db.query_row("SELECT id, email, name FROM accounts WHERE id = ?1", params![account], |row| {
			Ok(Account { id: row.get(0)?, email: row.get(1)?, name: row.get(2)? })
		})?;
		let machine = Machine { id: format!("m{}", chance(8)), account, name, made: now, seen: now };
		let key = chance(32);
		let step = db.transaction()?;
		step.execute("DELETE FROM codes WHERE secret = ?1", params![sha(secret)])?;
		step.execute(
			"INSERT INTO machines (id, account, name, key, made, seen) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
			params![machine.id, machine.account, machine.name, sha(&key), now as i64],
		)?;
		step.commit()?;
		Ok(Some((machine, key, owner)))
	}

	// ---- machines

	/// The machine a key belongs to, when the key is right and the machine has not been removed.
	pub fn machine(&self, id: &str, key: &str, now: u64) -> Option<Machine> {
		let db = self.db.lock();
		let machine = db
			.query_row("SELECT id, account, name, made, seen FROM machines WHERE id = ?1 AND key = ?2", params![id, sha(key)], |row| {
				Ok(Machine { id: row.get(0)?, account: row.get(1)?, name: row.get(2)?, made: row.get::<_, i64>(3)? as u64, seen: row.get::<_, i64>(4)? as u64 })
			})
			.optional()
			.ok()
			.flatten()?;
		let _ = db.execute("UPDATE machines SET seen = ?1 WHERE id = ?2", params![now as i64, id]);
		Some(machine)
	}

	pub fn machines(&self, account: &str) -> Vec<Machine> {
		let db = self.db.lock();
		let Ok(mut rows) = db.prepare("SELECT id, account, name, made, seen FROM machines WHERE account = ?1 ORDER BY made") else { return vec![] };
		let found = rows.query_map(params![account], |row| {
			Ok(Machine { id: row.get(0)?, account: row.get(1)?, name: row.get(2)?, made: row.get::<_, i64>(3)? as u64, seen: row.get::<_, i64>(4)? as u64 })
		});
		found.map(|machines| machines.flatten().collect()).unwrap_or_default()
	}

	/// Removes a machine: its key stops working. True when it was one of the account's.
	pub fn remove_machine(&self, account: &str, id: &str) -> bool {
		self.db.lock().execute("DELETE FROM machines WHERE id = ?1 AND account = ?2", params![id, account]).is_ok_and(|removed| removed > 0)
	}

	// ---- the deck

	/// Which deck is the account's, asked by a machine about to join, offering its own. An account
	/// has one deck: the one offered becomes it only when the account had none (`first`), and
	/// every later asker is given that one. Asked by two at once, one offer makes the deck.
	pub fn claim(&self, account: &str, id: &str, name: &str, now: u64) -> Result<Kept, Problem> {
		if !is_deck_id(id) {
			return Err(Problem::Name);
		}
		// one holder of the books at a time: the look and the writing down are one step
		let db = self.db.lock();
		if let Some(kept) = Self::deck_in(&db, account)? {
			return Ok(kept);
		}
		db.execute("INSERT INTO decks (account, id, name, made) VALUES (?1, ?2, ?3, ?4)", params![account, id, name, now as i64])?;
		Ok(Kept { id: id.to_string(), name: name.to_string(), made: now, first: true })
	}

	/// Lets a machine onto the line of a deck: the account's deck and no other. An account with
	/// no deck yet takes the one named, as `claim` would.
	pub fn deck(&self, account: &str, id: &str, name: &str, now: u64) -> Result<(), Problem> {
		let kept = self.claim(account, id, name, now)?;
		if kept.id == id { Ok(()) } else { Err(Problem::OtherDeck) }
	}

	/// The account's deck, when a machine has synced one.
	pub fn deck_of(&self, account: &str) -> Option<Kept> {
		Self::deck_in(&self.db.lock(), account).ok().flatten()
	}

	/// The first deck written down for an account is its deck. (Books from before an account had
	/// one deck may hold more rows: the later ones are never opened.)
	fn deck_in(db: &rusqlite::Connection, account: &str) -> Result<Option<Kept>, Problem> {
		let found = db
			.query_row("SELECT id, name, made FROM decks WHERE account = ?1 ORDER BY made, rowid LIMIT 1", params![account], |row| {
				Ok(Kept { id: row.get(0)?, name: row.get(1)?, made: row.get::<_, i64>(2)? as u64, first: false })
			})
			.optional()?;
		Ok(found)
	}
}

/// An account's deck as the books keep it. `first` says this asking made it the account's.
#[derive(Clone, Debug, PartialEq)]
pub struct Kept {
	pub id: String,
	pub name: String,
	pub made: u64,
	pub first: bool,
}

/// True for an id a deck may have: what the core gives one, safe as a folder's name.
pub fn is_deck_id(id: &str) -> bool {
	!id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// An email address in one way of writing it; None when it is not one.
fn plain_email(email: &str) -> Option<String> {
	let email = email.trim().to_lowercase();
	let (name, host) = email.split_once('@')?;
	let fits = !name.is_empty()
		&& host.contains('.')
		&& !host.starts_with('.')
		&& !host.ends_with('.')
		&& email.len() <= 254
		&& !email.chars().any(|c| c.is_whitespace() || c.is_control());
	fits.then_some(email)
}

/// A code as it is kept: its letters alone, in capitals, however it was typed.
fn plain_code(code: &str) -> String {
	code.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_uppercase()).collect()
}

/// Bytes of chance, as hexadecimal.
pub fn chance(bytes: usize) -> String {
	(0..bytes).map(|_| format!("{:02x}", rand::random::<u8>())).collect()
}

fn hex(bytes: &[u8]) -> String {
	bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The SHA-256 of a token, as hexadecimal: what is kept of it.
fn sha(token: &str) -> String {
	hex(&Sha256::digest(token.as_bytes()))
}

/// A password as it is kept: `pbkdf2$<rounds>$<salt>$<hash>`.
fn keep_password(password: &str, rounds: u32) -> String {
	let salt = chance(16);
	format!("pbkdf2${rounds}${salt}${}", stretched(password, &salt, rounds))
}

fn stretched(password: &str, salt: &str, rounds: u32) -> String {
	let mut out = [0u8; 32];
	pbkdf2::pbkdf2_hmac::<Sha256>(password.as_bytes(), salt.as_bytes(), rounds, &mut out);
	hex(&out)
}

/// True when a password is the one that was kept. Every character is compared, however early
/// two differ, so the time taken says nothing of how nearly right a guess was.
fn password_fits(password: &str, kept: &str) -> bool {
	let parts: Vec<&str> = kept.split('$').collect();
	let (Some(rounds), Some(salt), Some(hash)) = (parts.get(1).and_then(|r| r.parse().ok()), parts.get(2), parts.get(3)) else { return false };
	let made = stretched(password, salt, rounds);
	made.len() == hash.len() && made.bytes().zip(hash.bytes()).fold(0u8, |differ, (a, b)| differ | (a ^ b)) == 0
}

#[cfg(test)]
mod tests {
	use super::*;

	fn accounts(name: &str) -> Accounts {
		let folder = std::env::temp_dir().join(format!("zc-cloud-accounts-{name}-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&folder);
		std::fs::create_dir_all(&folder).unwrap();
		Accounts::open(&folder.join("accounts.sqlite"), 1_000).unwrap()
	}

	const DAY: u64 = 24 * 60 * 60 * 1000;

	#[test]
	fn an_account_is_made_once_and_signed_in_to_with_its_password_alone() {
		let accounts = accounts("made");
		let ada = accounts.create(" Ada@Example.org ", "correct horse battery", "Ada", 0).unwrap();
		assert_eq!((ada.email.as_str(), ada.name.as_str()), ("ada@example.org", "Ada"));
		assert_eq!(accounts.create("ada@example.org", "another long one", "", 0), Err(Problem::Taken));
		assert_eq!(accounts.create("not an email", "correct horse battery", "", 0), Err(Problem::Email));
		assert_eq!(accounts.create("ben@example.org", "short", "", 0), Err(Problem::Weak));
		let (who, token) = accounts.sign_in("ADA@example.org", "correct horse battery", 10).unwrap();
		assert_eq!(who, ada);
		assert_eq!(accounts.session(&token, 20), Some(ada.clone()));
		assert_eq!(accounts.session("not a token", 20), None);
		assert_eq!(accounts.session(&token, 31 * DAY), None, "a sign-in lasts thirty days");
		accounts.sign_out(&token);
		assert_eq!(accounts.session(&token, 20), None);
		assert_eq!(accounts.sign_in("ada@example.org", "wrong horse battery", 10), Err(Problem::Wrong));
		assert_eq!(accounts.sign_in("nobody@example.org", "correct horse battery", 10), Err(Problem::Wrong));
	}

	#[test]
	fn nothing_that_lets_anyone_in_is_kept_as_it_is() {
		let accounts = accounts("kept");
		let ada = accounts.create("ada@example.org", "correct horse battery", "Ada", 0).unwrap();
		let (_, token) = accounts.sign_in("ada@example.org", "correct horse battery", 0).unwrap();
		let started = accounts.start("Ada's Mac", 0).unwrap();
		accounts.approve(&ada.id, &started.code, 0).unwrap();
		let (_, key, _) = accounts.finish(&started.secret, 0).unwrap().unwrap();
		let db = accounts.db.lock();
		let mut all = String::new();
		for table in ["accounts", "machines", "sessions", "codes"] {
			let mut rows = db.prepare(&format!("SELECT * FROM {table}")).unwrap();
			let columns = rows.column_count();
			let mut found = rows.query([]).unwrap();
			while let Some(row) = found.next().unwrap() {
				for column in 0..columns {
					all.push_str(&row.get::<_, rusqlite::types::Value>(column).map(|v| format!("{v:?}")).unwrap_or_default());
				}
			}
		}
		for secret in ["correct horse battery", token.as_str(), key.as_str(), started.secret.as_str()] {
			assert!(!all.contains(secret), "{secret} is in the books");
		}
	}

	#[test]
	fn too_many_wrong_passwords_make_sign_in_wait() {
		let accounts = accounts("wait");
		accounts.create("ada@example.org", "correct horse battery", "Ada", 0).unwrap();
		for _ in 0..5 {
			assert_eq!(accounts.sign_in("ada@example.org", "wrong", 1_000), Err(Problem::Wrong));
		}
		assert_eq!(accounts.sign_in("ada@example.org", "correct horse battery", 2_000), Err(Problem::Wait), "even the right one waits");
		assert!(accounts.sign_in("ada@example.org", "correct horse battery", 1_000 + 900_000).is_ok());
		assert!(accounts.sign_in("ada@example.org", "correct horse battery", 1_000 + 900_001).is_ok(), "and the count starts again");
	}

	#[test]
	fn a_machine_is_signed_in_by_a_code_the_person_types() {
		let accounts = accounts("code");
		let ada = accounts.create("ada@example.org", "correct horse battery", "Ada", 0).unwrap();
		let started = accounts.start("Ada's Mac", 1_000).unwrap();
		assert_eq!(started.code.len(), 8);
		assert_eq!(accounts.finish(&started.secret, 2_000), Ok(None), "not yet: nobody said yes");
		assert_eq!(accounts.finish("another secret", 2_000), Err(Problem::Code));
		// typed in small letters with a dash, it is the same code
		let typed = format!("{}-{}", started.code[..4].to_lowercase(), &started.code[4..]);
		assert_eq!(accounts.waiting(&typed, 3_000).as_deref(), Some("Ada's Mac"));
		assert_eq!(accounts.approve(&ada.id, &typed, 3_000).as_deref(), Ok("Ada's Mac"));
		assert_eq!(accounts.approve(&ada.id, &typed, 3_000), Err(Problem::Code), "a code is said yes to once");
		let (machine, key, owner) = accounts.finish(&started.secret, 4_000).unwrap().unwrap();
		assert_eq!((machine.account.as_str(), machine.name.as_str(), owner), (ada.id.as_str(), "Ada's Mac", ada.clone()));
		assert_eq!(accounts.finish(&started.secret, 5_000), Err(Problem::Code), "the key is given once");
		assert_eq!(accounts.machine(&machine.id, &key, 6_000).map(|m| m.id), Some(machine.id.clone()));
		assert_eq!(accounts.machine(&machine.id, "another key", 6_000), None);
		assert_eq!(accounts.machines(&ada.id).iter().map(|m| (m.name.as_str(), m.seen)).collect::<Vec<_>>(), vec![("Ada's Mac", 6_000)]);
		// a code not typed in time is gone
		let late = accounts.start("Another", 10_000).unwrap();
		assert_eq!(accounts.approve(&ada.id, &late.code, 10_000 + 600_001), Err(Problem::Code));
	}

	#[test]
	fn a_machine_removed_is_not_let_in_and_only_its_account_removes_it() {
		let accounts = accounts("removed");
		let ada = accounts.create("ada@example.org", "correct horse battery", "Ada", 0).unwrap();
		let ben = accounts.create("ben@example.org", "another long password", "Ben", 0).unwrap();
		let started = accounts.start("Ada's Mac", 0).unwrap();
		accounts.approve(&ada.id, &started.code, 0).unwrap();
		let (machine, key, _) = accounts.finish(&started.secret, 0).unwrap().unwrap();
		assert!(!accounts.remove_machine(&ben.id, &machine.id), "not another account's to remove");
		assert!(accounts.machine(&machine.id, &key, 1).is_some());
		assert!(accounts.remove_machine(&ada.id, &machine.id));
		assert_eq!(accounts.machine(&machine.id, &key, 1), None);
	}

	#[test]
	fn an_account_has_one_deck_and_the_first_offered_is_it() {
		let accounts = accounts("decks");
		let ada = accounts.create("ada@example.org", "correct horse battery", "Ada", 0).unwrap();
		let bo = accounts.create("bo@example.org", "correct horse battery", "Bo", 0).unwrap();
		assert_eq!(accounts.deck_of(&ada.id), None, "no deck until a machine has synced one");
		// the first machine's deck becomes the account's
		let first = accounts.claim(&ada.id, "k3j9x0a1b2c3", "Work", 5).unwrap();
		assert_eq!((first.id.as_str(), first.name.as_str(), first.made, first.first), ("k3j9x0a1b2c3", "Work", 5, true));
		// every later machine is given that one, whatever it offers, and its name stays
		let second = accounts.claim(&ada.id, "zzzz9999aaaa", "Laptop's deck", 9).unwrap();
		assert_eq!((second.id.as_str(), second.name.as_str(), second.first), ("k3j9x0a1b2c3", "Work", false));
		assert_eq!(accounts.deck_of(&ada.id).map(|deck| deck.id), Some("k3j9x0a1b2c3".to_string()));
		// the line is joined on the account's deck and no other
		assert_eq!(accounts.deck(&ada.id, "k3j9x0a1b2c3", "Work", 10), Ok(()));
		assert_eq!(accounts.deck(&ada.id, "zzzz9999aaaa", "x", 10), Err(Problem::OtherDeck));
		assert_eq!(accounts.deck(&ada.id, "../etc", "x", 0), Err(Problem::Name));
		// another account's deck is its own, under whatever id
		assert!(accounts.claim(&bo.id, "k3j9x0a1b2c3", "Bo's", 11).unwrap().first);
		// a machine that never asked joins the line straight away: its deck is the account's when there is none
		let cy = accounts.create("cy@example.org", "correct horse battery", "Cy", 0).unwrap();
		assert_eq!(accounts.deck(&cy.id, "onlyone00001", "Cy's", 12), Ok(()));
		assert_eq!(accounts.deck_of(&cy.id).map(|deck| deck.name), Some("Cy's".to_string()));
	}
}
