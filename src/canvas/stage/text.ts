// Text on demand (spec C.6): selecting and copying drawn text without a copy of it in the page.
//
// At rest the page holds no text elements. When the pointer comes to rest on a text item, the
// engine says which item (`textAt`) and hands over its lines from its own layout (`textLines`);
// this file makes one see-through element a line, each stretched to the width the engine drew, so
// the browser does the selecting: a word, a line, the phone's handles and menu. A press and drag
// makes the items the drag sweeps (`textBetween`), in reading order, so a selection runs on from
// one text into the next. Copy takes the words from the document (`textRange`), so a wrapped line
// is not a line break. The elements go 2 s after the pointer leaves, unless something in them is
// selected.
//
// The elements live in one layer that moves by the camera's one transform: nothing is written per
// frame or per line when the camera moves. The limits are the rules' (rules/devices.json, "text").

import rulesFile from "../../../rules/devices.json";
import type { Engine, Point, TextLines } from "./face.ts";

/** The rules for text made in the page. */
export interface TextRules {
	/** How long the pointer rests on a text before its lines are made, in milliseconds. */
	hoverWait: number;
	/** How long lines are kept after the pointer leaves them, in milliseconds. */
	keep: number;
	/** The most lines made at once. */
	maxLines: number;
	/** Text smaller than this on screen, in pixels, is not made. */
	minPixels: number;
}

/** What text on demand asks of the engine. */
export type TextEngine = Pick<Engine, "textAt" | "textLines" | "textBetween" | "textRange" | "camera">;

export interface TextOptions {
	rules?: Partial<TextRules>;
	/** How wide a browser draws words in a CSS font, to stretch a line to the engine's width. The page's own 2D canvas by default. */
	measure?: (text: string, font: string) => number;
}

/** The one object the stage calls. Points are screen pixels from the canvas's top-left corner, as the engine takes them. */
export interface Text {
	/** The pointer is at a point over the canvas (or a finger touched it there). */
	pointerAt(x: number, y: number): void;
	/** The pointer left the canvas. */
	pointerLeft(): void;
	/** The camera moved: the layer follows, and text now too small to read is let go. */
	cameraMoved(): void;
	/** The words selected in the drawn text, taken from the document; null when no drawn text is selected. */
	copy(): string | null;
	/** Lets go of every line now: the document changed under them, or the canvas left browse mode. */
	clear(): void;
	destroy(): void;
}

/** One item's lines in the page. */
interface Made {
	item: string;
	element: HTMLElement;
	lines: number;
	/** The size of its words in canvas units, to know when it is too small on screen. */
	size: number;
	/** The timer that removes it, once the pointer has left it. */
	leaving?: ReturnType<typeof setTimeout>;
	/** The pointer left it and its time was up, but something in it was selected. */
	overdue?: boolean;
}

const ruled = rulesFile.text;

export function createText(layer: HTMLElement, engine: TextEngine, options: TextOptions = {}): Text {
	const rules: TextRules = { hoverWait: ruled.hoverWait, keep: ruled.keep, maxLines: ruled.maxLines, minPixels: ruled.minPixels, ...options.rules };
	const measure = options.measure ?? canvasMeasure();
	const page = layer.ownerDocument;

	// The one element that moves with the camera. It takes no pointer events itself, so the canvas
	// under it still hears the pointer; only the lines do.
	const root = page.createElement("div");
	root.dataset.text = "";
	root.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;pointer-events:none;user-select:text;-webkit-user-select:text;";
	layer.append(root);

	const made = new Map<string, Made>();
	/** The item the pointer is on, and the timer that makes its lines once it has rested there. */
	let over: string | null = null;
	let resting: ReturnType<typeof setTimeout> | undefined;
	/** Where a press on a line began: while it is held, a move makes what the drag sweeps. */
	let pressedAt: Point | null = null;

	const follow = () => {
		const camera = engine.camera();
		root.style.transform = `matrix(${camera.zoom},0,0,${camera.zoom},${-camera.x * camera.zoom},${-camera.y * camera.zoom})`;
	};
	follow();

	/** What is selected in the page, when anything is. */
	const selected = (): Range | null => {
		const chosen = page.getSelection?.();
		return chosen && !chosen.isCollapsed && chosen.rangeCount > 0 ? chosen.getRangeAt(0) : null;
	};
	const selectedIn = (element: Node): boolean => {
		const range = selected();
		return range !== null && touches(range, element);
	};

	const remove = (item: string) => {
		const one = made.get(item);
		if (!one) return;
		clearTimeout(one.leaving);
		one.element.remove();
		made.delete(item);
	};

	/** Makes an item's lines, or keeps the ones it has. False when it has no words to make, or there is no room for them. */
	const make = (item: string): boolean => {
		const have = made.get(item);
		if (have) {
			stay(have);
			return true;
		}
		const lines = engine.textLines(item);
		const size = sizeOf(lines.font);
		if (lines.lines.length === 0 || size * engine.camera().zoom < rules.minPixels) return false;
		// past the most lines at once, the ones the pointer left longest ago go first; never ones with a selection
		let count = lines.lines.length;
		for (const other of made.values()) count += other.lines;
		for (const other of [...made.values()]) {
			if (count <= rules.maxLines) break;
			if (other.item === over || selectedIn(other.element)) continue;
			count -= other.lines;
			remove(other.item);
		}
		if (count > rules.maxLines) return false;
		const element = lineElements(page, item, lines, measure);
		root.append(element);
		made.set(item, { item, element, lines: lines.lines.length, size });
		return true;
	};

	/** The pointer is on it again: it is not leaving. */
	const stay = (one: Made) => {
		clearTimeout(one.leaving);
		one.leaving = undefined;
		one.overdue = false;
	};

	/** The pointer left it: it goes when its time is up, unless something in it is selected then. */
	const leave = (one: Made) => {
		if (one.leaving !== undefined || one.overdue) return;
		one.leaving = setTimeout(() => {
			one.leaving = undefined;
			if (selectedIn(one.element)) one.overdue = true;
			else remove(one.item);
		}, rules.keep);
	};

	const leaveAllBut = (item: string | null) => {
		for (const one of made.values()) if (one.item !== item) leave(one);
	};

	/** A selection that kept lines past their time was let go: so are they. */
	const onSelectionChange = () => {
		for (const one of [...made.values()]) if (one.overdue && one.item !== over && !selectedIn(one.element)) remove(one.item);
	};

	/** A point of the page as the engine takes it: from the layer's top-left corner. */
	const fromLayer = (event: PointerEvent): Point => {
		const box = layer.getBoundingClientRect();
		return { x: event.clientX - box.left, y: event.clientY - box.top };
	};

	const onPointerDown = (event: PointerEvent) => {
		if (event.target instanceof Node && root.contains(event.target)) pressedAt = fromLayer(event);
	};
	/** While a press that began on a line is held: the items between where it began and where it is now are made, in reading order. */
	const onPointerMove = (event: PointerEvent) => {
		if (!pressedAt) return;
		const swept = engine.textBetween(pressedAt, fromLayer(event));
		for (const item of swept) make(item);
		// the page's order is the reading order, so the browser's selection runs through them as they read
		const present = swept.map((item) => made.get(item)).filter((one): one is Made => one !== undefined);
		for (let index = 1; index < present.length; index++) {
			const [before, after] = [present[index - 1]!.element, present[index]!.element];
			if (before.nextSibling !== after && before.compareDocumentPosition(after) & 2) before.after(after);
		}
	};
	const onPointerUp = () => {
		pressedAt = null;
	};

	const copy = (): string | null => {
		const range = selected();
		if (!range) return null;
		const parts: string[] = [];
		// each item the selection touches gives the part of its words the selection covers, in the page's order
		for (const child of Array.from(root.children) as HTMLElement[]) {
			if (!touches(range, child)) continue;
			const item = child.dataset.item ?? "";
			const from = offsetIn(child, range.startContainer, range.startOffset) ?? 0;
			const to = offsetIn(child, range.endContainer, range.endOffset) ?? Number.MAX_SAFE_INTEGER;
			if (to > from) parts.push(engine.textRange(item, from, Math.min(to - from, 0x7fffffff)));
		}
		return parts.length ? parts.join("\n") : null;
	};

	/** Copy puts the document's words on the clipboard, in place of the lines' own (which break where they wrapped). */
	const onCopy = (event: ClipboardEvent) => {
		const words = copy();
		if (words === null || !event.clipboardData) return;
		event.clipboardData.setData("text/plain", words);
		event.preventDefault();
	};

	page.addEventListener("selectionchange", onSelectionChange);
	page.addEventListener("copy", onCopy);
	page.addEventListener("pointerdown", onPointerDown, true);
	page.addEventListener("pointermove", onPointerMove, true);
	page.addEventListener("pointerup", onPointerUp, true);
	page.addEventListener("pointercancel", onPointerUp, true);

	return {
		pointerAt(x, y) {
			const item = engine.textAt(x, y);
			if (item === over) return;
			over = item;
			clearTimeout(resting);
			resting = undefined;
			leaveAllBut(item);
			if (item === null) return;
			const have = made.get(item);
			if (have) stay(have);
			else
				resting = setTimeout(() => {
					resting = undefined;
					if (over === item) make(item);
				}, rules.hoverWait);
		},
		pointerLeft() {
			over = null;
			clearTimeout(resting);
			resting = undefined;
			leaveAllBut(null);
		},
		cameraMoved() {
			follow();
			const zoom = engine.camera().zoom;
			for (const one of [...made.values()]) if (one.size * zoom < rules.minPixels) remove(one.item);
		},
		copy,
		clear() {
			clearTimeout(resting);
			resting = undefined;
			over = null;
			pressedAt = null;
			for (const item of [...made.keys()]) remove(item);
		},
		destroy() {
			this.clear();
			page.removeEventListener("selectionchange", onSelectionChange);
			page.removeEventListener("copy", onCopy);
			page.removeEventListener("pointerdown", onPointerDown, true);
			page.removeEventListener("pointermove", onPointerMove, true);
			page.removeEventListener("pointerup", onPointerUp, true);
			page.removeEventListener("pointercancel", onPointerUp, true);
			root.remove();
		},
	};
}

/** One item's lines as elements: a box placed by the item's matrix, holding a see-through element a line. */
function lineElements(page: Document, item: string, lines: TextLines, measure: (text: string, font: string) => number): HTMLElement {
	const box = page.createElement("div");
	box.dataset.item = item;
	box.style.cssText = `position:absolute;left:0;top:0;transform-origin:0 0;transform:matrix(${lines.matrix.join(",")});`;
	for (const line of lines.lines) {
		const element = page.createElement("span");
		element.dataset.offset = String(line.offset);
		element.textContent = line.text;
		// see-through, and exactly where and as wide as the engine drew the line
		const natural = measure(line.text, lines.font);
		const stretch = natural > 0 && line.width > 0 ? line.width / natural : 1;
		element.style.cssText = `position:absolute;left:${line.x}px;top:${line.y}px;height:${line.height}px;line-height:${line.height}px;white-space:pre;color:transparent;cursor:text;pointer-events:auto;transform-origin:0 0;transform:scaleX(${stretch});`;
		element.style.font = lines.font;
		element.style.lineHeight = `${line.height}px`;
		box.append(element);
	}
	return box;
}

/** Whether a selection has any of an element in it: it starts or ends inside it, or runs from before it to after it. */
function touches(range: Range, element: Node): boolean {
	if (element.contains(range.startContainer) || element.contains(range.endContainer)) return true;
	const FOLLOWING = 4;
	const PRECEDING = 2;
	return Boolean(range.startContainer.compareDocumentPosition(element) & FOLLOWING) && Boolean(range.endContainer.compareDocumentPosition(element) & PRECEDING);
}

/** How far into an item's words a point of a selection is, when it is inside that item's lines; undefined when it is not. */
function offsetIn(item: HTMLElement, node: Node, offset: number): number | undefined {
	const line = (node.nodeType === 3 ? node.parentElement : (node as HTMLElement))?.closest?.("span[data-offset]") as HTMLElement | null | undefined;
	if (line && item.contains(line)) {
		const start = Number(line.dataset.offset);
		// inside a line's text the offset counts its letters; on the line itself it counts its children: before or after its text
		return node.nodeType === 3 ? start + offset : start + (offset > 0 ? (line.textContent?.length ?? 0) : 0);
	}
	if (node === item) {
		// between two lines of this item: the start of the line after
		const next = item.children[offset] as HTMLElement | undefined;
		return next ? Number(next.dataset.offset) : undefined;
	}
	return undefined;
}

/** The size, in pixels, a CSS font shorthand sets its words in. */
function sizeOf(font: string): number {
	const size = /(\d+(?:\.\d+)?)px/.exec(font);
	return size ? Number(size[1]) : 0;
}

/** Measures words with the browser's own 2D canvas, which lays nothing out; answers 0 where there is none. */
function canvasMeasure(): (text: string, font: string) => number {
	let context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null | undefined;
	return (text, font) => {
		if (context === undefined) {
			try {
				context = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1).getContext("2d") : document.createElement("canvas").getContext("2d");
			} catch {
				context = null;
			}
		}
		if (!context) return 0;
		context.font = font;
		return context.measureText(text).width;
	};
}
