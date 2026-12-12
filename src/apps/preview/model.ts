// What is put on a PDF (spec D.13), and the arithmetic on it. Nothing here touches the page: the
// shapes of a mark and of the state, the changes that move one state to the next and back, and
// the geometry of marks in the page's own points (from the top left corner of its crop box, y going
// down, as the page stands unturned; D.13),
// so a mark is the same thing whatever the zoom or the page's turn.

export type Kind = "highlight" | "underline" | "strike" | "pen" | "box" | "oval" | "line" | "arrow" | "text" | "note" | "signature";

export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Who made a mark: the person, or an agent with its name and colour. */
export interface Maker {
	kind: string;
	id?: string;
	name?: string;
	color?: string;
}

/** One mark. `page` is the page's own object number in the PDF, which stays the same when pages move. */
export interface Mark {
	id: string;
	page: number;
	kind: Kind;
	color: string;
	width?: number;
	comment?: string;
	caller?: Maker;
	time?: number;
	/** Marks on words: the boxes of the words, one a line. */
	rects?: Box[];
	/** A pen's or a signature's strokes, x, y, x, y…; a line's or an arrow's two ends. */
	points?: number[][];
	/** A shape, typed words, a note, a signature. */
	box?: Box;
	/** The words marked, or typed. */
	text?: string;
	/** Typed words: their size in points. */
	size?: number;
	/** The PDF's own annotation this mark replaced, by object number. */
	from?: string;
}

export interface PdfState {
	marks?: Record<string, Mark>;
	fields?: Record<string, string | boolean>;
	turns?: Record<string, number>;
	gone?: Record<string, true>;
}

/** A change as pdf.change takes it: each entry set, a null taking it away. */
export interface Change {
	marks?: Record<string, Mark | null>;
	fields?: Record<string, string | boolean | null>;
	turns?: Record<string, number | null>;
	gone?: Record<string, true | null>;
}

type Part = keyof PdfState;
const PARTS: Part[] = ["marks", "fields", "turns", "gone"];

export const ON_WORDS: ReadonlySet<Kind> = new Set(["highlight", "underline", "strike"]);
export const STROKED: ReadonlySet<Kind> = new Set(["pen", "box", "oval", "line", "arrow"]);
/** A sticky note's side, in points. */
export const NOTE = 20;

/** The five colours a tool takes. */
export const COLORS = [
	{ name: "Yellow", value: "#f5c400" },
	{ name: "Green", value: "#2fb36d" },
	{ name: "Blue", value: "#2f6fec" },
	{ name: "Red", value: "#e5484d" },
	{ name: "Ink", value: "#1f2430" },
] as const;
export const WIDTHS = [1, 2, 4] as const;
export const SIZES = [11, 14, 20] as const;

let counter = 0;
/** A new mark's id: short, and not one two pages would both pick. */
export const newId = (): string => `m${Date.now().toString(36)}${(counter++ % 36).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

const round = (v: number) => Math.round(v * 100) / 100;

// ---- changes

/** A state with a change made. */
export function apply(state: PdfState, change: Change): PdfState {
	const out: PdfState = structuredClone(state);
	for (const part of PARTS) {
		const entries = change[part];
		if (!entries) continue;
		const into = ((out as Record<string, Record<string, unknown> | undefined>)[part] ??= {});
		for (const [key, value] of Object.entries(entries)) {
			if (value === null) delete into[key];
			else into[key] = structuredClone(value);
		}
	}
	return out;
}

/** The change that takes `change` back, made on `state`. */
export function inverse(state: PdfState, change: Change): Change {
	const out: Change = {};
	for (const part of PARTS) {
		const entries = change[part];
		if (!entries) continue;
		const now = (state[part] ?? {}) as Record<string, unknown>;
		const back: Record<string, unknown> = {};
		for (const key of Object.keys(entries)) back[key] = key in now ? structuredClone(now[key]) : null;
		(out as Record<string, unknown>)[part] = back;
	}
	return out;
}

/** Whether a change changes nothing in this state. */
export function idle(state: PdfState, change: Change): boolean {
	return JSON.stringify(apply(state, change)) === JSON.stringify(apply(state, {}));
}

/** Every mark, oldest first. */
export function marksOf(state: PdfState, page?: number): Mark[] {
	return Object.values(state.marks ?? {})
		.filter((m) => page === undefined || m.page === page)
		.sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || a.id.localeCompare(b.id));
}

/** What a change does, in a few words: "Highlight added". */
export function summary(state: PdfState, change: Change): string {
	const marks = Object.entries(change.marks ?? {});
	if (marks.length === 1) {
		const [id, mark] = marks[0]!;
		const was = state.marks?.[id];
		const kind = NAMES[(mark ?? was)?.kind ?? "pen"];
		return mark === null ? `${kind} removed` : was ? `${kind} changed` : `${kind} added`;
	}
	if (marks.length > 1) return marks.every(([, m]) => m === null) ? `${marks.length} marks removed` : `${marks.length} marks changed`;
	if (change.fields) return "Form filled";
	if (change.turns) return "Page turned";
	return "Changed";
}

export const NAMES: Record<Kind, string> = { highlight: "Highlight", underline: "Underline", strike: "Strike through", pen: "Pen", box: "Box", oval: "Oval", line: "Line", arrow: "Arrow", text: "Words", note: "Note", signature: "Signature" };

// ---- geometry

export function boundsOf(m: Mark): Box {
	if (m.box) return { ...m.box };
	const xs: number[] = [];
	const ys: number[] = [];
	for (const r of m.rects ?? []) xs.push(r.x, r.x + r.w), ys.push(r.y, r.y + r.h);
	for (const s of m.points ?? []) for (let i = 0; i + 1 < s.length; i += 2) xs.push(s[i]!), ys.push(s[i + 1]!);
	if (!xs.length) return { x: 0, y: 0, w: 0, h: 0 };
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** A mark moved by dx, dy points. */
export function moved(m: Mark, dx: number, dy: number): Mark {
	const n = structuredClone(m);
	if (n.box) n.box = { ...n.box, x: round(n.box.x + dx), y: round(n.box.y + dy) };
	if (n.rects) n.rects = n.rects.map((r) => ({ ...r, x: round(r.x + dx), y: round(r.y + dy) }));
	if (n.points) n.points = n.points.map((s) => s.map((v, i) => round(v + (i % 2 ? dy : dx))));
	return n;
}

/** A mark fitted from box `a` into box `b`. */
export function resized(m: Mark, a: Box, b: Box): Mark {
	const n = structuredClone(m);
	const sx = a.w ? b.w / a.w : 1;
	const sy = a.h ? b.h / a.h : 1;
	if (n.box) n.box = { x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h) };
	if (n.points) n.points = n.points.map((s) => s.map((v, i) => round(i % 2 ? b.y + (v - a.y) * sy : b.x + (v - a.x) * sx)));
	return n;
}

function segment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
	const dx = x2 - x1;
	const dy = y2 - y1;
	const l = dx * dx + dy * dy;
	const t = l ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l)) : 0;
	return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Whether a press at x, y takes the mark: a solid thing whole, a line along its length. `reach` is in points. */
export function hits(m: Mark, x: number, y: number, reach: number): boolean {
	if (m.kind === "line" || m.kind === "arrow" || m.kind === "pen") {
		const tol = reach + (m.width ?? 2) / 2;
		return (m.points ?? []).some((s) => {
			if (s.length === 2) return Math.hypot(x - s[0]!, y - s[1]!) <= tol;
			for (let i = 0; i + 3 < s.length; i += 2) if (segment(x, y, s[i]!, s[i + 1]!, s[i + 2]!, s[i + 3]!) <= tol) return true;
			return false;
		});
	}
	if (m.rects) return m.rects.some((r) => x >= r.x - 1 && x <= r.x + r.w + 1 && y >= r.y - 1 && y <= r.y + r.h + 1);
	const b = boundsOf(m);
	if (m.kind === "oval") {
		const rx = b.w / 2 + reach;
		const ry = b.h / 2 + reach;
		return ((x - b.x - b.w / 2) / rx) ** 2 + ((y - b.y - b.h / 2) / ry) ** 2 <= 1;
	}
	return x >= b.x - reach && x <= b.x + b.w + reach && y >= b.y - reach && y <= b.y + b.h + reach;
}

/** The boxes of words, one box a line. */
export function mergeRects(rects: Box[]): Box[] {
	const out: Box[] = [];
	for (const r of [...rects].sort((a, b) => a.y - b.y || a.x - b.x)) {
		const last = out[out.length - 1];
		if (last && Math.abs(last.y + last.h / 2 - (r.y + r.h / 2)) < Math.min(last.h, r.h) * 0.5 && r.x <= last.x + last.w + 4) {
			const x2 = Math.max(last.x + last.w, r.x + r.w);
			const y1 = Math.min(last.y, r.y);
			const y2 = Math.max(last.y + last.h, r.y + r.h);
			last.w = x2 - last.x;
			last.y = y1;
			last.h = y2 - y1;
		} else out.push({ ...r });
	}
	return out.filter((r) => r.w > 0.5 && r.h > 0.5).map((r) => ({ x: round(r.x), y: round(r.y), w: round(r.w), h: round(r.h) }));
}

/** A pen's stroke with points closer than a little dropped. */
export function simplified(s: number[]): number[] {
	if (s.length <= 4) return s.map(round);
	const out = [s[0]!, s[1]!];
	for (let i = 2; i + 1 < s.length; i += 2) if (Math.hypot(s[i]! - out[out.length - 2]!, s[i + 1]! - out[out.length - 1]!) > 1.2) out.push(s[i]!, s[i + 1]!);
	return out.map(round);
}
