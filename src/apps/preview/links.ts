// What the PDF itself carries besides its words: its links (inside it, or out to the web), its form
// fields as fields of the page, filled into the state, and the annotations it came with, which are
// drawn as marks and picked up as marks (D.13): a press takes the annotation away and puts a mark
// like it in its place, in one change.

import type { Ctx, Sheet } from "./view.ts";
import { goTo } from "./view.ts";
import type { Box, Kind, Mark } from "./model.ts";

/** pdf.js's account of one annotation: the parts read here. */
export interface Annot {
	id: string;
	subtype: string;
	rect: number[];
	url?: string;
	dest?: unknown;
	fieldName?: string;
	fieldType?: string;
	fieldValue?: unknown;
	checkBox?: boolean;
	exportValue?: string;
	readOnly?: boolean;
	color?: Uint8ClampedArray | number[] | null;
	quadPoints?: Float32Array | number[] | null;
	inkLists?: (Float32Array | number[])[];
	lineCoordinates?: number[];
	titleObj?: { str: string };
	contentsObj?: { str: string };
	borderStyle?: { width?: number };
}

const annots = new WeakMap<Ctx, Map<number, Annot[]>>();
const reading = new WeakMap<Ctx, Promise<void>>();

/** Every page's annotations, read from the engine; a PDF's first page shows before they are all read. */
export function readAnnotations(ctx: Ctx): Promise<void> {
	const read = (async () => {
		const found = await Promise.all(ctx.pages.map((info) => info.page.getAnnotations().catch(() => [])));
		annots.set(ctx, new Map(ctx.pages.map((info, i) => [info.obj, found[i] as unknown as Annot[]])));
	})();
	reading.set(ctx, read);
	return read;
}
/** Resolves once the annotations are read: what the form's fields and the PDF's own marks wait for. */
export const annotationsRead = (ctx: Ctx): Promise<void> => reading.get(ctx) ?? Promise.resolve();
export const annotationsOf = (ctx: Ctx, obj: number): Annot[] => annots.get(ctx)?.get(obj) ?? [];

/** A box of the PDF (x1, y1, x2, y2, y upward) as a box of the page from its top left. */
function boxOf(ctx: Ctx, obj: number, rect: number[]): Box {
	const view = ctx.pages.find((p) => p.obj === obj)?.page.view ?? [0, 0, 612, 792];
	const [x1, y1, x2, y2] = [rect[0] ?? 0, rect[1] ?? 0, rect[2] ?? 0, rect[3] ?? 0];
	return { x: Math.min(x1, x2) - view[0]!, y: view[3]! - Math.max(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

const hex = (c: Annot["color"]): string => (c && c.length >= 3 ? `#${[...c].slice(0, 3).map((v) => Math.round(Number(v)).toString(16).padStart(2, "0")).join("")}` : "#f5c400");
const KINDS: Record<string, Kind> = { Highlight: "highlight", Underline: "underline", StrikeOut: "strike", Square: "box", Circle: "oval", Ink: "pen", Line: "line", FreeText: "text", Text: "note" };

/** The annotations the PDF came with that Preview draws and picks up, as marks, less those taken away. */
export function cameWith(ctx: Ctx, obj?: number): Mark[] {
	const out: Mark[] = [];
	for (const info of ctx.pages) {
		if (obj !== undefined && info.obj !== obj) continue;
		for (const a of annotationsOf(ctx, info.obj)) {
			const kind = KINDS[a.subtype];
			const ref = a.id.replace(/R$/, "");
			if (!kind || ctx.state.gone?.[ref]) continue;
			const view = info.page.view;
			const pt = (x: number, y: number) => [x - view[0]!, view[3]! - y];
			const mark: Mark = { id: `pdf:${ref}`, page: info.obj, kind, color: hex(a.color), from: ref, caller: { kind: "pdf", name: a.titleObj?.str || "In the PDF" }, time: 0 };
			if (a.contentsObj?.str) mark.comment = a.contentsObj.str;
			if (a.borderStyle?.width) mark.width = a.borderStyle.width;
			if (kind === "highlight" || kind === "underline" || kind === "strike") {
				const q = [...(a.quadPoints ?? [])];
				const rects: Box[] = [];
				for (let i = 0; i + 7 < q.length; i += 8) {
					const xs = [q[i]!, q[i + 2]!, q[i + 4]!, q[i + 6]!];
					const ys = [q[i + 1]!, q[i + 3]!, q[i + 5]!, q[i + 7]!];
					rects.push(boxOf(ctx, info.obj, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]));
				}
				mark.rects = rects.length ? rects : [boxOf(ctx, info.obj, a.rect)];
			} else if (kind === "pen") mark.points = (a.inkLists ?? []).map((s) => [...s].flatMap((v, i, all) => (i % 2 ? [] : pt(v, all[i + 1]!))));
			else if (kind === "line") {
				const l = a.lineCoordinates ?? [];
				mark.points = [[...pt(l[0] ?? 0, l[1] ?? 0), ...pt(l[2] ?? 0, l[3] ?? 0)]];
			} else {
				mark.box = boxOf(ctx, info.obj, a.rect);
				if (kind === "text") mark.text = a.contentsObj?.str ?? "";
			}
			out.push(mark);
		}
	}
	return out;
}

/** Links and form fields as parts of the page. */
export function fillSheet(ctx: Ctx, sh: Sheet, sig: AbortSignal): void {
	sh.html.querySelectorAll(".p-link, .p-field").forEach((el) => el.remove());
	for (const a of annotationsOf(ctx, sh.obj)) {
		const b = boxOf(ctx, sh.obj, a.rect);
		const at = { left: `${(b.x / sh.w) * 100}%`, top: `${(b.y / sh.h) * 100}%`, width: `${(b.w / sh.w) * 100}%`, height: `${(b.h / sh.h) * 100}%` };
		if (a.subtype === "Link" && (a.url || a.dest)) {
			const link = document.createElement("a");
			link.className = "p-link";
			Object.assign(link.style, at);
			if (a.url) {
				link.href = a.url;
				link.target = "_blank";
				link.rel = "noopener";
				link.title = a.url;
			} else {
				link.href = "#";
				link.title = "Go to the place it names";
				link.addEventListener("click", (event) => (event.preventDefault(), void follow(ctx, a.dest)), { signal: sig });
			}
			sh.html.append(link);
		} else if (a.subtype === "Widget" && a.fieldName && (a.fieldType === "Tx" || (a.fieldType === "Btn" && a.checkBox))) {
			const field = document.createElement("input");
			field.className = "p-field";
			field.dataset.field = a.fieldName;
			field.setAttribute("aria-label", a.fieldName);
			field.disabled = a.readOnly === true;
			Object.assign(field.style, at);
			if (a.fieldType === "Btn") {
				field.type = "checkbox";
				field.addEventListener("change", () => void ctx.change({ fields: { [a.fieldName!]: field.checked } }, { summary: "Form filled" }), { signal: sig });
			} else field.addEventListener("change", () => void ctx.change({ fields: { [a.fieldName!]: field.value } }, { summary: "Form filled" }), { signal: sig });
			sh.html.append(field);
		}
	}
	showFields(ctx, sh);
}

/** The fields' values as the state holds them now. */
export function showFields(ctx: Ctx, sh: Sheet): void {
	for (const field of sh.html.querySelectorAll<HTMLInputElement>(".p-field")) {
		const a = annotationsOf(ctx, sh.obj).find((x) => x.fieldName === field.dataset.field);
		const value = ctx.state.fields?.[field.dataset.field!] ?? (a?.fieldValue as string | boolean | undefined) ?? "";
		if (field.type === "checkbox") field.checked = value === true || (typeof value === "string" && value !== "" && value !== "Off");
		else if (document.activeElement !== field && field.value !== String(value)) field.value = String(value);
	}
}

/** Every form field the PDF has, with its value now. */
export function fieldsOf(ctx: Ctx): Record<string, string | boolean> {
	const out: Record<string, string | boolean> = {};
	for (const info of ctx.pages)
		for (const a of annotationsOf(ctx, info.obj))
			if (a.subtype === "Widget" && a.fieldName && (a.fieldType === "Tx" || a.fieldType === "Btn")) out[a.fieldName] = ctx.state.fields?.[a.fieldName] ?? (a.fieldValue as string | boolean | undefined) ?? "";
	return out;
}

async function follow(ctx: Ctx, dest: unknown): Promise<void> {
	const pdf = ctx.pdf;
	const target = (typeof dest === "string" ? await pdf.getDestination(dest) : dest) as unknown[] | null;
	if (!target?.[0]) return;
	const index = await pdf.getPageIndex(target[0] as never);
	const info = ctx.pages[index];
	const top = typeof target[3] === "number" ? target[3] : null;
	goTo(ctx, index + 1, info && top !== null ? Math.max(0, info.page.view[3]! - top) : 0);
}
