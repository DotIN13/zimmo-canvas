// The language a file is written in, by its name, and the parser that colours it. Each parser is
// loaded the first time a file needs it.

import type { StreamParser } from "@codemirror/language";
import type { Extension } from "@codemirror/state";

interface Language {
	name: string;
	load?(): Promise<Extension>;
}

/** One of the older, simpler parsers, for a language with no fuller one here. */
const stream = async (parser: Promise<StreamParser<unknown>>): Promise<Extension> => {
	const [{ StreamLanguage }, one] = await Promise.all([import("@codemirror/language"), parser]);
	return StreamLanguage.define(one);
};
const script = (typescript: boolean, jsx: boolean) => () => import("@codemirror/lang-javascript").then((one) => one.javascript({ typescript, jsx }));
const clike = (pick: "c" | "cpp" | "java" | "csharp" | "kotlin" | "scala" | "dart") => () => stream(import("@codemirror/legacy-modes/mode/clike").then((one) => one[pick] as StreamParser<unknown>));

const LANGUAGES: [RegExp, Language][] = [
	[/\.(ts|mts|cts)$/, { name: "TypeScript", load: script(true, false) }],
	[/\.tsx$/, { name: "TypeScript JSX", load: script(true, true) }],
	[/\.(js|mjs|cjs)$/, { name: "JavaScript", load: script(false, true) }],
	[/\.jsx$/, { name: "JavaScript JSX", load: script(false, true) }],
	[/\.(json|jsonc|pen|map|webmanifest)$/, { name: "JSON", load: () => stream(import("@codemirror/legacy-modes/mode/javascript").then((one) => one.json as StreamParser<unknown>)) }],
	[/\.(jsonl|ndjson)$/, { name: "JSON lines", load: () => stream(import("@codemirror/legacy-modes/mode/javascript").then((one) => one.json as StreamParser<unknown>)) }],
	[/\.(html?|vue|svelte)$/, { name: "HTML", load: () => import("@codemirror/lang-html").then((one) => one.html()) }],
	[/\.(svg|xml|plist|xsl)$/, { name: "XML", load: () => stream(import("@codemirror/legacy-modes/mode/xml").then((one) => one.xml as StreamParser<unknown>)) }],
	[/\.(css|scss|less)$/, { name: "CSS", load: () => import("@codemirror/lang-css").then((one) => one.css()) }],
	[/\.(md|markdown|mdx)$/, { name: "Markdown", load: () => import("@codemirror/lang-markdown").then((one) => one.markdown({ base: one.markdownLanguage })) }],
	[/\.(py|pyi|ipy)$/, { name: "Python", load: () => stream(import("@codemirror/legacy-modes/mode/python").then((one) => one.python as StreamParser<unknown>)) }],
	[/\.rs$/, { name: "Rust", load: () => stream(import("@codemirror/legacy-modes/mode/rust").then((one) => one.rust as StreamParser<unknown>)) }],
	[/\.go$/, { name: "Go", load: () => stream(import("@codemirror/legacy-modes/mode/go").then((one) => one.go as StreamParser<unknown>)) }],
	[/\.rb$|^(gemfile|rakefile)$/, { name: "Ruby", load: () => stream(import("@codemirror/legacy-modes/mode/ruby").then((one) => one.ruby as StreamParser<unknown>)) }],
	[/\.swift$/, { name: "Swift", load: () => stream(import("@codemirror/legacy-modes/mode/swift").then((one) => one.swift as StreamParser<unknown>)) }],
	[/\.(sh|bash|zsh|fish|command)$|^\.(zshrc|bashrc|profile|zprofile|env.*)$/, { name: "Shell", load: () => stream(import("@codemirror/legacy-modes/mode/shell").then((one) => one.shell as StreamParser<unknown>)) }],
	[/\.(ya?ml)$/, { name: "YAML", load: () => stream(import("@codemirror/legacy-modes/mode/yaml").then((one) => one.yaml as StreamParser<unknown>)) }],
	[/\.toml$|^cargo\.lock$/, { name: "TOML", load: () => stream(import("@codemirror/legacy-modes/mode/toml").then((one) => one.toml as StreamParser<unknown>)) }],
	[/\.(ini|cfg|conf|properties)$/, { name: "Settings", load: () => stream(import("@codemirror/legacy-modes/mode/properties").then((one) => one.properties as StreamParser<unknown>)) }],
	[/\.sql$/, { name: "SQL", load: () => stream(import("@codemirror/legacy-modes/mode/sql").then((one) => one.standardSQL as StreamParser<unknown>)) }],
	[/\.(r|rmd)$/, { name: "R", load: () => stream(import("@codemirror/legacy-modes/mode/r").then((one) => one.r as StreamParser<unknown>)) }],
	[/\.lua$/, { name: "Lua", load: () => stream(import("@codemirror/legacy-modes/mode/lua").then((one) => one.lua as StreamParser<unknown>)) }],
	[/\.(tex|sty|bib)$/, { name: "LaTeX", load: () => stream(import("@codemirror/legacy-modes/mode/stex").then((one) => one.stex as StreamParser<unknown>)) }],
	[/\.(diff|patch)$/, { name: "Changes", load: () => stream(import("@codemirror/legacy-modes/mode/diff").then((one) => one.diff as StreamParser<unknown>)) }],
	[/^dockerfile|\.dockerfile$/, { name: "Dockerfile", load: () => stream(import("@codemirror/legacy-modes/mode/dockerfile").then((one) => one.dockerFile as StreamParser<unknown>)) }],
	[/\.(c|h)$/, { name: "C", load: clike("c") }],
	[/\.(cpp|cc|cxx|hpp|hh|m|mm|metal|glsl|wgsl|frag|vert)$/, { name: "C++", load: clike("cpp") }],
	[/\.java$/, { name: "Java", load: clike("java") }],
	[/\.cs$/, { name: "C#", load: clike("csharp") }],
	[/\.kts?$/, { name: "Kotlin", load: clike("kotlin") }],
	[/\.scala$/, { name: "Scala", load: clike("scala") }],
	[/\.dart$/, { name: "Dart", load: clike("dart") }],
];

export function languageOf(file: string): Language {
	const name = file.toLowerCase();
	return LANGUAGES.find(([known]) => known.test(name))?.[1] ?? { name: "Plain text" };
}
