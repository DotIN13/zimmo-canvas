// The pages themselves: turned, removed, moved, added (D.13). A turn is one entry in the file's
// history, written as /Rotate in the update. Removing, moving and adding rewrite the PDF: the
// page reads the PDF as it came, changes it with pdf-lib, and hands the core the new bytes
// (pdf.rebase); the old file is kept as a version. Pages keep their own numbers inside the PDF
// through this, so the marks on a page that moved are still on it. This is the one change that
// alters the PDF as it came: a signature it carries no longer holds, so the first one asks.

import type { PDFDocument } from "@cantoo/pdf-lib";
import { askFirst, notice } from "../shared/panels.ts";
import { marksOf, newId, type Change, type Mark } from "./model.ts";
import type { Ctx } from "./view.ts";

/** pdf-lib is large and only wanted when pages change: fetched then. */
const lib = () => import("@cantoo/pdf-lib");

/** A turn's change: pages (counted as they stand) a quarter more, +90 clockwise. */
export function turnChange(ctx: Ctx, positions: number[], by: number): Change {
	const turns: Record<string, number | null> = {};
	for (const n of positions) {
		const info = ctx.pages[n - 1];
		if (!info) throw new Error(`There is no page ${n}: the PDF has ${ctx.pages.length}.`);
		const next = ((((ctx.state.turns?.[String(info.obj)] ?? 0) + by) % 360) + 360) % 360;
		turns[String(info.obj)] = next || null;
	}
	return { turns };
}

/** Where pages that are moved land: before page `before` as asked, counted once they are out. */
export function landing(going: number[], before: number, count: number): number {
	return Math.max(0, Math.min(count - going.length, before - 1 - going.filter((n) => n < before).length));
}

/** Removes pages from a pdf-lib document (1 is the first). */
export function removeFrom(doc: PDFDocument, positions: number[]): void {
	for (const n of [...new Set(positions)].sort((a, b) => b - a)) doc.removePage(n - 1);
}

/** Moves pages so they stand before page `before`, keeping each page's own object (its number, so its marks). */
export function moveIn(doc: PDFDocument, positions: number[], before: number): void {
	const going = [...new Set(positions)].sort((a, b) => a - b);
	const pages = doc.getPages();
	const taken = going.map((n) => pages[n - 1]!);
	const at = landing(going, before, pages.length);
	for (const n of [...going].reverse()) doc.removePage(n - 1);
	// taking a page out also drops its object: it is put back before the page is, so the page that returns is the same page
	for (const page of taken) doc.context.assign(page.ref, page.node);
	taken.forEach((page, i) => doc.insertPage(at + i, page));
}

/** Adds a blank page before page `before`, the size of the page beside it. */
export function blankIn(doc: PDFDocument, before: number): void {
	const at = Math.max(0, Math.min(doc.getPageCount(), before - 1));
	const beside = doc.getPages()[Math.max(0, at - 1)];
	const size = beside ? beside.getSize() : { width: 612, height: 792 };
	doc.insertPage(at, [size.width, size.height]);
}

/**
 * Puts pages of another PDF (0 is its first) before page `before` of this one; this one's pages keep
 * their numbers. Answers each added page's own number in the other PDF and the number it has here,
 * so the marks the other PDF has on it can follow it. The form fields on the added pages join this
 * PDF's form.
 */
export async function insertFrom(doc: PDFDocument, other: PDFDocument, chosen: number[], before: number): Promise<Map<number, number>> {
	const { PDFName, PDFDict, PDFArray, PDFRef } = await lib();
	const at = Math.max(0, Math.min(doc.getPageCount(), before - 1));
	const theirs = other.getPages();
	const copied = await doc.copyPages(other, chosen);
	const moved = new Map<number, number>();
	copied.forEach((page, i) => {
		doc.insertPage(at + i, page);
		moved.set(theirs[chosen[i]!]!.ref.objectNumber, page.ref.objectNumber);
		// a widget's field, the topmost of its parents, is listed in this PDF's form
		const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
		for (let k = 0; annots && k < annots.size(); k++) {
			const ref = annots.get(k);
			let field = ref instanceof PDFRef ? ref : undefined;
			let dict = field ? doc.context.lookupMaybe(field, PDFDict) : undefined;
			if (!dict || dict.get(PDFName.of("Subtype"))?.toString() !== "/Widget") continue;
			for (let depth = 0; depth < 16; depth++) {
				const parent = dict.get(PDFName.of("Parent"));
				if (!(parent instanceof PDFRef)) break;
				field = parent;
				dict = doc.context.lookupMaybe(parent, PDFDict);
				if (!dict) break;
			}
			const form = doc.catalog.getOrCreateAcroForm();
			if (field && !form.getAllFields().some(([, r]) => r === field)) form.addField(field);
		}
	});
	return moved;
}

/**
 * Puts a PDF's pages in an order of their own numbers (D.13: the opposite of a page change). Pages
 * not in the order are taken out; pages missing from it are brought back from `source` (the PDF as
 * it was) under the same numbers, so the marks on them are on them again; the rest are moved. Answers
 * any page that had to take another number, old to new.
 */
export async function arrange(doc: PDFDocument, source: PDFDocument | null, order: number[]): Promise<Map<number, number>> {
	const { PDFRef, PDFPage } = await lib();
	const renumbered = new Map<number, number>();
	const here = () => doc.getPages().map((p) => p.ref.objectNumber);
	for (let i = doc.getPageCount() - 1; i >= 0; i--) if (!order.includes(here()[i]!)) doc.removePage(i);
	const sourceNumbers = source?.getPages().map((p) => p.ref.objectNumber) ?? [];
	for (const obj of order) {
		if (here().includes(obj)) continue;
		const index = sourceNumbers.indexOf(obj);
		if (!source || index < 0) throw new Error(`Page ${obj} is in neither the PDF nor the version it is put back from.`);
		const [copied] = await doc.copyPages(source, [index]);
		const ref = PDFRef.of(obj);
		if (!doc.context.lookup(ref)) {
			// the page comes back under its own number: its marks name it
			doc.context.assign(ref, copied!.node);
			doc.context.delete(copied!.ref);
			doc.addPage(PDFPage.of(copied!.node, ref, doc));
		} else {
			doc.addPage(copied!);
			renumbered.set(obj, copied!.ref.objectNumber);
		}
	}
	const wanted = order.map((obj) => renumbered.get(obj) ?? obj);
	if (here().join() !== wanted.join()) {
		const pages = new Map(doc.getPages().map((p) => [p.ref.objectNumber, p]));
		for (let i = doc.getPageCount() - 1; i >= 0; i--) doc.removePage(i);
		wanted.forEach((obj, i) => {
			const page = pages.get(obj)!;
			// taking a page out drops its object: it is put back before the page is
			doc.context.assign(page.ref, page.node);
			doc.insertPage(i, page);
		});
	}
	return renumbered;
}

/** The marks and values another PDF had on pages added here, under this PDF's numbers and new ids. */
export function carriedChange(carried: Carried | undefined, moved: Map<number, number>): Change | null {
	if (!carried) return null;
	const marks: Record<string, Mark> = {};
	let n = 0;
	for (const mark of carried.marks) {
		const page = moved.get(mark.page);
		if (page === undefined) continue;
		const id = `${newId()}${(n++).toString(36)}`;
		// a new id, on the page it came with; its kind, colour, comment, maker and time are its own
		marks[id] = { ...structuredClone(mark), id, page, from: undefined };
		delete marks[id]!.from;
	}
	const fields: Record<string, string | boolean> = {};
	for (const [obj, names] of carried.fieldsOn) if (moved.has(obj)) for (const name of names) if (name in carried.fields) fields[name] = carried.fields[name]!;
	return { ...(Object.keys(marks).length ? { marks } : {}), ...(Object.keys(fields).length ? { fields } : {}) };
}

/** The change that takes back a change made from nothing: each entry it set taken away. */
function inverseOf(change: Change): Change {
	const out: Change = {};
	if (change.marks) out.marks = Object.fromEntries(Object.keys(change.marks).map((id) => [id, null]));
	if (change.fields) out.fields = Object.fromEntries(Object.keys(change.fields).map((name) => [name, null]));
	return out;
}

export function toBase64(bytes: Uint8Array): string {
	let out = "";
	for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(out);
}

export interface PageEdits {
	turn(positions: number[], by: number): Promise<void>;
	remove(positions: number[]): Promise<void>;
	move(positions: number[], before: number): Promise<void>;
	blank(before: number): Promise<void>;
	/** Adds pages of another PDF (its bytes; 0 is its first page) before page `before`, with what that PDF has put on them. */
	insert(bytes: Uint8Array, chosen: number[], before: number, name: string, carried?: Carried): Promise<void>;
	/** Undoes or redoes a page change: the pages put as they were, or as it made them, and nothing else. */
	replay(step: PageStep, back: boolean): Promise<void>;
	readonly busy: boolean;
}

/** What another PDF has put on pages that are added: its marks and form values, by its own page numbers. */
export interface Carried {
	marks: Mark[];
	fields: Record<string, string | boolean>;
	/** The fields on each of its pages, by its own page number. */
	fieldsOn: Map<number, string[]>;
}

/** One page change as Undo keeps it: the pages before and after, the PDF's bytes each time, and the marks that went or came with it. */
export interface PageStep {
	kind: "pages";
	what: string;
	beforeOrder: number[];
	afterOrder: number[];
	beforeBytes: Uint8Array;
	afterBytes: Uint8Array;
	/** The marks that were on pages taken out, put back by Undo. */
	marksGone: Record<string, Mark>;
	/** The marks and values that came with added pages, taken away by Undo. */
	marksCame: Change;
}

/**
 * `base` reads the PDF as it came; `reload` opens it again after a rewrite; `kept` is told the
 * version the old file was kept as, for Undo. `agent` says whether an agent asked: the question
 * before a signed PDF's first page change is still the person's.
 */
export function makePageEdits(ctx: Ctx, base: () => Promise<Uint8Array>, reload: () => Promise<void>, kept: (step: PageStep) => void): PageEdits {
	let working = false;
	let asked = false;

	/** Rewrites the pages: `edit` changes the PDF; `after` makes the change of marks that follows it, once the new pages are read. */
	async function rewrite(what: string, edit: (doc: PDFDocument) => void | Promise<void>, marksGone: string[] = [], after?: () => Change | null): Promise<void> {
		if (working) throw new Error("The pages are being changed: try again in a moment.");
		if (ctx.locked) throw new Error("This PDF is locked: its pages cannot be changed here. Marks still work.");
		if (ctx.signed && !asked) {
			const yes = await askFirst({ title: "Change the pages of a signed PDF?", words: `${ctx.title} carries a signature. Changing its pages rewrites the PDF, and that signature will no longer hold. Marks, fields and turns do not touch it.`, action: "Change the pages", danger: true });
			if (!yes) throw new Error("The PDF's signature was kept: its pages were not changed.");
			asked = true;
		}
		working = true;
		notice(what);
		try {
			const { PDFDocument } = await lib();
			const beforeBytes = await base();
			const beforeOrder = ctx.pages.map((p) => p.obj);
			const doc = await PDFDocument.load(beforeBytes, { updateMetadata: false });
			await edit(doc);
			const afterOrder = doc.getPages().map((p) => p.ref.objectNumber);
			const bytes = await doc.save({ useObjectStreams: false });
			// the marks on pages that go, taken away in the same breath, so Undo brings both back
			const gone: Record<string, Mark> = {};
			if (marksGone.length) {
				const change: Change = { marks: {} };
				for (const id of marksGone) {
					change.marks![id] = null;
					gone[id] = ctx.state.marks![id]!;
				}
				await ctx.change(change, { summary: "Marks on removed pages", undoable: false });
			}
			await ctx.zimmo.call("pdf.rebase", { url: ctx.file, bytes: toBase64(bytes) });
			await reload();
			const came = after?.() ?? {};
			if (Object.keys(came).length) await ctx.change(came, { summary: "Marks of the added pages", undoable: false });
			kept({ kind: "pages", what, beforeOrder, afterOrder, beforeBytes, afterBytes: bytes, marksGone: gone, marksCame: came });
		} finally {
			working = false;
		}
	}

	const objOf = (n: number) => {
		const info = ctx.pages[n - 1];
		if (!info) throw new Error(`There is no page ${n}: the PDF has ${ctx.pages.length}.`);
		return info.obj;
	};

	return {
		get busy() {
			return working;
		},
		async turn(positions, by) {
			await ctx.change(turnChange(ctx, positions, by), { summary: positions.length > 1 ? "Pages turned" : "Page turned" });
		},
		async remove(positions) {
			const unique = [...new Set(positions)];
			const objs = new Set(unique.map(objOf));
			if (objs.size >= ctx.pages.length) throw new Error("A PDF keeps one page at least.");
			const gone = marksOf(ctx.state).filter((m) => objs.has(m.page)).map((m) => m.id);
			await rewrite(unique.length > 1 ? `Removing ${unique.length} pages` : "Removing the page", (doc) => removeFrom(doc, unique), gone);
		},
		async move(positions, before) {
			const going = [...new Set(positions)].sort((a, b) => a - b);
			going.forEach(objOf);
			if (going.every((n, i) => n === going[0]! + i) && before >= going[0]! && before <= going.at(-1)! + 1) return;
			await rewrite(going.length > 1 ? `Moving ${going.length} pages` : "Moving the page", (doc) => moveIn(doc, going, before));
		},
		async blank(before) {
			await rewrite("Adding a page", (doc) => blankIn(doc, before));
		},
		async insert(bytes, chosen, before, name, carried) {
			if (!chosen.length) throw new Error("Choose at least one page to add.");
			const { PDFDocument } = await lib();
			let other: PDFDocument;
			try {
				other = await PDFDocument.load(bytes, { updateMetadata: false });
			} catch (error) {
				throw new Error(/encrypt/i.test(String(error)) ? `${name} is locked: its pages cannot be added.` : `${name} could not be read as a PDF.`);
			}
			let moved = new Map<number, number>();
			await rewrite(
				chosen.length > 1 ? `Adding ${chosen.length} pages of ${name}` : `Adding a page of ${name}`,
				async (doc) => void (moved = await insertFrom(doc, other, chosen, before)),
				[],
				() => carriedChange(carried, moved),
			);
		},
		async replay(step, back) {
			if (working) throw new Error("The pages are being changed: try again in a moment.");
			working = true;
			try {
				const { PDFDocument } = await lib();
				const doc = await PDFDocument.load(await base(), { updateMetadata: false });
				const source = await PDFDocument.load(back ? step.beforeBytes : step.afterBytes, { updateMetadata: false });
				const renumbered = await arrange(doc, source, back ? step.beforeOrder : step.afterOrder);
				const bytes = await doc.save({ useObjectStreams: false });
				// the marks the change took with it: back with the pages, or away again
				const marks: Change["marks"] = {};
				for (const [id, mark] of Object.entries(step.marksGone)) marks[id] = back ? { ...mark, page: renumbered.get(mark.page) ?? mark.page } : null;
				const came = back ? inverseOf(step.marksCame) : step.marksCame;
				if (!back) for (const id of Object.keys(step.marksGone)) if (!ctx.state.marks?.[id]) delete marks[id];
				await ctx.zimmo.call("pdf.rebase", { url: ctx.file, bytes: toBase64(bytes) });
				await reload();
				const change: Change = { ...came, marks: { ...(came.marks ?? {}), ...marks } };
				if (Object.keys(change.marks ?? {}).length || change.fields) await ctx.change(change, { summary: back ? `Undo: ${step.what}` : step.what, undoable: false });
			} finally {
				working = false;
			}
		},
	};
}
