// One open file's page: its lines with numbers, its language's colours, Command F to find, and the
// lines an agent put in it marked beside their numbers. It is only read until a copy is edited.

import * as commands from "@codemirror/commands";
import * as language from "@codemirror/language";
import * as search from "@codemirror/search";
import { Compartment, EditorState, RangeSetBuilder } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { h } from "../shared/dom.ts";
import { languageOf } from "./language.ts";

export interface Page {
	element: HTMLElement;
	text(): string;
	changed(): boolean;
	/** Lets it be typed in, or gives up what was typed. */
	edit(on: boolean): void;
	/** Marks the lines whose words are these, and brings the first into view. */
	mark(lines: string[]): void;
	/** Where the caret is, from 1. */
	at(): { line: number; column: number };
	/** Shown again after another file: it measures itself anew. */
	shown(): void;
	dispose(): void;
}

const colors = language.HighlightStyle.define([
	{ tag: [tags.controlKeyword, tags.moduleKeyword], class: "k-flow" },
	{ tag: [tags.keyword, tags.definitionKeyword, tags.modifier, tags.operatorKeyword, tags.self], class: "k-word" },
	{ tag: [tags.bool, tags.null, tags.atom], class: "k-word" },
	{ tag: [tags.string, tags.special(tags.string), tags.character, tags.attributeValue], class: "k-text" },
	{ tag: [tags.regexp, tags.escape], class: "k-regexp" },
	{ tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], class: "k-comment" },
	{ tag: [tags.number, tags.unit, tags.color], class: "k-number" },
	{ tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.function(tags.definition(tags.variableName))], class: "k-call" },
	{ tag: [tags.typeName, tags.className, tags.namespace], class: "k-type" },
	{ tag: [tags.tagName, tags.heading], class: "k-tag" },
	{ tag: [tags.propertyName, tags.attributeName, tags.variableName, tags.definition(tags.variableName)], class: "k-name" },
	{ tag: [tags.meta, tags.processingInstruction], class: "k-meta" },
	{ tag: tags.inserted, class: "k-number" },
	{ tag: tags.deleted, class: "k-regexp" },
	{ tag: tags.strong, class: "k-strong" },
	{ tag: tags.emphasis, class: "k-em" },
	{ tag: [tags.link, tags.url], class: "k-link" },
]);

export function page(name: string, start: string, hears: { typed(text: string): void; moved(): void }): Page {
	const element = h("div", { class: "c-page" });
	const spoken = new Compartment();
	const locked = new Compartment();
	const marks = new Compartment();
	const lock = (on: boolean) => [EditorState.readOnly.of(on), EditorView.editable.of(!on), EditorView.contentAttributes.of({ tabindex: "0", "aria-label": name })];
	const editor = new EditorView({
		parent: element,
		state: EditorState.create({
			doc: start,
			extensions: [
				lineNumbers(),
				language.foldGutter(),
				highlightSpecialChars(),
				drawSelection(),
				highlightActiveLine(),
				highlightActiveLineGutter(),
				commands.history(),
				language.bracketMatching(),
				search.search({ top: true }),
				search.highlightSelectionMatches(),
				keymap.of([...commands.defaultKeymap, ...commands.historyKeymap, ...search.searchKeymap, ...language.foldKeymap, commands.indentWithTab]),
				language.syntaxHighlighting(colors),
				spoken.of([]),
				locked.of(lock(true)),
				marks.of([]),
				EditorView.updateListener.of((update) => {
					if (update.docChanged) hears.typed(update.state.doc.toString());
					if (update.docChanged || update.selectionSet) hears.moved();
				}),
			],
		}),
	});
	const parser = languageOf(name).load;
	// a file of a megabyte or more on a few lines would take the page's time to colour
	if (parser && start.length < 3_000_000) void parser().then((known) => editor.dispatch({ effects: spoken.reconfigure(known) }), () => undefined);

	return {
		element,
		text: () => editor.state.doc.toString(),
		changed: () => editor.state.doc.toString() !== start,
		edit(on) {
			if (!on && editor.state.doc.toString() !== start) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: start } });
			editor.dispatch({ effects: locked.reconfigure(lock(!on)) });
			if (on) editor.focus();
		},
		mark(lines) {
			// a bracket alone, or an empty line, is everywhere: it says nothing of where the change is
			const wanted = new Set(lines.map((line) => line.trim()).filter((line) => /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(line)));
			const builder = new RangeSetBuilder<Decoration>();
			let first: number | undefined;
			for (let at = 1; wanted.size > 0 && at <= editor.state.doc.lines; at++) {
				const line = editor.state.doc.line(at);
				const said = line.text.trim();
				if (!wanted.has(said) && !(said.length > 500 && wanted.has(said.slice(0, 500)))) continue;
				first ??= line.from;
				builder.add(line.from, line.from, Decoration.line({ class: "c-added", attributes: { title: "Changed by the agent" } }));
			}
			editor.dispatch({ effects: [marks.reconfigure(EditorView.decorations.of(builder.finish())), ...(first === undefined ? [] : [EditorView.scrollIntoView(first, { y: "center" })])], ...(first === undefined ? {} : { selection: { anchor: first } }) });
		},
		at() {
			const { head } = editor.state.selection.main;
			const line = editor.state.doc.lineAt(head);
			return { line: line.number, column: head - line.from + 1 };
		},
		shown: () => editor.requestMeasure(),
		dispose: () => editor.destroy(),
	};
}
