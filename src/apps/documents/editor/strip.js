// The strip (3.18, D.11): a picture, an equation, a link's address and a footnote stay drawn, and
// their markdown is edited in a strip that floats just under them, over the text below and out of
// the flow, so nothing on the page moves. One press on the piece opens it with the caret at the
// place nearest the press; so does walking the caret into it with the arrow keys. What is drawn
// follows the typing. Escape, Enter or leaving closes it. A table is entered the same ways, into its
// cells (marks.js). A link opens its strip quietly while the caret is in its words.
import { view as V, state as S } from "./cm.js";
import { piecesOf, setOpen, enterTable } from "./marks.js";
import { smallestChange } from "./versions.js";

const { EditorView, keymap } = V;
const { Prec } = S;

const KIND = { picture: "Picture", math: "Equation", mathblock: "Equation", link: "Address", fnref: "Footnote", fndef: "Footnote" };
/** Where the words a person most likely means begin and end in each kind's markdown. */
function inner(kind, src) {
	if (kind === "math") return src.startsWith("$$") ? [2, src.length - 2] : [1, src.length - 1];
	if (kind === "mathblock") return [2, src.length - 2];
	if (kind === "link") return [0, src.length];
	if (kind === "picture") { const a = src.indexOf("](") + 2; return [a, Math.max(a, src.length - 1)]; }
	return [2, Math.max(2, src.indexOf("]"))];
}

export function makeStrip({ pageEl, signal }) {
	let view = null;
	let open = null; // { kind, from, len, quiet }
	const el = document.createElement("div");
	el.className = "strip";
	el.hidden = true;
	el.innerHTML = `<span class="strip-kind"></span><input class="strip-input" spellcheck="false" aria-label="Markdown of this piece"><span class="strip-keys">Enter or Esc</span>`;
	pageEl.append(el);
	const input = el.querySelector("input");
	const kindEl = el.querySelector(".strip-kind");

	function anchorRect() {
		if (!open || !view) return null;
		const node = view.contentDOM.querySelector(`[data-piece-from="${open.anchor}"]`);
		if (node) return node.getBoundingClientRect();
		const p = piecesOf(view.state).find((x) => x.from === open.anchor);
		if (!p) return null;
		const a = view.coordsAtPos(p.labelFrom ?? p.from, 1), b = view.coordsAtPos(p.labelTo ?? p.to, -1);
		if (!a || !b) return null;
		return { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
	}

	function place() {
		const r = anchorRect();
		if (!r) return;
		const pr = pageEl.getBoundingClientRect();
		const scale = pr.width / (pageEl.offsetWidth || pr.width) || 1;
		const left = Math.max(6, Math.min((r.left - pr.left) / scale, pageEl.clientWidth - el.offsetWidth - 6));
		el.style.left = left + "px";
		// just under the piece, or just above it when the window has no room under it
		const below = (r.bottom - pr.top) / scale + 4;
		const above = (r.top - pr.top) / scale - el.offsetHeight - 4;
		const roomBelow = below + el.offsetHeight <= pageEl.clientHeight - 4;
		el.style.top = (roomBelow || above < 0 ? below : above) + "px";
		el.dataset.side = roomBelow || above < 0 ? "below" : "above";
	}

	function show(p, { caret = null, quiet = false } = {}) {
		// a link's strip holds its address alone: its words are typed in place
		const from = p.kind === "link" ? p.urlFrom : p.from, to = p.kind === "link" ? p.urlTo : p.to;
		const src = view.state.doc.sliceString(from, to);
		open = { kind: p.kind, from, len: src.length, anchor: p.from, quiet };
		kindEl.textContent = KIND[p.kind];
		input.value = src;
		input.readOnly = view.state.readOnly;
		input.size = Math.min(48, Math.max(12, src.length + 2));
		el.hidden = false;
		el.classList.toggle("quiet", quiet);
		if (!quiet) view.dispatch({ effects: setOpen.of({ from: p.from, to: p.to }) });
		place();
		if (!quiet) {
			const at = caret == null ? inner(p.kind, src)[1] : Math.max(0, Math.min(src.length, caret));
			input.focus({ preventScroll: true });
			input.setSelectionRange(at, at);
		}
	}

	function close({ caretTo = null } = {}) {
		if (!open) return;
		const was = open;
		open = null;
		el.hidden = true;
		if (view && !view.destroyed) {
			const effects = [setOpen.of(null)];
			if (caretTo != null) {
				// a link's caret goes back to the edge of its words, not into its hidden address
				const link = was.kind === "link" && piecesOf(view.state).find((x) => x.from === was.anchor);
				const pos = link ? (caretTo === "end" ? link.to : link.from) : caretTo === "end" ? was.from + was.len : was.from;
				view.dispatch({ effects, selection: { anchor: pos }, scrollIntoView: true });
				view.focus();
			} else view.dispatch({ effects });
		}
	}

	// typing in the strip changes only the characters typed, and the drawing follows
	input.addEventListener("input", () => {
		if (!open || !view) return;
		const old = view.state.doc.sliceString(open.from, open.from + open.len);
		const ch = smallestChange(old, input.value);
		input.size = Math.min(48, Math.max(12, input.value.length + 2));
		// the update listener maps the piece's place through this change, as through any other
		view.dispatch({ changes: { from: open.from + ch.from, to: open.from + ch.to, insert: ch.insert }, userEvent: "input.strip" });
		open.len = input.value.length; // typed at its very end, the mapping alone would leave the new character out
		requestAnimationFrame(place);
	}, { signal });
	input.addEventListener("keydown", (e) => {
		if (!open) return;
		const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
		const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
		if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); close({ caretTo: "end" }); }
		else if (e.key === "ArrowLeft" && atStart) { e.preventDefault(); close({ caretTo: "start" }); }
		else if (e.key === "ArrowRight" && atEnd) { e.preventDefault(); close({ caretTo: "end" }); }
		else if (e.key === "ArrowUp") { e.preventDefault(); close({ caretTo: "start" }); }
		else if (e.key === "ArrowDown") { e.preventDefault(); close({ caretTo: "end" }); }
		e.stopPropagation();
	}, { signal });
	// leaving closes it, unless the focus went back into the strip
	input.addEventListener("blur", () => setTimeout(() => { if (open && !open.quiet && input.getRootNode().activeElement !== input) close(); }, 0), { signal });
	input.addEventListener("focus", () => {
		if (open?.quiet) {
			open.quiet = false;
			el.classList.remove("quiet");
			const p = piecesOf(view.state).find((x) => x.from === open.anchor);
			view.dispatch({ effects: setOpen.of(p ? { from: p.from, to: p.to } : { from: open.from, to: open.from + open.len }) });
		}
	}, { signal });
	el.addEventListener("mousedown", (e) => { if (e.target !== input) e.preventDefault(); }, { signal });

	const pieceAt = (state, from) => piecesOf(state).find((p) => p.from === from && p.kind !== "link");

	/** The caret walks in from the side it came from; a table is entered into a cell. */
	function walkInto(p, fromEnd) {
		if (p.kind === "table") return enterTable(view, p.from, fromEnd);
		const src = view.state.doc.sliceString(p.from, p.to);
		show(p, { caret: fromEnd ? src.length : 0 });
		return true;
	}

	const keys = Prec.high(keymap.of([
		{ key: "ArrowRight", run: (v) => { const s = v.state.selection.main; if (!s.empty) return false; const p = pieceAt(v.state, s.head); return p ? walkInto(p, false) : false; } },
		{ key: "ArrowLeft", run: (v) => { const s = v.state.selection.main; if (!s.empty) return false; const p = piecesOf(v.state).find((x) => x.to === s.head && x.kind !== "link"); return p ? walkInto(p, true) : false; } },
		{ key: "ArrowDown", run: (v) => vertical(v, true) },
		{ key: "ArrowUp", run: (v) => vertical(v, false) },
	]));
	/** Up or down onto a line that is all one piece (a picture, an equation, a table) enters it. */
	function vertical(v, down) {
		const s = v.state.selection.main;
		const lineNo = v.state.doc.lineAt(s.head).number + (down ? 1 : -1);
		if (lineNo < 1 || lineNo > v.state.doc.lines) return false;
		const target = v.state.doc.line(lineNo);
		const p = piecesOf(v.state).find((x) => x.kind !== "link" && x.kind !== "fnref" && x.from <= target.from + (target.text.length - target.text.trimStart().length) && x.to >= target.to - (target.text.length - target.text.trimEnd().length) && x.to > x.from && target.text.trim());
		return p ? walkInto(p, !down) : false;
	}

	const presses = EditorView.domEventHandlers({
		mousedown(e, v) {
			const node = e.target.closest?.("[data-piece-from]");
			if (!node || node.dataset.piece === "table" || e.button !== 0) return false;
			const p = pieceAt(v.state, +node.dataset.pieceFrom);
			if (!p) return false;
			e.preventDefault();
			// the caret goes where the press was, across the words of the piece's markdown
			const r = node.getBoundingClientRect();
			const frac = r.width ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 1;
			const src = v.state.doc.sliceString(p.from, p.to);
			const [a, b] = inner(p.kind, src);
			show(p, { caret: Math.round(a + frac * (b - a)) });
			return true;
		},
	});

	const follow = EditorView.updateListener.of((u) => {
		if (open && u.docChanged) {
			const from = u.changes.mapPos(open.from, 1);
			const to = u.changes.mapPos(open.from + open.len, -1);
			open.anchor = u.changes.mapPos(open.anchor, open.anchor === open.from ? 1 : -1);
			open.from = from;
			open.len = Math.max(0, to - from);
			if (input.getRootNode().activeElement !== input) input.value = u.state.doc.sliceString(from, from + open.len);
		}
		// a link's address shows, quietly, while the caret is in its words
		if (u.selectionSet || u.focusChanged || u.docChanged) {
			const s = u.state.selection.main;
			const link = u.view.hasFocus && piecesOf(u.state).find((p) => p.kind === "link" && s.from >= p.labelFrom && s.to <= p.labelTo);
			if (link && (!open || open.anchor !== link.from)) { if (!open || open.quiet) show(link, { quiet: true }); }
			else if (!link && open?.quiet) close();
		}
		if (open) requestAnimationFrame(place);
	});

	return {
		extension: [keys, presses, follow, EditorView.domEventHandlers({ scroll: () => { if (open) place(); } })],
		attach(v) { view = v; },
		close,
		get open() { return open && { ...open }; },
		input,
		el,
	};
}
