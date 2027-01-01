// The pages of one PDF in a column: each a sheet with the page drawn by pdf.js, its words
// (invisible, to select, copy and find), its links and form fields, and its marks over them.
// Zoom (fit the width, fit a page, a pinch or Control and the wheel), the page being read, going
// to a place, and only the pages near the window drawn.
//
// A sheet's layers, bottom to top: the drawing, the marks (highlights multiplied into the page),
// the words, links and fields, then the outlines and handles of what a press would take.

import { AnnotationMode, TextLayer, type RenderTask } from "pdfjs-dist";
import type { Bridge } from "../shared/app.ts";
import type { PageInfo, Pdf } from "./engine.ts";
import type { Change, PdfState } from "./model.ts";

const SVG = "http://www.w3.org/2000/svg";
const PAD = 20;

/** One page on screen. */
export interface Sheet {
	obj: number;
	info: PageInfo;
	el: HTMLElement;
	inner: HTMLElement;
	canvas: HTMLCanvasElement;
	words: HTMLElement;
	html: HTMLElement;
	marks: SVGSVGElement;
	over: SVGSVGElement;
	/** The page's size in points as it stands unturned. */
	w: number;
	h: number;
	/** Its turn in degrees: the PDF's own and the one added here. */
	rot: number;
	/** The resolution its page was drawn at (zoom times shown scale times pixel density); 0 while not drawn. */
	drawn: number;
	task: RenderTask | null;
	text: TextLayer | null;
	/** Resolves once the page's words are laid over it: what finding words and an agent's quote wait for. */
	wordsReady?: Promise<void>;
	textMap?: { str: string; at: ([Text, number] | null)[] } | null;
}

export type Tool = "select" | "highlight" | "underline" | "strike" | "pen" | "box" | "oval" | "line" | "arrow" | "text" | "note" | "sign";

/** Everything one page of Preview holds while a PDF is open: the instance's file, the engine, the view and the page's memory. */
export interface Ctx {
	zimmo: Bridge;
	/** The file's URL: what the instance is opened on. */
	file: string;
	title: string;
	readOnly: boolean;
	locked: boolean;
	signed: boolean;
	pdf: Pdf;
	pages: PageInfo[];
	outline: { title: string; obj: number | null; y: number | null }[];
	state: PdfState;
	version: string;
	// the view
	root: HTMLElement;
	scroller: HTMLElement;
	column: HTMLElement;
	sheets: Map<number, Sheet>;
	z: number;
	mode: "width" | "page" | "custom";
	pos: number;
	// the page's memory: the tool in hand, what is selected (D.13)
	tool: Tool;
	selected: string | null;
	hover: string | null;
	handle: string | null;
	find: { rects: { obj: number; x: number; y: number; w: number; h: number; current: boolean }[] };
	flash: { obj: number; x: number; y: number; w: number; h: number; color: string } | null;
	/** Makes a change: shown at once, sent to the core, kept for Undo. */
	change(change: Change, options?: { summary?: string; undoable?: boolean }): Promise<void>;
	/** Something the top row, the side panel or the marks show moved. */
	changed(what: "marks" | "page" | "tool" | "select" | "zoom" | "pages"): void;
}

export function makeColumn(scroller: HTMLElement): HTMLElement {
	const column = document.createElement("div");
	column.className = "p-column";
	scroller.append(column);
	return column;
}

/** The size a page stands at, in points, as turned. */
function sized(sh: Pick<Sheet, "w" | "h" | "rot">): { w: number; h: number } {
	return sh.rot % 180 ? { w: sh.h, h: sh.w } : { w: sh.w, h: sh.h };
}

/** Builds (or reorders) the sheets to follow the PDF's pages and turns as they now stand. */
export function layout(ctx: Ctx): void {
	const keep = new Set(ctx.pages.map((p) => p.obj));
	for (const [obj, sh] of ctx.sheets) if (!keep.has(obj) || sh.info.page !== ctx.pages.find((p) => p.obj === obj)?.page) (sh.task?.cancel(), sh.el.remove(), ctx.sheets.delete(obj));
	ctx.pages.forEach((info, i) => {
		let sh = ctx.sheets.get(info.obj);
		if (!sh) ctx.sheets.set(info.obj, (sh = makeSheet(info)));
		const rot = (((info.rotate + (ctx.state.turns?.[String(info.obj)] ?? 0)) % 360) + 360) % 360;
		if (rot !== sh.rot) (sh.rot = rot);
		sh.el.dataset.pos = String(i + 1);
		if (ctx.column.children[i] !== sh.el) ctx.column.insertBefore(sh.el, ctx.column.children[i] ?? null);
	});
	if (ctx.mode !== "custom") ctx.z = fitZoom(ctx, ctx.mode);
	place(ctx);
}

function makeSheet(info: PageInfo): Sheet {
	const el = document.createElement("div");
	el.className = "p-sheet";
	el.dataset.obj = String(info.obj);
	const inner = document.createElement("div");
	inner.className = "p-inner";
	// no drawing until the page comes near the window
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 0;
	const words = document.createElement("div");
	words.className = "textLayer";
	const html = document.createElement("div");
	html.className = "p-html";
	const marks = document.createElementNS(SVG, "svg");
	marks.setAttribute("class", "p-marks");
	const over = document.createElementNS(SVG, "svg");
	over.setAttribute("class", "p-over");
	for (const s of [marks, over]) {
		s.setAttribute("viewBox", `0 0 ${info.w} ${info.h}`);
		s.setAttribute("preserveAspectRatio", "none");
	}
	inner.append(canvas, marks, words, html, over);
	el.append(inner);
	return { obj: info.obj, info, el, inner, canvas, words, html, marks, over, w: info.w, h: info.h, rot: info.rotate, drawn: 0, task: null, text: null };
}

function fitZoom(ctx: Ctx, mode: "width" | "page"): number {
	const sheets = [...ctx.sheets.values()].map(sized);
	if (!sheets.length) return 1;
	const W = ctx.scroller.clientWidth - PAD * 2;
	const H = ctx.scroller.clientHeight - PAD * 2;
	if (mode === "page") {
		const one = sheets[Math.max(0, ctx.pos - 1)] ?? sheets[0]!;
		return Math.max(0.1, Math.min(W / one.w, H / one.h));
	}
	return Math.max(0.1, Math.min(4, W / Math.max(...sheets.map((s) => s.w))));
}

/** Sizes every sheet for the zoom; the drawings follow a moment later. */
function place(ctx: Ctx): void {
	for (const sh of ctx.sheets.values()) {
		const s = sized(sh);
		sh.el.style.width = `${s.w * ctx.z}px`;
		sh.el.style.height = `${s.h * ctx.z}px`;
		Object.assign(sh.inner.style, {
			width: `${sh.w * ctx.z}px`,
			height: `${sh.h * ctx.z}px`,
			left: `${((s.w - sh.w) * ctx.z) / 2}px`,
			top: `${((s.h - sh.h) * ctx.z) / 2}px`,
			transform: sh.rot ? `rotate(${sh.rot}deg)` : "",
		});
		sh.inner.style.setProperty("--z", String(ctx.z));
		sh.words.style.setProperty("--total-scale-factor", String(ctx.z));
		sh.words.style.setProperty("--scale-factor", String(ctx.z));
	}
	drawSoon(ctx);
}

// How large the app is shown on the screen (view.scale): above 1 on a canvas zoomed in. A page is
// drawn at the zoom times this times the screen's pixel density, so it stays sharp on a canvas
// zoomed in, and is drawn smaller on one zoomed out; up to a limit, so one page never holds more
// than 16 million pixels.
let shown = 1;
const MOST_PIXELS = 16_000_000;
/** The view's scale changed: the pages near the window are drawn again at the new resolution. */
export function setShown(ctx: Ctx, scale: number): void {
	const next = Number.isFinite(scale) && scale > 0 ? scale : 1;
	if (next === shown) return;
	shown = next;
	drawSoon(ctx);
}
/** The resolution a page is drawn at for this zoom. */
function sharpness(ctx: Ctx, sh: Sheet): number {
	const wanted = ctx.z * shown * (globalThis.devicePixelRatio || 1);
	const most = Math.sqrt(MOST_PIXELS / Math.max(1, sh.w * sh.h));
	return Math.max(0.25, Math.min(wanted, most));
}

const timers = new WeakMap<Ctx, ReturnType<typeof setTimeout>>();
export function drawSoon(ctx: Ctx): void {
	clearTimeout(timers.get(ctx));
	timers.set(ctx, setTimeout(() => void drawNear(ctx), 80));
}

/** Draws the pages near the window, at this zoom: only those, so a long PDF stays light (D.13). */
export async function drawNear(ctx: Ctx): Promise<void> {
	const top = ctx.scroller.scrollTop - ctx.scroller.clientHeight;
	const bottom = ctx.scroller.scrollTop + ctx.scroller.clientHeight * 2;
	const jobs: Promise<void>[] = [];
	// pages far from the window give their drawing back, so a PDF of hundreds of pages stays light (D.13);
	// asleep (its window minimized, or off the screen), every page but the ones in the window does
	const reach = ctx.zimmo.view.awake ? 2 : 0;
	const farTop = ctx.scroller.scrollTop - ctx.scroller.clientHeight * reach;
	const farBottom = ctx.scroller.scrollTop + ctx.scroller.clientHeight * (1 + reach);
	for (const sh of ctx.sheets.values()) {
		const near = sh.el.offsetTop + sh.el.offsetHeight >= top && sh.el.offsetTop <= bottom;
		const far = sh.el.offsetTop + sh.el.offsetHeight < farTop || sh.el.offsetTop > farBottom;
		if (far && (sh.drawn || sh.task)) {
			sh.task?.cancel();
			sh.task = null;
			const blank = document.createElement("canvas");
			blank.width = blank.height = 0;
			sh.canvas.replaceWith(blank);
			sh.canvas = blank;
			sh.drawn = 0;
		}
		if (!near || (far && !ctx.zimmo.view.awake) || sh.drawn === sharpness(ctx, sh)) continue;
		jobs.push(draw(ctx, sh));
	}
	await Promise.all(jobs);
}

/** Draws one page and lays its words over it. */
export async function draw(ctx: Ctx, sh: Sheet): Promise<void> {
	const sharp = sharpness(ctx, sh);
	sh.task?.cancel();
	const viewport = sh.info.page.getViewport({ scale: sharp, rotation: 0 });
	const canvas = document.createElement("canvas");
	canvas.width = Math.ceil(viewport.width);
	canvas.height = Math.ceil(viewport.height);
	const task = sh.info.page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE });
	sh.task = task;
	try {
		await task.promise;
	} catch {
		return;
	}
	if (sh.task !== task) return;
	canvas.dataset.drawn = "";
	sh.canvas.replaceWith(canvas);
	sh.canvas = canvas;
	sh.drawn = sharp;
	await words(sh);
}

/**
 * Lays the page's words over it, once, whether or not the page is drawn yet: the words follow the
 * zoom by themselves (--total-scale-factor), so they are not made again when the drawing is.
 */
export function words(sh: Sheet): Promise<void> {
	return (sh.wordsReady ??= (async () => {
		const layer = new TextLayer({ textContentSource: sh.info.page.streamTextContent(), container: sh.words, viewport: sh.info.page.getViewport({ scale: 1, rotation: 0 }) });
		await layer.render().catch(() => undefined);
		sh.text = layer;
		sh.textMap = null;
	})());
}

/** The zoom a number or a fit; `anchor` is the point that stays where it is. */
export function setZoom(ctx: Ctx, wanted: number | "width" | "page", anchor?: { x: number; y: number }): void {
	let z: number;
	let mode: Ctx["mode"] = "custom";
	if (wanted === "width" || wanted === "page") {
		mode = wanted;
		z = fitZoom(ctx, wanted);
	} else z = Math.max(0.25, Math.min(5, wanted));
	const sc = ctx.scroller;
	const rect = sc.getBoundingClientRect();
	const ax = anchor ? anchor.x - rect.left : sc.clientWidth / 2;
	const ay = anchor ? anchor.y - rect.top : sc.clientHeight / 2;
	const fx = (sc.scrollLeft + ax) / ctx.z;
	const fy = (sc.scrollTop + ay) / ctx.z;
	const pos = ctx.pos;
	ctx.z = z;
	ctx.mode = mode;
	place(ctx);
	if (mode === "page") goTo(ctx, pos, 0, true);
	else {
		sc.scrollLeft = fx * z - ax;
		sc.scrollTop = fy * z - ay;
	}
	ctx.changed("zoom");
}

/** Fits again after the window or the side panel changed size. */
export function refit(ctx: Ctx): void {
	if (ctx.mode === "custom") return;
	const z = fitZoom(ctx, ctx.mode);
	if (Math.abs(z - ctx.z) < 0.001) return;
	ctx.z = z;
	place(ctx);
	ctx.changed("zoom");
}

/** Scrolls to a page (1 is the first as they now stand) and a place on it, in points from its top. */
export function goTo(ctx: Ctx, pos: number, y = 0, instant = false): void {
	const info = ctx.pages[pos - 1];
	const sh = info && ctx.sheets.get(info.obj);
	if (!sh) return;
	const top = sh.el.offsetTop - PAD + Math.max(0, y * ctx.z - 48);
	ctx.scroller.scrollTo({ top, behavior: instant ? "instant" : "smooth" });
	ctx.pos = pos;
	ctx.changed("page");
}

/** The page being read: the one under a line a third of the way down the window. */
export function currentPos(ctx: Ctx): number {
	const mid = ctx.scroller.scrollTop + ctx.scroller.clientHeight * 0.35;
	let best = 1;
	for (const sh of ctx.sheets.values()) if (sh.el.offsetTop <= mid) best = Math.max(best, Number(sh.el.dataset.pos));
	return Math.min(best, ctx.pages.length);
}

export function sheetAt(ctx: Ctx, cx: number, cy: number): Sheet | null {
	for (const sh of ctx.sheets.values()) {
		const b = sh.el.getBoundingClientRect();
		if (cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom) return sh;
	}
	return null;
}

/** A point on the screen in the page's own points, as the page stands unturned. */
export function toPage(ctx: Ctx, sh: Sheet, cx: number, cy: number): { x: number; y: number } {
	const b = sh.el.getBoundingClientRect();
	let dx = cx - (b.left + b.width / 2);
	let dy = cy - (b.top + b.height / 2);
	const a = (-sh.rot * Math.PI) / 180;
	[dx, dy] = [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)];
	return { x: dx / ctx.z + sh.w / 2, y: dy / ctx.z + sh.h / 2 };
}

/** A box on the screen (a word's) in the page's points. */
export function rectToPage(ctx: Ctx, sh: Sheet, r: DOMRect): { x: number; y: number; w: number; h: number } {
	const pts = [
		[r.left, r.top],
		[r.right, r.top],
		[r.left, r.bottom],
		[r.right, r.bottom],
	].map(([x, y]) => toPage(ctx, sh, x!, y!));
	const xs = pts.map((p) => p.x);
	const ys = pts.map((p) => p.y);
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** A box of a page on the screen, through its turn. */
export function rectOnScreen(ctx: Ctx, sh: Sheet, b: { x: number; y: number; w: number; h: number }): { left: number; right: number; top: number; bottom: number } {
	const sb = sh.el.getBoundingClientRect();
	const a = (sh.rot * Math.PI) / 180;
	const pts = [
		[b.x, b.y],
		[b.x + b.w, b.y],
		[b.x, b.y + b.h],
		[b.x + b.w, b.y + b.h],
	].map(([x, y]) => {
		const dx = (x! - sh.w / 2) * ctx.z;
		const dy = (y! - sh.h / 2) * ctx.z;
		return [sb.left + sb.width / 2 + dx * Math.cos(a) - dy * Math.sin(a), sb.top + sb.height / 2 + dx * Math.sin(a) + dy * Math.cos(a)];
	});
	const xs = pts.map((p) => p[0]!);
	const ys = pts.map((p) => p[1]!);
	return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}
