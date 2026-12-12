// Every page's words, searching them (the find bar on Command F, across the whole PDF), lighting
// the matches, and finding the boxes of a passage an agent quotes: mark_text never takes
// coordinates, the words are found on the page (D.13).

import { mergeRects, type Box } from "./model.ts";
import { goTo, rectToPage, words, type Ctx, type Sheet } from "./view.ts";

/** Words as they are compared: spaces run together, curly quotes straight, case lowered. Each kept character remembers where it was. */
export function normalize(str: string): { out: string; from: number[] } {
	let out = "";
	const from: number[] = [];
	for (let i = 0; i < str.length; i++) {
		let c = str[i]!;
		if (/\s/.test(c)) c = " ";
		else c = c.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase();
		if (c === " " && (out.endsWith(" ") || !out)) continue;
		out += c;
		from.push(i);
	}
	return { out, from };
}

/** Where every match of a query is in some words: the first and last character of each. */
export function matches(words: string, query: string): [number, number][] {
	const q = normalize(query).out.trim();
	if (!q) return [];
	const { out, from } = normalize(words);
	const found: [number, number][] = [];
	for (let i = out.indexOf(q); i >= 0; i = out.indexOf(q, i + 1)) found.push([from[i]!, from[i + q.length - 1]!]);
	return found;
}

/** The page's words as one string, each character tied to its place in the words layer. */
function textMap(sh: Sheet): NonNullable<Sheet["textMap"]> {
	if (sh.textMap) return sh.textMap;
	let str = "";
	const at: ([Text, number] | null)[] = [];
	for (const span of sh.words.querySelectorAll("span")) {
		if (span.querySelector("span")) continue;
		const node = span.firstChild;
		if (!node || node.nodeType !== 3) continue;
		const text = node as Text;
		for (let k = 0; k < text.data.length; k++) {
			str += text.data[k];
			at.push([text, k]);
		}
		if (span.nextSibling?.nodeName === "BR" && !/\s$/.test(str)) {
			str += " ";
			at.push(null);
		}
	}
	return (sh.textMap = { str, at });
}

const firstNode = (at: ([Text, number] | null)[], i: number, step: number) => {
	while (i >= 0 && i < at.length && !at[i]) i += step;
	return at[i] ?? null;
};

/** The boxes, in page points, of every match of a query on one page, with the words matched. */
export async function matchesOn(ctx: Ctx, sh: Sheet, query: string): Promise<{ rects: Box[]; text: string }[]> {
	// the page's words are read first, however newly the PDF was opened (a control may come first)
	await words(sh);
	const { str, at } = textMap(sh);
	const out: { rects: Box[]; text: string }[] = [];
	for (const [s, e] of matches(str, query)) {
		const a = firstNode(at, s, 1);
		const b = firstNode(at, e, -1);
		if (!a || !b) continue;
		const range = document.createRange();
		range.setStart(a[0], a[1]);
		range.setEnd(b[0], b[1] + 1);
		const rects = mergeRects([...range.getClientRects()].filter((r) => r.width > 0.5).map((r) => rectToPage(ctx, sh, r)));
		out.push({ rects, text: str.slice(s, e + 1) });
	}
	return out;
}

/** Every page's words, for an agent and for a search that needs no boxes. */
export async function wordsOf(ctx: Ctx, obj: number): Promise<string> {
	const info = ctx.pages.find((p) => p.obj === obj);
	if (!info) return "";
	const content = await info.page.getTextContent();
	return content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? " " : "") : "")).join("").replace(/\s+/g, " ").trim();
}

// ---- the find bar

export interface Finder {
	open(): void;
	close(): void;
	readonly bar: HTMLElement;
}

export function makeFinder(ctx: Ctx, bar: HTMLElement, input: HTMLInputElement, count: HTMLElement, redraw: () => void, sig: AbortSignal): Finder {
	let hits: { obj: number; rects: Box[] }[] = [];
	let at = -1;
	let turn = 0;
	const show = () => {
		ctx.find.rects = hits.flatMap((hit, i) => hit.rects.map((r) => ({ ...r, obj: hit.obj, current: i === at })));
		count.textContent = input.value ? (hits.length ? `${at + 1} of ${hits.length}` : "No matches") : "";
		redraw();
		const hit = hits[at];
		if (hit) goTo(ctx, ctx.pages.findIndex((p) => p.obj === hit.obj) + 1, hit.rects[0]?.y ?? 0);
	};
	const run = async () => {
		const mine = ++turn;
		const found: typeof hits = [];
		for (const info of ctx.pages) {
			const sh = ctx.sheets.get(info.obj);
			if (sh) for (const m of await matchesOn(ctx, sh, input.value)) found.push({ obj: info.obj, rects: m.rects });
			if (mine !== turn) return;
		}
		hits = found;
		at = found.length ? 0 : -1;
		show();
	};
	const step = (by: number) => {
		if (!hits.length) return;
		at = (at + by + hits.length) % hits.length;
		show();
	};
	input.addEventListener("input", () => void run(), { signal: sig });
	input.addEventListener("keydown", (e) => {
		e.stopPropagation();
		if (e.key === "Enter") (e.preventDefault(), step(e.shiftKey ? -1 : 1));
		if (e.key === "Escape") (e.preventDefault(), close());
		if (e.key === "f" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), input.select());
	}, { signal: sig });
	bar.querySelector("[data-act=prev]")?.addEventListener("click", () => step(-1), { signal: sig });
	bar.querySelector("[data-act=next]")?.addEventListener("click", () => step(1), { signal: sig });
	bar.querySelector("[data-act=close]")?.addEventListener("click", () => close(), { signal: sig });
	function open() {
		bar.hidden = false;
		input.focus();
		input.select();
		if (input.value) void run();
	}
	function close() {
		bar.hidden = true;
		hits = [];
		ctx.find.rects = [];
		redraw();
	}
	return { open, close, bar };
}
