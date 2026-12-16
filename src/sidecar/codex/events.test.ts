// @vitest-environment node

import { expect, test } from "vitest";
import { callOf, commandOf, decisionOf, failureOf, limitsOf, linesOf, modelsOf } from "./events.ts";

test("Codex's items become E.2's events: tool calls with titles, results, file changes and the closing message", () => {
	expect(commandOf("/bin/zsh -lc 'touch a && echo b'")).toBe("touch a && echo b");
	expect(commandOf("ls")).toBe("ls");
	expect(callOf({ type: "commandExecution", id: "c", command: "/bin/zsh -lc 'npm test'", cwd: "/d" })).toEqual({ id: "c", name: "Bash", title: "Running npm test", input: { command: "npm test", cwd: "/d" } });
	expect(callOf({ type: "mcpToolCall", id: "m", server: "zimmo", tool: "canvas_read", arguments: { a: 1 } })).toEqual({ id: "m", name: "mcp__zimmo__canvas_read", title: "canvas read", input: { a: 1 } });
	expect(callOf({ type: "fileChange", id: "f", changes: [{ path: "/d/cards/a/index.html", kind: { type: "add" } }] })?.title).toBe("Writing a/index.html");
	expect(callOf({ type: "reasoning", id: "r" })).toBeNull();
	expect(linesOf("completed", { type: "commandExecution", id: "c", status: "completed", exitCode: 2, aggregatedOutput: "nope" }, "/d")).toEqual([{ kind: "tool.result", data: { use: "c", content: "nope", error: true } }]);
	expect(linesOf("completed", { type: "fileChange", id: "f", status: "completed", changes: [{ path: "a.txt", kind: { type: "update", move_path: "/d/b.txt" } }] }, "/d")).toEqual([
		{ kind: "tool.result", data: { use: "f", content: "update a.txt", error: false } },
		{ kind: "file.changed", data: { path: "/d/a.txt", tool: "Edit" } },
		{ kind: "file.changed", data: { path: "/d/b.txt", tool: "Edit" } },
	]);
	expect(linesOf("completed", { type: "fileChange", id: "f", status: "declined", changes: [{ path: "a.txt" }] }, "/d").filter((one) => one.kind === "file.changed")).toEqual([]);
	expect(linesOf("completed", { type: "agentMessage", id: "m", text: "Done." }, "/d")).toEqual([{ kind: "message", data: { text: "Done." } }]);
	expect(linesOf("completed", { type: "contextCompaction", id: "k" }, "/d")).toEqual([{ line: { type: "compacted", before: null, after: null } }]);
	expect(linesOf("completed", { type: "mcpToolCall", id: "m", status: "failed", error: { message: "denied" } }, "/d")[0].data).toEqual({ use: "m", content: "denied", error: true });
});

test("plan limits, models, decisions and failures in ZimmoCanvas's words", () => {
	expect(limitsOf({ primary: { usedPercent: 85, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: null } })).toEqual([
		{ window: "five_hour", used: 0.85, resets: 1800000000000, status: "warning" },
		{ window: "seven_day", used: 1, resets: null, status: "rejected" },
	]);
	expect(modelsOf([{ id: "a", displayName: "A", description: "x", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "ultra" }] }, { id: "h", hidden: true }])).toEqual([{ id: "a", title: "A", about: "x", effort: ["low"] }]);
	expect([decisionOf("Allow"), decisionOf("Always allow"), decisionOf("Deny"), decisionOf(null)]).toEqual(["accept", "acceptForSession", "decline", "cancel"]);
	expect(failureOf({ message: "401", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } } })).toMatch(/^OpenAI refused Codex/);
	expect(failureOf({ message: "boom", codexErrorInfo: "other" })).toBe("boom");
});

// ---------------------------------------------------------------------------------------------
// Helpers (`can.helpers`): Codex's sub-agents, each in a thread of its own

// ---------------------------------------------------------------------------------------------
// Cost, commands, compacting, reviews, the to-do list, streaming and live settings
