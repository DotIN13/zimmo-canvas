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

test("a program's output is not told, but the picture it names is shown; the same thing over and over is one line", () => {
	const ran = (line: string, came: string) => [event("tool.call", line), event("tool.result", came)];
	const lines = logLines([...ran('Bash {"command":"ls"}', "| `file` | (name) ⇒ string |"), ...ran('Bash {"command":"pwd"}', "/tmp"), ...ran('mcp__zimmo__picture_get {"width":800}', "#asset/film/one.png"), ...ran('mcp__zimmo__picture_get {"width":800}', "#asset/film/two.png")]);
	expect(lines.map((line) => [line.verb, line.words, line.times, line.result, line.running])).toEqual([
		["Ran", "a command", 2, undefined, false],
		["Used", "picture get", undefined, undefined, false],
		["Used", "picture get", undefined, undefined, false],
	]);
	expect(lines[2]!.pictures).toEqual(["#asset/film/two.png"]);
});

test("the function stands alone: its own text runs with nothing beside it", () => {
	const alone = new Function(`return (${logLines.toString()})`)() as typeof logLines;
	expect(alone([event("tool.call", "x"), event("tool.result", "y")])).toEqual(logLines([event("tool.call", "x"), event("tool.result", "y")]));
});
