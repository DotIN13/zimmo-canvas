// What crosses between the page's engine and the worker that paints its tiles. The engine's own
// notes (changes, the camera, what is lifted) cross as JSON text the two wasm halves write and
// read themselves; this file is only the envelope round them, and the pictures.

import type { BackendName } from "./backend.ts";

/** One painted tile: its scale (the bits of a 32-bit float), its column and row, and its picture. */
export interface TilePicture {
	scale: number;
	x: number;
	y: number;
	bitmap: ImageBitmap;
}

export type ToWorker =
	/** The first message: which canvas, which build of the engine (already compiled), and the fonts. */
	| { type: "start"; canvas: string; dark: boolean; backend: BackendName; module: WebAssembly.Module; fonts: Uint8Array[]; lowMemory?: boolean; /** Where pictures named by a path beside the canvas are fetched from, when not the deck's own address. */ files?: string }
	/** The engine's notes since the last message, as the text of a JSON list. */
	| { type: "notes"; notes: string }
	/** A font file for a script the canvas's words called for ("chinese", "emoji"). */
	| { type: "font"; script: string; bytes: Uint8Array }
	/** A picture of what a URL names on this canvas, to fit a size (spec C.3). */
	| { type: "picture"; id: number; url: string; width: number; height: number }
	/** An SVG image fill the page drew into pixels for the worker (svg.ts); null when it could not. */
	| { type: "svg"; url: string; bitmap: ImageBitmap | null };

export type FromWorker =
	| { type: "tiles"; tiles: TilePicture[] }
	/** The worker's notes for the page's engine (what landed, the tiles it let go of). */
	| { type: "said"; notes: string }
	/** The worker missed a note and needs the whole document. */
	| { type: "resend" }
	/** An image fill's picture, fetched and decoded in the worker, for the page's engine too: made as small as it is drawn, with its own size beside it. */
	| { type: "image"; url: string; bitmap: ImageBitmap; width: number; height: number }
	/** The image fills' pictures the worker let go of, for the page's engine to let go of too. */
	| { type: "gone"; urls: string[] }
	/** An icon's paths, found in the icon file by the worker, for the page's engine too. */
	| { type: "icon"; key: string; paths: string[] }
	/** An image fill that is an SVG, which a worker cannot decode: its text, for the page to draw. */
	| { type: "svg"; url: string; text: string }
	| { type: "picture"; id: number; bitmap: ImageBitmap | null }
	/** The worker cannot go on: its device went away, or it could not start. */
	| { type: "lost"; reason: string };
