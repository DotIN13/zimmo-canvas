//! A folder's files as the line carries them (spec B.7): not their bytes, but for each path the
//! fingerprint of its bytes, its size, when it was written and which machine said so. Machines
//! sync this small history, and fetch the bytes a fingerprint names from wherever they are kept.
//!
//! ```text
//! LoroDoc per folder
//!   "files"  : LoroMap  <path> → JSON text { "f": fingerprint, "s": size, "t": time, "m": machine }
//!   "wanted" : LoroMap  <fingerprint> → the machine that asks for its bytes
//! commit message: { "caller", "time", "kind": "files", "summary" }
//! ```
//!
//! A path's entry is one value, so two machines that wrote the same path apart do not end with
//! one's fingerprint and the other's size: one entry stands whole. A file too large to send
//! unasked is entered like any other, and its bytes stay on the machine that has them until
//! another puts its fingerprint under "wanted".

use crate::log::{self, HistoryError, Meta, Saved, broken};
use crate::replica::Synced;
use loro::{LoroDoc, LoroValue};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const FILES: &str = "files";
const WANTED: &str = "wanted";

/// What the manifest says of one path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
	/// The SHA-256 of the file's bytes, as hexadecimal.
	pub fingerprint: String,
	pub size: u64,
	/// Epoch milliseconds, when the file was last written on the machine that entered it.
	pub time: u64,
	/// The machine that entered it.
	pub machine: String,
}

impl Entry {
	fn text(&self) -> String {
		json!({ "f": self.fingerprint, "s": self.size, "t": self.time, "m": self.machine }).to_string()
	}

	fn read(text: &str) -> Option<Entry> {
		let value: Value = serde_json::from_str(text).ok()?;
		Some(Entry {
			fingerprint: value.get("f")?.as_str()?.to_string(),
			size: value.get("s")?.as_u64()?,
			time: value.get("t").and_then(Value::as_u64).unwrap_or(0),
			machine: value.get("m").and_then(Value::as_str).unwrap_or_default().to_string(),
		})
	}
}

pub struct ManifestHistory {
	doc: LoroDoc,
	saved: Saved,
}

impl Default for ManifestHistory {
	fn default() -> Self {
		ManifestHistory::new()
	}
}

impl ManifestHistory {
	/// A manifest of no files.
	pub fn new() -> ManifestHistory {
		let doc = LoroDoc::new();
		log::prepare(&doc);
		ManifestHistory { doc, saved: Saved::default() }
	}

	/// The manifest in its file: framed pieces, as `save` and `snapshot` write them.
	pub fn load(bytes: &[u8]) -> Result<ManifestHistory, HistoryError> {
		let doc = log::load(bytes)?;
		let saved = Saved::all_of(&doc);
		Ok(ManifestHistory { doc, saved })
	}

	fn texts(&self, map: &str) -> BTreeMap<String, String> {
		match self.doc.get_map(map).get_deep_value() {
			LoroValue::Map(fields) => fields.iter().filter_map(|(key, value)| Some((key.to_string(), value.as_string()?.to_string()))).collect(),
			_ => BTreeMap::new(),
		}
	}

	/// Every path and what is said of it.
	pub fn entries(&self) -> BTreeMap<String, Entry> {
		self.texts(FILES).into_iter().filter_map(|(path, text)| Some((path, Entry::read(&text)?))).collect()
	}

	/// The fingerprints machines have asked the bytes of, and who asked.
	pub fn wanted(&self) -> BTreeMap<String, String> {
		self.texts(WANTED)
	}

	/// Changes the manifest as one change: paths entered or (None) taken out, fingerprints asked
	/// for (a machine) or no longer (None). Answers whether anything was different.
	pub fn change(&mut self, paths: &BTreeMap<String, Option<Entry>>, wanted: &BTreeMap<String, Option<String>>, meta: &Meta) -> Result<bool, HistoryError> {
		let (files_now, wanted_now) = (self.texts(FILES), self.texts(WANTED));
		let (files, wants) = (self.doc.get_map(FILES), self.doc.get_map(WANTED));
		let mut changed = false;
		for (path, entry) in paths {
			match entry.as_ref().map(Entry::text) {
				Some(text) if files_now.get(path) != Some(&text) => files.insert(path, text).map_err(broken)?,
				None if files_now.contains_key(path) => files.delete(path).map_err(broken)?,
				_ => continue,
			}
			changed = true;
		}
		for (fingerprint, machine) in wanted {
			match machine {
				Some(machine) if wanted_now.get(fingerprint) != Some(machine) => wants.insert(fingerprint, machine.as_str()).map_err(broken)?,
				None if wanted_now.contains_key(fingerprint) => wants.delete(fingerprint).map_err(broken)?,
				_ => continue,
			}
			changed = true;
		}
		if changed {
			log::commit(&self.doc, &Meta { kind: "files".into(), ..meta.clone() });
		}
		Ok(changed)
	}

	/// Takes another machine's update. True when it brought anything.
	pub fn import(&mut self, update: &[u8]) -> Result<bool, HistoryError> {
		let before = self.doc.oplog_vv();
		self.doc.import(update).map_err(|e| HistoryError(format!("That update is not for this folder's files: {e}")))?;
		Ok(self.doc.oplog_vv() != before)
	}

	/// What was added since the last save, framed to append to the manifest's file.
	pub fn save(&mut self) -> Option<Vec<u8>> {
		self.saved.take(&self.doc)
	}

	/// The whole manifest, to write its file afresh.
	pub fn snapshot(&mut self) -> Vec<u8> {
		self.saved.whole(&self.doc)
	}
}

impl Synced for ManifestHistory {
	fn have(&self) -> Vec<u8> {
		self.doc.oplog_vv().encode()
	}

	fn state(&self) -> Value {
		loro::ToJson::to_json_value(&self.doc.get_deep_value())
	}

	fn updates_since(&self, have: Option<&[u8]>) -> Result<Vec<u8>, HistoryError> {
		log::updates_since(&self.doc, have)
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn meta(time: u64) -> Meta {
		Meta { time, ..Meta::default() }
	}

	fn entry(fingerprint: &str, size: u64, machine: &str) -> Entry {
		Entry { fingerprint: fingerprint.into(), size, time: 1_000, machine: machine.into() }
	}

	fn one(path: &str, entry: Option<Entry>) -> BTreeMap<String, Option<Entry>> {
		BTreeMap::from([(path.to_string(), entry)])
	}

	#[test]
	fn paths_are_entered_changed_and_taken_out() {
		let mut manifest = ManifestHistory::new();
		let none = BTreeMap::new();
		assert!(manifest.change(&one("hero.png", Some(entry("aa", 10, "m1"))), &none, &meta(1)).unwrap());
		assert!(!manifest.change(&one("hero.png", Some(entry("aa", 10, "m1"))), &none, &meta(2)).unwrap(), "the same again is no change");
		assert!(manifest.change(&one("hero.png", Some(entry("bb", 12, "m1"))), &none, &meta(3)).unwrap());
		assert_eq!(manifest.entries()["hero.png"], entry("bb", 12, "m1"));
		assert!(manifest.change(&one("hero.png", None), &none, &meta(4)).unwrap());
		assert!(!manifest.change(&one("hero.png", None), &none, &meta(5)).unwrap());
		assert!(manifest.entries().is_empty());
	}

	#[test]
	fn two_machines_writing_one_path_apart_end_with_one_whole_entry() {
		let mut mac = ManifestHistory::new();
		let none = BTreeMap::new();
		mac.change(&one("notes/a.txt", Some(entry("aa", 1, "mac"))), &none, &meta(1)).unwrap();
		let mut phone = ManifestHistory::new();
		phone.import(&mac.updates_since(None).unwrap()).unwrap();
		mac.change(&one("notes/a.txt", Some(entry("m-mac", 111, "mac"))), &none, &meta(2)).unwrap();
		phone.change(&one("notes/a.txt", Some(entry("m-phone", 222, "phone"))), &none, &meta(2)).unwrap();
		phone.change(&one("b.txt", Some(entry("bb", 2, "phone"))), &none, &meta(3)).unwrap();
		let (from_mac, from_phone) = (mac.updates_since(Some(&phone.have())).unwrap(), phone.updates_since(Some(&mac.have())).unwrap());
		assert!(mac.import(&from_phone).unwrap() && phone.import(&from_mac).unwrap());
		assert_eq!(mac.entries(), phone.entries());
		let stands = &mac.entries()["notes/a.txt"];
		assert!(*stands == entry("m-mac", 111, "mac") || *stands == entry("m-phone", 222, "phone"), "never half of each: {stands:?}");
		assert_eq!(mac.entries().len(), 2);
	}

	#[test]
	fn bytes_are_asked_for_and_the_asking_ends() {
		let mut manifest = ManifestHistory::new();
		let none = BTreeMap::new();
		let ask = BTreeMap::from([("aa".to_string(), Some("phone".to_string()))]);
		assert!(manifest.change(&none, &ask, &meta(1)).unwrap());
		assert!(!manifest.change(&none, &ask, &meta(2)).unwrap());
		assert_eq!(manifest.wanted(), BTreeMap::from([("aa".to_string(), "phone".to_string())]));
		assert!(manifest.change(&none, &BTreeMap::from([("aa".to_string(), None)]), &meta(3)).unwrap());
		assert!(manifest.wanted().is_empty());
	}

	#[test]
	fn it_comes_back_from_its_file() {
		let mut manifest = ManifestHistory::new();
		let none = BTreeMap::new();
		manifest.change(&one("a.txt", Some(entry("aa", 1, "m1"))), &none, &meta(1)).unwrap();
		let mut file = manifest.snapshot();
		manifest.change(&one("b.txt", Some(entry("bb", 2, "m1"))), &none, &meta(2)).unwrap();
		file.extend(manifest.save().unwrap());
		let again = ManifestHistory::load(&file).unwrap();
		assert_eq!(again.entries(), manifest.entries());
		assert_eq!(again.have(), manifest.have());
	}
}
