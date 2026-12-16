// What is put on a PDF and its arithmetic (D.13): changes and their undoing, and marks' geometry.
import { describe, expect, test } from "vitest";
import { apply, hits, inverse, type Mark, type PdfState } from "./model.ts";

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
});

describe("a mark's geometry", () => {
	test("a press takes a solid thing whole and a line along its length", () => {
		expect(hits(box, 140, 120, 6)).toBe(true);
		expect(hits(box, 300, 300, 6)).toBe(false);
		expect(hits(pen, 30, 31, 3)).toBe(true);
		expect(hits(pen, 30, 45, 3)).toBe(false);
		expect(hits({ ...box, kind: "oval" }, 101, 101, 2)).toBe(false);
		expect(hits(hl, 100, 205, 0)).toBe(true);
	});
});
