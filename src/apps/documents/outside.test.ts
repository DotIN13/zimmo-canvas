import { describe, expect, it } from "vitest";
import { narrow, outsideEdits, type OutsideEdit } from "./outside.ts";

/** The text that edits placed in `before` make. */
function applyEdits(before: string, edits: OutsideEdit[]): string {
	let text = before;
	for (const edit of [...edits].sort((a, b) => b.from - a.from)) text = text.slice(0, edit.from) + edit.added + text.slice(edit.from + edit.removed.length);
	return text;
}

describe("a write from outside, as edits to review", () => {
	it("narrows an edit to the words that changed", () => {
		expect(narrow("works offline.", "works offline, on any device.")).toEqual({ from: 13, removed: "", added: ", on any device" });
	});

	it("makes one edit for each run of changed lines, placed in the text before", () => {
		const before = "# Plan\n\nWe ship in May.\n\nThe team is small.\n";
		const after = "# Plan\n\nWe ship in June.\n\nThe team is small and quick.\n";
		const edits = outsideEdits(before, after);
		expect(edits).toEqual([
			{ from: 19, removed: "May", added: "June" },
			{ from: 42, removed: "", added: " and quick" },
		]);
		expect(applyEdits(before, edits)).toBe(after);
	});

	it("handles lines added and taken away, and the end of a file without a last line break", () => {
		const cases = [
			["one\ntwo", "one\ntwo\nthree"],
			["one\ntwo\nthree", "one\nthree"],
			["", "a new start"],
			["all of it", ""],
			["same", "same"],
			["a\nb\nc\n", "a\nB\nc\nd\n"],
			["a\nb", "a"],
			["a\nb", "a\nb\n"],
			["x", "y\nz"],
		];
		for (const [before, after] of cases) expect(applyEdits(before!, outsideEdits(before!, after!))).toBe(after);
	});
});

import { headings } from "./panel.ts";

describe("the outline", () => {
	it("lists the headings with where they start, and nothing inside fenced code", () => {
		const text = "# Plan\n\nWords.\n\n## Steps ##\n\n```\n# not a heading\n```\n\n### Last\n";
		expect(headings(text)).toEqual([
			{ level: 1, text: "Plan", at: 0 },
			{ level: 2, text: "Steps", at: 16 },
			{ level: 3, text: "Last", at: 54 },
		]);
	});
});
