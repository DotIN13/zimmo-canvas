// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Camera, Point, TextLines } from "./face.ts";
import { createText, wordAround, type TextEngine } from "./text.ts";

/** A text item as the fake engine knows it: where it is on the canvas, its words, and the lines it is laid in. */
interface FakeItem {
	box: { x: number; y: number; width: number; height: number };
	words: string;
	lines: string[];
	size: number;
}

/** An engine that knows a few text items and writes down what it was asked. */
function fakeEngine(items: Record<string, FakeItem>) {
	const asked = { lines: [] as string[], between: [] as [Point, Point][], range: [] as [string, number, number][] };
	const state = { camera: { x: 0, y: 0, zoom: 1 } as Camera };
	const toCanvas = (x: number, y: number) => ({ x: state.camera.x + x / state.camera.zoom, y: state.camera.y + y / state.camera.zoom });
	const engine: TextEngine = {
		camera: () => state.camera,
		textAt(x, y) {
			const at = toCanvas(x, y);
			const found = Object.entries(items).find(([, item]) => at.x >= item.box.x && at.x <= item.box.x + item.box.width && at.y >= item.box.y && at.y <= item.box.y + item.box.height);
			return found && found[1].size * state.camera.zoom >= 6 ? found[0] : null;
		},
		textLines(id): TextLines {
			asked.lines.push(id);
			const item = items[id];
			if (!item) return { matrix: [1, 0, 0, 1, 0, 0], font: "", lines: [] };
			let offset = 0;
			const lines = item.lines.map((text, index) => {
				const line = { text, offset, x: 0, y: index * 20, width: text.length * 8, height: 20 };
				offset += text.length;
				return line;
			});
			return { matrix: [1, 0, 0, 1, item.box.x, item.box.y], font: `400 ${item.size}px/normal "Inter", sans-serif`, lines };
		},
		textBetween(start, end) {
			asked.between.push([start, end]);
			const [top, bottom] = [Math.min(start.y, end.y), Math.max(start.y, end.y)];
			return Object.entries(items)
				.filter(([, item]) => item.box.y <= bottom && item.box.y + item.box.height >= top)
				.sort((a, b) => a[1].box.y - b[1].box.y)
				.map(([id]) => id);
		},
		textRange(id, offset, length) {
			asked.range.push([id, offset, length]);
			return (items[id]?.words ?? "").slice(offset, offset + length);
		},
	};
	return { engine, asked, state };
}

const ITEMS: Record<string, FakeItem> = {
	title: { box: { x: 40, y: 40, width: 200, height: 20 }, words: "Launch plan", lines: ["Launch plan"], size: 20 },
	body: { box: { x: 40, y: 100, width: 160, height: 40 }, words: "Ship on Friday. See the plan.", lines: ["Ship on Friday. ", "See the plan."], size: 14 },
	small: { box: { x: 40, y: 200, width: 100, height: 20 }, words: "Fine print", lines: ["Fine print"], size: 8 },
};

/** A layer in the page, a fake engine, and the text made over them with short waits. */
function setUp(items = ITEMS, rules = {}) {
	const layer = document.createElement("div");
	document.body.append(layer);
	const fake = fakeEngine(items);
	const text = createText(layer, fake.engine, { rules: { hoverWait: 60, keep: 2000, maxLines: 400, minPixels: 6, ...rules }, measure: (words) => words.length * 10 });
	const root = layer.firstElementChild as HTMLElement;
	const lines = (item?: string) => Array.from(root.querySelectorAll<HTMLElement>(item ? `[data-item="${item}"] span` : "span"));
	return { layer, text, root, lines, ...fake };
}

/** Selects from an offset in one line to an offset in another, as the browser does on a drag. */
function select(start: HTMLElement, startOffset: number, end: HTMLElement, endOffset: number) {
	const range = document.createRange();
	range.setStart(start.firstChild!, startOffset);
	range.setEnd(end.firstChild!, endOffset);
	const selection = document.getSelection()!;
	selection.removeAllRanges();
	selection.addRange(range);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	document.getSelection()?.removeAllRanges();
	document.body.replaceChildren();
	vi.useRealTimers();
});

test("at rest there are no text elements in the page", () => {
	const { root, lines, asked } = setUp();
	expect(lines()).toHaveLength(0);
	expect(root.parentElement).not.toBeNull();
	expect(asked.lines).toEqual([]);
});

test("the pointer resting on a text makes one see-through element a line, where the engine drew it", () => {
	const { text, lines, asked, root } = setUp();
	text.pointerAt(60, 110);
	expect(lines()).toHaveLength(0);
	vi.advanceTimersByTime(59);
	expect(lines()).toHaveLength(0);
	vi.advanceTimersByTime(1);
	expect(asked.lines).toEqual(["body"]);
	const made = lines("body");
	expect(made.map((line) => line.textContent)).toEqual(["Ship on Friday. ", "See the plan."]);
	expect(made.map((line) => line.dataset.offset)).toEqual(["0", "16"]);
	const [first, second] = made as [HTMLElement, HTMLElement];
	expect(first.style.color).toBe("transparent");
	expect([second.style.left, second.style.top, second.style.height]).toEqual(["0px", "20px", "20px"]);
	// stretched to the engine's width: the engine drew 16 letters 128 wide, the browser would draw them 160 wide
	expect(first.style.transform).toBe("scaleX(0.8)");
	expect(first.style.font).toContain("14px");
	// the item's box is placed by the engine's matrix, in canvas units, inside the one layer that moves
	expect((root.firstElementChild as HTMLElement).style.transform).toBe("matrix(1,0,0,1,40,100)");
	expect(root.style.pointerEvents).toBe("none");
	expect(first.style.pointerEvents).toBe("auto");
});

test("a pointer that only passes over a text makes nothing", () => {
	const { text, lines, asked } = setUp();
	text.pointerAt(60, 110);
	vi.advanceTimersByTime(30);
	text.pointerAt(300, 300);
	vi.advanceTimersByTime(200);
	expect(lines()).toHaveLength(0);
	expect(asked.lines).toEqual([]);
});

test("the lines go two seconds after the pointer leaves, and stay if it comes back", () => {
	const { text, lines } = setUp();
	text.pointerAt(60, 110);
	vi.advanceTimersByTime(60);
	text.pointerAt(300, 300);
	vi.advanceTimersByTime(1500);
	expect(lines("body")).toHaveLength(2);
	// back on it before its time is up: it is not made again, and its time starts over when the pointer leaves again
	text.pointerAt(60, 110);
	vi.advanceTimersByTime(5000);
	expect(lines("body")).toHaveLength(2);
	text.pointerLeft();
	vi.advanceTimersByTime(1999);
	expect(lines("body")).toHaveLength(2);
	vi.advanceTimersByTime(1);
	expect(lines()).toHaveLength(0);
});

test("lines with something selected in them are kept until the selection is let go", () => {
	const { text, lines } = setUp();
	text.pointerAt(60, 110);
	vi.advanceTimersByTime(60);
	const [first] = lines("body") as [HTMLElement];
	select(first, 0, first, 4);
	text.pointerLeft();
	vi.advanceTimersByTime(10_000);
	expect(lines("body")).toHaveLength(2);
	document.getSelection()!.removeAllRanges();
	document.dispatchEvent(new Event("selectionchange"));
	expect(lines()).toHaveLength(0);
});

test("the layer moves by the camera's one transform, and nothing is written to the lines", () => {
	const { text, lines, root, state, asked } = setUp();
	text.pointerAt(60, 110);
	vi.advanceTimersByTime(60);
	const before = lines("body").map((line) => line.style.cssText);
	state.camera = { x: 20, y: 50, zoom: 2 };
	text.cameraMoved();
	expect(root.style.transform).toBe("matrix(2,0,0,2,-40,-100)");
	expect(lines("body").map((line) => line.style.cssText)).toEqual(before);
	expect(asked.lines).toEqual(["body"]);
});

test("text under six pixels on screen is not made, and is let go when the zoom makes it so", () => {
	const { text, lines, state } = setUp();
	// 8 px words at half size are 4 px on screen
	state.camera = { x: 0, y: 0, zoom: 0.5 };
	text.cameraMoved();
	text.pointerAt(30, 105);
	vi.advanceTimersByTime(60);
	expect(lines()).toHaveLength(0);
	// 14 px words at full size are made, and go when zoomed out to 0.4
	state.camera = { x: 0, y: 0, zoom: 1 };
	text.cameraMoved();
	text.pointerAt(60, 110);
	vi.advanceTimersByTime(60);
	expect(lines("body")).toHaveLength(2);
	state.camera = { x: 0, y: 0, zoom: 0.4 };
	text.cameraMoved();
	expect(lines()).toHaveLength(0);
});

test("at most the rules' count of lines is made at once: the ones left longest ago make room", () => {
	const many: Record<string, FakeItem> = {};
	for (let n = 0; n < 5; n++) many[`t${n}`] = { box: { x: 0, y: n * 100, width: 100, height: 60 }, words: "a b c", lines: ["a ", "b ", "c"], size: 14 };
	const { text, lines } = setUp(many, { maxLines: 7 });
	for (let n = 0; n < 3; n++) {
		text.pointerAt(10, n * 100 + 10);
		vi.advanceTimersByTime(60);
	}
	// three lines each: the third item fits only once the first is let go
	expect(lines("t0")).toHaveLength(0);
	expect(lines("t1")).toHaveLength(3);
	expect(lines("t2")).toHaveLength(3);
	expect(lines()).toHaveLength(6);
});

test("copy takes the words from the document, so a wrapped line is not a line break", () => {
	const { text, lines, asked } = setUp();
	expect(text.copy()).toBeNull();
	text.pointerAt(60, 110);
	vi.advanceTimersByTime(60);
	const [first, second] = lines("body") as [HTMLElement, HTMLElement];
	// from "on" in the first line to "the" in the second
	select(first, 5, second, 7);
	expect(text.copy()).toBe("on Friday. See the");
	expect(asked.range).toEqual([["body", 5, 18]]);
	// the page's own copy is answered with those words
	const copied: Record<string, string> = {};
	const event = new Event("copy", { cancelable: true }) as Event & { clipboardData: { setData(type: string, value: string): void } };
	event.clipboardData = { setData: (type, value) => (copied[type] = value) };
	document.dispatchEvent(event);
	expect(copied).toEqual({ "text/plain": "on Friday. See the" });
	expect(event.defaultPrevented).toBe(true);
});

test("a press and drag makes the texts it sweeps, in reading order, and copy runs through them", () => {
	const { text, lines, root, asked, layer } = setUp();
	text.pointerAt(60, 110);
	vi.advanceTimersByTime(60);
	const press = lines("body")[1]!;
	// a press on a line, dragged up to the title
	text.press(new PointerEvent("pointerdown", { clientX: 100, clientY: 130 }), 1);
	text.drag(new PointerEvent("pointermove", { clientX: 60, clientY: 45 }));
	expect(asked.between.at(-1)).toEqual([{ x: 100, y: 130 }, { x: 60, y: 45 }]);
	expect(Array.from(root.children).map((child) => (child as HTMLElement).dataset.item)).toEqual(["title", "body"]);
	const title = lines("title")[0]!;
	select(title, 7, press, 3);
	expect(text.copy()).toBe("plan\nShip on Friday. See");
	// once the press is let go, a move makes nothing more
	text.release();
	const asks = asked.between.length;
	text.drag(new PointerEvent("pointermove", { clientX: 60, clientY: 210 }));
	expect(asked.between).toHaveLength(asks);
	expect(layer.contains(root)).toBe(true);
});

test("a press anywhere starts selecting at once: on empty canvas, with no rest first, the texts the drag reaches are made", () => {
	const { text, lines, asked } = setUp();
	// nothing made yet, and no pause: a press on empty canvas above the body, dragged into it
	text.press(new PointerEvent("pointerdown", { clientX: 20, clientY: 90 }), 1);
	expect(lines()).toHaveLength(0);
	text.drag(new PointerEvent("pointermove", { clientX: 120, clientY: 125 }));
	expect(asked.between.at(-1)).toEqual([{ x: 20, y: 90 }, { x: 120, y: 125 }]);
	expect(lines("body")).toHaveLength(2);
	text.release();
});

test("two presses take a word, three a line", () => {
	expect(wordAround("Ship on Friday. ", 9)).toEqual([8, 14]);
	expect(wordAround("Ship on Friday. ", 14)).toEqual([8, 14]);
	expect(wordAround("Ship on Friday. ", 0)).toEqual([0, 4]);
	expect(wordAround("it's here", 2)).toEqual([0, 4]);
	expect(wordAround("a  b", 2)).toEqual([2, 3]);
});

test("clear lets go of every line at once, and destroy takes the layer's element away", () => {
	const { text, lines, root, layer } = setUp();
	text.pointerAt(60, 110);
	vi.advanceTimersByTime(60);
	text.pointerAt(60, 45);
	text.clear();
	vi.advanceTimersByTime(500);
	expect(lines()).toHaveLength(0);
	text.pointerAt(60, 45);
	vi.advanceTimersByTime(60);
	expect(lines("title")).toHaveLength(1);
	text.destroy();
	expect(layer.contains(root)).toBe(false);
	vi.advanceTimersByTime(5000);
});
