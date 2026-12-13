// What is folded and what is drawn (D.11): every decoration here lies over the file's own
// characters, which are never changed by drawing. Nothing jumps when a piece turns editable:
//   bold, italic, inline code, strike   their marks show in place, in a quiet colour
//   a heading                           its # marks hang in the left margin
//   a bullet, a task's box, a quote     the mark takes the slot the bullet, box or bar had
//   code                                its fence lines keep their height
//   a picture, an equation, a footnote  stay drawn; their markdown is edited in a strip under them (strip.js)
//   a link                              its words are typed in place; its address shows in a strip
//   a table                             stays a table, edited cell by cell; its pipes never show
// Nothing drawn is ever replaced by its source in formatted mode.
import { state as S, view as V, language as L, loadKatex } from "./cm.js";
import { smallestChange } from "./versions.js";

const { StateField, StateEffect } = S;
const { Decoration, WidgetType, EditorView } = V;

/** Whether this editor has the focus: marks round the caret show only while it does. */
export const setFocus = StateEffect.define();
export const focusField = StateField.define({
	create: () => false,
	update: (v, tr) => tr.effects.reduce((a, e) => (e.is(setFocus) ? e.value : a), v),
});
export const focusTracking = [focusField, EditorView.focusChangeEffect.of((_s, focusing) => setFocus.of(focusing))];

/** The piece whose strip is open: drawn with a ring, so the person sees what they edit. */
export const setOpen = StateEffect.define();
export const openField = StateField.define({
	create: () => null,
	update(v, tr) {
		for (const e of tr.effects) if (e.is(setOpen)) return e.value;
		if (v && tr.docChanged) return { from: tr.changes.mapPos(v.from, 1), to: Math.max(tr.changes.mapPos(v.from, 1), tr.changes.mapPos(v.to, -1)) };
		return v;
	},
});
/** Drawn again: maths once KaTeX has loaded. */
const redraw = StateEffect.define();

const hide = Decoration.replace({});
const mk = Decoration.mark({ class: "md-mk" });
const cls = (c) => Decoration.mark({ class: c });
const line = (c) => Decoration.line({ class: c });

class Bullet extends WidgetType {
	eq() { return true; }
	toDOM() { const s = document.createElement("span"); s.className = "md-slot md-bullet"; s.textContent = "•"; return s; }
}

class Check extends WidgetType {
	constructor(checked, at) { super(); this.checked = checked; this.at = at; }
	eq(o) { return o.checked === this.checked && o.at === this.at; }
	toDOM(view) {
		const slot = document.createElement("span");
		slot.className = "md-slot-task";
		const b = document.createElement("span");
		b.className = "md-check" + (this.checked ? " on" : "");
		b.setAttribute("role", "checkbox");
		b.setAttribute("aria-checked", String(this.checked));
		b.title = this.checked ? "Done: press to untick" : "Press to tick";
		b.addEventListener("mousedown", (e) => {
			e.preventDefault();
			if (view.state.readOnly) return;
			// one character of the file changes: the space or x inside the brackets
			view.dispatch({ changes: { from: this.at, to: this.at + 1, insert: this.checked ? " " : "x" }, userEvent: "input.tick" });
		});
		slot.append(b);
		return slot;
	}
	ignoreEvent() { return true; }
}

/** A piece drawn over its markdown, knowing where it starts so a press or the strip can find it. */
class Piece extends WidgetType {
	constructor(kind, from, src, open) { super(); this.kind = kind; this.from = from; this.src = src; this.open = open; }
	eq(o) { return o.kind === this.kind && o.from === this.from && o.src === this.src && o.open === this.open && o.ready === this.ready; }
	frame(tag, className) {
		const el = document.createElement(tag);
		el.className = className + (this.open ? " piece-open" : "");
		el.dataset.piece = this.kind;
		el.dataset.pieceFrom = String(this.from);
		return el;
	}
	ignoreEvent() { return false; }
}

/** Where a picture's address points, set by the app: a path is read against the document's folder. */
let pictureAddress = (src) => src;
export function setPictureAddress(resolve) { pictureAddress = resolve; }

class Picture extends Piece {
	toDOM() {
		const m = /^!\[([^\]]*)\]\(([^)\s]*)/.exec(this.src);
		const f = this.frame("span", "md-pic");
		const img = document.createElement("img");
		img.alt = m?.[1] ?? "";
		img.draggable = false;
		img.src = m ? pictureAddress(m[2]) : "";
		const cap = document.createElement("span");
		cap.className = "cap";
		cap.textContent = m ? `${m[1] || "A picture"} (${m[2]})` : this.src;
		// a picture that cannot be loaded says what it was meant to be, in its place
		cap.hidden = true;
		img.addEventListener("error", () => { img.hidden = true; cap.hidden = false; f.classList.add("md-pic-missing"); });
		f.append(img, cap);
		return f;
	}
}

let katex = null;
let katexAsked = false;
class Maths extends Piece {
	constructor(kind, from, src, open) { super(kind, from, src, open); this.ready = !!katex; }
	toDOM(view) {
		const block = this.kind === "mathblock";
		const s = this.frame("span", block ? "md-math md-math-block" : "md-math");
		const tex = this.src.replace(/^\$\$?|\$\$?$/g, "");
		if (katex) {
			try { s.innerHTML = katex.renderToString(tex, { output: "mathml", displayMode: block, throwOnError: false }); } catch { s.textContent = tex; }
		} else {
			s.textContent = tex;
			if (!katexAsked) { katexAsked = true; loadKatex().then((k) => { katex = k; if (!view.destroyed) view.dispatch({ effects: redraw.of(null) }); }).catch(() => {}); }
		}
		return s;
	}
}

class Note extends Piece {
	toDOM() {
		const s = this.frame("sup", "md-fnref");
		s.textContent = this.src.replace(/^\[\^|\]:?\s*$/g, "");
		return s;
	}
}

class Lang extends WidgetType {
	constructor(name) { super(); this.name = name; }
	eq(o) { return o.name === this.name; }
	toDOM() { const s = document.createElement("span"); s.className = "md-lang"; s.textContent = this.name; return s; }
}

// ---- tables: a table stays a table, each cell an input over that cell's own characters

/** Each row's cells with where their words are in the file: [[{ from, to, text }]]. */
export function tableCells(doc, from, to) {
	const rows = [];
	for (let p = from; p <= to; ) {
		const l = doc.lineAt(p);
		p = l.to + 1;
		if (/^\s*\|?\s*:?-{2,}/.test(l.text)) continue; // the delimiter row is drawn as the header's rule
		const t = l.text;
		const cuts = [];
		for (let i = 0; i < t.length; i++) if (t[i] === "|" && t[i - 1] !== "\\") cuts.push(i);
		const edges = [];
		if (cuts[0] !== 0 && t.trim()) edges.push(-1);
		edges.push(...cuts);
		if (cuts[cuts.length - 1] !== t.length - 1 && t.trim()) edges.push(t.length);
		const cells = [];
		for (let i = 0; i + 1 < edges.length; i++) {
			let a = edges[i] + 1, b = edges[i + 1];
			const raw = t.slice(a, b);
			if (raw.trim()) { a += raw.length - raw.trimStart().length; b -= raw.length - raw.trimEnd().length; }
			else { a = Math.min(a + 1, b); b = a; } // an empty cell: typing goes just after the pipe's space
			cells.push({ from: l.from + a, to: l.from + b, text: t.slice(a, b) });
		}
		rows.push(cells);
	}
	return rows;
}

/** A pipe inside a cell is written escaped, as \|, so the cell stays one cell; it shows as |. */
const unescapePipes = (t) => t.replace(/\\\|/g, "|");
const escapePipes = (t) => t.replace(/\\?\|/g, "\\|");

class Table extends WidgetType {
	constructor(from, text, readOnly) { super(); this.from = from; this.text = text; this.readOnly = readOnly; }
	eq(o) { return o.text === this.text && o.from === this.from; }
	shape() { return this.text.split("\n").map((r) => (r.match(/(?<!\\)\|/g) || []).length).join(","); }
	toDOM(view) {
		const w = document.createElement("div");
		w.className = "md-table-wrap";
		w.dataset.piece = "table";
		w.dataset.pieceFrom = String(this.from);
		w.shape = this.shape();
		const t = document.createElement("table");
		t.className = "md-table";
		tableCells(view.state.doc, this.from, this.from + this.text.length).forEach((cells, r) => {
			const tr = t.insertRow();
			cells.forEach((c, k) => {
				const td = document.createElement(r ? "td" : "th");
				const input = document.createElement("input");
				input.className = "cell";
				input.value = unescapePipes(c.text);
				input.size = Math.max(2, input.value.length + 1);
				input.spellcheck = false;
				input.readOnly = this.readOnly;
				input.dataset.r = String(r);
				input.dataset.c = String(k);
				input.setAttribute("aria-label", `Row ${r + 1}, column ${k + 1}`);
				td.append(input);
				tr.append(td);
			});
		});
		w.append(t);
		wireTable(w, view);
		return w;
	}
	updateDOM(dom, view) {
		if (dom.shape !== this.shape()) return false;
		dom.dataset.pieceFrom = String(this.from);
		const rows = tableCells(view.state.doc, this.from, this.from + this.text.length);
		for (const input of dom.querySelectorAll("input.cell")) {
			const c = rows[+input.dataset.r]?.[+input.dataset.c];
			if (!c) return false;
			if (input !== input.getRootNode().activeElement && input.value !== unescapePipes(c.text)) input.value = unescapePipes(c.text);
			input.size = Math.max(2, input.value.length + 1);
		}
		return true;
	}
	ignoreEvent() { return true; }
}

/** A cell's typing changes only that cell's characters; Tab, Enter and Escape move as in a table. */
function wireTable(w, view) {
	const cellsOf = () => {
		const from = +w.dataset.pieceFrom;
		const p = piecesOf(view.state).find((x) => x.kind === "table" && x.from === from);
		return tableCells(view.state.doc, from, p ? p.to : view.state.doc.lineAt(from).to);
	};
	const leave = (after) => {
		const p = piecesOf(view.state).find((x) => x.kind === "table" && x.from === +w.dataset.pieceFrom);
		if (!p) return;
		const pos = after ? Math.min(view.state.doc.length, p.to + 1) : Math.max(0, p.from - 1);
		view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
		view.focus();
	};
	/** Command Enter: a new empty row under the caret's row (under the rule, for the header). */
	const addRow = (r, c) => {
		const rows = cellsOf();
		const cells = rows[r];
		if (!cells || view.state.readOnly) return;
		let l = view.state.doc.lineAt(cells[0].from);
		if (r === 0 && l.number < view.state.doc.lines) l = view.state.doc.line(l.number + 1); // the delimiter row
		const from = +w.dataset.pieceFrom;
		view.dispatch({ changes: { from: l.to, insert: "\n|" + " |".repeat(cells.length) }, userEvent: "input.row" });
		requestAnimationFrame(() => {
			const t = view.contentDOM.querySelector(`.md-table-wrap[data-piece-from="${from}"]`);
			const el = t?.querySelector(`input.cell[data-r="${r + 1}"][data-c="${c}"]`);
			el?.focus();
		});
	};
	w.addEventListener("input", (e) => {
		const input = e.target.closest("input.cell");
		if (!input) return;
		const c = cellsOf()[+input.dataset.r]?.[+input.dataset.c];
		if (!c) return;
		const ch = smallestChange(c.text, escapePipes(input.value));
		input.size = Math.max(2, input.value.length + 1);
		view.dispatch({ changes: { from: c.from + ch.from, to: c.from + ch.to, insert: ch.insert }, userEvent: "input.cell" });
	});
	w.addEventListener("keydown", (e) => {
		const input = e.target.closest("input.cell");
		if (!input) return;
		const all = [...w.querySelectorAll("input.cell")];
		const i = all.indexOf(input);
		const r = +input.dataset.r, c = +input.dataset.c;
		const go = (el) => { if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } };
		if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); addRow(r, c); }
		else if (e.key === "Tab") {
			e.preventDefault();
			const next = all[i + (e.shiftKey ? -1 : 1)];
			if (next) go(next); else leave(!e.shiftKey);
		} else if (e.key === "Enter") {
			e.preventDefault();
			const below = all.find((x) => +x.dataset.r === r + 1 && +x.dataset.c === c);
			if (below) go(below); else leave(true);
		} else if (e.key === "Escape") { e.preventDefault(); leave(true); }
		else if (e.key === "ArrowDown") { e.preventDefault(); const below = all.find((x) => +x.dataset.r === r + 1 && +x.dataset.c === c); if (below) go(below); else leave(true); }
		else if (e.key === "ArrowUp") { e.preventDefault(); const above = all.find((x) => +x.dataset.r === r - 1 && +x.dataset.c === c); if (above) go(above); else leave(false); }
		e.stopPropagation();
	});
}

/** Puts the caret in a table's cell: the first one, or the last row's first. */
export function enterTable(view, from, last) {
	const w = view.contentDOM.querySelector(`.md-table-wrap[data-piece-from="${from}"]`);
	const all = w ? [...w.querySelectorAll("input.cell")] : [];
	const lastRow = all.length ? +all[all.length - 1].dataset.r : 0;
	const el = last ? all.find((x) => +x.dataset.r === lastRow) : all[0];
	if (!el) return false;
	el.focus();
	el.setSelectionRange(el.value.length, el.value.length);
	return true;
}

// ---- the whole page's decorations, and its pieces

/** Every decoration of the formatted page, and the pieces (picture, equation, link, footnote, table) on it. */
function analyse(state) {
	const doc = state.doc;
	const focused = state.field(focusField, false);
	const open = state.field(openField, false);
	const isOpen = (from) => !!open && open.from === from;
	const sel = state.selection.main;
	const near = (from, to) => focused && sel.from <= to && sel.to >= from;
	const caretLines = new Set();
	if (focused) for (let n = doc.lineAt(sel.from).number; n <= doc.lineAt(sel.to).number; n++) caretLines.add(n);
	const onLine = (pos) => caretLines.has(doc.lineAt(pos).number);
	const out = [];
	const pieces = [];
	const code = []; // ranges where footnotes and maths are not looked for
	const tree = L.ensureSyntaxTree(state, doc.length, 200) || L.syntaxTree(state);
	const spaceAfter = (to) => (doc.sliceString(to, to + 1) === " " ? to + 1 : to);
	const fold = (from, to, show) => { if (to > from) out.push((show ? mk : hide).range(from, to)); };
	const piece = (kind, from, to, Widget) => {
		pieces.push({ kind, from, to });
		out.push(Decoration.replace({ widget: new Widget(kind, from, doc.sliceString(from, to), isOpen(from)) }).range(from, to));
	};

	tree.iterate({
		enter(n) {
			const name = n.name;
			let m;
			if ((m = /^ATXHeading(\d)$/.exec(name))) { out.push(line(`md-h md-h${m[1]}`).range(doc.lineAt(n.from).from)); return; }
			if (/^SetextHeading(\d)$/.test(name)) { out.push(line("md-h md-h2").range(doc.lineAt(n.from).from)); return; }
			switch (name) {
				case "HeaderMark": {
					const p = n.node.parent;
					if (!p || !/^ATX/.test(p.name)) return;
					// the opening marks hang in the margin, shown or not, so the heading's words never move
					if (n.from === p.from) out.push(cls("md-hang" + (onLine(n.from) ? " on" : "")).range(n.from, spaceAfter(n.to)));
					else fold(n.from, n.to, onLine(n.from));
					return;
				}
				case "Emphasis": out.push(cls("md-em").range(n.from, n.to)); return;
				case "StrongEmphasis": out.push(cls("md-strong").range(n.from, n.to)); return;
				case "Strikethrough": out.push(cls("md-strike").range(n.from, n.to)); return;
				case "EmphasisMark":
				case "StrikethroughMark": {
					const p = n.node.parent;
					fold(n.from, n.to, near(p.from, p.to));
					return;
				}
				case "InlineCode": {
					code.push([n.from, n.to]);
					out.push(cls("md-code").range(n.from, n.to));
					const show = near(n.from, n.to);
					for (let k = n.node.firstChild; k; k = k.nextSibling) if (k.name === "CodeMark") fold(k.from, k.to, show);
					return false;
				}
				case "Link": {
					const marks = [];
					for (let k = n.node.firstChild; k; k = k.nextSibling) marks.push(k);
					const [open, close] = marks.filter((k) => k.name === "LinkMark");
					if (!open || !close) return;
					if (doc.sliceString(open.to, open.to + 1) === "^") return false; // [^1] is a footnote, drawn below
					// the words are typed in place; the brackets and address never show here: the strip has them
					const url = marks.find((k) => k.name === "URL");
					const paren = marks.filter((k) => k.name === "LinkMark")[2];
					const urlFrom = url ? url.from : paren ? paren.to : close.to, urlTo = url ? url.to : urlFrom;
					pieces.push({ kind: "link", from: n.from, to: n.to, labelFrom: open.to, labelTo: close.from, urlFrom, urlTo });
					if (close.from > open.to) out.push(cls("md-link" + (isOpen(n.from) ? " piece-open" : "")).range(open.to, close.from));
					fold(n.from, open.to, false);
					fold(close.from, n.to, false);
					return false;
				}
				case "Autolink": out.push(cls("md-link").range(n.from, n.to)); return false;
				case "Image": piece("picture", n.from, n.to, Picture); return false;
				case "Blockquote": {
					for (let p = n.from; p <= n.to; ) { const l = doc.lineAt(p); out.push(line("md-quote").range(l.from)); p = l.to + 1; }
					return;
				}
				case "QuoteMark": out.push(cls("md-qmark" + (onLine(n.from) ? " on" : "")).range(n.from, spaceAfter(n.to))); return;
				case "ListMark": {
					const item = n.node.parent;
					if (item?.getChild("Task")) return; // drawn as a box by Task
					if (item?.parent?.name === "OrderedList") { out.push(cls("md-olmark").range(n.from, n.to)); return; }
					// the dash takes the bullet's slot, so the words after it stay where they were
					if (onLine(n.from)) out.push(cls("md-slot md-mk").range(n.from, n.to));
					else out.push(Decoration.replace({ widget: new Bullet() }).range(n.from, n.to));
					return;
				}
				case "Task": {
					const marker = n.node.getChild("TaskMarker");
					const listMark = n.node.parent?.getChild("ListMark");
					if (!marker || !listMark) return;
					const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
					if (checked) out.push(cls("md-done").range(marker.to, n.to));
					if (near(listMark.from, spaceAfter(marker.to)) && sel.from <= marker.to) out.push(cls("md-slot-task md-mk").range(listMark.from, marker.to));
					else out.push(Decoration.replace({ widget: new Check(checked, marker.from + 1) }).range(listMark.from, marker.to));
					return; // its words go on to be drawn: bold, code, links
				}
				case "FencedCode": {
					code.push([n.from, n.to]);
					const show = near(n.from, n.to);
					const first = doc.lineAt(n.from), last = doc.lineAt(n.to);
					const closing = last.number !== first.number && /^\s*(`{3,}|~{3,})\s*$/.test(last.text);
					for (let p = first.from; p <= last.from; ) {
						const l = doc.lineAt(p);
						const edge = l.number === first.number || (closing && l.number === last.number);
						out.push(line("md-pre" + (l.number === first.number ? " md-pre-top" : "") + (l.number === last.number ? " md-pre-bot" : "") + (edge ? " md-fence" : "")).range(l.from));
						p = l.to + 1;
					}
					// the fence lines keep their height: they show the fence, or the language's name
					const info = n.node.getChild("CodeInfo");
					if (show) {
						fold(first.from, first.to, true);
						if (closing) fold(last.from, last.to, true);
					} else {
						if (first.to > first.from) out.push(Decoration.replace({ widget: new Lang(info ? doc.sliceString(info.from, info.to) : "​") }).range(first.from, first.to));
						if (closing && last.to > last.from) out.push(Decoration.replace({ widget: new Lang("​") }).range(last.from, last.to));
					}
					return false;
				}
				case "HorizontalRule":
					out.push(line("md-hr" + (onLine(n.from) ? " on" : "")).range(doc.lineAt(n.from).from));
					return false;
				case "Table": {
					code.push([n.from, n.to]);
					const from = doc.lineAt(n.from).from, to = doc.lineAt(n.to).to;
					pieces.push({ kind: "table", from, to });
					out.push(Decoration.replace({ widget: new Table(from, doc.sliceString(from, to), state.readOnly), block: true }).range(from, to));
					return false;
				}
			}
		},
	});

	// footnotes and maths: not in the markdown grammar CodeMirror ships, so found by pattern
	const inCode = (a, b) => code.some(([f, t]) => a < t && b > f);
	for (let i = 1; i <= doc.lines; i++) {
		const l = doc.line(i);
		let m = /^\[\^([^\]]+)\]:\s?/.exec(l.text);
		if (m && !inCode(l.from, l.to)) {
			out.push(line("md-fn").range(l.from));
			piece("fndef", l.from, l.from + m[0].length, Note);
		}
		if (/^\s*\$\$[^$]+\$\$\s*$/.test(l.text) && !inCode(l.from, l.to)) {
			const a = l.from + l.text.indexOf("$$"), b = l.from + l.text.lastIndexOf("$$") + 2;
			out.push(line("md-math-line").range(l.from));
			piece("mathblock", a, b, Maths);
			continue;
		}
		const re = /\[\^([^\]]+)\](?!:)|\$\$([^$]+)\$\$|\$([^$\s][^$\n]*?)\$/g;
		while ((m = re.exec(l.text))) {
			const a = l.from + m.index, b = a + m[0].length;
			if (inCode(a, b) || (m[1] && m.index === 0 && l.text[m[0].length] === ":")) continue;
			piece(m[1] ? "fnref" : "math", a, b, m[1] ? Note : Maths);
		}
	}
	return { deco: Decoration.set(out, true), pieces: pieces.sort((a, b) => a.from - b.from) };
}

const cache = new WeakMap();
const analysed = (state) => { if (!cache.has(state)) cache.set(state, analyse(state)); return cache.get(state); };
/** The pieces of the page: pictures, equations, links, footnotes and tables, with where they are. */
export const piecesOf = (state) => analysed(state).pieces;

/** The formatted page, rebuilt when the text, the caret, the focus or the parse changes. Block
 * decorations (a table) must come from the state, not from a view plugin, so a field counts the
 * changes and the decorations are computed from the new state. */
const tick = StateField.define({ create: () => 0, update: (v, tr) => (tr.docChanged || tr.selection || tr.effects.length || tr.reconfigured ? v + 1 : v) });
export const marks = [tick, openField, EditorView.decorations.compute(["doc", "selection", tick, focusField, openField], (s) => analysed(s).deco)];
