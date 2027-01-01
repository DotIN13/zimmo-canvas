import { expect, test } from "vitest";
import { diffLines, feedOf, headlineOf, hunks, tally } from "./feed.ts";
import type { Said } from "./made.ts";

let seq = 0;
const said = (kind: string, data: Record<string, unknown>, author: "agent" | "person" = "agent", turn = "u1"): Said => ({ seq: ++seq, turn, time: 1000 * seq, kind, author, data });
const call = (id: string, name: string, input: Record<string, unknown>, more = {}) => said("tool.call", { id, name, title: `Running ${name}`, input, ...more });
const result = (use: string, content = "", more = {}) => said("tool.result", { use, content, error: false, ...more });
const DECK = "/Users/me/deck";

test("each thing an agent says starts an entry, with what it did next as its steps", () => {
	const feed = feedOf(
		[
			said("message", { text: "Please fix the sign. It is red." }, "person"),
			said("message", { text: "I'll look at the sign first. Then I change it." }),
			call("a", "Read", { file_path: `${DECK}/assets/shop/sign.png` }),
			result("a", "[a picture]"),
			call("b", "Edit", { file_path: "/code/sign.css", old_string: "color: red;", new_string: "color: green;" }),
			result("b"),
			said("message", { text: "The sign is green now." }),
			said("usage", {}),
		],
		DECK,
	);
	expect(feed.map((one) => [one.kind, one.headline, one.body, one.result])).toEqual([
		["asked", "Please fix the sign.", "It is red.", false],
		["work", "I'll look at the sign first.", "Then I change it.", false],
		["work", "The sign is green now.", "", true],
	]);
	const work = feed[1]!;
	expect(work.steps.map((step) => step.title)).toEqual(["Opened sign.png", "Edited sign.css"]);
	expect(work.pictures).toMatchObject([{ url: "#asset/shop/sign.png", how: "opened" }]);
	expect(work.edits).toMatchObject([{ path: "/code/sign.css", url: "file:///code/sign.css", plus: 1, minus: 1, how: "edited" }]);
	expect(work.edits[0]!.lines).toEqual([
		{ kind: "remove", text: "color: red;", mark: [7, 10] },
		{ kind: "add", text: "color: green;", mark: [7, 12] },
	]);
	expect(tally(work)).toEqual({ steps: 2, edits: 1, pictures: 1, files: 0 });
});

test("work it said nothing for is named by what was done, and a call that failed changed nothing", () => {
	const feed = feedOf([call("a", "Edit", { file_path: "/code/a.ts", old_string: "1", new_string: "2" }), result("a", "no such text", { error: true }), call("b", "Write", { file_path: "/code/b.ts", content: "one\ntwo\n" }), result("b")], DECK);
	expect(feed).toHaveLength(1);
	expect(feed[0]).toMatchObject({ headline: "Wrote b.ts", edits: [{ path: "/code/b.ts", how: "written", plus: 2, minus: 0 }] });
	expect(feed[0]!.steps[0]!.failed).toBe(true);
});

test("a file written again shows what changed since it was written before", () => {
	const feed = feedOf([call("a", "Write", { file_path: "/c.ts", content: "one\ntwo\nthree\n" }), result("a"), said("message", { text: "Now the second." }), call("b", "Write", { file_path: "/c.ts", content: "one\n2\nthree\n" }), result("b")], DECK);
	expect(feed[1]!.edits[0]).toMatchObject({ how: "edited", plus: 1, minus: 1 });
});

test("a helper's steps are inside its own, and a command left to run is not a helper", () => {
	const feed = feedOf(
		[
			call("h", "Agent", { prompt: "look" }),
			said("helper", { id: "h", title: "Look for the sign", state: "running" }),
			call("x", "Read", { file_path: "/code/deep.ts" }, { helper: "h" }),
			result("x", "", { helper: "h" }),
			said("message", { text: "I found it", helper: "h" }),
			said("helper", { id: "h", state: "done" }),
			call("c", "Bash", { command: "npm test", description: "Run the tests" }),
			said("helper", { id: "c", title: "npm test", state: "running" }),
		],
		DECK,
	);
	expect(feed).toHaveLength(1);
	expect(feed[0]!.steps).toMatchObject([{ title: "Look for the sign", state: "done", steps: [{ title: "Opened deep.ts" }] }, { title: "Run the tests" }]);
	expect(feed[0]!.steps[1]!.state).toBeUndefined();
	expect(feed[0]!.files).toMatchObject([{ name: "deep.ts" }]);
});

test("a rewind takes its entries back, and a question keeps its answer", () => {
	const feed = feedOf([said("message", { text: "Go" }, "person", "u1"), said("message", { text: "Again" }, "person", "u2"), said("status", { rewound: "u2" }), said("ask", { ask: "q", question: "Red or green?" }), said("answer", { ask: "q", value: "green" })], DECK);
	expect(feed.map((one) => [one.kind, one.headline, one.answer])).toEqual([["asked", "Go", undefined], ["question", "Red or green?", "green"]]);
});

test("a change of files known only by name, and a patch with its lines", () => {
	const feed = feedOf([call("a", "Edit", { changes: [{ path: "/a.ts", kind: "update" }, { path: "/b.ts", kind: "update", diff: "@@ -1,2 +1,2 @@\n same\n-old\n+new\n" }] }), result("a"), said("file.changed", { path: "/a.ts" })], DECK);
	expect(feed[0]!.edits.map((one) => [one.path, one.known, one.plus, one.minus])).toEqual([["/b.ts", true, 1, 1], ["/a.ts", false, 0, 0]]);
});

test("lines far from a change are left out", () => {
	const before = Array.from({ length: 30 }, (_, at) => `line ${at}`);
	const after = before.map((line, at) => (at === 3 || at === 25 ? "changed" : line));
	const kept = hunks(diffLines(before.join("\n"), after.join("\n")));
	expect(kept.map((line) => line.kind)).toEqual(["same", "remove", "add", "same", "skip", "same", "remove", "add", "same"]);
});

test("a headline is the first sentence, not cut inside a file's name", () => {
	expect(headlineOf("I changed main.ts and app.css. Both are saved.\n\n- one")).toEqual({ headline: "I changed main.ts and app.css.", body: "Both are saved.\n\n- one" });
	expect(headlineOf("**Done**\nAll of it.")).toEqual({ headline: "Done", body: "All of it." });
});
