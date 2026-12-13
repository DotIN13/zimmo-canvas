// A document's page (3.18, D.11): CodeMirror 6 over the file's own characters, written as it
// reads. The marks of the piece the caret is in show while it is there and fold away when it
// leaves (marks.js); pictures, equations, a link's address and footnotes stay drawn and are edited
// in a strip floating under them (strip.js); a write the person did not make is laid over the page
// as edits to accept or reject (review.js). A switch shows the whole file as plain markdown.
// Carried from the Documents mockup, where the person tried it; the app around it is main.ts.
import { state as S, view as V, language as L, commands as C, markdown as MD, highlight as H, search as F, loadJavascript } from "./cm.js";
import { marks, focusTracking, setPictureAddress } from "./marks.js";
import { makeStrip } from "./strip.js";
import { makeReview, caller, addEdit, newId } from "./review.js";

const { EditorState, Compartment, Prec } = S;
const { EditorView, keymap, placeholder } = V;
const t = H.tags;

const codeStyle = L.HighlightStyle.define([
	{ tag: [t.keyword, t.controlKeyword, t.definitionKeyword], class: "tk-k" },
	{ tag: [t.string, t.special(t.string)], class: "tk-s" },
	{ tag: [t.comment, t.lineComment, t.blockComment], class: "tk-c" },
	{ tag: [t.number, t.bool, t.null], class: "tk-n" },
	{ tag: [t.function(t.variableName), t.function(t.propertyName)], class: "tk-f" },
]);
const plainStyle = L.HighlightStyle.define([
	{ tag: t.heading, class: "pl-h" },
	{ tag: t.strong, class: "pl-strong" },
	{ tag: t.emphasis, class: "pl-em" },
	{ tag: [t.processingInstruction, t.meta, t.contentSeparator, t.list, t.quote], class: "pl-mk" },
	{ tag: [t.url, t.link], class: "pl-url" },
	{ tag: t.monospace, class: "pl-code" },
]);

export function createEditor(parent, { text, readOnly = false, mode = "formatted", pictureAddress, findPanel, onChange, onReview, onCaret, onSettle }) {
	// who wrote the edits waiting, as review.js names and colours them: an agent by its own name and
	// colour, another program as "Another program"; the app adds each writer as it lands
	const callers = { outside: { name: "Another program", color: "#c2410c" } };
	if (pictureAddress) setPictureAddress(pictureAddress);
	const modeC = new Compartment();
	const readC = new Compartment();
	// the strip's listeners go when the page does
	const life = new AbortController();
	const strip = makeStrip({ pageEl: parent, signal: life.signal });
	const review = makeReview({
		callers,
		onSettle: (edit, accept) => {
			onSettle?.(edit.caller, accept);
			queueMicrotask(() => onReview?.(review.edits(view).length));
		},
	});
	const modeExt = (m) => m === "plain"
		? [L.syntaxHighlighting(plainStyle), L.syntaxHighlighting(codeStyle), EditorView.editorAttributes.of({ class: "plain" })]
		: [marks, strip.extension, L.syntaxHighlighting(codeStyle), EditorView.editorAttributes.of({ class: "formatted" })];
	const readExt = (ro) => (ro ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []);

	const view = new EditorView({
		parent,
		state: EditorState.create({
			doc: text,
			extensions: [
				Prec.high(review.extension),
				focusTracking,
				C.history(),
				keymap.of([...C.defaultKeymap, ...C.historyKeymap, ...F.searchKeymap]),
				// find, on Command F, in this document: its bar at the top of the page, drawn by the app
				F.search({ top: true, ...(findPanel ? { createPanel: findPanel } : {}) }),
				MD.markdown({ base: MD.markdownLanguage, codeLanguages: [L.LanguageDescription.of({ name: "javascript", alias: ["js", "ts", "typescript"], load: loadJavascript })] }),
				EditorView.lineWrapping,
				placeholder("Start typing"),
				modeC.of(modeExt(mode)),
				readC.of(readExt(readOnly)),
				EditorView.updateListener.of((u) => {
					if (u.docChanged) {
						// a change the person made, or settled: the outside's own landing is already in the file
						const outside = u.transactions.some((tr) => tr.annotation(caller) === "outside");
						onChange?.(u.state.doc.toString(), !outside);
					}
					if (u.selectionSet && onCaret) onCaret(u.state.selection.main.head);
					if (u.transactions.some((tr) => tr.effects.length || tr.docChanged)) onReview?.(review.edits(view).length);
				}),
			],
		}),
	});
	strip.attach(view);

	return {
		view,
		text: () => view.state.doc.toString(),
		setMode(m) {
			if (m === "plain") strip.close();
			view.dispatch({ effects: modeC.reconfigure(modeExt(m)) });
		},
		setReadOnly(ro) { view.dispatch({ effects: readC.reconfigure(readExt(ro)) }); },
		/** Names a writer of edits: its key, the name its edits say, and its colour. */
		setCaller(key, who) { callers[key] = who; },
		/** A write from outside lands, by the writer named: each edit (placed in the text as it is now) goes in, tinted, to review. */
		land(edits, by = "outside") {
			if (!edits.length) return;
			const sorted = [...edits].sort((a, b) => a.from - b.from);
			const changes = sorted.map((e) => ({ from: e.from, to: e.from + e.removed.length, insert: e.added }));
			// each edit's place after all of them have gone in
			let shift = 0;
			const effects = sorted.map((e) => {
				const from = e.from + shift;
				shift += e.added.length - e.removed.length;
				return addEdit.of({ id: newId(), caller: callers[by] ? by : "outside", time: Date.now(), from, to: from + e.added.length, added: e.added, removed: e.removed });
			});
			view.dispatch({ changes, effects, annotations: caller.of("outside") });
		},
		/** The whole text put in place of what is there, with no edits to review: a file read in afresh. */
		replace(next) {
			const now = view.state.doc.toString();
			if (now === next) return;
			let head = 0;
			while (head < now.length && head < next.length && now[head] === next[head]) head++;
			let tail = 0;
			while (tail < now.length - head && tail < next.length - head && now[now.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
			view.dispatch({ changes: { from: head, to: now.length - tail, insert: next.slice(head, next.length - tail) }, annotations: caller.of("outside") });
		},
		/** A version put back, as one change by the person: the edits waiting that it covers are rejected, the rest stay. */
		restore(next) {
			const now = view.state.doc.toString();
			if (now === next) return;
			let head = 0;
			while (head < now.length && head < next.length && now[head] === next[head]) head++;
			let tail = 0;
			while (tail < now.length - head && tail < next.length - head && now[now.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
			view.dispatch({ changes: { from: head, to: now.length - tail, insert: next.slice(head, next.length - tail) }, annotations: caller.of("restore"), scrollIntoView: true });
		},
		find() { F.openSearchPanel(view); },
		/** Finds words for an agent: the find bar opens on them, the next match from the caret is selected; answers how many there are. */
		findWords(words) {
			const query = new F.SearchQuery({ search: words });
			F.openSearchPanel(view);
			view.dispatch({ effects: F.setSearchQuery.of(query) });
			if (!query.valid || !words) return 0;
			let matches = 0;
			const cursor = query.getCursor(view.state);
			for (let next = cursor.next(); !next.done && matches < 10000; next = cursor.next()) matches++;
			if (matches) F.findNext(view);
			return matches;
		},
		edits: () => review.edits(view),
		step: (dir) => review.step(view, dir),
		all: (accept) => review.all(view, accept),
		place(at) { view.dispatch({ selection: { anchor: Math.min(at, view.state.doc.length) }, effects: EditorView.scrollIntoView(Math.min(at, view.state.doc.length), { y: "center" }) }); },
		caret: () => view.state.selection.main.head,
		focus: () => view.focus(),
		destroy() { strip.close(); life.abort(); parent.querySelector(":scope > .strip")?.remove(); view.destroy(); },
	};
}
