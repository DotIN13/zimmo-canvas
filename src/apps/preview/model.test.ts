// What is put on a PDF and its arithmetic (D.13): changes and their undoing, and marks' geometry.
import { describe, expect, test } from "vitest";
import { apply, boundsOf, hits, idle, inverse, marksOf, mergeRects, moved, resized, simplified, summary, type Mark, type PdfState } from "./model.ts";

const pen: Mark = { id: "p", page: 8, kind: "pen", color: "#1f2430", width: 2, points: [[10, 10, 50, 50]], time: 2 };
const box: Mark = { id: "b", page: 8, kind: "box", color: "#e5484d", width: 2, box: { x: 100, y: 100, w: 80, h: 40 }, time: 1 };
const hl: Mark = { id: "h", page: 9, kind: "highlight", color: "#f5c400", rects: [{ x: 72, y: 200, w: 120, h: 12 }], time: 3 };

describe("a change", () => {
	test("is made, taken back by its inverse, and a null takes an entry away", () => {
		const before: PdfState = { marks: { b: box }, fields: { name: "Ines" } };
		const change = { marks: { p: pen, b: null }, fields: { name: "Ada" }, turns: { "8": 90 } };
		const after = apply(before, change);
		expect(Object.keys(after.marks!)).toEqual(["p"]);
		expect(after.fields!.name).toBe("Ada");
		expect(after.turns!["8"]).toBe(90);
		const back = inverse(before, change);
		expect(back).toEqual({ marks: { p: null, b: box }, fields: { name: "Ines" }, turns: { "8": null } });
		expect(apply(after, back)).toEqual({ ...before, turns: {} });
		expect(before.marks!.p).toBeUndefined();
	});
	test("that changes nothing is idle, and each says what it did", () => {
		const s: PdfState = { marks: { b: box } };
		expect(idle(s, { marks: { b: box } })).toBe(true);
		expect(idle(s, { marks: { p: pen } })).toBe(false);
		expect(summary(s, { marks: { p: pen } })).toBe("Pen added");
		expect(summary(s, { marks: { b: null } })).toBe("Box removed");
		expect(summary(s, { marks: { b: { ...box, color: "#000" } } })).toBe("Box changed");
		expect(summary(s, { fields: { a: "x" } })).toBe("Form filled");
	});
	test("marks come oldest first, by page when asked", () => {
		const s: PdfState = { marks: { p: pen, b: box, h: hl } };
		expect(marksOf(s).map((m) => m.id)).toEqual(["b", "p", "h"]);
		expect(marksOf(s, 9).map((m) => m.id)).toEqual(["h"]);
	});
});

describe("a mark's geometry", () => {
	test("bounds, moves and resizes", () => {
		expect(boundsOf(pen)).toEqual({ x: 10, y: 10, w: 40, h: 40 });
		expect(boundsOf(moved(box, 5, -5))).toEqual({ x: 105, y: 95, w: 80, h: 40 });
		expect(moved(hl, 1, 1).rects![0]).toEqual({ x: 73, y: 201, w: 120, h: 12 });
		const big = resized(pen, boundsOf(pen), { x: 10, y: 10, w: 80, h: 80 });
		expect(big.points![0]).toEqual([10, 10, 90, 90]);
	});
	test("a press takes a solid thing whole and a line along its length", () => {
		expect(hits(box, 140, 120, 6)).toBe(true);
		expect(hits(box, 300, 300, 6)).toBe(false);
		expect(hits(pen, 30, 31, 3)).toBe(true);
		expect(hits(pen, 30, 45, 3)).toBe(false);
		expect(hits({ ...box, kind: "oval" }, 101, 101, 2)).toBe(false);
		expect(hits(hl, 100, 205, 0)).toBe(true);
	});
	test("words' boxes become one box a line; a stroke drops points that add nothing", () => {
		const merged = mergeRects([{ x: 10, y: 100, w: 30, h: 12 }, { x: 42, y: 100.5, w: 30, h: 12 }, { x: 10, y: 120, w: 30, h: 12 }]);
		expect(merged).toEqual([{ x: 10, y: 100, w: 62, h: 12.5 }, { x: 10, y: 120, w: 30, h: 12 }]);
		expect(simplified([0, 0, 0.1, 0.1, 0.2, 0.2, 10, 10])).toEqual([0, 0, 10, 10]);
	});
});
