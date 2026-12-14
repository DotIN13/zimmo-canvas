//! Compiled when served (spec D.9, D.14): a card's part or an app's file ending in `.ts`, `.tsx`
//! or `.jsx` is served as the JavaScript it compiles to, and the result is kept by the hash of its
//! text, so each version of a file is compiled once.
//!
//! Types are taken out and nothing is checked. JSX is written against `h` and `Fragment`. A file
//! that brings its own (an import, a declaration, or a `@jsx` comment naming another) uses those;
//! one that brings none gets the kit's small `h`, which makes real DOM elements, so a card or an
//! app can use JSX with no library at all.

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

/// The kit's own `h` and `Fragment`, for a JSX file that brings none.
const KIT: &str = "/shell/lib/jsx.mjs";

/// How many compiled files are kept in memory.
const KEPT: usize = 512;

/// The endings the core compiles.
pub const COMPILED: &[&str] = &["ts", "tsx", "jsx", "mts"];

/// True for a path the core serves compiled.
pub fn compiles(path: &str) -> bool {
	path.rsplit_once('.').is_some_and(|(_, ending)| COMPILED.contains(&ending.to_ascii_lowercase().as_str()))
}

#[derive(Default)]
pub struct Compile {
	compiled: Mutex<HashMap<String, Result<String, String>>>,
}

impl Compile {
	/// The JavaScript a TypeScript or JSX source compiles to, or why it does not.
	pub fn to_js(&self, source: &str, path: &str) -> Result<String, String> {
		let key = deck::hash(format!("{path}\n{source}").as_bytes());
		if let Some(known) = self.compiled.lock().get(&key) {
			return known.clone();
		}
		let compiled = compile(source, path);
		let mut kept = self.compiled.lock();
		if kept.len() >= KEPT {
			kept.clear();
		}
		kept.insert(key, compiled.clone());
		compiled
	}

	/// What to serve for a compiled file: its JavaScript, or a module that throws with why, so the
	/// error shows where the file loads.
	pub fn module(&self, source: &str, path: &str) -> String {
		match self.to_js(source, path) {
			Ok(js) => js,
			Err(why) => format!("throw new SyntaxError({});", serde_json::Value::String(format!("{path}: {why}"))),
		}
	}
}

fn source_type(path: &str) -> SourceType {
	let ending = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
	match ending.as_str() {
		"ts" | "mts" => SourceType::ts(),
		"tsx" => SourceType::tsx(),
		_ => SourceType::jsx(),
	}
}

fn compile(source: &str, path: &str) -> Result<String, String> {
	let allocator = Allocator::default();
	let kind = source_type(path);
	let parsed = Parser::new(&allocator, source, kind).parse();
	if let Some(error) = parsed.diagnostics.first() {
		return Err(error.clone().with_source_code(source.to_string()).to_string());
	}
	let mut program = parsed.program;
	let scoping = SemanticBuilder::new().build(&program).semantic.into_scoping();
	// a file that declares or imports `h`, or names another function in a `@jsx` comment, brings its own
	let brings_its_own = scoping.get_root_binding("h".into()).is_some() || source.contains("@jsx ") || source.contains("@jsxImportSource");
	// what of the kit's it needs: `Fragment` too, unless it has one of its own
	let fragment = scoping.get_root_binding("Fragment".into()).is_none();
	let jsx = JsxOptions { runtime: JsxRuntime::Classic, pragma: Some("h".to_string()), pragma_frag: Some("Fragment".to_string()), ..JsxOptions::default() };
	let options = TransformOptions { jsx, ..TransformOptions::default() };
	let transformed = Transformer::new(&allocator, Path::new(path), &options).build_with_scoping(scoping, &mut program);
	if let Some(error) = transformed.diagnostics.first() {
		return Err(error.clone().with_source_code(source.to_string()).to_string());
	}
	let code = Codegen::new().build(&program).code;
	// only JSX turns into calls on h; plain TypeScript never needs the kit's
	Ok(if brings_its_own || !kind.is_jsx() || !code.contains("h(") { code } else { format!("import {{ h{} }} from \"{KIT}\";\n{code}", if fragment { ", Fragment" } else { "" }) })
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn jsx_becomes_calls_and_gets_the_kit_when_it_brings_none() {
		let js = Compile::default().to_js("export const view = (name) => <p class=\"hi\">Hello {name}</p>;", "view.jsx").expect("compiles");
		assert!(js.starts_with("import { h, Fragment }"), "{js}");
		assert!(js.contains("h(\"p\""), "{js}");
		assert!(!js.contains("<p"), "{js}");
	}

	#[test]
	fn a_part_with_its_own_fragment_gets_only_h() {
		let js = Compile::default().to_js("const Fragment = (p) => p.children;\nexport const view = <b>hi</b>;", "view.jsx").expect("compiles");
		assert!(js.starts_with("import { h } from"), "{js}");
	}

	#[test]
	fn a_part_with_its_own_h_keeps_it() {
		let js = Compile::default().to_js("import { h } from \"./mine.js\";\nexport const view = <b>hi</b>;", "view.jsx").expect("compiles");
		assert!(!js.contains("/shell/lib/jsx.mjs"), "{js}");
	}

	#[test]
	fn what_is_not_jsx_says_where() {
		let error = Compile::default().to_js("export const view = <p>;", "view.jsx").expect_err("broken");
		assert!(!error.is_empty());
	}

	#[test]
	fn typescript_loses_its_types_and_keeps_its_imports() {
		let source = "import { start } from \"zimmo/kit\";\ninterface Row { name: string; kb: number }\ntype Tab = \"tree\" | \"big\";\nconst rows: Row[] = [];\nexport function size(row: Row, tab: Tab = \"tree\"): number { return row.kb as number; }\nexport { rows, start };";
		let js = Compile::default().to_js(source, "main.ts").expect("compiles");
		assert!(js.contains("from \"zimmo/kit\""), "{js}");
		assert!(!js.contains("interface") && !js.contains(": Row") && !js.contains(" as number"), "{js}");
		assert!(js.contains("function size(row, tab = \"tree\")"), "{js}");
		assert!(!js.contains("/shell/lib/jsx.mjs"), "plain TypeScript never gets the kit's h: {js}");
	}

	#[test]
	fn tsx_is_typed_jsx() {
		let js = Compile::default().to_js("const Hello = ({ name }: { name: string }) => <p>{name}</p>;\nexport default Hello;", "hello.tsx").expect("compiles");
		assert!(js.contains("h(\"p\""), "{js}");
		assert!(!js.contains(": {"), "{js}");
	}

	#[test]
	fn a_broken_file_becomes_a_module_that_throws_with_its_name() {
		let module = Compile::default().module("const x: = 1;", "app/main.ts");
		assert!(module.starts_with("throw new SyntaxError(\"app/main.ts:"), "{module}");
	}

	#[test]
	fn which_paths_compile() {
		assert!(compiles("main.ts") && compiles("view.TSX") && compiles("a/b.jsx"));
		assert!(!compiles("main.js") && !compiles("types.d") && !compiles("index.html"));
	}
}
