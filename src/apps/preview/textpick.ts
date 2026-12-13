// Selecting words from anywhere (3.19): a press that starts off the words (a page's margin, between
// lines, the gap between pages) still selects, from the words nearest it, as a drag starting on a
// word does. The browser starts a selection only on the words themselves (everything else in the
// app is not selectable), so a drag that starts elsewhere is followed here: each point is turned into
// the place in the words nearest it, and the selection is set from where it started to there.

import type { Ctx, Sheet } from "./view.ts";

/** A place in the words: a text node and an offset in it. */
export interface Caret {
	node: Text;
	offset: number;
}

/** The pieces of words a page has: pdf.js's spans, each holding one run of text. */
function runsOf(sh: Sheet): { span: HTMLElement; text: Text; box: DOMRect }[] {
	const out: { span: HTMLElement; text: Text; box: DOMRect }[] = [];
	for (const span of sh.words.querySelectorAll<HTMLElement>("span")) {
		const text = span.firstChild;
		if (!(text instanceof Text) || !text.data.length) continue;
		const box = span.getBoundingClientRect();
		if (box.width > 0 && box.height > 0) out.push({ span, text, box });
	}
	return out;
}

/** The sheet a point is on, or the one nearest it up and down: a point between pages counts for the nearer. */
function sheetNear(ctx: Ctx, y: number): Sheet | null {
	let best: Sheet | null = null;
	let gap = Infinity;
	for (const sh of ctx.sheets.values()) {
		const b = sh.el.getBoundingClientRect();
		const d = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
		if (d < gap) (gap = d), (best = sh);
	}
	return best;
}

/** Where in one run of text a point across falls: the browser's own answer, else by how far across it is. */
function offsetIn(run: { span: HTMLElement; text: Text; box: DOMRect }, x: number): number {
	const { box, text } = run;
	if (x <= box.left) return 0;
	if (x >= box.right) return text.data.length;
	const y = box.top + box.height / 2;
	const doc = run.span.ownerDocument as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
	const position = doc.caretPositionFromPoint?.(x, y);
	if (position && position.offsetNode === text) return position.offset;
	const range = doc.caretRangeFromPoint?.(x, y);
	if (range && range.startContainer === text) return range.startOffset;
	return Math.round(((x - box.left) / box.width) * text.data.length);
}

/**
 * The place in the words nearest a point on the screen. Above a page's first line it is that line's
 * start, below its last its end; otherwise the line the point is level with (or the nearest), and the
 * run along it nearest the point. Null for a PDF with no words.
 */
export function caretNear(ctx: Ctx, x: number, y: number): Caret | null {
	const sh = sheetNear(ctx, y);
	if (!sh) return null;
	const runs = runsOf(sh);
	if (!runs.length) return null;
	// above every line of the page's words (in its top margin, or off it): their start; below every line: their end
	const top = Math.min(...runs.map((run) => run.box.top));
	const bottom = Math.max(...runs.map((run) => run.box.bottom));
	if (y < top) return { node: runs[0]!.text, offset: 0 };
	if (y > bottom) {
		const last = runs[runs.length - 1]!;
		return { node: last.text, offset: last.text.data.length };
	}
	// the line: runs level with the point, else those whose middle is nearest it up and down
	let level = runs.filter((run) => y >= run.box.top && y <= run.box.bottom);
	if (!level.length) {
		let nearest = Infinity;
		for (const run of runs) nearest = Math.min(nearest, Math.abs(run.box.top + run.box.height / 2 - y));
		level = runs.filter((run) => Math.abs(run.box.top + run.box.height / 2 - y) <= nearest + 2);
	}
	// along the line: the run under the point, else the nearest across
	let best = level[0]!;
	let across = Infinity;
	for (const run of level) {
		const d = x < run.box.left ? run.box.left - x : x > run.box.right ? x - run.box.right : 0;
		if (d < across) (across = d), (best = run);
	}
	return { node: best.text, offset: offsetIn(best, x) };
}

/**
 * True when a press is for something else than starting a selection here: on a word, where the
 * browser starts it itself, or on what takes a press of its own (a link, a field, a button).
 */
export function onWords(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false;
	if (target.closest(".p-html > *, a, button, input, textarea, select, [contenteditable]")) return true;
	return !!target.closest(".textLayer span")?.textContent;
}

/** Sets the selection from one place to another, either way round. */
export function selectBetween(from: Caret, to: Caret): void {
	const selection = document.getSelection();
	if (!selection) return;
	selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
}

/** True when a press is on the pages' ground, not on the scroll bars at their edges. */
export function inPages(ctx: Ctx, e: PointerEvent): boolean {
	const scroller = ctx.scroller;
	const box = scroller.getBoundingClientRect();
	return e.clientX < box.left + scroller.clientLeft + scroller.clientWidth && e.clientY < box.top + scroller.clientTop + scroller.clientHeight;
}
