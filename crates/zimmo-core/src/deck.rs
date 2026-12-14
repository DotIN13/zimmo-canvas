//! The deck on disk (spec B.6): its folders, its `deck.json`, and the few rules every part that
//! touches files shares: names that are safe as folders, paths that stay inside the deck, and
//! deleting as a move to the trash.
//!
//! ```text
//! deck/
//!   deck.json               { "version": 1, "id": "…", "name": "Work" }
//!   home.pen
//!   cards/<name>/           card.json, index.html, css, js, jsx, ts, tsx, json, card.loro
//!   assets/<project>/…      everything that is not a card's own part; assets/shared/
//!   canvases/<name>/        canvas.pen, canvas.loro, comments.json
//!   apps/<name>/…
//!   agents/<id>/…
//!   .zc/                    pictures/, core.sqlite, moves.json, people/, logs/, trash/
//! ```

use crate::api::{ApiError, ApiResult};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Component, Path, PathBuf};

/// The deck format's version: picks the numbered upgrades run when a deck opens.
pub const VERSION: u64 = 1;

pub struct Deck {
	pub root: PathBuf,
	pub id: String,
	pub name: String,
}

impl Deck {
	/// Opens the deck in a folder, making the folder and its `deck.json` when they are not there.
	pub fn open(root: &Path) -> ApiResult<Deck> {
		fs::create_dir_all(root)?;
		let root = root.canonicalize()?;
		let file = root.join("deck.json");
		let described: Value = match fs::read_to_string(&file) {
			Ok(text) => serde_json::from_str(&text).map_err(|e| ApiError::failed(format!("deck.json could not be read: {e}")))?,
			Err(_) => {
				let name = root.file_name().and_then(|n| n.to_str()).unwrap_or("Deck").to_string();
				let made = json!({ "version": VERSION, "id": crate::new_id(12), "name": name });
				fs::write(&file, pretty(&made))?;
				made
			}
		};
		let deck = Deck { id: described["id"].as_str().unwrap_or_default().to_string(), name: described["name"].as_str().unwrap_or("Deck").to_string(), root };
		for folder in ["canvases", "cards", "assets/shared", "apps", "agents", ".zc/pictures", ".zc/people", ".zc/logs/apps", ".zc/trash"] {
			fs::create_dir_all(deck.root.join(folder))?;
		}
		Ok(deck)
	}

	pub fn canvases(&self) -> PathBuf {
		self.root.join("canvases")
	}
	pub fn cards(&self) -> PathBuf {
		self.root.join("cards")
	}
	pub fn assets(&self) -> PathBuf {
		self.root.join("assets")
	}
	pub fn apps(&self) -> PathBuf {
		self.root.join("apps")
	}
	pub fn agents(&self) -> PathBuf {
		self.root.join("agents")
	}
	/// What ZimmoCanvas makes for itself; never edited by hand.
	pub fn own(&self) -> PathBuf {
		self.root.join(".zc")
	}

	/// A path inside the deck. One that would leave it (`..`, an absolute path) is refused.
	pub fn within(&self, relative: &str) -> ApiResult<PathBuf> {
		let relative = relative.trim_start_matches("./");
		let path = Path::new(relative);
		if path.is_absolute() || path.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
			return Err(ApiError::refused(format!("{relative} is not a path inside the deck")));
		}
		Ok(self.root.join(path))
	}

	/// A path of the deck, as the deck's own files write it: relative, with forward slashes.
	pub fn relative(&self, path: &Path) -> Option<String> {
		let inside = path.strip_prefix(&self.root).ok()?;
		Some(inside.components().filter_map(|c| c.as_os_str().to_str()).collect::<Vec<_>>().join("/"))
	}

	/// Moves a file or a folder to the trash, where it waits 30 days.
	pub fn trash(&self, path: &Path) -> ApiResult<()> {
		if !path.exists() {
			return Err(ApiError::not_found(path.display()));
		}
		let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("item");
		let kept = self.own().join("trash").join(format!("{}-{name}", crate::now()));
		fs::rename(path, kept)?;
		Ok(())
	}

	/// Empties the trash of what has waited longer than 30 days.
	pub fn empty_old_trash(&self) {
		const KEPT_FOR: u64 = 30 * 24 * 60 * 60 * 1000;
		let Ok(entries) = fs::read_dir(self.own().join("trash")) else { return };
		for entry in entries.flatten() {
			let trashed: Option<u64> = entry.file_name().to_str().and_then(|n| n.split('-').next()).and_then(|t| t.parse().ok());
			if trashed.is_some_and(|time| crate::now().saturating_sub(time) > KEPT_FOR) {
				let path = entry.path();
				let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
			}
		}
	}
}

/// Words as a name that is safe as a folder and in a URL: lower case, digits and single dashes.
pub fn slug(words: &str) -> String {
	let mut out = String::new();
	for c in words.chars() {
		if c.is_alphanumeric() {
			out.extend(c.to_lowercase());
		} else if !out.is_empty() && !out.ends_with('-') {
			out.push('-');
		}
	}
	let out: String = out.trim_end_matches('-').chars().take(48).collect();
	out.trim_end_matches('-').to_string()
}

/// A name made from words that no folder in `parent` has yet: the slug, then the slug with a number.
pub fn free_name(parent: &Path, words: &str, fallback: &str) -> String {
	let base = match slug(words) {
		empty if empty.is_empty() => fallback.to_string(),
		made => made,
	};
	let mut name = base.clone();
	let mut n = 2;
	while parent.join(&name).exists() {
		name = format!("{base}-{n}");
		n += 1;
	}
	name
}

/// True for a name that can be a folder of the deck: what `slug` makes, and nothing else.
pub fn is_name(name: &str) -> bool {
	!name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') && !name.starts_with('-')
}

/// A short hash of some bytes, to tell whether a file changed.
pub fn hash(bytes: &[u8]) -> String {
	let digest = Sha256::digest(bytes);
	digest.iter().take(10).map(|b| format!("{b:02x}")).collect()
}

/// JSON as a file holds it: indented with tabs, ending with a newline.
pub fn pretty(value: &Value) -> String {
	let mut out = Vec::new();
	let formatter = serde_json::ser::PrettyFormatter::with_indent(b"\t");
	let mut writer = serde_json::Serializer::with_formatter(&mut out, formatter);
	if serde::Serialize::serialize(value, &mut writer).is_err() {
		return value.to_string();
	}
	let mut text = String::from_utf8(out).unwrap_or_default();
	text.push('\n');
	text
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_name_is_made_from_words() {
		assert_eq!(slug("Launch plan!"), "launch-plan");
		assert_eq!(slug("  Team earns most — at 12 seats "), "team-earns-most-at-12-seats");
		assert_eq!(slug("定价 研究"), "定价-研究");
		assert!(is_name("launch-plan") && !is_name("../x") && !is_name("") && !is_name("a/b"));
	}

	#[test]
	fn a_path_stays_inside_the_deck() {
		let root = std::env::temp_dir().join(format!("zc-deck-{}", crate::new_id(8)));
		let deck = Deck::open(&root).unwrap();
		assert!(deck.within("cards/pricing/index.html").is_ok());
		assert!(deck.within("../outside").is_err());
		assert!(deck.within("/etc/passwd").is_err());
		assert!(deck.within("cards/../../x").is_err());
		assert!(deck.root.join("deck.json").exists() && deck.own().join("trash").exists());
		let again = Deck::open(&root).unwrap();
		assert_eq!(again.id, deck.id, "a deck keeps its id");
		let _ = fs::remove_dir_all(&root);
	}

	#[test]
	fn deleting_is_a_move_to_the_trash() {
		let root = std::env::temp_dir().join(format!("zc-deck-{}", crate::new_id(8)));
		let deck = Deck::open(&root).unwrap();
		let card = deck.cards().join("old");
		fs::create_dir_all(&card).unwrap();
		fs::write(card.join("index.html"), "x").unwrap();
		deck.trash(&card).unwrap();
		assert!(!card.exists());
		assert_eq!(fs::read_dir(deck.own().join("trash")).unwrap().count(), 1);
		let _ = fs::remove_dir_all(&root);
	}
}
