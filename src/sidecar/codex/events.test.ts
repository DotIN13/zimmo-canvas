// @vitest-environment node

import { expect, test } from "vitest";
import { callOf, collabStateOf, commandOf, costOf, decisionOf, failureOf, helperEndOf, helperNameOf, limitsOf, linesOf, modelsOf, summaryOf, todoOf, todoOfText } from "./events.ts";
import { CAN } from "./listing.ts";
import { configOf } from "./options.ts";
import { commandsOf, skillCommandsOf, slashOf } from "./skills.ts";
import { LISTED } from "./testing.ts";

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

test("helper states and names in E.2's words", () => {
	expect(helperEndOf("completed")).toBe("done");
	expect(helperEndOf("failed")).toBe("failed");
	expect(helperEndOf("interrupted")).toBe("stopped");
	expect(helperEndOf("inProgress")).toBeNull();
	expect(["pendingInit", "running", "completed", "errored", "interrupted", "shutdown", "notFound"].map(collabStateOf)).toEqual(["running", "running", "done", "failed", "stopped", "stopped", null]);
	expect(helperNameOf({ agentNickname: "Ramanujan", agentRole: "explorer" })).toBe("Ramanujan");
	expect(helperNameOf({ agentPath: "/root/worker" })).toBe("worker");
	expect(helperNameOf({})).toBe("");
	expect(summaryOf("\n  Found 3 cards.\nThey are a, b and c.")).toBe("Found 3 cards.");
	expect(summaryOf("x".repeat(300))).toHaveLength(200);
	expect(CAN.helpers).toBe(true);
});

// ---------------------------------------------------------------------------------------------
// Cost, commands, compacting, reviews, the to-do list, streaming and live settings

test("what a thread cost, its plan as a to-do list, and Codex's commands, in ZimmoCanvas's words", () => {
	expect(costOf({ threadUsage: { nativeUsageUsdMicros: 1_250_000, estimatedUsageUsdMicros: 9 } })).toBe(1.25);
	expect(costOf({ threadUsage: { nativeUsageUsdMicros: null, estimatedUsageUsdMicros: 25_000 } })).toBe(0.025);
	// a plan paid in credits says no dollars: no cost, never a made-up zero
	expect(costOf({ threadUsage: { estimatedUsageCreditsMicros: 40 } })).toBeNull();
	expect(costOf({ summary: {} })).toBeNull();
	expect(todoOf([{ step: "Read", status: "completed" }, { step: "Write", status: "inProgress" }, { step: "Check", status: "pending" }, { step: " ", status: "pending" }])).toEqual([
		{ text: "Read", state: "done" },
		{ text: "Write", state: "active" },
		{ text: "Check", state: "pending" },
	]);
	expect(todoOfText("# Plan\n\n- [x] Read\n* [ ] Write\n2. Check\nNot a step")).toEqual([
		{ text: "Read", state: "done" },
		{ text: "Write", state: "pending" },
		{ text: "Check", state: "pending" },
	]);
	expect(todoOfText("Just words.")).toEqual([]);
	const skills = skillCommandsOf({ permission: "edit" }, LISTED);
	// the person's own skill is off unless allowed, so it is no command either
	expect(skills.map((one) => one.name)).toEqual(["zimmo:drawing", "imagegen", "deck-skill", "policy"]);
	expect(skillCommandsOf({ role: { narrates: true } }, LISTED)).toEqual([]);
	expect(skillCommandsOf({}, null)).toEqual([]);
	expect(commandsOf(skills).slice(0, 3)).toEqual([
		{ name: "compact", args: "", about: "Shorten the conversation, keeping a summary of it", from: "runtime" },
		{ name: "review", args: "[what to look at]", about: "Review the uncommitted changes, or what you name, and list the findings", from: "runtime" },
		{ name: "zimmo:drawing", args: "", about: "", from: "skill" },
	]);
	expect(slashOf("/compact", skills)).toEqual({ kind: "compact" });
	expect(slashOf("/review", skills)).toEqual({ kind: "review", target: { type: "uncommittedChanges" } });
	expect(slashOf("/review the pricing card", skills)).toEqual({ kind: "review", target: { type: "custom", instructions: "the pricing card" } });
	expect(slashOf("/deck-skill tidy up", skills)).toMatchObject({ kind: "skill", skill: { name: "deck-skill", path: "/deck/.agents/skills/deck-skill/SKILL.md" }, rest: "tidy up" });
	// words that only look like a command go to the model as they are
	expect(slashOf("/mine", skills)).toBeNull();
	expect(slashOf("use /compact later", skills)).toBeNull();
	expect(linesOf("completed", { type: "exitedReviewMode", id: "x", review: "1. A finding." }, "/d")).toEqual([{ kind: "message", data: { text: "1. A finding." } }]);
	expect(CAN).toMatchObject({ commands: true, compact: "manual", usage: ["tokens", "cost", "context", "limits"], todo: true, stream: true, live: ["model", "effort"] });
	// every thread turns on the feature a running turn's settings need
	expect(configOf({ permission: "edit" }, [], {}).features).toEqual({ step_model_switching: true });
});
