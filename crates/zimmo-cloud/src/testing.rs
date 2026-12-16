//! A temporary folder for a test, deleted when the test ends.

use std::cell::RefCell;
use std::fs;
use std::path::PathBuf;

/// The folders of the test on this thread: each test has a thread of its own, which ends with it.
struct Folders(Vec<PathBuf>);

impl Drop for Folders {
	fn drop(&mut self) {
		for folder in &self.0 {
			let _ = fs::remove_dir_all(folder);
		}
	}
}

thread_local! {
	static FOLDERS: RefCell<Folders> = const { RefCell::new(Folders(vec![])) };
}

/// A folder by this name, empty and not made yet.
pub(crate) fn scratch(name: &str) -> PathBuf {
	let folder = std::env::temp_dir().join(format!("zc-cloud-{name}-{}", std::process::id()));
	let _ = fs::remove_dir_all(&folder);
	FOLDERS.with_borrow_mut(|folders| folders.0.push(folder.clone()));
	folder
}
