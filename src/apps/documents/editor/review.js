// Edits to review (3.18, D.11): a write the person did not make lands in the file and on the page
// at once, as ReviewEdits { id, caller, time, start, end, added, removed }. The added words are in
// the text, tinted; the removed ones are drawn struck through, not in the text. Each edit's place is
// mapped through every change, so it stays on its words. Accept forgets it; reject puts the old words
// back as one change by the person; typing inside an edit accepts it.
import { state as S, view as V } from "./cm.js";
import { focusField } from "./marks.js";

const { StateField, StateEffect, Annotation } = S;
const { Decoration, WidgetType, EditorView, keymap } = V;

/** Who made a change that is not the person typing: "ada", "outside", "reject", "restore". */
export const caller = Annotation.define();
export const addEdit = StateEffect.define();
export const dropEdit = StateEffect.define(); // { id, accept }
const setHover = StateEffect.define();

let nextId = 1;
export const newId = () => `e${nextId++}`;

function inside(e, fA, tA) {
	if (e.to > e.from) return (fA < e.to && tA > e.from) || (fA > e.from && fA < e.to);
	return fA <= e.from && tA >= e.from;
}

export function makeReview({ callers, onSettle }) {
	class Removed extends WidgetType {
		constructor(e) { super(); this.e = e; }
		eq(o) { return o.e.id === this.e.id && o.e.removed === this.e.removed; }
		toDOM() {
			const d = document.createElement("del");
			d.className = "rv-del";
			d.dataset.edit = this.e.id;
			d.style.setProperty("--who", callers[this.e.caller].color);
			d.textContent = this.e.removed.replace(/\n$/, "⏎");
			return d;
		}
	}

	class Chip extends WidgetType {
		constructor(e) { super(); this.e = e; }
		eq(o) { return o.e.id === this.e.id; }
		toDOM(view) {
			const a = document.createElement("span");
			a.className = "rv-anchor";
			const c = document.createElement("span");
			c.className = "rv-chip";
			c.dataset.edit = this.e.id;
			c.style.setProperty("--who", callers[this.e.caller].color);
			c.innerHTML = `<b></b><button data-act="accept" title="Accept (⌘ Enter)">Accept</button><button data-act="reject" title="Reject (⌘ Backspace)">Reject</button>`;
			c.querySelector("b").textContent = callers[this.e.caller].name;
			c.addEventListener("mousedown", (e) => e.preventDefault());
			c.addEventListener("click", (e) => {
				const act = e.target.closest("button")?.dataset.act;
				if (act) settle(view, this.e.id, act === "accept");
			});
			a.append(c);
			return a;
		}
		ignoreEvent() { return true; }
	}

	const field = StateField.define({
		create: () => ({ edits: [], hover: null }),
		update(v, tr) {
			let edits = v.edits, hover = v.hover;
			if (tr.docChanged) {
				const who = tr.annotation(caller);
				const settled = [];
				if (!who || who === "restore") {
					tr.changes.iterChangedRanges((fA, tA) => { for (const e of edits) if (inside(e, fA, tA) && !settled.includes(e)) settled.push(e); });
					// typing inside an edit accepts it; a restored version over one takes it back
					for (const e of settled) queueMicrotask(() => onSettle(e, who !== "restore"));
				}
				edits = edits.filter((e) => !settled.includes(e)).map((e) => {
					const from = tr.changes.mapPos(e.from, e.to > e.from ? 1 : -1);
					const to = Math.max(from, tr.changes.mapPos(e.to, -1));
					return from === e.from && to === e.to ? e : { ...e, from, to };
				});
			}
			for (const ef of tr.effects) {
				if (ef.is(addEdit)) edits = [...edits, ef.value].sort((a, b) => a.from - b.from);
				if (ef.is(dropEdit)) edits = edits.filter((e) => e.id !== ef.value.id);
				if (ef.is(setHover)) hover = ef.value;
			}
			return edits === v.edits && hover === v.hover ? v : { edits, hover };
		},
	});
	const shown = EditorView.decorations.compute(["doc", "selection", field, focusField], (st) => decorate(st));

	function decorate(st) {
		const v = st.field(field);
		const out = [];
		const lines = new Map();
		const sel = st.selection.main;
		const focused = st.field(focusField, false);
		for (const e of v.edits) {
			const color = callers[e.caller].color;
			if (e.to > e.from) out.push(Decoration.mark({ class: "rv-add", attributes: { "data-edit": e.id, style: `--who:${color}` } }).range(e.from, e.to));
			if (e.removed) out.push(Decoration.widget({ widget: new Removed(e), side: -1 }).range(e.from));
			const active = v.hover === e.id || (focused && sel && sel.from >= e.from && sel.to <= e.to);
			if (active) out.push(Decoration.widget({ widget: new Chip(e), side: 1 }).range(e.added.endsWith("\n") && e.to > e.from ? e.to - 1 : e.to));
			if (st) {
				const a = st.doc.lineAt(e.from).number, b = st.doc.lineAt(Math.max(e.from, e.to - 1)).number;
				for (let n = a; n <= b; n++) if (!lines.has(n)) lines.set(n, e);
			}
		}
		for (const [n, e] of lines) {
			const c = callers[e.caller];
			out.push(Decoration.line({ class: "rv-line", attributes: { style: `--who:${c.color}`, "data-who": c.name[0] } }).range(st.doc.line(n).from));
		}
		return Decoration.set(out, true);
	}

	function settle(view, id, accept) {
		const e = view.state.field(field).edits.find((x) => x.id === id);
		if (!e) return;
		if (accept) view.dispatch({ effects: dropEdit.of({ id, accept }) });
		else view.dispatch({ changes: { from: e.from, to: e.to, insert: e.removed }, effects: dropEdit.of({ id, accept }), annotations: caller.of("reject") });
		onSettle(e, accept);
	}

	const at = (view) => {
		const s = view.state.selection.main;
		return view.state.field(field).edits.find((e) => s.from >= e.from && s.to <= e.to);
	};
	function step(view, dir) {
		const edits = view.state.field(field).edits;
		if (!edits.length) return false;
		const pos = view.state.selection.main.head;
		const e = dir > 0 ? edits.find((x) => x.from > pos) || edits[0] : [...edits].reverse().find((x) => x.from < pos) || edits[edits.length - 1];
		view.dispatch({ selection: { anchor: e.from, head: e.to }, scrollIntoView: true });
		view.focus();
		return true;
	}

	let hoverTimer = 0;
	const hoverEvents = EditorView.domEventHandlers({
		mouseover(ev, view) {
			const id = ev.target.closest?.("[data-edit]")?.dataset.edit || null;
			clearTimeout(hoverTimer);
			const cur = view.state.field(field).hover;
			if (id && id !== cur) view.dispatch({ effects: setHover.of(id) });
			else if (!id && cur) hoverTimer = setTimeout(() => view.dispatch({ effects: setHover.of(null) }), 400);
		},
		mouseleave(_ev, view) {
			clearTimeout(hoverTimer);
			hoverTimer = setTimeout(() => { if (view.state.field(field).hover) view.dispatch({ effects: setHover.of(null) }); }, 400);
		},
	});

	const keys = keymap.of([
		{ key: "Mod-Enter", run: (v) => { const e = at(v); if (!e) return false; settle(v, e.id, true); return true; } },
		{ key: "Mod-Backspace", run: (v) => { const e = at(v); if (!e) return false; settle(v, e.id, false); return true; } },
		{ key: "Alt-]", run: (v) => step(v, 1) },
		{ key: "Alt-[", run: (v) => step(v, -1) },
	]);

	return {
		extension: [field, shown, hoverEvents, keys],
		edits: (view) => view.state.field(field).edits,
		settle,
		step,
		all(view, accept) {
			const edits = [...view.state.field(field).edits].sort((a, b) => b.from - a.from);
			for (const e of edits) settle(view, e.id, accept);
		},
		field,
	};
}
