// Changing pages with pdf-lib (D.13): a page keeps its own object number when pages move, so the
// marks on it stay on it; removing takes pages away; a blank page is the size of the one beside it.
import { describe, expect, test } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { blankIn, landing, moveIn, removeFrom } from "./pages.ts";

async function fourPages() {
	const doc = await PDFDocument.create();
	for (const size of [[612, 792], [612, 792], [420, 595], [612, 792]] as [number, number][]) doc.addPage(size);
	return PDFDocument.load(await doc.save({ useObjectStreams: false }));
}
const numbers = (doc: PDFDocument) => doc.getPages().map((p) => p.ref.objectNumber);

describe("pages", () => {
	test("moved pages keep their own numbers", async () => {
		const doc = await fourPages();
		const [a, b, c, d] = numbers(doc);
		moveIn(doc, [4], 1);
		expect(numbers(doc)).toEqual([d, a, b, c]);
		const again = await PDFDocument.load(await doc.save({ useObjectStreams: false }));
		expect(numbers(again)).toEqual([d, a, b, c]);
	});
	test("where moved pages land", () => {
		expect(landing([4], 1, 4)).toBe(0);
		expect(landing([1], 4, 4)).toBe(2);
		expect(landing([1, 2], 5, 4)).toBe(2);
	});
	test("removing takes pages away, and the rest keep their numbers", async () => {
		const doc = await fourPages();
		const [a, , c, d] = numbers(doc);
		removeFrom(doc, [2]);
		expect(numbers(doc)).toEqual([a, c, d]);
	});
	test("a blank page is the size of the page before it", async () => {
		const doc = await fourPages();
		blankIn(doc, 4);
		expect(doc.getPageCount()).toBe(5);
		expect(doc.getPages()[3]!.getSize()).toEqual({ width: 420, height: 595 });
	});
});

describe("pages of another PDF", () => {
	test("are put before a page, and this PDF's own pages keep their numbers", async () => {
		const { insertFrom } = await import("./pages.ts");
		const doc = await fourPages();
		const before = numbers(doc);
		const other = await fourPages();
		await insertFrom(doc, other, [0, 2], 2);
		expect(doc.getPageCount()).toBe(6);
		const after = numbers(doc);
		expect([after[0], after[3], after[4], after[5]]).toEqual([before[0], before[1], before[2], before[3]]);
		expect(doc.getPages()[2]!.getSize()).toEqual({ width: 420, height: 595 });
	});
});

describe("a page change undone as its opposite", () => {
	test("a removed page comes back in its place under its own number, from the PDF as it was", async () => {
		const { arrange } = await import("./pages.ts");
		const was = await fourPages();
		const order = numbers(was);
		const doc = await PDFDocument.load(await was.save({ useObjectStreams: false }));
		removeFrom(doc, [2]);
		const after = await PDFDocument.load(await doc.save({ useObjectStreams: false }));
		const renumbered = await arrange(after, was, order);
		expect(renumbered.size).toBe(0);
		expect(numbers(after)).toEqual(order);
		const again = await PDFDocument.load(await after.save({ useObjectStreams: false }));
		expect(numbers(again)).toEqual(order);
		expect(again.getPages()[2]!.getSize()).toEqual({ width: 420, height: 595 });
	});
	test("moved pages go back, and added ones are taken out", async () => {
		const { arrange } = await import("./pages.ts");
		const doc = await fourPages();
		const order = numbers(doc);
		moveIn(doc, [4], 1);
		blankIn(doc, 2);
		expect(doc.getPageCount()).toBe(5);
		await arrange(doc, null, order);
		expect(numbers(doc)).toEqual(order);
	});
	test("an added page's marks follow it under new ids; its form values come too", async () => {
		const { carriedChange } = await import("./pages.ts");
		const mark = { id: "m1", page: 9, kind: "box" as const, color: "#e5484d", box: { x: 1, y: 2, w: 3, h: 4 }, caller: { kind: "agent", name: "Ada" }, time: 5, comment: "Here" };
		const change = carriedChange({ marks: [mark, { ...mark, id: "m2", page: 10 }], fields: { name: "Ines", other: "x" }, fieldsOn: new Map([[9, ["name"]], [10, ["other"]]]) }, new Map([[9, 42]]))!;
		const added = Object.values(change.marks!);
		expect(added).toHaveLength(1);
		expect({ ...added[0], id: "" }).toEqual({ ...mark, id: "", page: 42 });
		expect(added[0]!.id).not.toBe("m1");
		expect(change.fields).toEqual({ name: "Ines" });
	});
});
