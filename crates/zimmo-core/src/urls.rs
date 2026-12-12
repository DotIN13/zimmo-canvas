//! URLs (spec A.1): the one way to point at anything.
//!
//! ```text
//! #canvas/launch-plan
//! #item/launch-plan/pricing-card            an item on a canvas
//! #card/pricing                             a card, in the deck's cards/ folder
//! #app/notes
//! #asset/launch/logo.png                    a file in the deck's assets/, under its project
//! #agent/7f3c…                              by id, never by name
//! #card/pricing/state/seats                 a value a card exposes (a JSON pointer)
//! #app/notes/control/addNote                a control an app exposes
//! chart.js                                  relative to the file it is written in
//! https://example.com/report                a web page
//! ```

use std::fmt;

/// What a card's or an app's URL may go on to name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Part {
	/// A value it exposes, as a JSON pointer without its leading slash.
	State(String),
	/// A control it exposes.
	Control(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Url {
	Canvas(String),
	Item {
		canvas: String,
		id: String,
	},
	Card {
		name: String,
		part: Option<Part>,
	},
	App {
		name: String,
		part: Option<Part>,
	},
	/// A file in assets/, by its path there.
	Asset(String),
	Agent(String),
	/// A web page, or a file outside the deck.
	Outside(String),
	/// A path relative to the file it is written in.
	Relative(String),
}

impl Url {
	pub fn parse(text: &str) -> Url {
		// what an app or card is opened on comes last and is not part of what it names (D.10)
		let text = split_open(text).0;
		let Some(deck) = text.strip_prefix('#') else {
			if text.contains("://") || text.starts_with("mailto:") {
				return Url::Outside(text.to_string());
			}
			return Url::Relative(text.to_string());
		};
		let mut segments = deck.split('/').map(decode);
		let kind = segments.next().unwrap_or_default();
		let rest: Vec<String> = segments.collect();
		let first = rest.first().cloned().unwrap_or_default();
		let part = || match rest.get(1).map(String::as_str) {
			Some("state") => Some(Part::State(rest[2..].join("/"))),
			Some("control") => Some(Part::Control(rest[2..].join("/"))),
			_ => None,
		};
		match kind.as_str() {
			"canvas" => Url::Canvas(first),
			"item" => Url::Item { canvas: first, id: rest.get(1).cloned().unwrap_or_default() },
			"card" => Url::Card { part: part(), name: first },
			"app" => Url::App { part: part(), name: first },
			"asset" => Url::Asset(rest.join("/")),
			"agent" => Url::Agent(first),
			_ => Url::Relative(text.to_string()),
		}
	}

	/// The card or app itself, without the state or control its URL went on to name.
	pub fn whole(&self) -> Url {
		match self {
			Url::Card { name, .. } => Url::Card { name: name.clone(), part: None },
			Url::App { name, .. } => Url::App { name: name.clone(), part: None },
			other => other.clone(),
		}
	}
}

impl fmt::Display for Url {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		let part = |part: &Option<Part>| match part {
			Some(Part::State(pointer)) => format!("/state/{}", pointer.split('/').map(encode).collect::<Vec<_>>().join("/")),
			Some(Part::Control(name)) => format!("/control/{}", encode(name)),
			None => String::new(),
		};
		match self {
			Url::Canvas(name) => write!(f, "#canvas/{}", encode(name)),
			Url::Item { canvas, id } => write!(f, "#item/{}/{}", encode(canvas), encode(id)),
			Url::Card { name, part: p } => write!(f, "#card/{}{}", encode(name), part(p)),
			Url::App { name, part: p } => write!(f, "#app/{}{}", encode(name), part(p)),
			Url::Asset(path) => write!(f, "#asset/{}", path.split('/').map(encode).collect::<Vec<_>>().join("/")),
			Url::Agent(id) => write!(f, "#agent/{}", encode(id)),
			Url::Outside(text) | Url::Relative(text) => f.write_str(text),
		}
	}
}

/// A URL and what it is opened on (D.10): "#app/preview?open=%23asset/a.pdf" is
/// ("#app/preview", Some("#asset/a.pdf")). Only a deck URL is opened on something.
pub fn split_open(text: &str) -> (&str, Option<String>) {
	match text.strip_prefix('#').and_then(|_| text.split_once("?open=")) {
		Some((base, open)) if !open.is_empty() => (base, Some(decode(open))),
		Some((base, _)) => (base, None),
		None => (text, None),
	}
}

/// An instance's URL: a card or app opened on a URL, with #, ?, & and % in that URL written as %XX.
pub fn with_open(base: &str, open: Option<&str>) -> String {
	match open {
		None => base.to_string(),
		Some(open) => {
			let mut out = format!("{base}?open=");
			for c in open.chars() {
				match c {
					'#' | '?' | '&' | '%' => out.push_str(&format!("%{:02X}", c as u32)),
					c => out.push(c),
				}
			}
			out
		}
	}
}

/// A segment with what a URL cannot hold written as %XX.
pub fn encode(segment: &str) -> String {
	let mut out = String::new();
	for byte in segment.bytes() {
		match byte {
			b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(byte as char),
			_ if byte >= 0x80 => out.push_str(&format!("%{byte:02X}")),
			_ => out.push_str(&format!("%{byte:02X}")),
		}
	}
	out
}

/// A segment with its %XX read back.
pub fn decode(segment: &str) -> String {
	let bytes = segment.as_bytes();
	let mut out = Vec::with_capacity(bytes.len());
	let mut i = 0;
	while i < bytes.len() {
		let hex = if bytes[i] == b'%' { segment.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) } else { None };
		match hex {
			Some(byte) => {
				out.push(byte);
				i += 3;
			}
			None => {
				out.push(bytes[i]);
				i += 1;
			}
		}
	}
	String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn every_kind_reads_and_writes_back() {
		for text in [
			"#canvas/launch-plan",
			"#item/launch-plan/pricing-card",
			"#card/pricing",
			"#app/notes",
			"#asset/launch/logo.png",
			"#agent/7f3c",
			"#card/pricing/state/seats",
			"#app/notes/control/addNote",
			"https://example.com/report",
			"chart.js",
		] {
			assert_eq!(Url::parse(text).to_string(), text);
		}
	}

	#[test]
	fn the_parts_are_named() {
		assert_eq!(Url::parse("#item/plan/box"), Url::Item { canvas: "plan".into(), id: "box".into() });
		assert_eq!(Url::parse("#card/pricing/state/plan/tiers/0"), Url::Card { name: "pricing".into(), part: Some(Part::State("plan/tiers/0".into())) });
		assert_eq!(Url::parse("#card/pricing/state/seats").whole().to_string(), "#card/pricing");
		assert_eq!(Url::parse("file:///Volumes/Media/cut.mp4"), Url::Outside("file:///Volumes/Media/cut.mp4".into()));
	}

	#[test]
	fn an_instance_names_its_app_and_what_it_is_opened_on() {
		let url = "#app/preview?open=%23asset/launch/contract.pdf";
		assert_eq!(split_open(url), ("#app/preview", Some("#asset/launch/contract.pdf".to_string())));
		assert_eq!(Url::parse(url), Url::App { name: "preview".into(), part: None });
		assert_eq!(with_open("#app/preview", Some("#asset/launch/contract.pdf")), url);
		let outside = "file:///Users/me/a b&c.pdf";
		assert_eq!(with_open("#app/preview", Some(outside)), "#app/preview?open=file:///Users/me/a b%26c.pdf");
		assert_eq!(split_open(&with_open("#app/preview", Some(outside))).1.as_deref(), Some(outside));
		assert_eq!(Url::parse("#app/documents/state/mode?open=file:///a.md"), Url::App { name: "documents".into(), part: Some(Part::State("mode".into())) });
		assert_eq!(split_open("https://example.com/?open=x"), ("https://example.com/?open=x", None));
	}

	#[test]
	fn what_a_url_cannot_hold_is_escaped() {
		let url = Url::Card { name: "定价 a/b".into(), part: None };
		let text = url.to_string();
		assert!(!text.contains(' ') && text.matches('/').count() == 1, "{text}");
		assert_eq!(Url::parse(&text), url);
	}
}
