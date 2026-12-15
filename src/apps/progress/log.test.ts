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

test("a call given as data is told by what it was for, else by its tool, and its links are still found", () => {
	const lines = logLines([
		event("tool.call", 'Bash {"command":"cat > build.sh <<EOF","description":"Write the build script"}'),
		event("tool.call", 'mcp__zimmo__canvas_insert {"canvas":"plan","item":{"url":"#card/seats"}}'),
		event("tool.call", 'Bash {"command":"mkdir -p assets/ti…'),
	]);
	expect(lines.map((line) => [line.verb, line.words])).toEqual([[undefined, "Write the build script"], ["Used", "canvas insert"], ["Ran", "a command"]]);
	expect(lines[1]!.links).toEqual(["#card/seats"]);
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
