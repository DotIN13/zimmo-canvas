import { expect, test } from "vitest";
import { lineDiff, readUnified } from "./diff.ts";

const marks = (before: string, after: string) => lineDiff(before, after).map((line) => `${line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}${line.text}`);

test("a line changed in the middle is one line removed and one added", () => {
	expect(marks("one\ntwo\nthree", "one\n2\nthree")).toEqual([" one", "-two", "+2", " three"]);
});

test("a repeated line is matched in order", () => {
	expect(marks("x\nx\ny", "x\ny")).toEqual([" x", "-x", " y"]);
});

test("applying the diff gives the later text", () => {
	const before = "# Plan\n\n- one\n- two\n\nEnd";
	const after = "# Plan\n\nIntro\n\n- one\n- three\n\nEnd\nMore";
	const rebuilt = lineDiff(before, after).filter((line) => line.kind !== "remove").map((line) => line.text).join("\n");
	expect(rebuilt).toBe(after);
});

test("the core's unified diff is read into the same lines", () => {
	const unified = "--- a/index.html\n+++ b/index.html\n@@ -1,3 +1,3 @@\n <h1>Pricing</h1>\n-<p>Old</p>\n+<p>New</p>\n <footer></footer>\n";
	expect(readUnified(unified)).toEqual([
		{ kind: "skip", text: "-1,3 +1,3" },
		{ kind: "same", text: "<h1>Pricing</h1>" },
		{ kind: "remove", text: "<p>Old</p>" },
		{ kind: "add", text: "<p>New</p>" },
		{ kind: "same", text: "<footer></footer>" },
	]);
});
