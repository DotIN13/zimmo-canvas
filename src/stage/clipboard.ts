// The clipboard of a canvas (spec 3.2): items travel as the editor's own JSON, so they paste on
// any canvas, in the shell and in the cloud's viewer alike. Whoever shows the stage says when the
// keys are the canvas's and what to do with files; the rest is here.

import { onSettled } from "solid-js";
import type { StageHandle } from "./Stage.tsx";

/** The kind items are copied as. */
export const ITEMS = "application/x-zimmo-items";

/** True when what was pressed is not typed into something: a field, a card, a window. */
export function onTheCanvas(event: Event, handle: StageHandle): boolean {
	const target = event.target as Element | null;
	return !target?.closest?.("input, textarea, select, [contenteditable], .zimmo-host, .z-window") && !handle.world.holdsFocus();
}

export interface ClipboardOptions {
	stage(): StageHandle | undefined;
	/** True when copy, cut and paste belong to the canvas: it is in front, in edit mode, and nothing is open over it. */
	hasKeys(event: Event): boolean;
	/** Files were pasted; left out where files cannot be put in. */
	files?(files: FileList): void;
	notice(text: string): void;
}

export interface Clipboard {
	/** The menu's Copy and Cut: the same clipboard, asked for by the page instead of by a key. */
	copy(cut: boolean): void;
	/** The menu's Paste. */
	paste(): void;
}

/** Wires copy, cut and paste to a stage for as long as whoever calls this is on the page. */
export function useClipboard(options: ClipboardOptions): Clipboard {
	const stage = options.stage;
	const copyItems = (event: ClipboardEvent, cut: boolean) => {
		const handle = stage();
		if (!handle || !options.hasKeys(event) || handle.selection().length === 0) return;
		const copied = handle.command(cut ? "cut" : "copy");
		if (!copied) return;
		event.clipboardData?.setData(ITEMS, JSON.stringify(copied));
		event.clipboardData?.setData("text/plain", JSON.stringify((copied as { items?: unknown }).items ?? [], null, "\t"));
		event.preventDefault();
	};
	const pasteFrom = (data: DataTransfer | null) => {
		const handle = stage();
		if (!handle || !data) return;
		const items = data.getData(ITEMS);
		if (items) return void handle.command("paste", JSON.parse(items));
		if (data.files.length > 0) return options.files ? options.files(data.files) : options.notice("Files are put on a canvas from one of your machines");
		const words = data.getData("text/plain").trim();
		if (!words) return;
		const camera = handle.engine.camera();
		handle.command("insert", { item: { type: "text", content: words, fontFamily: "Inter", fontSize: 16, lineHeight: 1.4, ...(words.length > 60 ? { textGrowth: "fixed-width", width: 360 } : {}) }, x: camera.x + window.innerWidth / 2 / camera.zoom, y: camera.y + window.innerHeight / 2 / camera.zoom });
	};
	onSettled(() => {
		const copy = (event: ClipboardEvent) => copyItems(event, false);
		const cut = (event: ClipboardEvent) => copyItems(event, true);
		const paste = (event: ClipboardEvent) => { if (options.hasKeys(event)) { event.preventDefault(); pasteFrom(event.clipboardData); } };
		document.addEventListener("copy", copy);
		document.addEventListener("cut", cut);
		document.addEventListener("paste", paste);
		return () => { document.removeEventListener("copy", copy); document.removeEventListener("cut", cut); document.removeEventListener("paste", paste); };
	});
	const wordsAsData = (text: string) => { const data = new DataTransfer(); data.setData("text/plain", text); return data; };
	return {
		copy(cut) {
			const copied = stage()?.command(cut ? "cut" : "copy");
			if (copied) void navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([`${ITEMS}\n${JSON.stringify(copied)}`], { type: "text/plain" }) })]).catch(() => options.notice("The browser did not let the page write to the clipboard"));
		},
		paste: () =>
			void navigator.clipboard.readText().then(
				(text) => (text.startsWith(`${ITEMS}\n`) ? stage()?.command("paste", JSON.parse(text.slice(ITEMS.length + 1))) : text.trim() && pasteFrom(wordsAsData(text))),
				() => options.notice("The browser did not let the page read the clipboard. Paste with the keys instead."),
			),
	};
}
