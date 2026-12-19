import { expect, test } from "vitest";
import type { Agent } from "../../api/gen/api.ts";
import { foldersAfter, changes, COLOURS, draftOf, freshAgent, isAssistant, serversOf, type Runtime } from "./model.ts";

const ada: Agent = { id: "a1", name: "Ada", face: { color: "#17a673" }, runtime: "claude", model: "claude-haiku-5-5", brief: "Pricing pages", permission: "edit", status: "idle" };
const narrator: Agent = { id: "narrator", name: "Narrator", runtime: "claude", role: { narrates: "deck" }, status: "idle" };
const runtimes: Runtime[] = [
	{ runtime: "claude", title: "Claude", ready: true, models: [{ id: "default", title: "Claude's own default" }, { id: "claude-haiku-5-5", title: "Haiku 5.5" }], accounts: [{ id: "machine", title: "This Mac's Claude login" }, { id: "k1", title: "Work key" }] },
	{ runtime: "echo", title: "Echo", ready: true, models: [], accounts: [] },
];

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

test("a new agent needs only its runtime: it is named after it, with a number when the name is taken", () => {
	const [claude, echo] = runtimes as [Runtime, Runtime];
	expect(freshAgent(claude, [])).toEqual({ name: "Claude", runtime: "claude", permission: "auto", namesItself: true });
	expect(freshAgent(echo, [{ ...ada, name: "echo" }, { ...ada, name: "Echo 2" }])).toEqual({ name: "Echo 3", runtime: "echo", permission: "auto", namesItself: true });
	expect(freshAgent({ runtime: "pi", ready: true }, []).name).toBe("pi");
});

test("a new agent is paid by what the newest agent of its runtime uses", () => {
	const claude = runtimes[0]!;
	const made = (created: number, account: string | null): Agent => ({ ...ada, id: `a${created}`, created, account }) as Agent;
	expect(freshAgent(claude, [made(3, "k1"), made(2, null), { ...made(9, "c1"), runtime: "codex" }]).account).toBe("k1");
	expect(freshAgent(claude, [made(3, "k1"), made(4, "machine")])).not.toHaveProperty("account");
	// the narrator's is its own
	expect(freshAgent(claude, [{ ...narrator, account: "k1", created: 9 } as Agent])).not.toHaveProperty("account");
	// the first one: the server's own login, else the first account there is
	const codex: Runtime = { runtime: "codex", title: "Codex", ready: true, accounts: [{ id: "c1", kind: "login" }, { id: "c2", kind: "login" }] };
	expect(freshAgent(codex, []).account).toBe("c1");
	expect(freshAgent({ ...codex, accounts: [...codex.accounts!, { id: "server-codex", kind: "machine" }] }, [])).not.toHaveProperty("account");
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
});

test("MCP servers as typed say what is wrong with them", () => {
	expect(serversOf("")).toEqual({ servers: null });
	expect(serversOf('{ "files": { "command": "x" } }')).toEqual({ servers: { files: { command: "x" } } });
	expect(serversOf("[1]")).toEqual({ error: "Servers are an object, each by its name" });
	expect(serversOf('{ "zimmo": {} }')).toEqual({ error: "zimmo is ZimmoCanvas's own server" });
	expect(serversOf('{ "files": 3 }')).toMatchObject({ error: expect.stringContaining("files is not a server") });
	expect(serversOf("{ nope")).toMatchObject({ error: expect.stringContaining("Not JSON") });
});

test("a personal assistant's settings are read and changed as the form says (3.21)", () => {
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
});
