//! A card's `.jsx` part is turned into JavaScript when it is served (spec D.9), and the result is
//! kept by the hash of its text, so each version of a part is turned once.
//!
//! JSX is written against `h` and `Fragment`. A part that brings its own (an import, a
//! declaration, or a `@jsx` comment naming another) uses those; one that brings none gets the
//! kit's small `h`, which makes real DOM elements, so a card can use JSX with no library at all.

use crate::deck;
use oxc::allocator::Allocator;
use oxc::codegen::Codegen;
use oxc::parser::Parser;
use oxc::semantic::SemanticBuilder;
use oxc::span::SourceType;
use oxc::transformer::{JsxOptions, JsxRuntime, TransformOptions, Transformer};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::Path;

/// The kit's own `h` and `Fragment`, for a part that brings none.
const KIT: &str = "import { h, Fragment } from \"/shell/lib/jsx.mjs\";\n";

/// How many turned parts are kept in memory.
const KEPT: usize = 256;

#[derive(Default)]
pub struct Jsx {
	turned: Mutex<HashMap<String, Result<String, String>>>,
}

impl Jsx {
	/// The JavaScript a JSX source turns into, or why it does not.
	pub fn to_js(&self, source: &str, path: &str) -> Result<String, String> {
		let key = deck::hash(source.as_bytes());
		if let Some(known) = self.turned.lock().get(&key) {
			return known.clone();
		}
		let turned = turn(source, path);
		let mut kept = self.turned.lock();
		if kept.len() >= KEPT {
			kept.clear();
		}
		kept.insert(key, turned.clone());
		turned
	}
}

fn turn(source: &str, path: &str) -> Result<String, String> {
	let allocator = Allocator::default();
	let parsed = Parser::new(&allocator, source, SourceType::jsx()).parse();
	if let Some(error) = parsed.diagnostics.first() {
		return Err(error.clone().with_source_code(source.to_string()).to_string());
	}
	let mut program = parsed.program;
	let scoping = SemanticBuilder::new().build(&program).semantic.into_scoping();
	// a part that declares or imports `h`, or names another function in a `@jsx` comment, brings its own
	let brings_its_own = scoping.get_root_binding("h".into()).is_some() || source.contains("@jsx ") || source.contains("@jsxImportSource");
	let mut jsx = JsxOptions::default();
	jsx.runtime = JsxRuntime::Classic;
	jsx.pragma = Some("h".to_string());
	jsx.pragma_frag = Some("Fragment".to_string());
	let options = TransformOptions { jsx, ..TransformOptions::default() };
	let transformed = Transformer::new(&allocator, Path::new(path), &options).build_with_scoping(scoping, &mut program);
	if let Some(error) = transformed.diagnostics.first() {
		return Err(error.clone().with_source_code(source.to_string()).to_string());
	}
	let code = Codegen::new().build(&program).code;
	Ok(if brings_its_own || !code.contains("h(") { code } else { format!("{KIT}{code}") })
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn jsx_becomes_calls_and_gets_the_kit_when_it_brings_none() {
		let js = Jsx::default().to_js("export const view = (name) => <p class=\"hi\">Hello {name}</p>;", "view.jsx").expect("turns");
		assert!(js.starts_with("import { h, Fragment }"), "{js}");
		assert!(js.contains("h(\"p\""), "{js}");
		assert!(!js.contains("<p"), "{js}");
	}

	#[test]
	fn a_part_with_its_own_h_keeps_it() {
		let js = Jsx::default().to_js("import { h } from \"./mine.js\";\nexport const view = <b>hi</b>;", "view.jsx").expect("turns");
		assert!(!js.contains("/shell/lib/jsx.mjs"), "{js}");
	}

	#[test]
	fn what_is_not_jsx_says_where() {
		let error = Jsx::default().to_js("export const view = <p>;", "view.jsx").expect_err("broken");
		assert!(!error.is_empty());
	}
}
