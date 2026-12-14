//! The bytes of files, kept by fingerprint (spec B.7).
//!
//! ```text
//! <data>/blobs/<account>/<first two>/<fingerprint>     a file's bytes, whole and checked
//! <data>/parts/<account>/<fingerprint>/<index>         its parts while it is being sent
//! ```
//!
//! A file is named by the SHA-256 of its bytes and nothing else, so the same bytes under two
//! paths, or sent by two machines, are kept once. A machine sends a file in parts; a part sent
//! once is there when the sending is taken up again. When the machine says the file is whole, the
//! parts are joined and the fingerprint worked out afresh: bytes that do not come to the
//! fingerprint they were sent under are thrown away, so nothing can be kept under a name that is
//! not its own. Each account's bytes are apart from every other's: whether another account holds
//! some bytes cannot be asked.

use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use zimmo_sync::rules;

pub struct Blobs {
	data: PathBuf,
}

/// True for a SHA-256 as hexadecimal: the only name bytes go by.
pub fn is_fingerprint(text: &str) -> bool {
	text.len() == 64 && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The fingerprint of some bytes.
pub fn fingerprint_of(bytes: &[u8]) -> String {
	Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn bad(text: &str) -> io::Error {
	io::Error::new(io::ErrorKind::InvalidInput, text.to_string())
}

impl Blobs {
	pub fn new(data: PathBuf) -> Blobs {
		Blobs { data }
	}

	fn whole(&self, account: &str, fingerprint: &str) -> PathBuf {
		self.data.join("blobs").join(account).join(&fingerprint[..2]).join(fingerprint)
	}

	fn parts_of(&self, account: &str, fingerprint: &str) -> PathBuf {
		self.data.join("parts").join(account).join(fingerprint)
	}

	/// The size of a file the account holds whole; None when it holds none by that fingerprint.
	pub fn size(&self, account: &str, fingerprint: &str) -> Option<u64> {
		if !is_fingerprint(fingerprint) {
			return None;
		}
		fs::metadata(self.whole(account, fingerprint)).ok().map(|meta| meta.len())
	}

	/// The parts already here of a file still being sent, in order.
	pub fn parts(&self, account: &str, fingerprint: &str) -> Vec<u32> {
		if !is_fingerprint(fingerprint) {
			return vec![];
		}
		let mut parts: Vec<u32> = fs::read_dir(self.parts_of(account, fingerprint))
			.into_iter()
			.flatten()
			.flatten()
			.filter_map(|entry| entry.file_name().to_str()?.parse().ok())
			.collect();
		parts.sort_unstable();
		parts
	}

	/// Keeps one part of a file. Sent again, it is written again and is the same.
	pub fn put_part(&self, account: &str, fingerprint: &str, index: u32, bytes: &[u8]) -> io::Result<()> {
		if !is_fingerprint(fingerprint) {
			return Err(bad("not a fingerprint"));
		}
		if bytes.len() as u64 > rules().files.part || bytes.is_empty() {
			return Err(bad("a part is between one byte and the size the rules give"));
		}
		let folder = self.parts_of(account, fingerprint);
		fs::create_dir_all(&folder)?;
		let beside = folder.join(format!("{index}.next"));
		let mut file = File::create(&beside)?;
		file.write_all(bytes)?;
		file.sync_data()?;
		fs::rename(beside, folder.join(index.to_string()))
	}

	/// The machine says the file is whole: its parts are joined, and kept if they come to the
	/// size and the fingerprint said. Otherwise they are thrown away and it is sent again.
	pub fn finish(&self, account: &str, fingerprint: &str, size: u64) -> io::Result<()> {
		if !is_fingerprint(fingerprint) {
			return Err(bad("not a fingerprint"));
		}
		if self.size(account, fingerprint) == Some(size) {
			return Ok(());
		}
		let folder = self.parts_of(account, fingerprint);
		let parts = self.parts(account, fingerprint);
		// every part from the first, none left out
		if parts.is_empty() || parts.iter().enumerate().any(|(place, index)| place as u32 != *index) {
			return Err(bad("a part is missing"));
		}
		let whole = self.whole(account, fingerprint);
		if let Some(parent) = whole.parent() {
			fs::create_dir_all(parent)?;
		}
		let beside = whole.with_extension("next");
		let mut out = File::create(&beside)?;
		let mut sum = Sha256::new();
		let mut written = 0u64;
		let mut buffer = vec![0u8; 1 << 20];
		for index in &parts {
			let mut part = File::open(folder.join(index.to_string()))?;
			loop {
				let read = part.read(&mut buffer)?;
				if read == 0 {
					break;
				}
				sum.update(&buffer[..read]);
				out.write_all(&buffer[..read])?;
				written += read as u64;
			}
		}
		let came_to: String = sum.finalize().iter().map(|b| format!("{b:02x}")).collect();
		let _ = fs::remove_dir_all(&folder);
		if written != size || came_to != fingerprint {
			let _ = fs::remove_file(&beside);
			return Err(bad("the bytes do not come to that fingerprint"));
		}
		out.sync_data()?;
		fs::rename(beside, whole)
	}

	/// Some of a file's bytes: up to `most`, from `start`. Empty past its end.
	pub fn read(&self, account: &str, fingerprint: &str, start: u64, most: u64) -> io::Result<Vec<u8>> {
		if !is_fingerprint(fingerprint) {
			return Err(bad("not a fingerprint"));
		}
		let mut file = File::open(self.whole(account, fingerprint))?;
		file.seek(SeekFrom::Start(start))?;
		let mut bytes = Vec::new();
		file.take(most).read_to_end(&mut bytes)?;
		Ok(bytes)
	}

	/// The bytes an account's files hold here.
	pub fn bytes_of(&self, account: &str) -> u64 {
		let folders = fs::read_dir(self.data.join("blobs").join(account)).into_iter().flatten().flatten();
		folders
			.flat_map(|folder| fs::read_dir(folder.path()).into_iter().flatten().flatten())
			.filter_map(|file| file.metadata().ok())
			.map(|meta| meta.len())
			.sum()
	}

	/// The accounts that keep files here.
	pub fn accounts(&self) -> Vec<String> {
		fs::read_dir(self.data.join("blobs")).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect()
	}

	/// Throws away the files of an account that nothing names: every fingerprint not in `named`
	/// whose bytes were last written before `before`. Answers how many bytes went.
	pub fn sweep(&self, account: &str, named: &std::collections::HashSet<String>, before: u64) -> u64 {
		let mut freed = 0;
		let folders = fs::read_dir(self.data.join("blobs").join(account)).into_iter().flatten().flatten();
		for file in folders.flat_map(|folder| fs::read_dir(folder.path()).into_iter().flatten().flatten()) {
			let Some(name) = file.file_name().to_str().map(str::to_string) else { continue };
			let Ok(meta) = file.metadata() else { continue };
			let written =
				meta.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(u64::MAX);
			if !named.contains(&name) && written < before && fs::remove_file(file.path()).is_ok() {
				freed += meta.len();
			}
		}
		freed
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn blobs(name: &str) -> Blobs {
		let folder = std::env::temp_dir().join(format!("zc-cloud-blobs-{name}-{}", std::process::id()));
		let _ = fs::remove_dir_all(&folder);
		Blobs::new(folder)
	}

	#[test]
	fn a_file_sent_in_parts_is_kept_once_it_comes_to_its_fingerprint() {
		let blobs = blobs("parts");
		let bytes: Vec<u8> = (0..300_000u32).map(|n| (n % 251) as u8).collect();
		let name = fingerprint_of(&bytes);
		assert_eq!(blobs.size("a1", &name), None);
		blobs.put_part("a1", &name, 0, &bytes[..100_000]).unwrap();
		blobs.put_part("a1", &name, 2, &bytes[200_000..]).unwrap();
		assert_eq!(blobs.parts("a1", &name), vec![0, 2]);
		assert!(blobs.finish("a1", &name, 300_000).is_err(), "a part is missing");
		blobs.put_part("a1", &name, 0, &bytes[..100_000]).unwrap();
		blobs.put_part("a1", &name, 1, &bytes[100_000..200_000]).unwrap();
		blobs.put_part("a1", &name, 2, &bytes[200_000..]).unwrap();
		blobs.finish("a1", &name, 300_000).unwrap();
		assert_eq!(blobs.size("a1", &name), Some(300_000));
		assert!(blobs.parts("a1", &name).is_empty(), "the parts are gone once it is whole");
		assert_eq!(blobs.read("a1", &name, 0, 1 << 30).unwrap(), bytes);
		assert_eq!(blobs.read("a1", &name, 299_990, 100).unwrap(), bytes[299_990..]);
		assert!(blobs.read("a1", &name, 300_000, 100).unwrap().is_empty());
		blobs.finish("a1", &name, 300_000).unwrap();
		// another account does not hold it, and cannot learn that this one does
		assert_eq!(blobs.size("a2", &name), None);
		assert!(blobs.read("a2", &name, 0, 10).is_err());
	}

	#[test]
	fn bytes_that_do_not_come_to_their_fingerprint_are_thrown_away() {
		let blobs = blobs("wrong");
		let name = fingerprint_of(b"what was promised");
		blobs.put_part("a1", &name, 0, b"something else").unwrap();
		assert!(blobs.finish("a1", &name, 14).is_err());
		assert_eq!(blobs.size("a1", &name), None);
		assert!(blobs.parts("a1", &name).is_empty());
		// the right bytes under the wrong size are not kept either
		blobs.put_part("a1", &name, 0, b"what was promised").unwrap();
		assert!(blobs.finish("a1", &name, 3).is_err());
		assert!(blobs.put_part("a1", "../../etc/passwd", 0, b"x").is_err());
		assert!(blobs.put_part("a1", &name, 0, b"").is_err());
		assert!(!is_fingerprint(&name.to_uppercase()) && is_fingerprint(&name));
	}

	#[test]
	fn what_nothing_names_any_more_is_swept_once_it_is_old() {
		let blobs = blobs("sweep");
		let (kept, dropped) = (fingerprint_of(b"kept"), fingerprint_of(b"dropped"));
		for (name, bytes) in [(&kept, &b"kept"[..]), (&dropped, &b"dropped"[..])] {
			blobs.put_part("a1", name, 0, bytes).unwrap();
			blobs.finish("a1", name, bytes.len() as u64).unwrap();
		}
		let named = std::collections::HashSet::from([kept.clone()]);
		assert_eq!(blobs.sweep("a1", &named, 0), 0, "not old enough yet");
		assert_eq!(blobs.sweep("a1", &named, u64::MAX), 7);
		assert_eq!((blobs.size("a1", &kept), blobs.size("a1", &dropped)), (Some(4), None));
	}
}
