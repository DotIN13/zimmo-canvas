// Marks: what people and agents put on the pages. Drawn over each sheet in the page's own points,
// made with the tools, and picked up as items on a canvas are (spec 3.2, C.8, D.13): what a press
// would take lights up, a press selects it and the same press moves it, round handles resize it,
// and selected it can be recoloured, given a comment or removed. A mark on words is selected but
// not moved or resized; a note moves and does not resize. The look's numbers are the canvas's own
// (rules/editing.json).

import { caretNear, inPages, onWords, selectBetween, type Caret } from "./textpick.ts";
import { MessageSquare, Trash2 } from "lucide";
import rules from "../../../rules/editing.json";
import { ICON } from "../shared/controls.ts";
import { h, icon } from "../shared/dom.ts";
import { notice } from "../shared/panels.ts";
import { cameWith } from "./links.ts";
import { boundsOf, COLORS, hits, marksOf, mergeRects, moved, newId, NOTE, ON_WORDS, resized, simplified, SIZES, STROKED, WIDTHS, type Box, type Kind, type Mark } from "./model.ts";
import { rectOnScreen, rectToPage, sheetAt, toPage, type Ctx, type Sheet, type Tool } from "./view.ts";

const SVG = "http://www.w3.org/2000/svg";
const LOOK = rules.look;
const REACH = rules.reach;

/** The colour and width each tool starts with, before the person has used it (the app's own state then remembers). */
const FIRST: Record<string, { color: string; width?: number }> = {
	highlight: { color: "#f5c400" },
	underline: { color: "#e5484d" },
	strike: { color: "#e5484d" },
	pen: { color: "#1f2430", width: 2 },
	box: { color: "#e5484d", width: 2 },
	oval: { color: "#e5484d", width: 2 },
	line: { color: "#e5484d", width: 2 },
	arrow: { color: "#e5484d", width: 2 },
	text: { color: "#1f2430", width: 14 },
	note: { color: "#f5c400" },
};
const KIND_OF: Partial<Record<Tool, Kind>> = { sign: "signature" };

/** The colour and width a tool draws with: what it was last used with (the app's own state, D.13). */
export function toolLook(ctx: Ctx, tool: string): { color: string; width?: number } {
	const kept = (ctx.zimmo.state.get("tools") as Record<string, { color: string; width?: number }> | undefined)?.[tool];
	return { ...FIRST[tool], ...kept } as { color: string; width?: number };
}

/** Remembers a tool's colour and width: when a mark is made with it, or they are chosen with it in hand. */
export function rememberTool(ctx: Ctx, tool: string, look: { color?: string; width?: number }): void {
	if (!FIRST[tool]) return;
	const tools = { ...((ctx.zimmo.state.get("tools") as Record<string, { color: string; width?: number }> | undefined) ?? {}) };
	const next = { ...toolLook(ctx, tool), ...look };
	if (JSON.stringify(tools[tool]) === JSON.stringify(next)) return;
	tools[tool] = next;
	void ctx.zimmo.state.set("tools", tools);
}

// ---- the signature: drawn once, kept by the core in Preview's own folder, never in state, never exposed (D.13)

export interface Signature {
	paths: number[][];
	w: number;
	h: number;
}
let kept: Signature | null = null;
export const signature = (): Signature | null => kept;
/** Reads the signature the core keeps; called once when a PDF opens. */
export async function readSignature(ctx: Ctx): Promise<void> {
	const answer = (await ctx.zimmo.call("signature.read", {}).catch(() => null)) as { signature?: Signature | null } | null;
	kept = answer?.signature ?? null;
}

// ---- drawing

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number | undefined> = {}, ...kids: Node[]): SVGElementTagNameMap[K] {
	const e = document.createElementNS(SVG, tag);
	for (const [k, v] of Object.entries(attrs)) if (v !== undefined) e.setAttribute(k, String(v));
	e.append(...kids);
	return e;
}
const pathOf = (s: number[]) => s.reduce((d, v, i) => d + (i % 2 ? `,${v}` : `${i ? " L" : "M"}${v}`), "");

function arrowHead(p: number[], w: number): string {
	const [x1, y1, x2, y2] = [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 0];
	const a = Math.atan2(y2 - y1, x2 - x1);
	const L = Math.max(8, w * 4);
	return `M${x2 - L * Math.cos(a - 0.45)},${y2 - L * Math.sin(a - 0.45)} L${x2},${y2} L${x2 - L * Math.cos(a + 0.45)},${y2 - L * Math.sin(a + 0.45)}`;
}

/** One mark as SVG, in the page's own space. */
export function shape(m: Mark): SVGGElement {
	const g = el("g", { "data-mark": m.id, class: `p-mark p-${m.kind}` });
	const c = m.color;
	const w = m.width ?? 2;
	const line = (d: string, width: number) => el("path", { d, stroke: c, "stroke-width": width, fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" });
	switch (m.kind) {
		case "highlight":
			for (const r of m.rects ?? []) g.append(el("rect", { x: r.x, y: r.y, width: r.w, height: r.h, fill: c, class: "p-hl" }));
			break;
		case "underline":
		case "strike":
			for (const r of m.rects ?? []) {
				const y = r.y + r.h * (m.kind === "underline" ? 0.92 : 0.55);
				g.append(line(`M${r.x},${y} H${r.x + r.w}`, Math.max(0.6, Math.min(2, r.h / 14))));
			}
			break;
		case "pen":
		case "signature":
			for (const s of m.points ?? []) g.append(line(s.length === 2 ? `M${s[0]},${s[1]} l0.01,0` : pathOf(s), m.kind === "signature" ? (m.width ?? 1.6) : w));
			break;
		case "box": {
			const b = m.box!;
			g.append(el("rect", { x: b.x, y: b.y, width: b.w, height: b.h, stroke: c, "stroke-width": w, fill: "none" }));
			break;
		}
		case "oval": {
			const b = m.box!;
			g.append(el("ellipse", { cx: b.x + b.w / 2, cy: b.y + b.h / 2, rx: b.w / 2, ry: b.h / 2, stroke: c, "stroke-width": w, fill: "none" }));
			break;
		}
		case "line":
		case "arrow": {
			const p = m.points?.[0] ?? [0, 0, 0, 0];
			g.append(line(`M${p[0]},${p[1]} L${p[2]},${p[3]}`, w));
			if (m.kind === "arrow") g.append(line(arrowHead(p, w), w));
			break;
		}
		case "text": {
			const b = m.box!;
			const fo = el("foreignObject", { x: b.x, y: b.y, width: Math.max(b.w, 1), height: Math.max(b.h, 1) });
			const words = document.createElement("div");
			words.className = "p-typed";
			words.style.cssText = `font-size:${m.size ?? 14}px;color:${c}`;
			words.textContent = m.text ?? "";
			fo.append(words);
			g.append(fo);
			break;
		}
		case "note": {
			const b = m.box!;
			g.append(el("path", { d: `M${b.x},${b.y} h${b.w} v${b.h * 0.7} l${-b.w * 0.3},${b.h * 0.3} h${-b.w * 0.7} z`, fill: c, stroke: "#00000040", "stroke-width": 0.6 }));
			g.append(el("path", { d: `M${b.x + b.w * 0.2},${b.y + b.h * 0.3} h${b.w * 0.6} M${b.x + b.w * 0.2},${b.y + b.h * 0.5} h${b.w * 0.45}`, stroke: "#00000060", "stroke-width": 0.9 }));
			break;
		}
	}
	return g;
}

/** The outline of what a press would take, following the mark's shape. */
function outline(m: Mark, cls: string): SVGElement {
	const a = { class: cls, "vector-effect": "non-scaling-stroke", fill: "none" };
	if (m.kind === "line" || m.kind === "arrow" || m.kind === "pen") {
		const g = el("g", a);
		for (const s of m.points ?? []) g.append(el("path", { d: m.kind === "pen" ? pathOf(s) : `M${s[0]},${s[1]} L${s[2]},${s[3]}`, "vector-effect": "non-scaling-stroke" }));
		return g;
	}
	if (m.rects) {
		const g = el("g", a);
		for (const r of m.rects) g.append(el("rect", { x: r.x - 1, y: r.y - 1, width: r.w + 2, height: r.h + 2, "vector-effect": "non-scaling-stroke" }));
		return g;
	}
	const b = boundsOf(m);
	if (m.kind === "oval") return el("ellipse", { ...a, cx: b.x + b.w / 2, cy: b.y + b.h / 2, rx: b.w / 2, ry: b.h / 2 });
	return el("rect", { ...a, x: b.x, y: b.y, width: b.w, height: b.h });
}

const resizable = (m: Mark) => !ON_WORDS.has(m.kind) && m.kind !== "note";
const movable = (m: Mark) => !ON_WORDS.has(m.kind);

function handles(m: Mark): { part: string; x: number; y: number }[] {
	if (m.kind === "line" || m.kind === "arrow") {
		const p = m.points?.[0] ?? [0, 0, 0, 0];
		return [
			{ part: "a", x: p[0]!, y: p[1]! },
			{ part: "b", x: p[2]!, y: p[3]! },
		];
	}
	if (!resizable(m)) return [];
	const b = boundsOf(m);
	return [
		{ part: "nw", x: b.x, y: b.y },
		{ part: "ne", x: b.x + b.w, y: b.y },
		{ part: "sw", x: b.x, y: b.y + b.h },
		{ part: "se", x: b.x + b.w, y: b.y + b.h },
	];
}

// ---- the marks of one page of Preview

export interface Marks {
	drawAll(): void;
	setTool(tool: Tool): void;
	select(id: string | null): void;
	markById(id: string): Mark | null;
	removeSelected(): boolean;
	wordMark(kind: Kind): boolean;
	placeBar(): void;
	openSignature(): void;
	attach(sh: Sheet): void;
}

export function makeMarks(ctx: Ctx, sig: AbortSignal): Marks {
	let draft: { id: string; mark: Mark; hide?: boolean } | null = null;
	// "text" is a selection of words followed here because it started off them (textpick.ts); "words" one for a
	// highlight, underline or strike, which the browser selects when it starts on a word and this does otherwise
	let gesture: { type: "move" | "resize" | "draw" | "words" | "text" | "hold"; sh?: Sheet; start?: { x: number; y: number }; mark?: Mark; box?: Box; part?: string; moved?: boolean; kind?: Kind; anchor?: Caret } | null = null;
	let editing: { area: HTMLTextAreaElement; sh: Sheet; mark: Mark } | null = null;
	let commenting: string | null = null;
	const pt = () => 1 / ctx.z;

	const all = (obj?: number) => [...cameWith(ctx, obj), ...marksOf(ctx.state, obj)];
	function markById(id: string): Mark | null {
		if (draft?.id === id) return draft.mark;
		return ctx.state.marks?.[id] ?? cameWith(ctx).find((m) => m.id === id) ?? null;
	}

	function drawSheet(sh: Sheet): void {
		const list = all(sh.obj).filter((m) => !(draft?.hide && draft.id === m.id)).map((m) => (draft?.id === m.id ? draft.mark : m));
		if (draft && !draft.hide && draft.mark.page === sh.obj && !list.some((m) => m.id === draft!.id)) list.push(draft.mark);
		sh.marks.replaceChildren(...list.map(shape));
		drawOver(sh);
	}

	function drawOver(sh: Sheet): void {
		const kids: SVGElement[] = [];
		const selecting = ctx.tool === "select";
		if (selecting && ctx.hover && ctx.hover !== ctx.selected) {
			const m = markById(ctx.hover);
			if (m?.page === sh.obj) kids.push(outline(m, "p-hover"));
		}
		const sel = ctx.selected ? markById(ctx.selected) : null;
		if (sel?.page === sh.obj && selecting) {
			if (sel.kind === "line" || sel.kind === "arrow") kids.push(outline(sel, "p-selbox"));
			else {
				const b = boundsOf(sel);
				kids.push(el("rect", { class: "p-selbox", x: b.x, y: b.y, width: b.w, height: b.h, "vector-effect": "non-scaling-stroke", fill: "none" }));
			}
			for (const one of handles(sel)) kids.push(el("circle", { class: `p-handle${ctx.handle === one.part ? " p-on" : ""}`, "data-part": one.part, cx: one.x, cy: one.y, r: (LOOK.handle.size / 2) * pt(), "vector-effect": "non-scaling-stroke" }));
			if (gesture?.type === "resize") {
				const b = boundsOf(sel);
				kids.push(el("text", { class: "p-size", x: b.x + b.w, y: b.y + b.h + 16 * pt(), "font-size": 12 * pt(), "text-anchor": "end" }, document.createTextNode(`${Math.round(b.w)} × ${Math.round(b.h)} pt`)));
			}
		}
		for (const f of ctx.find.rects.filter((r) => r.obj === sh.obj)) kids.push(el("rect", { class: f.current ? "p-found p-now" : "p-found", x: f.x - 1, y: f.y - 1, width: f.w + 2, height: f.h + 2, rx: 1.5 }));
		if (ctx.flash?.obj === sh.obj) {
			const f = ctx.flash;
			kids.push(el("rect", { class: "p-flash", x: f.x - 3, y: f.y - 3, width: f.w + 6, height: f.h + 6, rx: 3, style: `stroke:${f.color}`, "vector-effect": "non-scaling-stroke" }));
		}
		sh.over.replaceChildren(...kids);
	}

	function drawAll(): void {
		for (const sh of ctx.sheets.values()) drawSheet(sh);
		placeBar();
	}

	// ---- picking up

	function hitAt(sh: Sheet, p: { x: number; y: number }): Mark | null {
		const list = all(sh.obj);
		for (let i = list.length - 1; i >= 0; i--) if (hits(list[i]!, p.x, p.y, REACH.line * pt())) return list[i]!;
		return null;
	}
	function handleAt(sh: Sheet, p: { x: number; y: number }): string | null {
		const sel = ctx.selected ? markById(ctx.selected) : null;
		if (!sel || sel.page !== sh.obj || ctx.tool !== "select") return null;
		return handles(sel).find((one) => Math.hypot(one.x - p.x, one.y - p.y) <= REACH.handle * pt())?.part ?? null;
	}

	/** A mark the PDF came with becomes a mark like it, in one change (D.13). */
	function pickUp(came: Mark): Mark {
		const id = newId();
		const mark: Mark = { ...structuredClone(came), id, time: Date.now() };
		void ctx.change({ gone: { [came.from!]: true }, marks: { [id]: mark } }, { summary: "Annotation picked up" });
		return mark;
	}

	function select(id: string | null): void {
		ctx.selected = id;
		commenting = id && ctx.state.marks?.[id]?.kind === "note" ? id : null;
		drawAll();
		ctx.changed("select");
	}

	const selection = () => (document.getSelection ? document.getSelection() : null);

	/** Marks on words: the words selected on these pages, marked. Answers whether any were. */
	function wordMark(kind: Kind): boolean {
		const sel = selection();
		if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
		const range = sel.getRangeAt(0);
		if (!ctx.scroller.contains(range.commonAncestorContainer)) return false;
		const found = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
		const tall = found.map((r) => r.height).sort((a, b) => a - b);
		const middle = tall[Math.floor(tall.length / 2)] ?? 0;
		const rects = found.filter((r) => r.height <= middle * 1.8);
		const change: Record<string, Mark> = {};
		const text = range.toString().replace(/\s+/g, " ").trim();
		const look = toolLook(ctx, kind);
		for (const sh of ctx.sheets.values()) {
			const b = sh.words.getBoundingClientRect();
			const mine = rects.filter((r) => {
				const cx = (r.left + r.right) / 2;
				const cy = (r.top + r.bottom) / 2;
				return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom;
			});
			if (!mine.length) continue;
			const id = newId();
			change[id] = { id, page: sh.obj, kind, color: look.color, caller: person(), time: Date.now(), rects: mergeRects(mine.map((r) => rectToPage(ctx, sh, r))), text };
		}
		if (!Object.keys(change).length) return false;
		void ctx.change({ marks: change });
		rememberTool(ctx, kind, look);
		sel.removeAllRanges();
		return true;
	}

	const person = () => ({ kind: "person", name: "You" });

	// ---- the tools

	function setTool(tool: Tool): void {
		if (ON_WORDS.has(tool as Kind) && ctx.tool === "select" && wordMark(tool as Kind)) return void ctx.changed("tool");
		if (tool === "sign" && !signature()) return openSignature();
		if (editing) commitEditor();
		ctx.tool = tool;
		if (tool !== "select") {
			ctx.selected = null;
			ctx.hover = null;
		}
		ctx.scroller.dataset.tool = tool;
		drawAll();
		ctx.changed("tool");
	}

	async function onDown(e: PointerEvent): Promise<void> {
		if (e.button !== 0) return;
		if ((e.target as Element).closest(".p-bar, .p-comment, .p-editor")) return;
		if (editing) commitEditor();
		const sh = sheetAt(ctx, e.clientX, e.clientY);
		// a press off the words (a margin, between lines, between pages) selects from the words nearest it
		const fromAnywhere = (kind?: Kind): boolean => {
			const anchor = caretNear(ctx, e.clientX, e.clientY);
			if (!anchor) return false;
			e.preventDefault();
			try {
				ctx.scroller.setPointerCapture(e.pointerId);
			} catch {
				/* a synthetic press has no pointer to hold */
			}
			selectBetween(anchor, anchor);
			gesture = kind ? { type: "words", kind, anchor } : { type: "text", anchor };
			return true;
		};
		const tool0 = ctx.tool;
		const wordsTool = tool0 === "select" || ON_WORDS.has(tool0 as Kind);
		if (!sh && wordsTool && inPages(ctx, e) && !onWords(e.target)) {
			if (ctx.selected) select(null);
			if (fromAnywhere(tool0 === "select" ? undefined : (tool0 as Kind))) return;
		}
		if (!sh) {
			if (ctx.selected) select(null);
			return;
		}
		const p = toPage(ctx, sh, e.clientX, e.clientY);
		const tool = ctx.tool;
		const capture = () => {
			e.preventDefault();
			try {
				ctx.scroller.setPointerCapture(e.pointerId);
			} catch {
				/* a synthetic press has no pointer to hold */
			}
		};
		if (tool === "select") {
			const part = handleAt(sh, p);
			if (part) {
				const m = markById(ctx.selected!)!;
				gesture = { type: "resize", part, sh, start: p, mark: m, box: boundsOf(m) };
				return capture();
			}
			let m = hitAt(sh, p);
			if (!m) {
				if (ctx.selected) select(null);
				// a press on words: the browser selects them; anywhere else, this does
				if (!onWords(e.target)) fromAnywhere();
				return;
			}
			capture();
			if (m.from && m.id.startsWith("pdf:")) m = pickUp(m);
			select(m.id);
			gesture = movable(m) ? { type: "move", sh, start: p, mark: m, moved: false } : { type: "hold" };
			return;
		}
		if (ON_WORDS.has(tool as Kind)) {
			if (!onWords(e.target) && fromAnywhere(tool as Kind)) return;
			gesture = { type: "words", kind: tool as Kind }; // the browser selects the words
			return;
		}
		const look = toolLook(ctx, tool === "sign" ? "pen" : tool);
		const base = { page: sh.obj, kind: (KIND_OF[tool] ?? tool) as Kind, color: look.color, caller: person(), time: Date.now() };
		if (tool === "pen" || tool === "line" || tool === "arrow") {
			draft = { id: "draft", mark: { ...base, id: "draft", width: look.width, points: [tool === "pen" ? [p.x, p.y] : [p.x, p.y, p.x, p.y]] } };
			gesture = { type: "draw", sh, start: p };
			return capture();
		}
		if (tool === "box" || tool === "oval") {
			draft = { id: "draft", mark: { ...base, id: "draft", width: look.width, box: { x: p.x, y: p.y, w: 0, h: 0 } } };
			gesture = { type: "draw", sh, start: p };
			return capture();
		}
		e.preventDefault();
		if (tool === "text") {
			const size = look.width ?? 14;
			return openEditor(sh, { ...base, id: "", size, box: { x: p.x, y: p.y - size * 0.7, w: 200, h: size * 1.4 }, text: "" });
		}
		if (tool === "note") {
			const id = newId();
			const saved = ctx.change({ marks: { [id]: { ...base, id, box: { x: p.x - NOTE / 2, y: p.y - NOTE / 2, w: NOTE, h: NOTE }, comment: "" } } });
			rememberTool(ctx, "note", look);
			setTool("select");
			select(id);
			await saved;
			requestAnimationFrame(() => ctx.root.querySelector<HTMLTextAreaElement>(".p-comment textarea")?.focus());
			return;
		}
		if (tool === "sign") {
			const s = signature();
			if (!s) return openSignature();
			const w = 150;
			const k = w / s.w;
			const box = { x: p.x - w / 2, y: p.y - (s.h * k) / 2, w, h: s.h * k };
			const id = newId();
			const points = s.paths.map((path) => path.map((v, i) => Math.round((i % 2 ? box.y + v * k : box.x + v * k) * 100) / 100));
			const saved = ctx.change({ marks: { [id]: { ...base, id, color: "#1f2430", width: 1.6, box, points } } });
			setTool("select");
			select(id);
			await saved;
		}
	}

	function onMove(e: PointerEvent): void {
		const g = gesture;
		if (g?.anchor) {
			// a selection followed here: from where it started to the words nearest the pointer, scrolling at the edges
			const box = ctx.scroller.getBoundingClientRect();
			if (e.clientY > box.bottom - 24) ctx.scroller.scrollTop += 14;
			else if (e.clientY < box.top + 24) ctx.scroller.scrollTop -= 14;
			const to = caretNear(ctx, e.clientX, e.clientY);
			if (to) selectBetween(g.anchor, to);
			return;
		}
		if (!g || g.type === "words" || g.type === "hold" || !g.sh || !g.start) return hover(e);
		const p = toPage(ctx, g.sh, e.clientX, e.clientY);
		const dx = p.x - g.start.x;
		const dy = p.y - g.start.y;
		if (g.type === "move" && g.mark) {
			if (!g.moved && Math.hypot(dx, dy) < 3 * pt()) return;
			g.moved = true;
			draft = { id: g.mark.id, mark: moved(g.mark, dx, dy) };
		} else if (g.type === "resize" && g.mark && g.box) {
			if (g.part === "a" || g.part === "b") {
				const n = structuredClone(g.mark);
				const q = n.points![0]!;
				if (g.part === "a") (q[0] = p.x), (q[1] = p.y);
				else (q[2] = p.x), (q[3] = p.y);
				draft = { id: g.mark.id, mark: n };
			} else {
				const b = g.box;
				let [x1, y1, x2, y2] = [b.x, b.y, b.x + b.w, b.y + b.h];
				if (g.part!.includes("w")) x1 += dx;
				else x2 += dx;
				if (g.part!.includes("n")) y1 += dy;
				else y2 += dy;
				if (g.mark.kind === "signature") {
					// a signature keeps its shape
					const k = Math.max(0.15, (x2 - x1) / b.w);
					if (g.part!.includes("n")) y1 = y2 - b.h * k;
					else y2 = y1 + b.h * k;
				}
				const nb = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.max(4, Math.abs(x2 - x1)), h: Math.max(4, Math.abs(y2 - y1)) };
				draft = { id: g.mark.id, mark: resized(g.mark, b, nb) };
			}
		} else if (g.type === "draw" && draft) {
			const m = draft.mark;
			if (m.kind === "pen") m.points![0]!.push(p.x, p.y);
			else if (m.box) m.box = { x: Math.min(p.x, g.start.x), y: Math.min(p.y, g.start.y), w: Math.abs(dx), h: Math.abs(dy) };
			else m.points![0] = [g.start.x, g.start.y, p.x, p.y];
		}
		drawSheet(g.sh);
		placeBar();
	}

	async function onUp(): Promise<void> {
		const g = gesture;
		gesture = null;
		if (!g) return;
		if (g.type === "words") return void wordMark(g.kind!);
		if (g.type === "text") return;
		const d = draft;
		draft = null;
		// the change shows at once; what follows from it does not wait for the core
		let saved: Promise<void> | undefined;
		if (d && ((g.type === "move" && g.moved) || g.type === "resize")) saved = ctx.change({ marks: { [d.id]: d.mark } });
		else if (g.type === "draw" && d) {
			const b = boundsOf(d.mark);
			if (d.mark.kind === "pen" || Math.max(b.w, b.h) > 4 * pt()) {
				const id = newId();
				const mark: Mark = { ...moved(d.mark, 0, 0), id, ...(d.mark.kind === "pen" ? { points: d.mark.points!.map(simplified) } : {}) };
				saved = ctx.change({ marks: { [id]: mark } });
				rememberTool(ctx, d.mark.kind, { color: d.mark.color, width: d.mark.width });
				// after a shape the tool is select again with the new mark selected; the pen stays in hand (D.13)
				if (d.mark.kind !== "pen") {
					setTool("select");
					select(id);
				}
			}
		}
		drawAll();
		await saved;
	}

	function hover(e: PointerEvent): void {
		if (ctx.tool !== "select") return;
		const sh = sheetAt(ctx, e.clientX, e.clientY);
		let id: string | null = null;
		let part: string | null = null;
		if (sh) {
			const p = toPage(ctx, sh, e.clientX, e.clientY);
			part = handleAt(sh, p);
			if (!part) id = hitAt(sh, p)?.id ?? null;
		}
		const over = id ? markById(id) : null;
		ctx.scroller.style.cursor = part ? (part === "a" || part === "b" ? "crosshair" : part === "nw" || part === "se" ? "nwse-resize" : "nesw-resize") : over ? (movable(over) ? "move" : "pointer") : "";
		if (id !== ctx.hover || part !== ctx.handle) {
			ctx.hover = id;
			ctx.handle = part;
			for (const one of ctx.sheets.values()) drawOver(one);
		}
	}

	ctx.scroller.addEventListener("pointerdown", (e) => void onDown(e), { signal: sig });
	ctx.scroller.addEventListener("pointermove", onMove, { signal: sig });
	ctx.scroller.addEventListener("pointerup", () => void onUp(), { signal: sig });
	ctx.scroller.addEventListener("pointercancel", () => ((gesture = null), (draft = null), drawAll()), { signal: sig });
	ctx.scroller.addEventListener("pointerleave", () => {
		if (!gesture && ctx.hover) (ctx.hover = null), drawAll();
	}, { signal: sig });
	ctx.scroller.addEventListener("dblclick", (e) => {
		if (ctx.tool !== "select") return;
		const sh = sheetAt(ctx, e.clientX, e.clientY);
		const m = sh ? hitAt(sh, toPage(ctx, sh, e.clientX, e.clientY)) : null;
		if (sh && m?.kind === "text" && ctx.state.marks?.[m.id]) (e.preventDefault(), openEditor(sh, m));
	}, { signal: sig });
	ctx.scroller.addEventListener("scroll", () => placeBar(), { signal: sig });

	/** Lets a sheet's own typing field and others take presses. */
	function attach(_sh: Sheet): void {}

	// ---- what can be done to a selected mark

	const bar = h("div", { class: "p-bar z-panel", hidden: true });
	const commentArea = h("textarea", { class: "z-input", placeholder: "A comment, then Enter", "aria-label": "Comment" });
	const commentBox = h("div", { class: "p-comment z-panel", hidden: true }, commentArea);
	ctx.root.append(bar, commentBox);
	let barFor = "";
	const saveComment = () => {
		const id = commentBox.dataset.for;
		const m = id ? ctx.state.marks?.[id] : undefined;
		if (m && (m.comment ?? "") !== commentArea.value) void ctx.change({ marks: { [m.id]: { ...m, comment: commentArea.value } } }, { summary: "Comment written" });
	};
	commentArea.addEventListener("change", saveComment, { signal: sig });
	commentArea.addEventListener("keydown", (e) => {
		e.stopPropagation();
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			saveComment();
			commenting = null;
			placeBar();
		}
		if (e.key === "Escape") (commenting = null), placeBar();
	}, { signal: sig });

	function recolor(m: Mark, color: string): void {
		// recolouring a mark that exists is not a use of its tool (D.13)
		void ctx.change({ marks: { [m.id]: { ...m, color } } }, { summary: "Colour changed" });
	}
	function rewidth(m: Mark, width: number): void {
		void ctx.change({ marks: { [m.id]: m.kind === "text" ? { ...m, size: width } : { ...m, width } } }, { summary: "Width changed" });
	}

	function removeSelected(): boolean {
		const id = ctx.selected;
		if (!id || !ctx.state.marks?.[id]) return false;
		ctx.selected = null;
		void ctx.change({ marks: { [id]: null } });
		return true;
	}

	function placeBar(): void {
		const m = ctx.selected && ctx.tool === "select" ? ctx.state.marks?.[ctx.selected] : undefined;
		if (!m) {
			bar.hidden = true;
			commentBox.hidden = true;
			barFor = "";
			return;
		}
		const sh = ctx.sheets.get(m.page);
		if (!sh) return void (bar.hidden = true);
		const key = `${m.id}${m.color}${m.width ?? m.size ?? ""}${m.comment ? 1 : 0}`;
		if (barFor !== key) buildBar(m), (barFor = key);
		const area = ctx.root.getBoundingClientRect();
		const r = rectOnScreen(ctx, sh, boundsOf(draft?.id === m.id ? draft.mark : m));
		const view = ctx.scroller.getBoundingClientRect();
		bar.hidden = r.bottom < view.top || r.top > view.bottom;
		const bw = bar.offsetWidth;
		const bh = bar.offsetHeight;
		let x = (r.left + r.right) / 2 - area.left - bw / 2;
		let y = r.top - area.top - bh - 10;
		if (y < view.top - area.top + 4) y = r.bottom - area.top + 10;
		x = Math.max(6, Math.min(area.width - bw - 6, x));
		bar.style.transform = `translate(${x}px, ${y}px)`;
		commentBox.hidden = commenting !== m.id || bar.hidden;
		if (!commentBox.hidden) {
			if (commentBox.dataset.for !== m.id) {
				commentArea.value = m.comment ?? "";
				commentBox.dataset.for = m.id;
			}
			const below = y > r.top - area.top ? y + bh + 6 : y + bh + 6 + (r.bottom - r.top) + 20;
			commentBox.style.transform = `translate(${Math.max(6, Math.min(area.width - commentBox.offsetWidth - 6, x))}px, ${below}px)`;
		}
	}

	function buildBar(m: Mark): void {
		bar.replaceChildren();
		const add = (child: Node) => bar.append(child);
		for (const c of COLORS) {
			const swatch = h("button", { class: `p-swatch${c.value === m.color ? " p-on" : ""}`, type: "button", title: c.name, "aria-label": c.name, onclick: () => recolor(m, c.value) });
			swatch.style.setProperty("--c", c.value);
			add(swatch);
		}
		const sep = () => add(h("span", { class: "p-sep" }));
		if (STROKED.has(m.kind)) {
			sep();
			for (const w of WIDTHS) add(h("button", { class: `p-width${w === m.width ? " p-on" : ""}`, type: "button", title: `Width ${w}`, "aria-label": `Width ${w}`, onclick: () => rewidth(m, w) }, h("i", { style: `height:${w + 1}px` })));
		}
		if (m.kind === "text") {
			sep();
			SIZES.forEach((s, i) => add(h("button", { class: `p-width p-letter${s === m.size ? " p-on" : ""}`, type: "button", title: `Size ${s}`, onclick: () => rewidth(m, s) }, ["S", "M", "L"][i]!)));
		}
		sep();
		add(h("button", { class: `z-icon-button${m.comment ? " p-has" : ""}`, type: "button", title: m.comment ? `Comment: ${m.comment}` : "Add a comment", "aria-label": "Comment", onclick: () => {
			commenting = commenting === m.id ? null : m.id;
			commentBox.dataset.for = "";
			placeBar();
			commentArea.focus();
		} }, icon(MessageSquare, ICON.button)));
		add(h("button", { class: "z-icon-button", type: "button", title: "Remove (Delete)", "aria-label": "Remove", onclick: () => removeSelected() }, icon(Trash2, ICON.button)));
	}

	// ---- typing words on a page

	function openEditor(sh: Sheet, m: Mark): void {
		const area = document.createElement("textarea");
		area.className = "p-editor";
		area.value = m.text ?? "";
		const b = m.box!;
		Object.assign(area.style, { left: `${(b.x / sh.w) * 100}%`, top: `${(b.y / sh.h) * 100}%`, width: `${(Math.max(b.w, 120) / sh.w) * 100}%`, minHeight: `calc(var(--z) * ${(m.size ?? 14) * 1.4}px)`, fontSize: `calc(var(--z) * ${m.size ?? 14}px)`, color: m.color });
		sh.html.append(area);
		editing = { area, sh, mark: m };
		if (m.id) {
			draft = { id: m.id, mark: m, hide: true };
			drawSheet(sh);
		}
		area.addEventListener("keydown", (e) => {
			e.stopPropagation();
			if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) (e.preventDefault(), commitEditor());
		}, { signal: sig });
		area.addEventListener("blur", () => commitEditor(), { signal: sig });
		// typing starts at once; and again after the press has settled, in case it moved the focus
		area.focus();
		requestAnimationFrame(() => editing?.area === area && area.focus());
	}

	function commitEditor(): void {
		const ed = editing;
		if (!ed) return;
		editing = null;
		const { area, sh, mark } = ed;
		const text = area.value.replace(/\s+$/, "");
		const h2 = Math.max((mark.size ?? 14) * 1.3, area.scrollHeight / ctx.z);
		const w = Math.min(sh.w - mark.box!.x - 8, Math.max(60, mark.box!.w));
		area.remove();
		draft = null;
		if (mark.id) {
			if (!text) void ctx.change({ marks: { [mark.id]: null } });
			else if (text !== mark.text) void ctx.change({ marks: { [mark.id]: { ...mark, text, box: { ...mark.box!, h: h2 } } } }, { summary: "Words changed" });
		} else if (text) {
			const id = newId();
			void ctx.change({ marks: { [id]: { ...mark, id, text, box: { ...mark.box!, w, h: h2 } } } });
			rememberTool(ctx, "text", { color: mark.color, width: mark.size });
			setTool("select");
			select(id);
		}
		drawAll();
	}

	// ---- the signature sheet

	function openSignature(): void {
		const pad = h("canvas", { class: "p-pad", width: 360 * 2, height: 130 * 2 });
		const g = pad.getContext("2d")!;
		g.scale(2, 2);
		const paths: number[][] = [];
		let current: number[] | null = null;
		const redraw = () => {
			g.clearRect(0, 0, 360, 130);
			g.strokeStyle = "#1f2430";
			g.lineWidth = 2.2;
			g.lineCap = g.lineJoin = "round";
			for (const p of paths) {
				g.beginPath();
				for (let i = 0; i + 1 < p.length; i += 2) (i ? g.lineTo(p[i]!, p[i + 1]!) : g.moveTo(p[i]!, p[i + 1]!));
				g.stroke();
			}
		};
		const at = (e: PointerEvent) => {
			const r = pad.getBoundingClientRect();
			return [((e.clientX - r.left) * 360) / r.width, ((e.clientY - r.top) * 130) / r.height];
		};
		pad.addEventListener("pointerdown", (e) => (pad.setPointerCapture(e.pointerId), paths.push((current = at(e)))));
		pad.addEventListener("pointermove", (e) => current && (current.push(...at(e)), redraw()));
		pad.addEventListener("pointerup", () => (current = null));
		const close = () => veil.remove();
		const keep = () => {
			if (!paths.length) return notice("Draw your signature first");
			const xs = paths.flatMap((p) => p.filter((_, i) => i % 2 === 0));
			const ys = paths.flatMap((p) => p.filter((_, i) => i % 2 === 1));
			const x0 = Math.min(...xs) - 4;
			const y0 = Math.min(...ys) - 4;
			const made: Signature = { paths: paths.map((p) => p.map((v, i) => Math.round((v - (i % 2 ? y0 : x0)) * 10) / 10)), w: Math.round(Math.max(...xs) + 4 - x0), h: Math.round(Math.max(...ys) + 4 - y0) };
			// kept at once, here and by the core; a failure to keep it says so
			kept = made;
			close();
			setTool("sign");
			void ctx.zimmo.call("signature.keep", { signature: made as never }).catch((error: unknown) => notice(`The signature was not kept: ${String((error as { message?: string })?.message ?? error)}`, true));
		};
		const veil = h(
			"div",
			{ class: "a-veil", onclick: (e: MouseEvent) => e.target === veil && close() },
			h(
				"div",
				{ class: "z-panel a-ask z-pop p-sign", role: "dialog", "aria-label": "Your signature" },
				h("h2", null, "Draw your signature"),
				h("p", { class: "z-muted" }, "It is kept on this device and only you place it."),
				pad,
				h("div", { class: "a-ask-buttons" }, h("button", { class: "z-button", type: "button", onclick: () => ((paths.length = 0), redraw()) }, "Clear"), h("span", { class: "z-space" }), h("button", { class: "z-button", type: "button", onclick: close }, "Cancel"), h("button", { class: "z-button z-button-primary", type: "button", onclick: keep }, "Keep")),
			),
		);
		document.body.append(veil);
	}

	return { drawAll, setTool, select, markById, removeSelected, wordMark, placeBar, openSignature, attach };
}

