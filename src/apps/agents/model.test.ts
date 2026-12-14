import { expect, test } from "vitest";
import type { Agent, AgentEvent } from "../../api/gen/api.ts";
import { accountGroups, accountTag, accountWords, apart, foldersAfter, changes, choicesFor, COLOURS, conversations, createArgs, draftOf, eventLine, isAssistant, isNarrator, newDraft, serversOf, statusWord, workLine, type Runtime } from "./model.ts";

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
	expect(draftOf(ada)).toEqual({ name: "Ada", color: "#17a673", emoji: "", svg: "", runtime: "claude", model: "claude-haiku-5-5", account: "", brief: "Pricing pages", permission: "edit", effort: "", ownSkills: false, servers: "", assistant: false, sends: "sure", answers: true, folders: null });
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
	expect(newDraft(runtimes, 0)).toEqual({ name: "", color: COLOURS[0], emoji: "", svg: "", runtime: "claude", model: "", account: "", brief: "", permission: "ask", effort: "", ownSkills: false, servers: "", assistant: false, sends: "sure", answers: true, folders: null });
	expect(newDraft([{ runtime: "claude", ready: false }, { runtime: "echo", ready: true }], 9)).toMatchObject({ runtime: "echo", color: COLOURS[1] });
	expect(newDraft([], 0).runtime).toBe("claude");
});

test("what a new agent is made with leaves out what was not chosen", () => {
	expect(createArgs({ ...newDraft(runtimes, 0), name: " Bo ", emoji: "B" })).toEqual({ name: "Bo", runtime: "claude", face: { color: COLOURS[0], emoji: "B" }, permission: "ask" });
	expect(createArgs({ ...newDraft(runtimes, 0), name: "Bo", model: "claude-haiku-5-5", account: "k1", brief: " Copy " })).toMatchObject({ model: "claude-haiku-5-5", account: "k1", brief: "Copy" });
});

test("a runtime's models and accounts are offered with the default first", () => {
	expect(choicesFor(runtimes, "claude")).toEqual({
		models: [{ id: "", title: "Default" }, { id: "claude-haiku-5-5", title: "Haiku 5.5" }],
		accounts: [{ id: "", title: "Server's Claude login" }, { id: "k1", title: "Work key" }],
	});
	expect(choicesFor(runtimes, "echo")).toEqual({ models: [{ id: "", title: "Default" }], accounts: [{ id: "", title: "Server's Echo login" }] });
	expect(choicesFor(runtimes, "gone").models).toHaveLength(1);
	// a runtime whose server login was signed in from here offers it by who signed in, once
	const signed = [{ runtime: "antigravity", title: "Antigravity", ready: true, accounts: [{ id: "server-antigravity", kind: "machine", title: "ada@example.com" }] }];
	expect(choicesFor(signed, "antigravity").accounts).toEqual([{ id: "", title: "ada@example.com" }]);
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
	expect([accountWords({ kind: "machine" }), accountWords({ kind: "api" }), accountWords({ kind: "folder" }), accountWords({})]).toEqual(["Signed in on the server", "API key", "Claude login", ""]);
	// a Claude sign-in says its way; the plan is its tag
	expect([accountWords({ kind: "login", method: "subscription" }), accountWords({ kind: "login", method: "api" })]).toEqual(["Claude subscription", "Anthropic Console"]);
	// another runtime's sign-in or key says its own way, never Claude's
	const codex = { auth: { keyTitle: "OpenAI API key", login: [{ method: "chatgpt", title: "ChatGPT subscription" }] } };
	expect([accountWords({ kind: "login", runtime: "codex", method: "subscription" }, codex), accountWords({ kind: "api", runtime: "codex" }, codex)]).toEqual(["ChatGPT subscription", "OpenAI API key"]);
	expect([statusWord("idle"), statusWord("asking"), statusWord("failed")]).toEqual(["Idle", "Asks a question", "Failed"]);
});

test("an account's tag is one word: API, its plan, or Subscription", () => {
	expect([
		accountTag({ kind: "api" }),
		accountTag({ kind: "login", method: "api", plan: "max" }),
		accountTag({ kind: "login", method: "subscription", plan: "max" }),
		accountTag({ kind: "login", method: "subscription", plan: "Plus" }),
		accountTag({ kind: "login", method: "subscription" }),
		accountTag({ kind: "machine", plan: "pro" }),
		accountTag({ kind: "machine" }),
	]).toEqual(["API", "API", "Max", "Plus", "Subscription", "Pro", undefined]);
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

test("thinking level, the person's own skills and MCP servers are saved as the runtime takes them (3.22)", () => {
	const ada = { id: "a1", name: "Ada", runtime: "claude", status: "idle" as const, face: { color: "#17a673" }, permission: "edit" as const, effort: "high", skills: ["own", "user"] as ("own" | "user")[], mcp: { files: { type: "stdio", command: "files-mcp" } } };
	const draft = draftOf(ada);
	expect((({ effort, ownSkills }) => ({ effort, ownSkills }))(draft)).toEqual({ effort: "high", ownSkills: true });
	expect(changes(ada, draft)).toEqual({});
	expect(changes(ada, { ...draft, effort: "", ownSkills: false })).toEqual({ effort: null, skills: ["own"] });
	expect(changes(ada, { ...draft, servers: "" })).toEqual({ mcp: null });
	// what does not read as servers is not saved
	expect(changes(ada, { ...draft, servers: "{ broken" })).toEqual({});
	expect(createArgs({ ...draft, name: "Bo" })).toMatchObject({ effort: "high", skills: ["own", "user"], mcp: { files: { type: "stdio", command: "files-mcp" } } });
});

test("MCP servers as typed say what is wrong with them", () => {
	expect(serversOf("")).toEqual({ servers: null });
	expect(serversOf('{ "files": { "command": "x" } }')).toEqual({ servers: { files: { command: "x" } } });
	expect(serversOf("[1]")).toEqual({ error: "Servers are an object, each by its name" });
	expect(serversOf('{ "zimmo": {} }')).toEqual({ error: "zimmo is ZimmoCanvas's own server" });
	expect(serversOf('{ "files": 3 }')).toMatchObject({ error: expect.stringContaining("files is not a server") });
	expect(serversOf("{ nope")).toMatchObject({ error: expect.stringContaining("Not JSON") });
});

test("a personal assistant's settings are read, changed and made as the form says (3.21)", () => {
	const pip: Agent = { ...ada, id: "p1", name: "Pip", permission: "auto", assistant: { send: "always", answers: false } };
	expect(isAssistant(pip)).toBe(true);
	expect(isAssistant(ada)).toBe(false);
	expect(draftOf(pip)).toMatchObject({ assistant: true, sends: "always", answers: false });
	const draft = draftOf(pip);
	expect(changes(pip, draft)).toEqual({});
	expect(changes(pip, { ...draft, sends: "ask" })).toEqual({ assistant: { send: "ask", answers: false } });
	// turned off, it is an agent again; the permission is the core's to set, not sent beside it
	expect(changes(pip, { ...draft, assistant: false, permission: "edit" })).toEqual({ assistant: null });
	expect(changes(ada, { ...draftOf(ada), assistant: true })).toEqual({ assistant: { send: "sure", answers: true } });
	expect(createArgs({ ...newDraft(runtimes, 0), name: "Pip", assistant: true, sends: "sure", answers: true })).toMatchObject({ name: "Pip", assistant: { send: "sure", answers: true } });
	expect(createArgs({ ...newDraft(runtimes, 0), name: "Ada" })).not.toHaveProperty("assistant");
});

test("an agent's folders narrow the person's list: switching one off lists the rest, and all on is null again (3.23)", () => {
	const listed = [
		{ path: "/a", access: "read" as const },
		{ path: "/b", access: "write" as const },
		{ path: "/b/.env", access: "block" as const },
	];
	expect(foldersAfter(listed, null, "/b", false)).toEqual(["/a"]);
	expect(foldersAfter(listed, ["/a"], "/b", true)).toBeNull();
	expect(foldersAfter(listed, ["/a"], "/a", false)).toEqual([]);
	const pip: Agent = { ...ada, folders: ["/a"] };
	expect(draftOf(pip).folders).toEqual(["/a"]);
	expect(changes(pip, { ...draftOf(pip), folders: null })).toEqual({ folders: null });
	expect(createArgs({ ...newDraft(runtimes, 0), name: "Bo", folders: ["/a"] })).toMatchObject({ folders: ["/a"] });
});

test("accounts are grouped by runtime, in the runtimes' order, and a runtime with none is left out", () => {
	const listed = [{ id: "machine", runtime: "claude" }, { id: "c1", runtime: "codex" }, { id: "server-antigravity", runtime: "antigravity" }, { id: "k1", runtime: "claude" }];
	const groups = accountGroups(listed, [{ runtime: "claude", title: "Claude" }, { runtime: "codex", title: "Codex" }, { runtime: "pi", title: "Pi" }, { runtime: "antigravity", title: "Antigravity" }]);
	expect(groups.map((group) => [group.title, group.accounts.map((one) => one.id)])).toEqual([["Claude", ["machine", "k1"]], ["Codex", ["c1"]], ["Antigravity", ["server-antigravity"]]]);
});
