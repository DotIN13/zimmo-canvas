//! The names histories go by on the line (spec B.7): a kind, then what it is, with slashes.
//!
//! ```text
//! home                       the Home desktop
//! canvas/<name>              a canvas
//! card/<name>                a card: its code and its state
//! state/<app>                an app's state and its instances'
//! document/<id>              a document's text, or what is put on a PDF
//! person/<person>/<what>     the person's own: notifications, workspace
//! settings                   the deck's settings
//! files/<project>            a project's files: path to fingerprint
//! apps                       which commit of each app to run (D.15)
//! ```
//!
//! The cloud does not read a name's meaning: it only needs it to be a plain name.

use crate::rules;

/// True for a name a history may go by: parts of letters, digits, `-`, `_` and `.` between
/// slashes, none of them empty, `.` or `..`, and not too long.
pub fn is_name(name: &str) -> bool {
	!name.is_empty()
		&& name.len() <= rules().names.longest
		&& name
			.split('/')
			.all(|part| !part.is_empty() && part != "." && part != ".." && part.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.')))
}

/// A name's kind: what stands before its first slash.
pub fn kind_of(name: &str) -> &str {
	name.split('/').next().unwrap_or(name)
}

/// What stands after the kind.
pub fn rest_of(name: &str) -> &str {
	name.split_once('/').map(|(_, rest)| rest).unwrap_or("")
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_name_is_plain_parts_between_slashes() {
		for good in ["home", "canvas/launch-plan", "card/定价", "person/ada/notifications", "files/shared", "document/a1.b2"] {
			assert!(is_name(good), "{good}");
		}
		for bad in ["", "/home", "canvas/", "canvas//x", "canvas/../x", "canvas/a b", "canvas/a\\b", "canvas/a:b"] {
			assert!(!is_name(bad), "{bad}");
		}
		assert!(!is_name(&"a".repeat(201)));
		assert_eq!((kind_of("canvas/launch"), rest_of("canvas/launch")), ("canvas", "launch"));
		assert_eq!((kind_of("home"), rest_of("home")), ("home", ""));
	}
}
