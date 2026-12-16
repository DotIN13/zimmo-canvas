//! What a shared copy of a canvas may hold (spec B.10), where the machine that takes one in and the
//! cloud that keeps it must refuse the same.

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

#[cfg(test)]
mod tests {
	use super::is_path;

	#[test]
	fn a_path_stays_inside_the_copy() {
		for path in ["canvas.pen", "live/a card/index.html", "pictures/b-2_(1).webp"] {
			assert!(is_path(path), "{path}");
		}
		for path in ["", "/etc/passwd", "../up", "a/../b", "a//b", "a/.hidden", "a\\b", "a\0b", "a/"] {
			assert!(!is_path(path), "{path}");
		}
	}
}
