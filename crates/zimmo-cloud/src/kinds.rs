//! What a file is answered as (spec B.10, C.9), in one place, because one rule keeps code from
//! running where it was not trusted: a page is never answered as a page, and a script is a
//! script only where its code may run. So HTML goes out as words, which a browser shows and only
//! the viewer mounts; and a script file is one for the viewer's own build, for a card of the
//! person's own deck, and for a card of a share whose owner sent its code (`live/`).

/// Whose file is asked for: what decides whether code in it is answered as code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Whose {
	/// The viewer's own build: written here, and run as it is.
	Viewer,
	/// A file of a deck, named by a canvas: shown, never run.
	Deck,
	/// A part of a card of the person's own deck: its scripts and styles are what they are.
	Card,
	/// A file of a shared copy: code only under `live/`, a card's own files its owner sent.
	Share { live: bool },
}

const WORDS: &str = "text/plain; charset=utf-8";
const SCRIPT: &str = "text/javascript; charset=utf-8";
const STYLES: &str = "text/css; charset=utf-8";
const BYTES: &str = "application/octet-stream";

/// The kind a file is answered as, by its ending and by whose it is.
pub(crate) fn kind(path: &str, whose: Whose) -> &'static str {
	let ending = path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
	match ending.as_str() {
		// what runs nothing wherever it lies: pictures, sound, type, data
		"png" => "image/png",
		"jpg" | "jpeg" => "image/jpeg",
		"gif" => "image/gif",
		"webp" => "image/webp",
		"avif" => "image/avif",
		"svg" => "image/svg+xml",
		"ico" => "image/x-icon",
		"pdf" => "application/pdf",
		"mp4" => "video/mp4",
		"webm" => "video/webm",
		"mp3" => "audio/mpeg",
		"wav" => "audio/wav",
		"ttf" => "font/ttf",
		"woff2" => "font/woff2",
		"json" | "map" | "pen" => "application/json",
		// a page: one only in the viewer's own build
		"html" | "htm" | "xhtml" => {
			if whose == Whose::Viewer {
				"text/html; charset=utf-8"
			} else {
				WORDS
			}
		}
		// a script: one only where its code may run
		"js" | "mjs" => match whose {
			Whose::Viewer | Whose::Card | Whose::Share { live: true } => SCRIPT,
			Whose::Deck | Whose::Share { live: false } => WORDS,
		},
		"wasm" if whose == Whose::Viewer => "application/wasm",
		"css" if whose == Whose::Deck => WORDS,
		"css" => STYLES,
		// source and writing: words
		"jsx" | "ts" | "tsx" | "txt" | "md" | "csv" | "xml" => WORDS,
		// a card's parts are text; anything else unknown is bytes
		_ if whose == Whose::Card => WORDS,
		_ => BYTES,
	}
}

/// True for a card's part only a machine can make ready (JSX, TypeScript): the cloud builds
/// nothing, so it does not answer one.
pub(crate) fn needs_building(path: &str) -> bool {
	matches!(path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase().as_str(), "jsx" | "ts" | "tsx")
}

/// True for a path that stays inside the folder it is asked of: plain parts, none of them `..`.
pub(crate) fn plain(path: &str) -> bool {
	!path.is_empty() && path.split('/').all(|part| !part.is_empty() && part != "." && part != ".." && !part.contains('\\') && !part.contains('\0'))
}

#[cfg(test)]
mod tests {
	use super::*;

	const EVERYONE: [Whose; 5] = [Whose::Viewer, Whose::Deck, Whose::Card, Whose::Share { live: false }, Whose::Share { live: true }];

	#[test]
	fn a_page_is_a_page_only_in_the_viewers_own_build() {
		for page in ["index.html", "a/b/page.HTM", "old.xhtml", "live/chart/index.html", "still/chart/index.html"] {
			for whose in EVERYONE {
				let kind = kind(page, whose);
				assert_eq!(kind.starts_with("text/html"), whose == Whose::Viewer, "{page} for {whose:?}");
				assert!(whose == Whose::Viewer || kind == WORDS, "{page} for {whose:?}");
			}
		}
	}

	#[test]
	fn a_script_is_a_script_only_where_its_code_may_run() {
		for script in ["main.js", "lib/helper.mjs", "live/chart/main.JS"] {
			assert_eq!(kind(script, Whose::Viewer), SCRIPT);
			assert_eq!(kind(script, Whose::Card), SCRIPT);
			assert_eq!(kind(script, Whose::Share { live: true }), SCRIPT);
			assert_eq!(kind(script, Whose::Deck), WORDS, "a deck's file is shown, never run");
			assert_eq!(kind(script, Whose::Share { live: false }), WORDS, "a share's script outside live/ is words");
		}
		// source nobody here builds is words for everyone
		for source in ["card.jsx", "main.ts", "view.tsx"] {
			for whose in EVERYONE {
				assert_eq!(kind(source, whose), WORDS, "{source} for {whose:?}");
			}
			assert!(needs_building(source));
		}
		assert!(!needs_building("main.js") && !needs_building("index.html"));
		assert_eq!(kind("engine.wasm", Whose::Viewer), "application/wasm");
		assert_eq!(kind("engine.wasm", Whose::Deck), BYTES);
	}

	#[test]
	fn what_runs_nothing_is_what_it_is_for_everyone() {
		for whose in EVERYONE {
			assert_eq!(kind("photo.JPG", whose), "image/jpeg");
			assert_eq!(kind("drawing.svg", whose), "image/svg+xml");
			assert_eq!(kind("share.json", whose), "application/json");
			assert_eq!(kind("canvas.pen", whose), "application/json");
			assert_eq!(kind("inter.woff2", whose), "font/woff2");
		}
		assert_eq!(kind("look.css", Whose::Card), STYLES);
		assert_eq!(kind("look.css", Whose::Share { live: false }), STYLES);
		assert_eq!(kind("look.css", Whose::Deck), WORDS);
		assert_eq!(kind("notes.md", Whose::Deck), WORDS);
		assert_eq!(kind("unknown.bin", Whose::Deck), BYTES);
		assert_eq!(kind("canvas.update", Whose::Share { live: false }), BYTES);
		assert_eq!(kind("data.tsv", Whose::Card), WORDS, "a card's parts are text");
	}

	#[test]
	fn a_path_stays_inside_its_folder() {
		for good in ["index.html", "assets/index-ab12.js", "fonts/inter/latin-400-normal.ttf"] {
			assert!(plain(good), "{good}");
		}
		for bad in ["", "../accounts.sqlite", "assets/../../x", "a//b", "/etc/passwd", "a\\b", "./x"] {
			assert!(!plain(bad), "{bad}");
		}
	}
}
