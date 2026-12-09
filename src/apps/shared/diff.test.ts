import { expect, test } from "vitest";
import { diffView, fold, lineDiff, readUnified, tally } from "./diff.ts";

const marks = (before: string, after: string) => lineDiff(before, after).map((line) => `${line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}${line.text}`);

test("a line changed in the middle is one line removed and one added", () => {
	expect(marks("one\ntwo\nthree", "one\n2\nthree")).toEqual([" one", "-two", "+2", " three"]);
});

test("lines added and removed at the ends", () => {
	expect(marks("b\nc", "a\nb\nc\nd")).toEqual(["+a", " b", " c", "+d"]);
	expect(marks("a\nb\nc\nd", "b\nc")).toEqual(["-a", " b", " c", "-d"]);
});

test("the same text has nothing added or removed, and an empty text has no lines", () => {
	expect(tally(lineDiff("a\nb", "a\nb"))).toEqual({ added: 0, removed: 0 });
	expect(lineDiff("", "")).toEqual([]);
	expect(marks("", "a\nb")).toEqual(["+a", "+b"]);
	expect(marks("a\nb", "")).toEqual(["-a", "-b"]);
});

test("lines that moved keep the longest run they share", () => {
	expect(marks("a\nb\nc\nd", "c\nd\na\nb")).toEqual(["-a", "-b", " c", " d", "+a", "+b"]);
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

test("long runs of unchanged lines are left out, with a few kept round each change", () => {
	const before = Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n");
	const after = before.replace("line 10", "line ten");
	const folded = fold(lineDiff(before, after), 2);
	expect(folded.map((line) => line.kind)).toEqual(["skip", "same", "same", "remove", "add", "same", "same", "skip"]);
	expect(folded[0]!.text).toBe("8 lines the same");
	expect(folded.at(-1)!.text).toBe("7 lines the same");
	expect(fold(lineDiff("a", "a"))).toEqual([{ kind: "skip", text: "1 line the same" }]);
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

test("a diff is drawn one line each, marked by its kind", () => {
	const view = diffView(lineDiff("a\nb", "a\nc"));
	expect([...view.children].map((line) => [line.className, line.textContent])).toEqual([
		["a-same", "  a"],
		["a-remove", "- b"],
		["a-add", "+ c"],
	]);
});
