//! A still page (spec B.10): a card as someone else may look at it, its HTML and styles as they
//! stood and nothing that runs or reaches out. Written from an allowlist: an element or an
//! attribute not named here is not carried over, so what is new to browsers is left out until it
//! is added, never let through by default.
//!
//! ```text
//! taken out    scripts, frames, objects, forms' targets, every on… handler, every link that
//!              leaves the page, every address that is not the page's own picture or a data: one,
//!              @import and every url() in styles that is not one of those
//! kept         the words, the boxes, the tables, the drawings (SVG), the styles
//! ```
//!
//! The page says, in its own head, that it may load nothing but itself; the viewer shows it in
//! a frame the browser forbids to run scripts. This file is the first of three fences, not the
//! only one.

/// What cleaning found.
#[derive(Default, Debug)]
pub struct Found {
	/// The pictures the page shows from its own folder, as written: to be copied beside it.
	pub pictures: Vec<String>,
	/// How many scripts, handlers and outward links were taken out.
	pub removed: usize,
}

/// Elements that are dropped with everything inside them.
const DROPPED_WHOLE: &[&str] =
	&["script", "noscript", "template", "iframe", "frame", "frameset", "object", "applet", "audio", "video", "title", "math", "portal", "fencedframe"];
/// Elements with nothing inside that are dropped.
const DROPPED_VOID: &[&str] = &["link", "meta", "base", "embed", "source", "track", "param"];
/// Elements with no closing tag.
const VOID: &[&str] = &["br", "hr", "img", "input", "col", "wbr"];

const ELEMENTS: &[&str] = &[
	"a",
	"abbr",
	"address",
	"article",
	"aside",
	"b",
	"bdi",
	"bdo",
	"blockquote",
	"br",
	"button",
	"canvas",
	"caption",
	"cite",
	"code",
	"col",
	"colgroup",
	"data",
	"dd",
	"del",
	"details",
	"dfn",
	"div",
	"dl",
	"dt",
	"em",
	"fieldset",
	"figcaption",
	"figure",
	"footer",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"header",
	"hgroup",
	"hr",
	"i",
	"img",
	"input",
	"ins",
	"kbd",
	"label",
	"legend",
	"li",
	"main",
	"mark",
	"menu",
	"meter",
	"nav",
	"ol",
	"optgroup",
	"option",
	"output",
	"p",
	"picture",
	"pre",
	"progress",
	"q",
	"rp",
	"rt",
	"ruby",
	"s",
	"samp",
	"section",
	"select",
	"small",
	"span",
	"strong",
	"style",
	"sub",
	"summary",
	"sup",
	"table",
	"tbody",
	"td",
	"textarea",
	"tfoot",
	"th",
	"thead",
	"time",
	"tr",
	"u",
	"ul",
	"var",
	"wbr",
	// drawings
	"svg",
	"g",
	"path",
	"rect",
	"circle",
	"ellipse",
	"line",
	"polyline",
	"polygon",
	"text",
	"tspan",
	"textpath",
	"defs",
	"lineargradient",
	"radialgradient",
	"stop",
	"clippath",
	"mask",
	"pattern",
	"use",
	"symbol",
	"desc",
	"marker",
	"filter",
	"foreignobject",
];

const ATTRIBUTES: &[&str] = &[
	"class",
	"id",
	"style",
	"title",
	"lang",
	"dir",
	"hidden",
	"role",
	"width",
	"height",
	"colspan",
	"rowspan",
	"align",
	"valign",
	"alt",
	"src",
	"value",
	"type",
	"checked",
	"disabled",
	"placeholder",
	"selected",
	"open",
	"for",
	"href",
	"xlink:href",
	"span",
	"start",
	"reversed",
	"datetime",
	"min",
	"max",
	"low",
	"high",
	"optimum",
	"cols",
	"rows",
	"readonly",
	"multiple",
	"scope",
	"headers",
	"wrap",
	"label",
	// drawings
	"xmlns",
	"xmlns:xlink",
	"viewbox",
	"d",
	"fill",
	"stroke",
	"stroke-width",
	"stroke-linecap",
	"stroke-linejoin",
	"stroke-dasharray",
	"stroke-dashoffset",
	"stroke-opacity",
	"stroke-miterlimit",
	"fill-opacity",
	"fill-rule",
	"clip-rule",
	"clip-path",
	"mask",
	"transform",
	"x",
	"y",
	"x1",
	"y1",
	"x2",
	"y2",
	"cx",
	"cy",
	"r",
	"rx",
	"ry",
	"points",
	"offset",
	"stop-color",
	"stop-opacity",
	"gradientunits",
	"gradienttransform",
	"spreadmethod",
	"opacity",
	"font-family",
	"font-size",
	"font-weight",
	"font-style",
	"text-anchor",
	"dominant-baseline",
	"alignment-baseline",
	"preserveaspectratio",
	"marker-start",
	"marker-mid",
	"marker-end",
	"markerwidth",
	"markerheight",
	"markerunits",
	"refx",
	"refy",
	"orient",
	"patternunits",
	"patterntransform",
	"patterncontentunits",
	"maskunits",
	"clippathunits",
	"dx",
	"dy",
	"rotate",
	"textlength",
	"lengthadjust",
	"pathlength",
	"vector-effect",
	"color",
	"filter",
	"stddeviation",
	"in",
	"in2",
	"result",
	"mode",
	"values",
	"flood-color",
	"flood-opacity",
	"operator",
	"k1",
	"k2",
	"k3",
	"k4",
	"letter-spacing",
	"word-spacing",
	"visibility",
	"display",
	"overflow",
	"paint-order",
	"shape-rendering",
	"text-rendering",
	"color-interpolation-filters",
	"filterunits",
	"primitiveunits",
	"startoffset",
	"method",
	"spacing",
];

/// A whole still page: its head says it may load nothing but itself and data: pictures, then
/// the styles, then the body, each cleaned.
pub fn page(title: &str, body: &str, styles: &[String]) -> (String, Found) {
	let mut found = Found::default();
	let mut out = String::from("<!doctype html>\n<html>\n<head>\n<meta charset=\"utf-8\">\n");
	out.push_str(
		"<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src data:\">\n",
	);
	out.push_str(&format!("<title>{}</title>\n", text(title)));
	for css in styles {
		out.push_str("<style>\n");
		out.push_str(&clean_css(css, &mut found));
		out.push_str("\n</style>\n");
	}
	out.push_str("</head>\n<body>\n");
	clean_into(body, &mut out, &mut found);
	out.push_str("\n</body>\n</html>\n");
	(out, found)
}

/// A piece of HTML, or an SVG picture, cleaned.
pub fn clean(html: &str) -> (String, Found) {
	let mut found = Found::default();
	let mut out = String::new();
	clean_into(html, &mut out, &mut found);
	(out, found)
}

/// Words as text in a page.
pub fn text(words: &str) -> String {
	words.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn value(written: &str) -> String {
	written.replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}

/// Finds `needle` in `hay` from `from`, whatever its letters' case; ASCII only.
fn find_any_case(hay: &str, from: usize, needle: &str) -> Option<usize> {
	let (hay_bytes, needle_bytes) = (hay.as_bytes(), needle.as_bytes());
	if needle_bytes.is_empty() || hay_bytes.len() < needle_bytes.len() {
		return None;
	}
	(from..=hay_bytes.len() - needle_bytes.len()).find(|&at| hay_bytes[at..at + needle_bytes.len()].eq_ignore_ascii_case(needle_bytes))
}

/// One tag as it was written: its name, its attributes, and where it ends.
struct Tag<'a> {
	name: &'a str,
	attributes: Vec<(&'a str, Option<&'a str>)>,
	closes_itself: bool,
	end: usize,
}

/// Reads a tag that opens at `at` (just past its `<`). None when what follows is not a tag.
fn read_tag(input: &str, at: usize) -> Option<Tag<'_>> {
	let bytes = input.as_bytes();
	let mut i = at;
	while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'-' | b':' | b'_')) {
		i += 1;
	}
	if i == at {
		return None;
	}
	let name = &input[at..i];
	let mut attributes = vec![];
	let mut closes_itself = false;
	loop {
		while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
			closes_itself = bytes[i] == b'/';
			i += 1;
		}
		if i >= bytes.len() {
			return Some(Tag { name, attributes, closes_itself, end: bytes.len() });
		}
		if bytes[i] == b'>' {
			return Some(Tag { name, attributes, closes_itself, end: i + 1 });
		}
		closes_itself = false;
		let start = i;
		while i < bytes.len() && !bytes[i].is_ascii_whitespace() && !matches!(bytes[i], b'=' | b'>' | b'/') {
			i += 1;
		}
		// a lone "=" or the like: stepped over, so the reading always moves on
		if i == start {
			i += 1;
			continue;
		}
		let attribute = &input[start..i];
		while i < bytes.len() && bytes[i].is_ascii_whitespace() {
			i += 1;
		}
		if i < bytes.len() && bytes[i] == b'=' {
			i += 1;
			while i < bytes.len() && bytes[i].is_ascii_whitespace() {
				i += 1;
			}
			let written = if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
				let quote = bytes[i];
				let from = i + 1;
				i = from;
				while i < bytes.len() && bytes[i] != quote {
					i += 1;
				}
				let written = &input[from..i];
				i = (i + 1).min(bytes.len());
				written
			} else {
				let from = i;
				while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
					i += 1;
				}
				&input[from..i]
			};
			attributes.push((attribute, Some(written)));
		} else {
			attributes.push((attribute, None));
		}
	}
}

/// True for an address that is a picture of the page's own: a file beside it, by a plain
/// relative path, or the picture's bytes written out as a data: address.
fn own_picture(address: &str) -> bool {
	let address = address.trim();
	let lower = address.to_ascii_lowercase();
	if ["data:image/png", "data:image/jpeg", "data:image/gif", "data:image/webp"].iter().any(|kind| lower.starts_with(kind)) {
		return !address.chars().any(|c| c.is_control() || c == '<');
	}
	is_beside(address)
}

/// True for a plain path to a file in the page's own folder: no scheme, no host, no way up.
fn is_beside(address: &str) -> bool {
	!address.is_empty()
		&& !address.starts_with(['/', '\\', '#', '?', '.'])
		&& !address.contains([':', '\\', '&', '%', '?', '#'])
		&& !address.contains("//")
		&& !address.split('/').any(|part| part == ".." || part.is_empty())
		&& !address.chars().any(|c| c.is_control() || c.is_whitespace())
}

fn clean_attributes(element: &str, tag: &Tag<'_>, out: &mut String, found: &mut Found) {
	for (name, written) in &tag.attributes {
		let lower = name.to_ascii_lowercase();
		if lower.starts_with("on") {
			found.removed += 1;
			continue;
		}
		if !(ATTRIBUTES.contains(&lower.as_str()) || lower.starts_with("aria-") || lower.starts_with("data-")) {
			continue;
		}
		let Some(written) = written else {
			out.push(' ');
			out.push_str(name);
			continue;
		};
		let kept: Option<String> = match lower.as_str() {
			// only to a place on the page itself
			"href" | "xlink:href" => {
				let place = written.trim();
				let stays = place.starts_with('#') && !place.chars().any(|c| c.is_control() || c.is_whitespace() || c == '&');
				if !stays {
					found.removed += 1;
				}
				stays.then(|| place.to_string())
			}
			"src" => {
				let own = element == "img" && own_picture(written);
				if !own {
					found.removed += 1;
				} else if is_beside(written.trim()) {
					found.pictures.push(written.trim().to_string());
				}
				own.then(|| written.trim().to_string())
			}
			"style" => Some(clean_css(written, found)),
			// a drawing's paint may point at a gradient of its own: url(#id), and nothing else
			_ if written.to_ascii_lowercase().contains("url(") => Some(clean_css(written, found)),
			_ => Some((*written).to_string()),
		};
		if let Some(kept) = kept {
			out.push(' ');
			out.push_str(name);
			out.push_str("=\"");
			out.push_str(&value(&kept));
			out.push('"');
		}
	}
}

fn clean_into(input: &str, out: &mut String, found: &mut Found) {
	let bytes = input.as_bytes();
	let mut at = 0;
	while at < bytes.len() {
		let Some(open) = input[at..].find('<').map(|i| at + i) else {
			out.push_str(&input[at..]);
			break;
		};
		out.push_str(&input[at..open]);
		let rest = &input[open..];
		// comments, the doctype and the like say nothing a still page needs
		if rest.starts_with("<!--") {
			at = input[open + 4..].find("-->").map(|i| open + 4 + i + 3).unwrap_or(bytes.len());
			continue;
		}
		if rest.starts_with("<!") || rest.starts_with("<?") {
			at = rest.find('>').map(|i| open + i + 1).unwrap_or(bytes.len());
			continue;
		}
		if rest.starts_with("</") {
			let end = rest.find('>').map(|i| open + i + 1).unwrap_or(bytes.len());
			let name = input[open + 2..end].trim_end_matches('>').trim();
			let lower = name.to_ascii_lowercase();
			if ELEMENTS.contains(&lower.as_str()) && !VOID.contains(&lower.as_str()) && lower != "style" {
				out.push_str("</");
				out.push_str(name);
				out.push('>');
			}
			at = end;
			continue;
		}
		let Some(tag) = read_tag(input, open + 1) else {
			out.push_str("&lt;");
			at = open + 1;
			continue;
		};
		let lower = tag.name.to_ascii_lowercase();
		at = tag.end;
		if DROPPED_WHOLE.contains(&lower.as_str()) {
			found.removed += usize::from(lower != "title");
			if !tag.closes_itself {
				let close = format!("</{lower}");
				at = match find_any_case(input, at, &close) {
					Some(found_at) => input[found_at..].find('>').map(|i| found_at + i + 1).unwrap_or(bytes.len()),
					// never closed: everything after it was inside it
					None => bytes.len(),
				};
			}
			continue;
		}
		if DROPPED_VOID.contains(&lower.as_str()) || !ELEMENTS.contains(&lower.as_str()) {
			continue;
		}
		if lower == "style" {
			let end = find_any_case(input, at, "</style").unwrap_or(bytes.len());
			out.push_str("<style>");
			out.push_str(&clean_css(&input[at..end], found));
			out.push_str("</style>");
			at = input[end..].find('>').map(|i| end + i + 1).unwrap_or(bytes.len());
			continue;
		}
		out.push('<');
		out.push_str(tag.name);
		clean_attributes(&lower, &tag, out, found);
		if tag.closes_itself && !VOID.contains(&lower.as_str()) {
			out.push('/');
		}
		out.push('>');
		// what is typed in a text box is words, never tags
		if lower == "textarea" && !tag.closes_itself {
			let end = find_any_case(input, at, "</textarea").unwrap_or(bytes.len());
			out.push_str(&text(&input[at..end].replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")));
			at = end;
		}
	}
}

/// Styles with nothing that reaches out: no @import, and no url() but a place in the page
/// itself, a picture of its own or a data: one. Comments and escapes are taken out first, since
/// either can hide a word from a reader that looks for it.
pub fn clean_css(css: &str, found: &mut Found) -> String {
	// comments
	let mut plain = String::with_capacity(css.len());
	let mut rest = css;
	while let Some(start) = rest.find("/*") {
		plain.push_str(&rest[..start]);
		rest = rest[start + 2..].find("*/").map(|end| &rest[start + 2 + end + 2..]).unwrap_or("");
	}
	plain.push_str(rest);
	// escapes are read as the letters they stand for, so "\75rl(" is seen as the "url(" it is;
	// and nothing that could close the style element stays
	let mut read = String::with_capacity(plain.len());
	let mut letters = plain.chars().peekable();
	while let Some(c) = letters.next() {
		if c != '\\' {
			read.push(c);
			continue;
		}
		let mut hex = String::new();
		while hex.len() < 6 && letters.peek().is_some_and(char::is_ascii_hexdigit) {
			hex.extend(letters.next());
		}
		if hex.is_empty() {
			read.extend(letters.next());
		} else {
			read.extend(u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32));
			// one space after an escape belongs to it
			if letters.peek().is_some_and(|c| c.is_ascii_whitespace()) {
				letters.next();
			}
		}
	}
	let plain: String = read.chars().filter(|c| !matches!(c, '\\' | '<' | '\0')).collect();

	let mut out = String::with_capacity(plain.len());
	let mut at = 0;
	let lower = plain.to_ascii_lowercase();
	while at < plain.len() {
		let next_url = lower[at..].find("url(").map(|i| at + i);
		let next_import = lower[at..].find("@import").map(|i| at + i);
		let next_set = lower[at..].find("image-set(").map(|i| at + i);
		let next_expression = lower[at..].find("expression(").map(|i| at + i);
		let Some(next) = [next_url, next_import, next_set, next_expression].into_iter().flatten().min() else {
			out.push_str(&plain[at..]);
			break;
		};
		out.push_str(&plain[at..next]);
		if Some(next) == next_import {
			found.removed += 1;
			at = plain[next..].find(';').map(|i| next + i + 1).unwrap_or(plain.len());
			continue;
		}
		let opens = plain[next..].find('(').map(|i| next + i + 1).unwrap_or(plain.len());
		// to the bracket that closes this one, past any inside it
		let mut depth = 1;
		let closes = plain[opens..]
			.char_indices()
			.find(|(_, c)| {
				depth += match c {
					'(' => 1,
					')' => -1,
					_ => 0,
				};
				depth == 0
			})
			.map(|(i, _)| opens + i)
			.unwrap_or(plain.len());
		at = (closes + 1).min(plain.len());
		if Some(next) != next_url {
			found.removed += 1;
			out.push_str("none");
			continue;
		}
		let inside = plain[opens..closes].trim().trim_matches(['"', '\'']).trim();
		let lower_inside = inside.to_ascii_lowercase();
		let font = ["data:font/", "data:application/font", "data:application/x-font"].iter().any(|kind| lower_inside.starts_with(kind));
		let place = inside.starts_with('#') && !inside.chars().any(|c| c.is_whitespace() || c.is_control());
		if place || font || own_picture(inside) {
			if is_beside(inside) {
				found.pictures.push(inside.to_string());
			}
			out.push_str("url(\"");
			out.push_str(&inside.replace('"', ""));
			out.push_str("\")");
		} else {
			found.removed += 1;
			out.push_str("none");
		}
	}
	out
}

#[cfg(test)]
mod tests {
	use super::*;

	fn cleaned(html: &str) -> String {
		clean(html).0
	}

	#[test]
	fn the_words_and_the_boxes_stay() {
		let html = r##"<div class="card" id="top" data-plan="team"><h1>Pricing</h1><p style="color: teal">Per <b>seat</b>, a month.</p><a href="#top">Up</a><img src="chart.png" alt="A chart" width="40"><br></div>"##;
		let (out, found) = clean(html);
		assert_eq!(out, html);
		assert_eq!(found.pictures, ["chart.png"]);
		assert_eq!(found.removed, 0);
	}

	#[test]
	fn every_script_and_handler_is_taken_out() {
		let out = cleaned(
			"<p onclick=\"steal()\" ONLOAD=x>Hi</p><script>fetch('//evil')</script><SCRIPT src=x.js></SCRIPT><img src=x onerror=alert(1)><svg><script>1</script><circle r=4 onmouseover=x /></svg>",
		);
		assert_eq!(out, "<p>Hi</p><img src=\"x\"><svg><circle r=\"4\"/></svg>");
		// a script that is never closed takes the rest of the page with it, not the other way round
		assert_eq!(cleaned("<p>Before</p><script>alert(1)<p>after"), "<p>Before</p>");
		// a tag hidden in a comment is not one, and a comment hides nothing
		assert_eq!(cleaned("<!--><script>alert(1)</script>--><p>x</p>"), "<p>x</p>");
		assert_eq!(cleaned("<p>a<!-- <b> -->b</p>"), "<p>ab</p>");
		// frames, objects, forms and the page's own head
		let out = cleaned(
			"<iframe src=//evil></iframe><object data=x></object><embed src=x><form action=//evil><input name=q value=1></form><meta http-equiv=refresh content=0><base href=//evil><link rel=stylesheet href=//evil>",
		);
		assert_eq!(out, "<input value=\"1\">");
	}

	#[test]
	fn nothing_leaves_the_page() {
		let (out, found) = clean(
			"<a href=\"https://example.org\">Out</a><a href=\"javascript:alert(1)\">Run</a><a href=\" jav&#x61;script:x\">Hid</a><a href=\"#notes\">In</a>",
		);
		assert_eq!(out, "<a>Out</a><a>Run</a><a>Hid</a><a href=\"#notes\">In</a>");
		assert_eq!(found.removed, 3);
		let out = cleaned(
			"<img src=\"https://evil/x.png\"><img src=\"//evil/x.png\"><img src=\"../secret.png\"><img src=\"data:text/html,<script>\"><img src=\"data:image/png;base64,AAAA\"><img src=\"art/one.png\">",
		);
		assert_eq!(out, "<img><img><img><img><img src=\"data:image/png;base64,AAAA\"><img src=\"art/one.png\">");
		// a drawing may point at its own gradient, and at nothing else
		let out = cleaned(
			"<svg><use href=\"#a\"/><use href=\"other.svg#a\"/><rect fill=\"url(#g)\"/><rect fill=\"url(https://evil/g)\"/><image href=\"x.png\"/></svg>",
		);
		assert_eq!(out, "<svg><use href=\"#a\"/><use/><rect fill=\"url(&quot;#g&quot;)\"/><rect fill=\"none\"/></svg>");
	}

	#[test]
	fn styles_keep_their_look_and_lose_their_reach() {
		let mut found = Found::default();
		let css = "@import url(//evil/a.css);\n.a { background: url( 'https://evil/t.gif' ); color: red }\n.b { background: URL(bg.png) }\n.c { background: u/**/rl(//evil) }\n.d { background: \\75rl(//evil) }\n.e{width:expression(alert(1))}\n.f{background:image-set('//evil' 1x)}\n.g{fill:url(#grad)}";
		let out = clean_css(css, &mut found);
		assert!(!out.contains("evil") && !out.contains("@import"), "{out}");
		assert!(out.contains("color: red") && out.contains("url(\"bg.png\")") && out.contains("url(\"#grad\")"), "{out}");
		assert_eq!(found.pictures, ["bg.png"]);
		assert!(out.contains(".e{width:none}") && out.contains(".d { background: none }"), "{out}");
		// a glyph written as an escape is still that glyph
		assert_eq!(clean_css(".q::before { content: \"\\201C\" }", &mut found), ".q::before { content: \"\u{201C}\" }");
		// a style element cannot be closed from inside, and its text is cleaned the same way
		let out = cleaned("<style>p { color: red } </style><script>x</script><style>a{background:url(//evil)}</style>");
		assert_eq!(out, "<style>p { color: red } </style><style>a{background:none}</style>");
		assert_eq!(cleaned("<div style=\"background:url(javascript:alert(1))\">x</div>"), "<div style=\"background:none\">x</div>");
	}

	#[test]
	fn a_whole_page_says_it_loads_nothing_but_itself() {
		let (out, found) =
			page("Pricing <b>", "<html><head><title>Old</title><script>x</script></head><body><p>Hello</p></body></html>", &["p { margin: 0 }".to_string()]);
		assert!(out.contains("default-src 'none'") && out.contains("<title>Pricing &lt;b&gt;</title>"));
		assert!(out.contains("<p>Hello</p>") && out.contains("p { margin: 0 }"));
		assert!(!out.contains("Old") && !out.contains("<script"));
		assert_eq!(found.removed, 1);
	}

	#[test]
	fn broken_markup_ends_and_never_lets_a_tag_through() {
		for odd in [
			"<",
			"<<p>",
			"<p",
			"<p a=",
			"<p a=\"",
			"</",
			"<p =>x",
			"<a href=#x onclick",
			"<svg><script",
			"<style>",
			"<textarea><script>x</script></textarea>",
			"<p/ onclick=x>",
		] {
			let out = cleaned(odd);
			assert!(!out.to_ascii_lowercase().contains("<script") && !out.contains("onclick"), "{odd:?} gave {out:?}");
		}
		assert_eq!(cleaned("1 < 2 and <b>3</b>"), "1 &lt; 2 and <b>3</b>");
		assert_eq!(cleaned("<textarea><script>x</script></textarea>"), "<textarea>&lt;script&gt;x&lt;/script&gt;</textarea>");
	}
}
