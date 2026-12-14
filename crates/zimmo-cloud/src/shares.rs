//! Shared canvases as the cloud keeps them (spec B.10): finished copies an owner's machine
//! wrote, kept as plain files apart from the decks, and handed to whoever may look.
//!
//! ```text
//! shares/<id>/record.json     whose it is, who may look, how it stands, its versions
//! shares/<id>/v<n>/…          the files of one version, as the machine sent them
//! shares/<id>/coming/…        a version being sent: nobody is shown it until it is whole
//! shares/<id>/down            there when whoever runs the cloud took the share down
//! reports.jsonl               what people reported, a line each
//! ```
//!
//! The cloud never makes or changes a copy. It checks that what arrived is what the machine
//! said it would send (every file's size and fingerprint), and only then shows the version. An
//! id is long and made by chance, so a link cannot be guessed; the last few versions are kept,
//! so a fork can ask what changed since the one it was made from.
//!
//! The cloud is the second of three fences round a still page (the owner's machine writes it
//! clean; the browser is told to run nothing): a page or a drawing that holds anything that
//! runs, a picture whose bytes are not a picture's, or a card's own files in a share not set
//! to send them, and the whole version is refused.

use crate::accounts::chance;
use crate::blobs::fingerprint_of;
use serde_json::{Map, Value, json};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

static RULES: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../../../rules/share.json")).expect("rules/share.json is JSON"));

pub fn rule(path: &str) -> u64 {
	RULES.pointer(path).and_then(Value::as_u64).unwrap_or_else(|| panic!("rules/share.json has no {path}"))
}

/// Why something asked of a share was not done.
#[derive(Debug, PartialEq)]
pub enum Refused {
	/// There is no such share, or it is not the asker's to change.
	Missing,
	/// What was asked cannot be: said in words.
	Bad(String),
	/// More than an account may keep.
	Limit(String),
	Trouble(String),
}

impl From<io::Error> for Refused {
	fn from(e: io::Error) -> Self {
		Refused::Trouble(e.to_string())
	}
}

pub struct Shares {
	data: PathBuf,
	/// One change to the records at a time.
	owner: parking_lot::Mutex<()>,
	/// Who was let look at a share for named people, in a browser: a word that stands for
	/// "this reader may look at this share", until a time. Held in memory: after a restart a
	/// reader is asked again, which they do not see.
	looks: parking_lot::Mutex<std::collections::HashMap<String, Look>>,
}

struct Look {
	share: String,
	until: u64,
	/// True for the word that is carried from the accounts' address to the shares' address:
	/// good for one use and a minute.
	once: bool,
}

/// True for an id a share may have: letters and digits, as long as the rules say.
pub fn is_id(id: &str) -> bool {
	id.len() as u64 == rule("/id/letters") && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// True for a path a file of a copy may have: plain parts between slashes, no way up or out.
pub fn is_path(path: &str) -> bool {
	!path.is_empty()
		&& path.len() <= 300
		&& path.split('/').all(|part| {
			!part.is_empty()
				&& part != "."
				&& part != ".."
				&& !part.starts_with('.')
				&& part.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ' | '(' | ')'))
		})
}

fn made_id() -> String {
	let letters = rule("/id/letters") as usize;
	// chance() gives hexadecimal; more letters of the alphabet make a shorter id as hard to guess
	let mut id = String::new();
	while id.len() < letters {
		for pair in chance(32).as_bytes().chunks(2) {
			let n = u8::from_str_radix(std::str::from_utf8(pair).unwrap_or("0"), 16).unwrap_or(0);
			// 252 is the largest multiple of 36 a byte holds: past it a byte would favour some letters
			if n < 252 && id.len() < letters {
				id.push(char::from_digit(u32::from(n % 36), 36).unwrap_or('a'));
			}
		}
	}
	id
}

impl Shares {
	pub fn new(data: PathBuf) -> Shares {
		Shares { data, owner: parking_lot::Mutex::new(()), looks: parking_lot::Mutex::new(std::collections::HashMap::new()) }
	}

	fn folder(&self, id: &str) -> PathBuf {
		self.data.join("shares").join(id)
	}

	/// A share's record, when there is one by that id.
	pub fn record(&self, id: &str) -> Option<Value> {
		if !is_id(id) {
			return None;
		}
		fs::read(self.folder(id).join("record.json")).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object)
	}

	fn write_record(&self, id: &str, record: &Value) -> io::Result<()> {
		let folder = self.folder(id);
		fs::create_dir_all(&folder)?;
		let beside = folder.join("record.json.next");
		fs::write(&beside, serde_json::to_vec_pretty(record).unwrap_or_default())?;
		fs::rename(beside, folder.join("record.json"))
	}

	/// The shares of one account, newest first.
	pub fn of(&self, account: &str) -> Vec<Value> {
		let mut all: Vec<Value> = fs::read_dir(self.data.join("shares"))
			.into_iter()
			.flatten()
			.flatten()
			.filter_map(|entry| self.record(entry.file_name().to_str()?))
			.filter(|record| record["account"] == account)
			.collect();
		all.sort_by_key(|record| std::cmp::Reverse(record["made"].as_u64().unwrap_or(0)));
		all
	}

	/// What a call may set of a share: who may look, whether it may be forked and run live, how
	/// it follows its canvas, its title and its licence line.
	fn settings(record: &mut Value, set: &Value) -> Result<(), Refused> {
		if let Some(title) = set.get("title").and_then(Value::as_str) {
			record["title"] = json!(title.chars().take(rule("/cloud/titleMost") as usize).collect::<String>());
		}
		match set.get("who") {
			None | Some(Value::Null) => {}
			Some(Value::String(word)) if word == "link" => record["who"] = json!("link"),
			Some(Value::Array(named)) => {
				let named: Vec<String> =
					named.iter().filter_map(Value::as_str).map(|email| email.trim().to_lowercase()).filter(|email| email.contains('@')).collect();
				if named.is_empty() || named.len() as u64 > rule("/cloud/namedMost") {
					return Err(Refused::Bad(format!("who is \"link\" or up to {} people's addresses", rule("/cloud/namedMost"))));
				}
				record["who"] = json!(named);
			}
			_ => return Err(Refused::Bad("who is \"link\", for anyone who has it, or a list of people's addresses".into())),
		}
		for key in ["fork", "live"] {
			if let Some(value) = set.get(key).and_then(Value::as_bool) {
				record[key] = json!(value);
			}
		}
		match set.get("follows").and_then(Value::as_str) {
			None => {}
			Some(follows @ ("published" | "current")) => record["follows"] = json!(follows),
			Some(_) => return Err(Refused::Bad("follows is \"published\" or \"current\"".into())),
		}
		if let Some(licence) = set.get("licence") {
			record["licence"] = licence.as_str().map(|line| json!(line.chars().take(200).collect::<String>())).unwrap_or(Value::Null);
		}
		if let Some(canvas) = set.get("canvas").and_then(Value::as_str) {
			record["canvas"] = json!(canvas.chars().take(200).collect::<String>());
		}
		Ok(())
	}

	/// Makes a share for an account: nothing is shown until its first version is whole.
	pub fn create(&self, account: &str, owner: &str, set: &Value, now: u64) -> Result<Value, Refused> {
		let _one = self.owner.lock();
		if self.of(account).len() as u64 >= rule("/cloud/sharesMost") {
			return Err(Refused::Limit(format!("An account keeps up to {} shares: revoke one first", rule("/cloud/sharesMost"))));
		}
		let id = made_id();
		let mut record = json!({
			"id": id, "account": account, "owner": owner, "title": "", "canvas": null, "who": "link", "fork": true, "live": false,
			"follows": "published", "licence": null, "version": 0, "versions": [], "made": now, "updated": now, "seen": { "count": 0, "days": {} }, "reports": 0,
		});
		Self::settings(&mut record, set)?;
		self.write_record(&id, &record)?;
		Ok(record)
	}

	/// The record of a share that is the account's own.
	fn own(&self, account: &str, id: &str) -> Result<Value, Refused> {
		self.record(id).filter(|record| record["account"] == account).ok_or(Refused::Missing)
	}

	pub fn set(&self, account: &str, id: &str, set: &Value, now: u64) -> Result<Value, Refused> {
		let _one = self.owner.lock();
		let mut record = self.own(account, id)?;
		Self::settings(&mut record, set)?;
		record["updated"] = json!(now);
		self.write_record(id, &record)?;
		Ok(record)
	}

	/// Takes a share away: its files are removed, and its link opens nothing.
	pub fn revoke(&self, account: &str, id: &str) -> Result<(), Refused> {
		let _one = self.owner.lock();
		self.own(account, id)?;
		Ok(fs::remove_dir_all(self.folder(id))?)
	}

	/// One file of the version a machine is sending.
	pub fn put(&self, account: &str, id: &str, path: &str, bytes: &[u8]) -> Result<(), Refused> {
		self.own(account, id)?;
		if !is_path(path) {
			return Err(Refused::Bad(format!("{path} is not a path a file of a copy may have")));
		}
		if bytes.len() as u64 > rule("/copy/fileMost") {
			return Err(Refused::Limit(format!("{path} is larger than a shared copy may hold")));
		}
		let coming = self.folder(id).join("coming");
		let file = path.split('/').fold(coming.clone(), |file, part| file.join(part));
		if let Some(parent) = file.parent() {
			fs::create_dir_all(parent)?;
		}
		Ok(fs::write(file, bytes)?)
	}

	/// The version being sent is whole: every file the machine named is there with the size and
	/// the fingerprint it said, and nothing else. It becomes the version people are shown, and
	/// versions past the few that are kept go.
	pub fn publish(&self, account: &str, id: &str, files: &Map<String, Value>, room: u64, now: u64) -> Result<Value, Refused> {
		let _one = self.owner.lock();
		let mut record = self.own(account, id)?;
		let folder = self.folder(id);
		let coming = folder.join("coming");
		if !files.contains_key("canvas.pen") || !files.contains_key("share.json") {
			return Err(Refused::Bad("a copy holds canvas.pen and share.json".into()));
		}
		if files.len() as u64 > rule("/copy/filesMost") + 2 {
			return Err(Refused::Limit("the copy holds more files than a share may".into()));
		}
		let mut bytes_all = 0u64;
		for (path, said) in files {
			if !is_path(path) {
				return Err(Refused::Bad(format!("{path} is not a path a file of a copy may have")));
			}
			let file = path.split('/').fold(coming.clone(), |file, part| file.join(part));
			let bytes = fs::read(&file).map_err(|_| Refused::Bad(format!("{path} was not sent")))?;
			if said["size"].as_u64() != Some(bytes.len() as u64) || said["fingerprint"].as_str() != Some(fingerprint_of(&bytes).as_str()) {
				return Err(Refused::Bad(format!("{path} is not the file that was named: send it again")));
			}
			if let Some(why) = unfit(path, &bytes, record["live"] == true) {
				return Err(Refused::Bad(format!("{path} {why}: nothing of this version is shown")));
			}
			bytes_all += bytes.len() as u64;
		}
		if bytes_all > rule("/copy/bytesMost") {
			return Err(Refused::Limit("the copy is larger than a share may be".into()));
		}
		if bytes_all > room {
			return Err(Refused::Limit("This account keeps as much as it may: revoke a share or make room, then share again".into()));
		}
		// a file that was sent and not named is not part of the copy
		let named: std::collections::HashSet<&String> = files.keys().collect();
		for extra in listed(&coming).into_iter().filter(|path| !named.contains(path)) {
			let _ = fs::remove_file(extra.split('/').fold(coming.clone(), |file, part| file.join(part)));
		}
		let version = record["version"].as_u64().unwrap_or(0) + 1;
		// share.json is the machine's, with what only the cloud knows written in: the id, whose it is, the version
		let share_file = coming.join("share.json");
		let mut share: Value = fs::read(&share_file)
			.ok()
			.and_then(|bytes| serde_json::from_slice(&bytes).ok())
			.filter(Value::is_object)
			.ok_or_else(|| Refused::Bad("share.json is not JSON".into()))?;
		share["id"] = record["id"].clone();
		share["owner"] = record["owner"].clone();
		share["version"] = json!(version);
		for key in ["fork", "live", "follows", "licence"] {
			share[key] = record[key].clone();
		}
		fs::write(&share_file, serde_json::to_vec_pretty(&share).unwrap_or_default())?;
		fs::rename(&coming, folder.join(format!("v{version}")))?;
		let mut versions: Vec<u64> = record["versions"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
		versions.push(version);
		let kept = rule("/versions/kept") as usize;
		while versions.len() > kept {
			let _ = fs::remove_dir_all(folder.join(format!("v{}", versions.remove(0))));
		}
		record["version"] = json!(version);
		record["versions"] = json!(versions);
		record["updated"] = json!(now);
		if record["title"].as_str().unwrap_or_default().is_empty() {
			record["title"] = share["title"].clone();
		}
		self.write_record(id, &record)?;
		Ok(record)
	}

	/// Whether someone may look at a share: anyone for a link share, else the named people.
	pub fn may_look(record: &Value, email: Option<&str>, account: Option<&str>) -> bool {
		if account.is_some_and(|account| record["account"] == account) || record["who"] == "link" {
			return true;
		}
		let Some(email) = email.map(str::to_lowercase) else { return false };
		record["who"].as_array().is_some_and(|named| named.iter().any(|one| one.as_str() == Some(email.as_str())))
	}

	/// One file of a share: of the version said, or the one people are shown now.
	pub fn read(&self, id: &str, version: Option<u64>, path: &str) -> Option<Vec<u8>> {
		if self.is_down(id) {
			return None;
		}
		let record = self.record(id)?;
		let version = version.unwrap_or(record["version"].as_u64()?);
		if version == 0 || !is_path(path) || !record["versions"].as_array().is_some_and(|kept| kept.iter().any(|one| one.as_u64() == Some(version))) {
			return None;
		}
		let file = path.split('/').fold(self.folder(id).join(format!("v{version}")), |file, part| file.join(part));
		let bytes = fs::read(file).ok()?;
		if path != "share.json" {
			return Some(bytes);
		}
		// how the share stands is said as it is now, whichever version is read: an owner who
		// stops it being forked stops it for the versions already sent
		let mut share: Value = serde_json::from_slice(&bytes).ok()?;
		for key in ["fork", "follows", "licence"] {
			share[key] = record[key].clone();
		}
		serde_json::to_vec_pretty(&share).ok()
	}

	/// Notes that a share was looked at, for its owner to see: counted by day and nothing else,
	/// so nobody learns who looked or when in the day.
	pub fn seen(&self, id: &str, now: u64) {
		let _one = self.owner.lock();
		if let Some(mut record) = self.record(id) {
			let today = day_of(now);
			let mut days = record["seen"]["days"].as_object().cloned().unwrap_or_default();
			days.insert(today.clone(), json!(days.get(&today).and_then(Value::as_u64).unwrap_or(0) + 1));
			while days.len() as u64 > rule("/cloud/looksDays") {
				let Some(oldest) = days.keys().min().cloned() else { break };
				days.remove(&oldest);
			}
			record["seen"] = json!({ "count": record["seen"]["count"].as_u64().unwrap_or(0) + 1, "days": days });
			let _ = self.write_record(id, &record);
		}
	}

	/// A word that lets its holder look at one share: to carry across once, or to keep.
	pub fn let_look(&self, share: &str, once: bool, now: u64) -> String {
		let mut looks = self.looks.lock();
		looks.retain(|_, look| look.until > now);
		let word = chance(24);
		let lasts = if once { 60_000 } else { rule("/cloud/lookLasts") };
		looks.insert(word.clone(), Look { share: share.to_string(), until: now + lasts, once });
		word
	}

	/// Whether a word lets its holder look at a share. A word to carry across is used up.
	pub fn may_look_with(&self, share: &str, word: &str, carried: bool, now: u64) -> bool {
		let mut looks = self.looks.lock();
		let good = looks.get(word).is_some_and(|look| look.share == share && look.until > now && look.once == carried);
		if good && carried {
			looks.remove(word);
		}
		good
	}

	/// True when whoever runs the cloud took a share down.
	pub fn is_down(&self, id: &str) -> bool {
		is_id(id) && self.folder(id).join("down").exists()
	}

	/// Takes a share down, or puts it back: for whoever runs the cloud. Its owner sees that it
	/// is down; nobody else sees anything of it.
	pub fn take_down(&self, id: &str, down: bool) -> Result<(), Refused> {
		self.record(id).ok_or(Refused::Missing)?;
		let mark = self.folder(id).join("down");
		if down {
			fs::write(mark, b"")?;
		} else if mark.exists() {
			fs::remove_file(mark)?;
		}
		Ok(())
	}

	/// Someone reports a share: kept for whoever runs the cloud to read.
	pub fn report(&self, id: &str, why: &str, now: u64) -> Result<(), Refused> {
		let _one = self.owner.lock();
		let mut record = self.record(id).ok_or(Refused::Missing)?;
		let reports = record["reports"].as_u64().unwrap_or(0);
		if reports >= rule("/cloud/reportsMost") {
			// enough has been said of this one
			return Ok(());
		}
		let why: String = why.chars().filter(|c| !c.is_control() || *c == '\n').take(rule("/cloud/reportMost") as usize).collect();
		let line = json!({ "share": id, "at": now, "why": why }).to_string() + "\n";
		let mut file = fs::OpenOptions::new().create(true).append(true).open(self.data.join("reports.jsonl"))?;
		io::Write::write_all(&mut file, line.as_bytes())?;
		record["reports"] = json!(reports + 1);
		Ok(self.write_record(id, &record)?)
	}

	/// What was reported, oldest first.
	pub fn reports(&self) -> Vec<Value> {
		fs::read_to_string(self.data.join("reports.jsonl")).unwrap_or_default().lines().filter_map(|line| serde_json::from_str(line).ok()).collect()
	}

	/// The bytes an account's shares hold.
	pub fn bytes_of(&self, account: &str) -> u64 {
		self.of(account)
			.iter()
			.filter_map(|record| record["id"].as_str())
			.map(|id| listed(&self.folder(id)).iter().map(|path| size_of(&self.folder(id), path)).sum::<u64>())
			.sum()
	}
}

fn size_of(folder: &Path, path: &str) -> u64 {
	fs::metadata(path.split('/').fold(folder.to_path_buf(), |file, part| file.join(part))).map(|meta| meta.len()).unwrap_or(0)
}

/// The day a moment falls on, as 2026-12-14.
pub fn day_of(now: u64) -> String {
	// days since 1970 to a date of the calendar
	let days = (now / 86_400_000) as i64 + 719_468;
	let era = days.div_euclid(146_097);
	let of_era = days.rem_euclid(146_097);
	let year_of_era = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
	let day_of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
	let month_from_march = (5 * day_of_year + 2) / 153;
	let day = day_of_year - (153 * month_from_march + 2) / 5 + 1;
	let month = if month_from_march < 10 { month_from_march + 3 } else { month_from_march - 9 };
	let year = year_of_era + era * 400 + i64::from(month <= 2);
	format!("{year:04}-{month:02}-{day:02}")
}

// ---- the second fence: what a version may hold

/// Why a file may not be part of a shared version; None when it may.
fn unfit(path: &str, bytes: &[u8], live: bool) -> Option<&'static str> {
	if path == "canvas.pen" || path == "share.json" {
		return None;
	}
	// a card's own files are plain bytes here, handed only to who asks for them by name: they
	// go along only when the owner set the share to send them
	if path.starts_with("live/") {
		return (!live).then_some("is a card's own file, and this share is not set to send them");
	}
	if !(path.starts_with("files/") || path.starts_with("still/")) {
		return Some("is not in a place a copy keeps its files");
	}
	let ending = path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
	let is = |starts: &[u8]| bytes.starts_with(starts);
	match ending.as_str() {
		"png" => (!is(b"\x89PNG\r\n\x1a\n")).then_some("is not the picture it is named as"),
		"jpg" | "jpeg" => (!is(&[0xFF, 0xD8])).then_some("is not the picture it is named as"),
		"gif" => (!(is(b"GIF87a") || is(b"GIF89a"))).then_some("is not the picture it is named as"),
		"webp" => (!(bytes.len() >= 12 && is(b"RIFF") && &bytes[8..12] == b"WEBP")).then_some("is not the picture it is named as"),
		"html" | "svg" => runs(&String::from_utf8_lossy(bytes)).then_some("holds something that runs"),
		_ => Some("is of a kind a copy does not hold"),
	}
}

/// Elements that run something, load something, or send the reader somewhere.
const RUNS: &[&str] =
	&["script", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "link", "form", "portal", "fencedframe", "audio", "video"];

/// True when a page or a drawing holds anything that runs: an element that does, a handler, an
/// address that is a script, a page that sends its reader on.
pub fn runs(page: &str) -> bool {
	let bytes = page.as_bytes();
	let mut at = 0;
	while let Some(found) = page[at..].find('<') {
		let start = at + found + 1;
		at = start;
		if page[start..].starts_with("!--") {
			at = page[start..].find("-->").map(|end| start + end + 3).unwrap_or(page.len());
			continue;
		}
		if !bytes.get(start).is_some_and(u8::is_ascii_alphabetic) {
			continue;
		}
		let name_end = page[start..].find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == ':')).map(|end| start + end).unwrap_or(page.len());
		let name = page[start..name_end].to_ascii_lowercase();
		if RUNS.contains(&name.as_str()) {
			return true;
		}
		// its attributes, to the end of the tag
		let mut i = name_end;
		loop {
			while bytes.get(i).is_some_and(|b| b.is_ascii_whitespace() || *b == b'/') {
				i += 1;
			}
			if i >= bytes.len() || bytes[i] == b'>' {
				break;
			}
			let attr_start = i;
			while i < bytes.len() && !bytes[i].is_ascii_whitespace() && !matches!(bytes[i], b'=' | b'>' | b'/') {
				i += 1;
			}
			let attr = page[attr_start..i].to_ascii_lowercase();
			if attr.is_empty() {
				i += 1;
				continue;
			}
			while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
				i += 1;
			}
			let mut value = String::new();
			if bytes.get(i) == Some(&b'=') {
				i += 1;
				while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
					i += 1;
				}
				let value_start;
				match bytes.get(i) {
					Some(quote @ (b'"' | b'\'')) => {
						value_start = i + 1;
						i = page[value_start..].find(*quote as char).map(|end| value_start + end).unwrap_or(page.len());
						value = page[value_start..i].to_string();
						i += 1;
					}
					_ => {
						value_start = i;
						while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
							i += 1;
						}
						value = page[value_start..i].to_string();
					}
				}
			}
			// an address as a browser reads it: spaces and control characters inside do not count
			let address: String = value
				.chars()
				.filter(|c| !c.is_whitespace() && !c.is_control())
				.collect::<String>()
				.to_ascii_lowercase()
				.replace("&colon;", ":")
				.replace("&#58;", ":")
				.replace("&#x3a;", ":");
			let script = address.starts_with("javascript:")
				|| address.starts_with("vbscript:")
				|| (address.starts_with("data:") && !address.starts_with("data:image/") && !address.starts_with("data:font/"));
			if attr.starts_with("on")
				|| matches!(attr.as_str(), "srcdoc" | "action" | "formaction")
				|| (matches!(attr.as_str(), "href" | "src" | "xlink:href" | "data" | "poster") && script)
			{
				return true;
			}
			if name == "meta" && attr == "http-equiv" && value.trim().eq_ignore_ascii_case("refresh") {
				return true;
			}
		}
		at = i.min(page.len());
	}
	false
}

/// Every file under a folder, by its path from it.
fn listed(folder: &Path) -> Vec<String> {
	let mut found = vec![];
	let mut folders = vec![(folder.to_path_buf(), String::new())];
	while let Some((next, prefix)) = folders.pop() {
		for entry in fs::read_dir(next).into_iter().flatten().flatten() {
			let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
			let path = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
			if entry.path().is_dir() {
				folders.push((entry.path(), path));
			} else {
				found.push(path);
			}
		}
	}
	found
}

#[cfg(test)]
mod tests {
	use super::*;

	fn shares(name: &str) -> Shares {
		let folder = std::env::temp_dir().join(format!("zc-cloud-shares-{name}-{}", std::process::id()));
		let _ = fs::remove_dir_all(&folder);
		Shares::new(folder)
	}

	fn named(files: &[(&str, &[u8])]) -> Map<String, Value> {
		files.iter().map(|(path, bytes)| ((*path).to_string(), json!({ "size": bytes.len(), "fingerprint": fingerprint_of(bytes) }))).collect()
	}

	const PEN: &[u8] = b"{\"children\":[]}";
	const SHARE: &[u8] = b"{\"title\":\"Launch plan\"}";

	#[test]
	fn a_version_is_shown_only_once_it_is_whole_and_is_what_was_named() {
		let shares = shares("whole");
		let record = shares.create("a1", "Ada", &json!({ "canvas": "launch-plan" }), 10).unwrap();
		let id = record["id"].as_str().unwrap().to_string();
		assert!(is_id(&id) && record["who"] == "link" && record["version"] == 0);
		shares.put("a1", &id, "canvas.pen", PEN).unwrap();
		assert!(shares.read(&id, None, "canvas.pen").is_none(), "nothing is shown while it is being sent");
		// a file missing, or not the one named, and nothing is shown
		let files = named(&[("canvas.pen", PEN), ("share.json", SHARE)]);
		assert_eq!(shares.publish("a1", &id, &files, u64::MAX, 20), Err(Refused::Bad("share.json was not sent".into())));
		shares.put("a1", &id, "share.json", b"{\"title\":\"Tampered\"}  ").unwrap();
		assert!(matches!(shares.publish("a1", &id, &files, u64::MAX, 20), Err(Refused::Bad(why)) if why.contains("not the file that was named")));
		shares.put("a1", &id, "share.json", SHARE).unwrap();
		shares.put("a1", &id, "files/extra.png", b"not named").unwrap();
		let record = shares.publish("a1", &id, &files, u64::MAX, 20).unwrap();
		assert_eq!((record["version"].as_u64(), record["title"].as_str()), (Some(1), Some("Launch plan")));
		assert_eq!(shares.read(&id, None, "canvas.pen").as_deref(), Some(PEN));
		assert!(shares.read(&id, None, "files/extra.png").is_none(), "what was not named is not part of the copy");
		// the cloud writes in what only it knows
		let share: Value = serde_json::from_slice(&shares.read(&id, Some(1), "share.json").unwrap()).unwrap();
		assert_eq!(
			(share["id"].as_str(), share["owner"].as_str(), share["version"].as_u64(), share["fork"].as_bool()),
			(Some(id.as_str()), Some("Ada"), Some(1), Some(true))
		);
		// nobody else may send to it, change it or take it away
		assert_eq!(shares.put("a2", &id, "canvas.pen", PEN), Err(Refused::Missing));
		assert_eq!(shares.set("a2", &id, &json!({ "fork": false }), 30).unwrap_err(), Refused::Missing);
		assert_eq!(shares.revoke("a2", &id), Err(Refused::Missing));
		// a path that leads out is refused
		for bad in ["../x", "/etc/passwd", "a//b", ".hidden", "a/../b", ""] {
			assert!(shares.put("a1", &id, bad, b"x").is_err(), "{bad}");
		}
	}

	#[test]
	fn the_last_few_versions_are_kept_and_a_revoked_share_is_gone() {
		let shares = shares("versions");
		let id = shares.create("a1", "Ada", &json!({}), 10).unwrap()["id"].as_str().unwrap().to_string();
		let kept = rule("/versions/kept");
		for version in 1..=kept + 2 {
			let pen = format!("{{\"v\":{version}}}");
			shares.put("a1", &id, "canvas.pen", pen.as_bytes()).unwrap();
			shares.put("a1", &id, "share.json", SHARE).unwrap();
			shares.publish("a1", &id, &named(&[("canvas.pen", pen.as_bytes()), ("share.json", SHARE)]), u64::MAX, 20).unwrap();
		}
		assert!(shares.read(&id, Some(1), "canvas.pen").is_none() && shares.read(&id, Some(2), "canvas.pen").is_none());
		assert_eq!(shares.read(&id, Some(3), "canvas.pen").as_deref(), Some(b"{\"v\":3}".as_slice()));
		assert_eq!(shares.read(&id, None, "canvas.pen"), Some(format!("{{\"v\":{}}}", kept + 2).into_bytes()));
		assert_eq!(shares.of("a1").len(), 1);
		shares.revoke("a1", &id).unwrap();
		assert!(shares.read(&id, None, "canvas.pen").is_none() && shares.record(&id).is_none() && shares.of("a1").is_empty());
	}

	#[test]
	fn a_version_that_holds_anything_that_runs_is_refused_whole() {
		let shares = shares("fence");
		let id = shares.create("a1", "Ada", &json!({}), 10).unwrap()["id"].as_str().unwrap().to_string();
		let try_with = |path: &str, bytes: &[u8]| {
			for (path, bytes) in [("canvas.pen", PEN), ("share.json", SHARE), (path, bytes)] {
				shares.put("a1", &id, path, bytes).unwrap();
			}
			shares.publish("a1", &id, &named(&[("canvas.pen", PEN), ("share.json", SHARE), (path, bytes)]), u64::MAX, 20)
		};
		let page = |body: &str| {
			format!(
				"<!doctype html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'\"><title>T</title><style>p {{ color: red }}</style></head><body>{body}</body></html>"
			)
		};
		for bad in [
			"<script>steal()</script>",
			"<SCRIPT src=x></SCRIPT>",
			"<p onclick=\"steal()\">x</p>",
			"<p ONLOAD = steal()>x</p>",
			"<img src=x onerror=steal()>",
			"<a href=\"javascript:steal()\">x</a>",
			"<a href=\" java\tscript:steal()\">x</a>",
			"<a href='JAVASCRIPT&colon;steal()'>x</a>",
			"<iframe src=\"https://evil.example\"></iframe>",
			"<iframe srcdoc=\"<script>1</script>\"></iframe>",
			"<object data=x></object>",
			"<embed src=x>",
			"<form action=\"https://evil.example\"><input name=q></form>",
			"<button formaction=\"https://evil.example\">x</button>",
			"<meta http-equiv=\"refresh\" content=\"0; url=https://evil.example\">",
			"<base href=\"https://evil.example/\">",
			"<link rel=stylesheet href=\"https://evil.example/x.css\">",
			"<svg><script>steal()</script></svg>",
			"<svg><a xlink:href=\"javascript:steal()\"><text>x</text></a></svg>",
			"<img src=\"data:text/html,<script>1</script>\">",
		] {
			let refused = try_with("still/card/index.html", page(bad).as_bytes());
			assert!(matches!(&refused, Err(Refused::Bad(why)) if why.contains("holds something that runs")), "{bad}: {refused:?}");
		}
		assert!(shares.read(&id, None, "canvas.pen").is_none(), "nothing of a refused version is shown");
		// a drawing is read the same way; a picture must be a picture; other kinds are not held
		assert!(try_with("files/a.svg", b"<svg onload=\"steal()\"></svg>").is_err());
		assert!(try_with("files/a.png", b"<html><script>steal()</script></html>").is_err());
		assert!(try_with("files/a.exe", b"MZ").is_err());
		assert!(try_with("elsewhere/a.png", b"\x89PNG\r\n\x1a\n").is_err());
		// a card's own files only when the share is set to send them
		assert!(matches!(try_with("live/card/index.html", b"<script>run()</script>"), Err(Refused::Bad(why)) if why.contains("not set to send them")));
		shares.set("a1", &id, &json!({ "live": true }), 15).unwrap();
		assert!(try_with("live/card/index.html", b"<script>run()</script>").is_ok());
		// an honest still page, with words that only look like handlers, goes through
		let honest = page(
			"<p class=\"on\">Turn it on = yes, 1 < 2 and a <b>bold</b> onward</p><a href=\"#top\">up</a><img src=\"seal.png\" alt=\"\"><svg viewBox=\"0 0 1 1\"><path d=\"M0 0\"/></svg>",
		);
		assert_eq!(try_with("still/card/index.html", honest.as_bytes()).map(|record| record["version"].clone()), Ok(json!(2)));
	}

	#[test]
	fn looks_are_counted_by_day_and_a_share_taken_down_shows_nothing() {
		let shares = shares("looks");
		let id = shares.create("a1", "Ada", &json!({}), 10).unwrap()["id"].as_str().unwrap().to_string();
		for (path, bytes) in [("canvas.pen", PEN), ("share.json", SHARE)] {
			shares.put("a1", &id, path, bytes).unwrap();
		}
		shares.publish("a1", &id, &named(&[("canvas.pen", PEN), ("share.json", SHARE)]), u64::MAX, 20).unwrap();
		assert_eq!(
			(day_of(0), day_of(1_797_206_400_000), day_of(951_782_400_000)),
			("1970-01-01".to_string(), "2026-12-14".to_string(), "2000-02-29".to_string())
		);
		let day = 86_400_000;
		for now in [3 * day + 5, 3 * day + 99_999, 4 * day] {
			shares.seen(&id, now);
		}
		let seen = shares.record(&id).unwrap()["seen"].clone();
		assert_eq!(seen, json!({ "count": 3, "days": { "1970-01-04": 2, "1970-01-05": 1 } }), "by day, and nothing of who or when in it");
		// a report is kept for whoever runs the cloud; taking it down hides it from everyone
		shares.report(&id, "It shows my address\u{7}", 30).unwrap();
		assert_eq!(shares.reports()[0]["why"], "It shows my address");
		assert_eq!(shares.record(&id).unwrap()["reports"], 1);
		assert!(shares.report("nosuchshare0000000000a", "x", 30).is_err());
		shares.take_down(&id, true).unwrap();
		assert!(shares.is_down(&id) && shares.read(&id, None, "canvas.pen").is_none());
		shares.take_down(&id, false).unwrap();
		assert!(shares.read(&id, None, "canvas.pen").is_some());
		// a word that lets someone look: for that share, for a while, and a carried one once
		let carried = shares.let_look(&id, true, 100);
		assert!(!shares.may_look_with("another", &carried, true, 101) && !shares.may_look_with(&id, &carried, false, 101));
		assert!(shares.may_look_with(&id, &carried, true, 101) && !shares.may_look_with(&id, &carried, true, 102), "used up");
		let kept = shares.let_look(&id, false, 100);
		assert!(shares.may_look_with(&id, &kept, false, 101) && shares.may_look_with(&id, &kept, false, 102));
		assert!(!shares.may_look_with(&id, &kept, false, 100 + rule("/cloud/lookLasts") + 1));
		// what an account's shares hold
		assert_eq!(
			shares.bytes_of("a1"),
			(PEN.len() + shares.read(&id, None, "share.json").map(|_| fs::read(shares.folder(&id).join("v1/share.json")).unwrap().len()).unwrap()) as u64
				+ fs::read(shares.folder(&id).join("record.json")).unwrap().len() as u64
		);
		assert!(matches!(shares.publish("a1", &id, &named(&[("canvas.pen", PEN), ("share.json", SHARE)]), 3, 40), Err(Refused::Bad(_) | Refused::Limit(_))));
	}

	#[test]
	fn who_may_look_is_anyone_with_the_link_or_the_people_named() {
		let shares = shares("who");
		let record =
			shares.create("a1", "Ada", &json!({ "who": ["Bo@Example.org"], "fork": false, "follows": "current", "licence": "CC BY 4.0" }), 10).unwrap();
		assert_eq!((record["fork"].as_bool(), record["follows"].as_str(), record["licence"].as_str()), (Some(false), Some("current"), Some("CC BY 4.0")));
		assert!(Shares::may_look(&record, Some("bo@example.org"), Some("a2")));
		assert!(!Shares::may_look(&record, Some("cy@example.org"), Some("a3")) && !Shares::may_look(&record, None, None));
		assert!(Shares::may_look(&record, None, Some("a1")), "its owner always may");
		let id = record["id"].as_str().unwrap();
		let open = shares.set("a1", id, &json!({ "who": "link" }), 20).unwrap();
		assert!(Shares::may_look(&open, None, None));
		assert!(shares.set("a1", id, &json!({ "who": "everyone" }), 20).is_err() && shares.set("a1", id, &json!({ "follows": "always" }), 20).is_err());
		// ids are long, plain, and never the same twice
		let other = shares.create("a1", "Ada", &json!({}), 10).unwrap();
		assert!(is_id(other["id"].as_str().unwrap()) && other["id"] != record["id"]);
		assert!(!is_id("short") && !is_id(&"A".repeat(22)) && !is_id(&"../".repeat(8)[..22]));
	}
}
