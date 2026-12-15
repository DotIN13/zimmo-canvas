//! Looking after what the cloud keeps (spec B.7): a backup that opens as a cloud, the check
//! that it does, the sweep of files nothing names any more, and how much an account keeps.
//!
//! ```text
//! backup    a second folder that holds what `--data` holds, each deck copied whole while its
//!           room is held, so no copy is of a deck half way through a change
//! check     opens a folder as a cloud would, reads every deck to its last change and every
//!           file against its fingerprint, and says what it found
//! restored  gives every deck of a folder a new life, after a backup was put in its place:
//!           each machine then sends what it holds that the backup lacks
//! sweep     removes the bytes of files no deck of the account names, once they are old
//! ```
//!
//! A backup that was never opened is a hope: `check` is run on the backup folder, not the live
//! one, and is what says it can be gone back to.

use crate::blobs::fingerprint_of;
use crate::deck::Deck;
use crate::{Cloud, shares};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::Path;
use zimmo_sync::rules;

/// What a backup holds.
#[derive(Debug, Default, PartialEq)]
pub struct Kept {
	pub decks: usize,
	pub blobs: usize,
	pub shares: usize,
}

/// Copies a folder's files to another, taking the other's place when all are written.
fn copy_folder(source: &Path, folder: &Path) -> io::Result<()> {
	let coming = folder.with_extension("coming");
	let _ = fs::remove_dir_all(&coming);
	copy_into(source, &coming)?;
	let _ = fs::remove_dir_all(folder);
	fs::rename(coming, folder)
}

fn copy_into(source: &Path, folder: &Path) -> io::Result<()> {
	fs::create_dir_all(folder)?;
	for entry in fs::read_dir(source)?.flatten() {
		let target = folder.join(entry.file_name());
		if entry.path().is_dir() {
			copy_into(&entry.path(), &target)?;
		} else {
			fs::copy(entry.path(), target)?;
		}
	}
	Ok(())
}

/// Brings a backup folder level with what the cloud holds now. Accounts are written as they
/// stand at one moment; each deck is copied while its room is held; a file's bytes, which never
/// change under their fingerprint, are copied once and never removed from the backup.
pub fn backup(cloud: &Cloud, out: &Path) -> io::Result<Kept> {
	fs::create_dir_all(out)?;
	let mut kept = Kept::default();
	let beside = out.join("accounts.sqlite.coming");
	cloud.accounts.copy_to(&beside).map_err(|problem| io::Error::other(problem.text()))?;
	fs::rename(beside, out.join("accounts.sqlite"))?;
	for account in cloud.rooms.accounts() {
		for deck in cloud.rooms.decks_of(&account) {
			let room = cloud.rooms.room(&account, &deck)?;
			let room = room.lock();
			let target = out.join("decks").join(&account);
			fs::create_dir_all(&target)?;
			copy_folder(&cloud.data.join("decks").join(&account).join(&deck), &target.join(&deck))?;
			drop(room);
			kept.decks += 1;
		}
	}
	for account in cloud.blobs.accounts() {
		let from = cloud.data.join("blobs").join(&account);
		for folder in fs::read_dir(&from).into_iter().flatten().flatten().filter(|entry| entry.path().is_dir()) {
			let target = out.join("blobs").join(&account).join(folder.file_name());
			fs::create_dir_all(&target)?;
			for file in fs::read_dir(folder.path())?.flatten() {
				let there = target.join(file.file_name());
				if fs::metadata(&there).map(|meta| meta.len()).ok() != file.metadata().ok().map(|meta| meta.len()) {
					// beside first: a copy cut short is never taken for the file
					let coming = there.with_extension("coming");
					fs::copy(file.path(), &coming)?;
					fs::rename(coming, there)?;
				}
				kept.blobs += 1;
			}
		}
	}
	// shares: the versions shown never change, so each is copied once; a share revoked goes from the backup too
	let from = cloud.data.join("shares");
	let target = out.join("shares");
	fs::create_dir_all(&target)?;
	let here: HashSet<String> = fs::read_dir(&from)
		.into_iter()
		.flatten()
		.flatten()
		.filter_map(|entry| entry.file_name().to_str().map(str::to_string))
		.filter(|id| shares::is_id(id))
		.collect();
	for id in &here {
		let Some(record) = cloud.shares.record(id) else { continue };
		let (share, there) = (from.join(id), target.join(id));
		fs::create_dir_all(&there)?;
		let versions: HashSet<String> =
			record["versions"].as_array().into_iter().flatten().filter_map(Value::as_u64).map(|version| format!("v{version}")).collect();
		for version in &versions {
			if !there.join(version).is_dir() && share.join(version).is_dir() {
				copy_folder(&share.join(version), &there.join(version))?;
			}
		}
		for old in fs::read_dir(&there)?.flatten().filter(|entry| entry.path().is_dir()) {
			if !versions.contains(old.file_name().to_string_lossy().as_ref()) {
				let _ = fs::remove_dir_all(old.path());
			}
		}
		fs::write(there.join("record.json"), serde_json::to_vec_pretty(&record).unwrap_or_default())?;
		match share.join("down").exists() {
			true => fs::write(there.join("down"), b"")?,
			false => drop(fs::remove_file(there.join("down"))),
		}
		kept.shares += 1;
	}
	for gone in fs::read_dir(&target)?.flatten() {
		if !here.contains(gone.file_name().to_string_lossy().as_ref()) {
			let _ = fs::remove_dir_all(gone.path());
		}
	}
	if from.parent().is_some_and(|data| data.join("reports.jsonl").is_file()) {
		fs::copy(cloud.data.join("reports.jsonl"), out.join("reports.jsonl"))?;
	}
	fs::write(out.join("backup.json"), json!({ "at": crate::now(), "decks": kept.decks, "files": kept.blobs, "shares": kept.shares }).to_string())?;
	Ok(kept)
}

/// What a check of a folder found.
#[derive(Debug, Default)]
pub struct Checked {
	pub accounts: usize,
	pub decks: usize,
	pub changes: u64,
	pub histories: usize,
	pub blobs: usize,
	pub shares: usize,
	/// Everything that is not as it should be, in words.
	pub wrong: Vec<String>,
}

fn names_in(folder: &Path) -> Vec<String> {
	fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect()
}

/// Opens a folder as a cloud would and reads all of it: every account, every deck to its last
/// change and every history of it, every file against its fingerprint, every share's versions.
/// Nothing is changed. Run on a backup, it is what shows the backup can be gone back to.
pub fn check(data: &Path) -> Checked {
	let mut found = Checked::default();
	match crate::accounts::Accounts::open(&data.join("accounts.sqlite"), 1) {
		Ok(accounts) => found.accounts = accounts.ids().len(),
		Err(problem) => found.wrong.push(format!("the accounts could not be opened: {}", problem.text())),
	}
	for account in names_in(&data.join("decks")) {
		for id in names_in(&data.join("decks").join(&account)) {
			let name = format!("the deck {account}/{id}");
			let mut deck = match Deck::open(&data.join("decks").join(&account).join(&id)) {
				Ok(deck) => deck,
				Err(e) => {
					found.wrong.push(format!("{name} could not be opened: {e}"));
					continue;
				}
			};
			found.decks += 1;
			found.changes += deck.number();
			let histories: Vec<String> = deck.histories().map(str::to_string).collect();
			for history in histories {
				match deck.value(&history) {
					Ok(_) => found.histories += 1,
					Err(refusal) => found.wrong.push(format!("{history} of {name} could not be read: {}", refusal.text)),
				}
			}
			// every file the deck names is here
			match deck.named_files() {
				Ok(named) => {
					for fingerprint in named.iter().filter(|fingerprint| fingerprint.len() > 2) {
						if !data.join("blobs").join(&account).join(&fingerprint[..2]).join(fingerprint).is_file() {
							found.wrong.push(format!("{name} names the file {fingerprint}, which is not here"));
						}
					}
				}
				Err(refusal) => found.wrong.push(format!("the files {name} names could not be read: {}", refusal.text)),
			}
		}
	}
	for account in names_in(&data.join("blobs")) {
		for folder in names_in(&data.join("blobs").join(&account)) {
			for name in names_in(&data.join("blobs").join(&account).join(&folder)) {
				match fs::read(data.join("blobs").join(&account).join(&folder).join(&name)) {
					Ok(bytes) if fingerprint_of(&bytes) == name => found.blobs += 1,
					Ok(_) => found.wrong.push(format!("the file {name} of {account} is not the bytes its name says")),
					Err(e) => found.wrong.push(format!("the file {name} of {account} could not be read: {e}")),
				}
			}
		}
	}
	let kept = shares::Shares::new(data.to_path_buf());
	for id in names_in(&data.join("shares")).into_iter().filter(|id| shares::is_id(id)) {
		let Some(record) = kept.record(&id) else {
			found.wrong.push(format!("the share {id} has no record"));
			continue;
		};
		found.shares += 1;
		for version in record["versions"].as_array().into_iter().flatten().filter_map(Value::as_u64) {
			let folder = data.join("shares").join(&id).join(format!("v{version}"));
			let share: Option<Value> = fs::read(folder.join("share.json")).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
			let Some(share) = share.filter(|_| folder.join("canvas.pen").is_file()) else {
				found.wrong.push(format!("version {version} of the share {id} is not whole"));
				continue;
			};
			for (path, said) in share["files"].as_object().into_iter().flatten() {
				let bytes = fs::read(path.split('/').fold(folder.clone(), |file, part| file.join(part))).unwrap_or_default();
				if said["fingerprint"].as_str() != Some(fingerprint_of(&bytes).as_str()) {
					found.wrong.push(format!("{path} in version {version} of the share {id} is not the file it is named as"));
				}
			}
		}
	}
	found
}

/// Gives every deck kept in a folder a new life: for a folder a backup was just put in place
/// of. Each machine that joins is then told the deck was put back, and sends what it holds.
pub fn restored(data: &Path) -> io::Result<usize> {
	let mut decks = 0;
	for account in names_in(&data.join("decks")) {
		for id in names_in(&data.join("decks").join(&account)) {
			Deck::open(&data.join("decks").join(&account).join(&id))?.put_back()?;
			decks += 1;
		}
	}
	Ok(decks)
}

/// Removes the bytes of files that no deck of their account names any more and that were last
/// written long enough ago. An account one of whose decks cannot be read is left alone: a file
/// is never removed on a guess. Answers how many bytes went.
pub fn sweep(cloud: &Cloud, now: u64) -> u64 {
	let before = now.saturating_sub(rules().files.kept_days * 24 * 60 * 60 * 1000);
	let mut freed = 0;
	'accounts: for account in cloud.blobs.accounts() {
		let mut named = HashSet::new();
		for deck in cloud.rooms.decks_of(&account) {
			let Ok(room) = cloud.rooms.room(&account, &deck) else { continue 'accounts };
			match room.lock().deck().named_files() {
				Ok(more) => named.extend(more),
				Err(refusal) => {
					eprintln!("zimmo-cloud: the files of {account} were not swept: {deck} could not be read: {}", refusal.text);
					continue 'accounts;
				}
			}
		}
		freed += cloud.blobs.sweep(&account, &named, before);
	}
	freed
}

/// The bytes an account keeps: its files and its shares.
pub fn bytes_of(cloud: &Cloud, account: &str) -> u64 {
	cloud.blobs.bytes_of(account) + cloud.shares.bytes_of(account)
}

/// Whether an account may keep this many bytes more.
pub fn has_room(cloud: &Cloud, account: &str, more: u64) -> bool {
	bytes_of(cloud, account).saturating_add(more) <= rules().account.bytes
}

#[cfg(test)]
#[path = "keep_tests.rs"]
mod tests;
