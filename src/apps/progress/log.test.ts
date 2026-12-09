import { expect, test } from "vitest";
import { logLines } from "./log.ts";

const event = (kind: string, line: string, more: Record<string, unknown> = {}) => ({ kind, time: 1000, turn: "u1", author: "agent", data: { line }, ...more });

test("what an agent did and what came of it are one line", () => {
	const lines = logLines([event("message", "Compare the layouts", { author: "person" }), event("tool.call", "canvas_read launch-plan"), event("tool.result", "9 items"), event("message", "Team earns most.")]);
	expect(lines.map((line) => [line.kind, line.words, line.result, line.running])).toEqual([
		["you", "Compare the layouts", undefined, undefined],
		["did", "canvas_read launch-plan", "9 items", false],
		["said", "Team earns most.", undefined, undefined],
	]);
});

test("something still running says so, and a result with nothing before it is left out", () => {
	const lines = logLines([event("tool.result", "stray"), event("tool.call", "render the chart")]);
	expect(lines).toHaveLength(1);
	expect(lines[0]).toMatchObject({ kind: "did", running: true });
	expect(lines[0]!.result).toBeUndefined();
});

test("a result goes to the call just before it, not to an earlier one", () => {
	const lines = logLines([event("tool.call", "first"), event("tool.call", "second"), event("tool.result", "done")]);
	expect(lines.map((line) => [line.words, line.result, line.running])).toEqual([
		["first", undefined, true],
		["second", "done", false],
	]);
});

test("questions, answers and changed files each have their kind; usage and status say nothing", () => {
	const lines = logLines([event("status", "{}"), event("ask", "Use the yearly price?"), event("answer", "Yes", { author: "person" }), event("file.changed", "cards/pricing/index.html"), event("usage", "{}"), event("message", "")]);
	expect(lines.map((line) => line.kind)).toEqual(["asked", "you", "changed"]);
});

test("the links and pictures a line names are picked out", () => {
	const [line] = logLines([event("tool.call", "Drew #asset/launch/hero.png on #canvas/launch-plan."), event("tool.result", "See #card/pricing, https://example.com/docs and https://example.com/shot.webp")]);
	expect(line!.pictures).toEqual(["#asset/launch/hero.png", "https://example.com/shot.webp"]);
	expect(line!.links).toEqual(["#canvas/launch-plan", "#card/pricing", "https://example.com/docs"]);
});

test("the function stands alone: its own text runs with nothing beside it", () => {
	const alone = new Function(`return (${logLines.toString()})`)() as typeof logLines;
	expect(alone([event("tool.call", "x"), event("tool.result", "y")])).toEqual(logLines([event("tool.call", "x"), event("tool.result", "y")]));
});
