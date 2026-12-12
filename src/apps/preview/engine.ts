// The PDF engine: Mozilla's pdf.js, the one inside Firefox. It reads a PDF in a worker of its own,
// so a heavy file never holds the page, and draws pages and hands out their words, outline,
// links and annotations. The app's page is a same-origin frame, so the worker is an ordinary
// module worker, built with the page.

import { getDocument, GlobalWorkerOptions, PasswordResponses, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";

export type Pdf = PDFDocumentProxy;
export type Page = PDFPageProxy;

let started = false;
function start(): void {
	if (started) return;
	started = true;
	GlobalWorkerOptions.workerPort = new PdfWorker();
}

/**
 * Opens a PDF from its bytes. A locked PDF asks for its password through `password`, which is told
 * whether the last one was wrong and answers null to give up; the one that opened it is answered too.
 */
export async function open(data: Uint8Array | string, password: (wrong: boolean) => Promise<string | null>): Promise<{ pdf: Pdf; password: string | null }> {
	start();
	// forms are drawn and filled by this app's own fields, never by scripts inside the PDF
	// what pdf.js reads as it works, built beside the page (vite.config.ts): character maps, standard fonts, decoders
	const here = (part: string) => new URL(`pdfjs/${part}/`, new URL(".", location.href)).href;
	// by its address, a PDF is read in pieces as they are needed (HTTP ranges): a large one shows its first page at once
	const source = typeof data === "string" ? { url: data, rangeChunkSize: 1 << 18, disableAutoFetch: true } : { data };
	const task = getDocument({ ...source, enableXfa: false, cMapUrl: here("cmaps"), cMapPacked: true, standardFontDataUrl: here("standard_fonts"), wasmUrl: here("wasm"), iccUrl: here("iccs") });
	let given: string | null = null;
	return new Promise((resolve, reject) => {
		task.onPassword = (update: (password: string) => void, reason: number) => {
			void password(reason === PasswordResponses.INCORRECT_PASSWORD).then((answer) => {
				if (answer !== null) return update((given = answer));
				reject(Object.assign(new Error("No password was given"), { name: "PasswordException" }));
				void task.destroy();
			});
		};
		task.promise.then((pdf) => resolve({ pdf, password: given }), reject);
	});
}

/** One page as Preview reads it once: its own number in the PDF, its size in points as it stands unturned, its words and annotations. */
export interface PageInfo {
	obj: number;
	index: number;
	w: number;
	h: number;
	/** The PDF's own /Rotate. */
	rotate: number;
	page: Page;
}

export async function pagesOf(pdf: Pdf): Promise<PageInfo[]> {
	// asked all at once: the engine reads them together, which a long PDF read in pieces needs
	const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)));
	return pages.map((page, i) => {
		const view = page.getViewport({ scale: 1, rotation: 0 });
		return { obj: page.ref?.num ?? i + 1, index: i + 1, w: view.width, h: view.height, rotate: page.rotate, page };
	});
}

/** The PDF's own outline: each heading's title and the page's own number it goes to, with the place on it in points from the top. */
export async function outlineOf(pdf: Pdf, pages: PageInfo[]): Promise<{ title: string; obj: number | null; y: number | null }[]> {
	const out: { title: string; obj: number | null; y: number | null }[] = [];
	const walk = async (items: Awaited<ReturnType<Pdf["getOutline"]>> | null, depth: number) => {
		for (const item of items ?? []) {
			let obj: number | null = null;
			let y: number | null = null;
			try {
				const dest = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest;
				if (dest?.[0]) {
					const index = await pdf.getPageIndex(dest[0] as never);
					const info = pages[index];
					obj = info?.obj ?? null;
					const top = typeof dest[3] === "number" ? (dest[3] as number) : null;
					if (info && top !== null) y = Math.max(0, info.h - top);
				}
			} catch {
				/* a heading that goes nowhere stays in the list */
			}
			out.push({ title: `${"  ".repeat(depth)}${item.title}`, obj, y });
			if (depth < 2) await walk(item.items, depth + 1);
		}
	};
	await walk(await pdf.getOutline(), 0);
	return out;
}
