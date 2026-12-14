// Adding another PDF's pages (3.19): a PDF dropped on the small pictures, or one picked from the
// library in this sheet. The sheet shows its pages to choose from, all chosen at first, and where
// they go: before which page. The pages are then added by pages.ts, which keeps the old file as a
// version first; the marks on the pages already there stay on them.

import { AnnotationMode } from "pdfjs-dist";
import type { Bridge } from "../shared/app.ts";
import { h } from "../shared/dom.ts";
import { attempt, notice } from "../shared/panels.ts";
import { open as openPdf } from "./engine.ts";
import { pdfsUnder } from "./library.ts";
import type { PdfState } from "./model.ts";
import type { Carried } from "./pages.ts";

interface Picked {
	name: string;
	bytes: Uint8Array;
	/** Its URL, when it was picked from the library: what is put on it is read from its history. */
	url?: string;
}

/**
 * A PDF as it came and what its file's line says was put on it (D.13), for a file dropped here that
 * has no history in this deck. A line sealed for a locked PDF, or one whose lengths do not match, is
 * no line: the file is then a PDF as it came.
 */
export function lifted(bytes: Uint8Array): { base: Uint8Array; state: PdfState } {
	const tail = new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, bytes.length - 4_000_000)));
	const at = tail.lastIndexOf("\n%ZIMMO-MARKS ");
	if (at < 0) return { base: bytes, state: {} };
	const offset = bytes.length - tail.length + at;
	const line = tail.slice(at + 14, tail.indexOf("\n", at + 14));
	const [version, baseLength, whole, packed] = line.split(" ");
	if (version !== "1" || Number(baseLength) !== offset || Number(whole) !== bytes.length || !packed) return { base: bytes, state: {} };
	try {
		const state = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(packed), (c) => c.charCodeAt(0)))) as PdfState;
		return { base: bytes.subarray(0, offset), state };
	} catch {
		return { base: bytes, state: {} };
	}
}

/** Asks which PDF, which of its pages and before which page; answers what to add, or null. */
export function askPages(zimmo: Bridge, file: File | null, count: number, before: number, self: string): Promise<{ picked: Picked; chosen: number[]; before: number; carried: Carried } | null> {
	return new Promise((resolve) => {
		const body = h("div", { class: "p-adding-body" });
		const done = (answer: { picked: Picked; chosen: number[]; before: number; carried: Carried } | null) => (veil.remove(), document.removeEventListener("keydown", onKey, true), resolve(answer));
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), done(null));
		const veil = h("div", { class: "a-veil", onclick: (e: MouseEvent) => e.target === veil && done(null) }, h("div", { class: "z-panel a-ask z-pop p-adding", role: "dialog", "aria-label": "Add pages of a PDF" }, h("h2", null, "Add pages of a PDF"), body));
		document.addEventListener("keydown", onKey, true);
		document.body.append(veil);

		const choose = async (given: Picked) => {
			body.replaceChildren(h("p", { class: "a-hint" }, `Reading ${given.name}…`));
			// what the other PDF has put on its pages comes with them: its history here, else its file's own line
			let state: PdfState;
			let picked = given;
			if (given.url) state = (((await zimmo.call("pdf.open", { url: given.url }).catch(() => null)) as { state?: PdfState } | null)?.state ?? {});
			else {
				const read = lifted(given.bytes);
				state = read.state;
				picked = { ...given, bytes: read.base };
			}
			let pdf;
			try {
				pdf = (await openPdf(picked.bytes.slice(), async () => null)).pdf;
			} catch {
				body.replaceChildren(h("p", { class: "a-error" }, `${picked.name} cannot be read, or asks for a password.`));
				return;
			}
			const fieldsOn = new Map<number, string[]>();
			for (let i = 1; i <= pdf.numPages; i++) {
				const page = await pdf.getPage(i);
				const names = ((await page.getAnnotations().catch(() => [])) as { subtype?: string; fieldName?: string }[]).filter((a) => a.subtype === "Widget" && a.fieldName).map((a) => a.fieldName!);
				fieldsOn.set(page.ref?.num ?? i, names);
			}
			const carried: Carried = { marks: Object.values(state.marks ?? {}), fields: state.fields ?? {}, fieldsOn };
			const boxes: HTMLInputElement[] = [];
			const grid = h("div", { class: "p-adding-pages" });
			for (let i = 1; i <= pdf.numPages; i++) {
				const box = h("input", { type: "checkbox", checked: true, "aria-label": `Page ${i}` });
				boxes.push(box);
				const canvas = document.createElement("canvas");
				grid.append(h("label", { class: "p-adding-page" }, canvas, h("span", null, box, ` ${i}`)));
				void pdf.getPage(i).then((page) => {
					const viewport = page.getViewport({ scale: 0.25, rotation: 0 });
					canvas.width = Math.ceil(viewport.width);
					canvas.height = Math.ceil(viewport.height);
					return page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
				}).catch(() => undefined);
			}
			const where = h("select", { class: "z-select p-adding-before", "aria-label": "Before which page" }, [...Array(count + 1).keys()].map((i) => h("option", { value: String(i + 1), selected: i + 1 === before }, i === count ? "At the end" : `Before page ${i + 1}`)));
			body.replaceChildren(
				h("p", { class: "z-muted" }, `${picked.name}: ${pdf.numPages} ${pdf.numPages === 1 ? "page" : "pages"}. The PDF as it is now is kept as a version first.`),
				grid,
				h("div", { class: "a-ask-buttons" }, where, h("span", { class: "z-space" }), h("button", { class: "z-button", type: "button", onclick: () => done(null) }, "Cancel"), h("button", { class: "z-button z-button-primary", type: "button", onclick: () => {
					const chosen = boxes.map((b, i) => (b.checked ? i : -1)).filter((i) => i >= 0);
					if (!chosen.length) return notice("Choose at least one page");
					done({ picked, chosen, before: Number(where.value), carried });
				} }, "Add")),
			);
		};

		if (file) {
			void file.arrayBuffer().then((buffer) => choose({ name: file.name, bytes: new Uint8Array(buffer) }));
			return;
		}
		body.replaceChildren(h("p", { class: "a-hint" }, "Reading the library…"));
		void (async () => {
			const settings = (await zimmo.call("settings.read", {}).catch(() => ({}))) as { filesystem?: string[] };
			const found = [...(await pdfsUnder(zimmo, "assets")), ...(await Promise.all((settings.filesystem ?? []).map((p) => pdfsUnder(zimmo, p, 1)))).flat()].filter((f) => f.url !== self);
			if (!found.length) return void body.replaceChildren(h("p", { class: "a-hint" }, "No other PDF in the library. Drop one on the small pictures instead."));
			body.replaceChildren(
				h("div", { class: "p-adding-list" }, found.map((f) => h("button", { class: "a-item", type: "button", "data-url": f.url, onclick: () => void attempt((async () => {
					const opened = (await zimmo.call("pdf.open", { url: f.url })) as { base: string };
					const bytes = new Uint8Array(await (await fetch(opened.base, { cache: "no-store" })).arrayBuffer());
					await choose({ name: f.name, bytes, url: f.url });
				})()) }, h("span", { class: "a-item-words" }, h("b", null, f.name), h("span", null, f.where.replace(/^assets\/?/, "") || "assets"))))),
				h("div", { class: "a-ask-buttons" }, h("button", { class: "z-button", type: "button", onclick: () => done(null) }, "Cancel")),
			);
		})();
	});
}
