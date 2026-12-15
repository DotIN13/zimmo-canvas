//! What a card's files are to whoever serves them (spec D.9): a machine's core and Zimmo Cloud
//! answer a card's parts at the same addresses, so one card host loads from either.

/// The bodies of the inline `<script type="module">` elements of a piece of HTML, in order. The
/// nth is served at `index.html.m<n>.js`: a page may then load it as a script file, with no
/// script written into the page itself.
pub fn module_scripts(html: &str) -> Vec<String> {
	let lower = html.to_lowercase();
	let mut scripts = vec![];
	let mut at = 0;
	while let Some(open) = lower[at..].find("<script").map(|i| i + at) {
		let Some(tag_end) = lower[open..].find('>').map(|i| i + open) else { break };
		let Some(close) = lower[tag_end..].find("</script").map(|i| i + tag_end) else { break };
		let tag = &lower[open..tag_end];
		let is_module = tag.contains("type=\"module\"") || tag.contains("type='module'") || tag.contains("type=module");
		let has_source = tag.contains(" src=") || tag.contains("\tsrc=") || tag.contains("\nsrc=");
		if is_module && !has_source {
			scripts.push(html[tag_end + 1..close].to_string());
		}
		at = close + "</script".len();
	}
	scripts
}

/// A path that names the nth inline module of a page: `("index.html", n)` for `index.html.m<n>.js`.
pub fn module_of(path: &str) -> Option<(&str, usize)> {
	let (page, n) = path.strip_suffix(".js")?.rsplit_once(".m")?;
	if !page.ends_with(".html") || n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
		return None;
	}
	Some((page, n.parse().ok()?))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn inline_modules_are_counted_in_order() {
		let html = "<div></div><script type=\"module\">one</script><script src=\"x.js\" type=\"module\"></script><script>plain</script><SCRIPT type='module'>two</SCRIPT>";
		assert_eq!(module_scripts(html), vec!["one", "two"]);
	}

	#[test]
	fn a_modules_path_names_its_page_and_its_place() {
		assert_eq!(module_of("index.html.m0.js"), Some(("index.html", 0)));
		assert_eq!(module_of("live/seats/index.html.m12.js"), Some(("live/seats/index.html", 12)));
		for other in ["index.html", "main.js", "index.html.m.js", "index.html.mx.js", "notes.md.m0.js"] {
			assert_eq!(module_of(other), None, "{other}");
		}
	}
}
