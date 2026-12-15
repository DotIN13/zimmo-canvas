//! A deck's change list on disk (spec B.7): every change the cell took, in the order it took
//! them, each with its number. A change is appended and synced to disk before the cell answers
//! for it, so an answer is a promise kept across a crash.
//!
//! ```text
//! record:  4 bytes, the length of the rest | 4 bytes, a check of what follows |
//!          8 number | 8 time | 1 kind | 2 + history's name | 2 + new name | the update
//! ```
//!
//! A record torn by a crash fails its length or its check and is cut off when the list is opened:
//! nothing was answered for it. The list is read whole when a deck opens, but only its heads are
//! kept in memory; an update's bytes are read from the file when asked for.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use zimmo_sync::{Change, Kind};

/// One record's head: everything but the update's bytes.
#[derive(Clone, Debug, PartialEq)]
pub struct Head {
	pub number: u64,
	/// Epoch milliseconds, when the cell took it.
	pub time: u64,
	pub kind: Kind,
	pub history: String,
	pub name: Option<String>,
	/// Where the update's bytes are in the file.
	offset: u64,
	length: u32,
}

pub struct Changes {
	path: PathBuf,
	file: File,
	heads: Vec<Head>,
	bytes: u64,
}

impl Changes {
	/// Opens a list, making it when it is not there, and cuts off a torn last record.
	pub fn open(path: &Path) -> io::Result<Changes> {
		let mut file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path)?;
		let mut all = vec![];
		file.read_to_end(&mut all)?;
		let (heads, good) = read(&all);
		if (good as usize) < all.len() {
			file.set_len(good)?;
			file.sync_data()?;
		}
		file.seek(SeekFrom::Start(good))?;
		Ok(Changes { path: path.to_path_buf(), file, heads, bytes: good })
	}

	/// The records' heads, oldest first.
	pub fn heads(&self) -> &[Head] {
		&self.heads
	}

	/// How many bytes the list holds.
	pub fn bytes(&self) -> u64 {
		self.bytes
	}

	/// Appends a change and syncs it to disk.
	pub fn append(&mut self, change: &Change, time: u64) -> io::Result<()> {
		let record = record(change, time);
		self.file.seek(SeekFrom::Start(self.bytes))?;
		let written = self.file.write_all(&record).and_then(|()| self.file.sync_data());
		if let Err(e) = written {
			// half a record must not stay in front of the next one
			let _ = self.file.set_len(self.bytes);
			return Err(e);
		}
		let offset = self.bytes + (record.len() - change.update.len()) as u64;
		self.heads.push(Head {
			number: change.number,
			time,
			kind: change.kind,
			history: change.history.clone(),
			name: change.name.clone(),
			offset,
			length: change.update.len() as u32,
		});
		self.bytes += record.len() as u64;
		Ok(())
	}

	/// A record's update, read from the file.
	pub fn update(&mut self, head: &Head) -> io::Result<Vec<u8>> {
		let mut bytes = vec![0; head.length as usize];
		self.file.seek(SeekFrom::Start(head.offset))?;
		self.file.read_exact(&mut bytes)?;
		Ok(bytes)
	}

	/// A record as the change it was.
	pub fn change(&mut self, head: &Head) -> io::Result<Change> {
		Ok(Change { number: head.number, history: head.history.clone(), kind: head.kind, name: head.name.clone(), update: self.update(head)? })
	}

	/// Drops every record up to and with `number`: they are folded into the histories' own files.
	/// The list is written afresh beside itself and put in its place, so it is whole or untouched.
	pub fn drop_through(&mut self, number: u64) -> io::Result<()> {
		let kept: Vec<Head> = self.heads.iter().filter(|head| head.number > number).cloned().collect();
		let mut fresh = vec![];
		for head in &kept {
			let change = self.change(head)?;
			fresh.extend(record(&change, head.time));
		}
		let beside = self.path.with_extension("next");
		let mut file = File::create(&beside)?;
		file.write_all(&fresh)?;
		file.sync_data()?;
		fs::rename(&beside, &self.path)?;
		*self = Changes::open(&self.path)?;
		Ok(())
	}
}

fn kind_byte(kind: Kind) -> u8 {
	match kind {
		Kind::Update => 1,
		Kind::Whole => 2,
		Kind::Moved => 3,
		Kind::Gone => 4,
	}
}

fn kind_of(byte: u8) -> Option<Kind> {
	Some(match byte {
		1 => Kind::Update,
		2 => Kind::Whole,
		3 => Kind::Moved,
		4 => Kind::Gone,
		_ => return None,
	})
}

/// One change as its record.
fn record(change: &Change, time: u64) -> Vec<u8> {
	let name = change.name.as_deref().unwrap_or("");
	let mut rest = Vec::with_capacity(32 + change.history.len() + name.len() + change.update.len());
	rest.extend_from_slice(&change.number.to_le_bytes());
	rest.extend_from_slice(&time.to_le_bytes());
	rest.push(kind_byte(change.kind));
	rest.extend_from_slice(&(change.history.len() as u16).to_le_bytes());
	rest.extend_from_slice(change.history.as_bytes());
	rest.extend_from_slice(&(name.len() as u16).to_le_bytes());
	rest.extend_from_slice(name.as_bytes());
	rest.extend_from_slice(&change.update);
	let mut out = Vec::with_capacity(rest.len() + 8);
	out.extend_from_slice(&(rest.len() as u32 + 4).to_le_bytes());
	out.extend_from_slice(&check(&rest).to_le_bytes());
	out.extend_from_slice(&rest);
	out
}

/// A check of some bytes (FNV-1a), enough to tell a torn record from a whole one.
fn check(bytes: &[u8]) -> u32 {
	bytes.iter().fold(0x811c_9dc5u32, |sum, byte| (sum ^ u32::from(*byte)).wrapping_mul(0x0100_0193))
}

/// The heads of every whole record, and how many bytes they take.
fn read(all: &[u8]) -> (Vec<Head>, u64) {
	let mut heads = vec![];
	let mut at = 0usize;
	while let Some(head) = read_one(all, at) {
		at = (head.offset + u64::from(head.length)) as usize;
		heads.push(head);
	}
	(heads, at as u64)
}

fn read_one(all: &[u8], offset: usize) -> Option<Head> {
	let u16_at = |i: usize| Some(u16::from_le_bytes(all.get(i..i + 2)?.try_into().ok()?) as usize);
	let u32_at = |i: usize| Some(u32::from_le_bytes(all.get(i..i + 4)?.try_into().ok()?));
	let u64_at = |i: usize| Some(u64::from_le_bytes(all.get(i..i + 8)?.try_into().ok()?));
	let length = u32_at(offset)? as usize;
	let rest = all.get(offset + 8..offset + 4 + length)?;
	if length < 4 || check(rest) != u32_at(offset + 4)? {
		return None;
	}
	let start = offset + 8;
	let end = offset + 4 + length;
	let number = u64_at(start)?;
	let time = u64_at(start + 8)?;
	let kind = kind_of(*all.get(start + 16)?)?;
	let history_length = u16_at(start + 17)?;
	let history = std::str::from_utf8(all.get(start + 19..start + 19 + history_length)?).ok()?.to_string();
	let name_at = start + 19 + history_length;
	let name_length = u16_at(name_at)?;
	let name = std::str::from_utf8(all.get(name_at + 2..name_at + 2 + name_length)?).ok()?;
	let offset = name_at + 2 + name_length;
	if offset > end {
		return None;
	}
	Some(Head { number, time, kind, history, name: (!name.is_empty()).then(|| name.to_string()), offset: offset as u64, length: (end - offset) as u32 })
}

#[cfg(test)]
mod tests {
	use super::*;

	fn scratch(name: &str) -> PathBuf {
		let folder = std::env::temp_dir().join(format!("zc-cloud-{name}-{}", std::process::id()));
		let _ = fs::remove_dir_all(&folder);
		fs::create_dir_all(&folder).unwrap();
		folder.join("changes.log")
	}

	fn change(number: u64, kind: Kind, update: &[u8]) -> Change {
		Change { number, history: "canvas/launch".into(), kind, name: (kind == Kind::Moved).then(|| "canvas/plan".to_string()), update: update.to_vec() }
	}

	#[test]
	fn what_is_appended_is_there_when_the_list_opens_again() {
		let path = scratch("list");
		let mut list = Changes::open(&path).unwrap();
		list.append(&change(1, Kind::Update, &[1, 2, 3]), 10).unwrap();
		list.append(&change(2, Kind::Moved, &[]), 20).unwrap();
		list.append(&change(3, Kind::Update, &[]), 30).unwrap();
		list.append(&change(4, Kind::Whole, &[9; 1000]), 40).unwrap();
		drop(list);
		let mut list = Changes::open(&path).unwrap();
		let heads = list.heads().to_vec();
		assert_eq!(
			heads.iter().map(|h| (h.number, h.time, h.kind)).collect::<Vec<_>>(),
			vec![(1, 10, Kind::Update), (2, 20, Kind::Moved), (3, 30, Kind::Update), (4, 40, Kind::Whole)]
		);
		assert_eq!(list.change(&heads[0]).unwrap(), change(1, Kind::Update, &[1, 2, 3]));
		assert_eq!(list.change(&heads[1]).unwrap(), change(2, Kind::Moved, &[]));
		assert_eq!(list.update(&heads[3]).unwrap(), vec![9; 1000]);
		list.append(&change(5, Kind::Gone, &[]), 50).unwrap();
		assert_eq!(Changes::open(&path).unwrap().heads().len(), 5);
	}

	#[test]
	fn a_torn_last_record_is_cut_off_and_the_next_one_follows_the_last_whole_one() {
		let path = scratch("torn");
		let mut list = Changes::open(&path).unwrap();
		list.append(&change(1, Kind::Update, &[1, 2, 3]), 10).unwrap();
		list.append(&change(2, Kind::Update, &[4; 64]), 20).unwrap();
		let whole = list.bytes();
		drop(list);
		for cut in [1, 5, 30] {
			let mut bytes = fs::read(&path).unwrap();
			bytes.truncate(whole as usize);
			bytes.extend_from_slice(&record(&change(3, Kind::Update, &[7; 64]), 30)[..cut]);
			fs::write(&path, &bytes).unwrap();
			let mut list = Changes::open(&path).unwrap();
			assert_eq!((list.heads().len(), list.bytes()), (2, whole), "cut at {cut}");
			list.append(&change(3, Kind::Update, &[8]), 30).unwrap();
			assert_eq!(Changes::open(&path).unwrap().heads().len(), 3);
		}
		// a byte changed inside a record fails its check: it and what follows are not trusted
		let mut bytes = fs::read(&path).unwrap();
		bytes[20] ^= 1;
		fs::write(&path, &bytes).unwrap();
		assert_eq!(Changes::open(&path).unwrap().heads().len(), 0);
	}

	#[test]
	fn folded_records_are_dropped_and_the_rest_stay() {
		let path = scratch("fold");
		let mut list = Changes::open(&path).unwrap();
		for number in 1..=5 {
			list.append(&change(number, Kind::Update, &[number as u8; 10]), number * 10).unwrap();
		}
		list.drop_through(3).unwrap();
		assert_eq!(list.heads().iter().map(|h| h.number).collect::<Vec<_>>(), vec![4, 5]);
		let head = list.heads()[1].clone();
		assert_eq!(list.update(&head).unwrap(), vec![5; 10]);
		list.append(&change(6, Kind::Update, &[6]), 60).unwrap();
		assert_eq!(Changes::open(&path).unwrap().heads().iter().map(|h| h.number).collect::<Vec<_>>(), vec![4, 5, 6]);
	}
}
