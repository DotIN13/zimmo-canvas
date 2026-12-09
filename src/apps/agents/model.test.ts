import { expect, test } from "vitest";
import type { Agent, AgentEvent } from "../../api/gen/api.ts";
import { accountKind, apart, changes, choicesFor, COLOURS, conversations, createArgs, draftOf, eventLine, isNarrator, newDraft, statusWord, workLine, type Runtime } from "./model.ts";

const ada: Agent = { id: "a1", name: "Ada", face: { color: "#17a673" }, runtime: "claude", model: "claude-haiku-5-5", brief: "Pricing pages", permission: "edit", status: "idle" };
const narrator: Agent = { id: "narrator", name: "Narrator", runtime: "claude", role: { narrates: "deck" }, status: "idle" };
const runtimes: Runtime[] = [
	{ runtime: "claude", title: "Claude", ready: true, models: [{ id: "default", title: "Claude's own default" }, { id: "claude-haiku-5-5", title: "Haiku 5.5" }], accounts: [{ id: "machine", title: "This Mac's Claude login" }, { id: "k1", title: "Work key" }] },
	{ runtime: "echo", title: "Echo", ready: true, models: [], accounts: [] },
];

test("the narrator is listed apart from the agents", () => {
	expect(isNarrator(narrator)).toBe(true);
	expect(isNarrator(ada)).toBe(false);
	expect(isNarrator({ role: null })).toBe(false);
	const listed = apart([ada, narrator]);
	expect(listed.agents).toEqual([ada]);
	expect(listed.narrator).toBe(narrator);
});

test("a form starts from the agent as saved; the defaults are empty", () => {
	expect(draftOf(ada)).toEqual({ name: "Ada", color: "#17a673", emoji: "", svg: "", runtime: "claude", model: "claude-haiku-5-5", account: "", brief: "Pricing pages", permission: "edit" });
	expect(draftOf({ ...narrator, model: "default", account: "machine" })).toMatchObject({ model: "", account: "", permission: "ask", color: COLOURS[0] });
});

test("only what differs from the saved agent is set", () => {
	const draft = draftOf(ada);
	expect(changes(ada, draft)).toEqual({});
	expect(changes(ada, { ...draft, name: " Ada L ", brief: "Launch pages" })).toEqual({ name: "Ada L", brief: "Launch pages" });
	expect(changes(ada, { ...draft, emoji: "A" })).toEqual({ face: { color: "#17a673", emoji: "A", svg: null } });
	expect(changes(ada, { ...draft, svg: "<svg/>" })).toEqual({ face: { color: "#17a673", emoji: null, svg: "<svg/>" } });
	expect(changes(ada, { ...draft, model: "", account: "k1", permission: "auto" })).toEqual({ model: null, account: "k1", permission: "auto" });
	// an empty name is not a name: it is left as it was
	expect(changes(ada, { ...draft, name: "  " })).toEqual({});
});

test("a new agent's form takes the first runtime that can run, and a colour not just used", () => {
	expect(newDraft(runtimes, 0)).toEqual({ name: "", color: COLOURS[0], emoji: "", svg: "", runtime: "claude", model: "", account: "", brief: "", permission: "ask" });
	expect(newDraft([{ runtime: "claude", ready: false }, { runtime: "echo", ready: true }], 9)).toMatchObject({ runtime: "echo", color: COLOURS[1] });
	expect(newDraft([], 0).runtime).toBe("claude");
});

test("what a new agent is made with leaves out what was not chosen", () => {
	expect(createArgs({ ...newDraft(runtimes, 0), name: " Bo ", emoji: "B" })).toEqual({ name: "Bo", runtime: "claude", face: { color: COLOURS[0], emoji: "B" }, permission: "ask" });
	expect(createArgs({ ...newDraft(runtimes, 0), name: "Bo", model: "claude-haiku-5-5", account: "k1", brief: " Copy " })).toMatchObject({ model: "claude-haiku-5-5", account: "k1", brief: "Copy" });
});

test("a runtime's models and accounts are offered with the default first", () => {
	expect(choicesFor(runtimes, "claude")).toEqual({
		models: [{ id: "", title: "Claude's own default" }, { id: "claude-haiku-5-5", title: "Haiku 5.5" }],
		accounts: [{ id: "", title: "This Mac's own login" }, { id: "k1", title: "Work key" }],
	});
	expect(choicesFor(runtimes, "echo")).toEqual({ models: [{ id: "", title: "The runtime's own default" }], accounts: [{ id: "", title: "This Mac's own login" }] });
	expect(choicesFor(runtimes, "gone").models).toHaveLength(1);
});

test("an event of a conversation reads as a line, and what says nothing to a person is left out", () => {
	const event = (given: Partial<AgentEvent>): AgentEvent => ({ seq: 1, turn: "u1", time: 0, kind: "message", ...given });
	expect(eventLine(event({ author: "person", data: { line: "hello there" } }), "Ada")).toEqual({ speaker: "You", words: "hello there", tone: "person" });
	expect(eventLine(event({ author: "agent", data: { line: "You said: hello" } }), "Ada")).toEqual({ speaker: "Ada", words: "You said: hello", tone: "agent" });
	expect(eventLine(event({ kind: "tool.call", data: { line: "Think {}" } }), "Ada")).toEqual({ speaker: "Did", words: "Think {}", tone: "tool" });
	expect(eventLine(event({ kind: "tool.result", data: { line: "11 letters" } }), "Ada")).toEqual({ speaker: "Got", words: "11 letters", tone: "tool" });
	expect(eventLine(event({ kind: "ask", data: { line: "Go on?" } }), "Ada")).toEqual({ speaker: "Ada asks", words: "Go on?", tone: "ask" });
	expect(eventLine(event({ kind: "answer", data: { line: "yes" } }), "Ada")).toEqual({ speaker: "You answered", words: "yes", tone: "person" });
	expect(eventLine(event({ kind: "usage", data: { line: "{}" } }), "Ada")).toBeUndefined();
	expect(eventLine(event({ kind: "status", data: { line: "{}" } }), "Ada")).toBeUndefined();
	expect(eventLine(event({ data: {} }), "Ada")).toBeUndefined();
});

test("how an account pays and what an agent is doing are said in words", () => {
	expect([accountKind("machine"), accountKind("api"), accountKind("folder"), accountKind(undefined)]).toEqual(["This Mac's own login", "An API key", "Another Claude Code login", ""]);
	expect([statusWord("idle"), statusWord("asking"), statusWord("failed")]).toEqual(["Idle", "Asks a question", "Failed"]);
});

test("an agent's events are its conversations, newest first, each named by what the person asked", () => {
	const event = (seq: number, turn: string, kind: AgentEvent["kind"], line: string, author: "agent" | "person" = "agent"): AgentEvent => ({ seq, turn, time: seq * 1000, kind, author, data: { line } });
	const talks = conversations(
		[event(1, "u1", "status", "{}"), event(2, "u1", "message", "Read the interview notes", "person"), event(3, "u1", "tool.call", "file_read notes.md"), event(4, "u1", "message", "Done."), event(5, "u2", "message", "Draft three price layouts\nwith care", "person"), event(6, "u2", "usage", "{}")],
		"Ada",
	);
	expect(talks.map((talk) => [talk.turn, talk.title, talk.time, talk.lines.length])).toEqual([
		["u2", "Draft three price layouts", 5000, 1],
		["u1", "Read the interview notes", 2000, 3],
	]);
	expect(talks[1]!.lines.map((line) => line.speaker)).toEqual(["You", "Did", "Ada"]);
	expect(conversations([], "Ada")).toEqual([]);
});

test("what an agent is doing is said under its name", () => {
	expect(workLine({ status: "working", line: "Comparing three price layouts" }, undefined)).toBe("At work: comparing three price layouts");
	expect(workLine({ status: "working", line: "" }, "Redesign the pricing page")).toBe("At work: redesign the pricing page");
	expect(workLine({ status: "working" }, undefined)).toBe("At work");
	expect(workLine({ status: "asking" }, undefined)).toBe("Waits for your answer");
	expect(workLine({ status: "failed", line: "Out of credit" }, undefined)).toBe("Failed: out of credit");
	expect(workLine({ status: "stopped" }, undefined)).toBe("Stopped");
	expect(workLine({ status: "idle" }, "An old task")).toBe("Idle");
});
