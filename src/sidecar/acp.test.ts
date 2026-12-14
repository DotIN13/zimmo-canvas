// @vitest-environment node
// The ACP runtimes (acp.ts): the mapping between the runtime contract (spec E.2) and the Agent
// Client Protocol, function by function, then whole turns through the sidecar against the stand-in
// agent (stand-ins/acp-agent.mjs), as the core would drive them.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { AGENTS, emailIn } from "./acp-agents.ts";
import { lastWords, linkIn } from "./acp-login.ts";
import { plainOf } from "./terminal.ts";
import { buildOf, platformKey } from "./acp-install.ts";
import {
	accessOf,
	autoAnswer,
	effortLevels,
	flushText,
	formQuestions,
	formValue,
	heardUpdate,
	linesOf,
	mcpServersFor,
	modeFor,
	modelsOf,
	newTracker,
	outcomeOf,
	permissionAsk,
	pickEffort,
	sessionParams,
	takeDelta,
	todoOf,
} from "./acp-map.ts";
import { acpConfines, seatbeltProfile } from "./acp-sandbox.ts";
import { acpModules, canOf, staticCan, terminalAuthArgs } from "./acp.ts";
import type { Rules } from "./sandbox.ts";

const bridge = { command: "/usr/bin/node", args: ["/zc/acp-bridge.ts"] };
const start = { cwd: "/deck", mcp: { url: "http://127.0.0.1:4747/mcp/a1", key: "k1" }, servers: null, sandbox: null };

describe("session/new from start", () => {
	test("the deck's tools go as an HTTP MCP server with the agent's key, when the agent takes HTTP", () => {
		expect(mcpServersFor(start, { mcpCapabilities: { http: true } }, bridge)).toEqual([
			{ type: "http", name: "zimmo", url: "http://127.0.0.1:4747/mcp/a1", headers: [{ name: "Authorization", value: "Bearer k1" }] },
		]);
	});

	test("an agent without HTTP MCP reaches them through the stdio bridge, the key in its environment", () => {
		const [zimmo] = mcpServersFor(start, {}, bridge);
		expect(zimmo).toEqual({
			name: "zimmo",
			command: "/usr/bin/node",
			args: ["/zc/acp-bridge.ts"],
			env: [
				{ name: "ZIMMO_MCP_URL", value: "http://127.0.0.1:4747/mcp/a1" },
				{ name: "ZIMMO_MCP_HEADERS", value: JSON.stringify({ Authorization: "Bearer k1" }) },
			],
		});
	});

	test("the person's own servers come after, in ACP's shapes; the narrator and an assistant get the deck's alone", () => {
		const servers = { files: { type: "stdio", command: "npx", args: ["files-mcp"], env: { ROOT: "/x" } }, web: { type: "http", url: "https://mcp.example/x", headers: { "x-key": "v" } } };
		const all = mcpServersFor({ ...start, servers }, { mcpCapabilities: { http: true } }, bridge);
		expect(all.map((one) => one.name)).toEqual(["zimmo", "files", "web"]);
		expect(all[1]).toEqual({ name: "files", command: "npx", args: ["files-mcp"], env: [{ name: "ROOT", value: "/x" }] });
		expect(all[2]).toEqual({ type: "http", name: "web", url: "https://mcp.example/x", headers: [{ name: "x-key", value: "v" }] });
		expect(mcpServersFor({ ...start, servers, role: { narrates: true } }, {}, bridge).map((one) => one.name)).toEqual(["zimmo"]);
		expect(mcpServersFor({ ...start, servers, assistant: { send: "sure" } }, {}, bridge).map((one) => one.name)).toEqual(["zimmo"]);
	});

	test("folders and the guide go where the agent takes them: the protocol's system prompt, else Antigravity's own", () => {
		const sandbox: Rules = { deck: "/deck", temp: ["/tmp"], home: "/Users/me", folders: [{ path: "/Users/me/R", access: "read" }, { path: "/Users/me/S", access: "block" }] };
		const both = sessionParams({ ...start, sandbox }, { sessionCapabilities: { additionalDirectories: {}, systemPrompt: {} } }, bridge, "Be kind");
		expect(both.cwd).toBe("/deck");
		expect(both.additionalDirectories).toEqual(["/Users/me/R", "/tmp"]);
		expect(both.systemPrompt).toEqual({ mode: "append", content: [{ type: "text", text: "Be kind" }] });
		const antigravity = sessionParams(start, { _meta: { antigravity: { systemPrompt: { append: true } } } }, bridge, "Be kind");
		expect(antigravity._meta).toEqual({ antigravity: { systemPrompt: { append: "Be kind" } } });
		expect(antigravity.additionalDirectories).toBeUndefined();
		expect(sessionParams(start, {}, bridge, "Be kind")).toEqual({ cwd: "/deck", mcpServers: mcpServersFor(start, {}, bridge) });
	});
});

describe("session/update to events", () => {
	test("message chunks are one message, said when a tool starts or the turn ends; thoughts are dropped", () => {
		const tracker = newTracker();
		expect(heardUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" } }, tracker)).toEqual([]);
		expect(heardUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } }, tracker)).toEqual([]);
		heardUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" } }, tracker);
		const out = heardUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Reading a.md", kind: "read", rawInput: { path: "a.md" } }, tracker);
		expect(out).toEqual([
			{ event: "message", data: { text: "Hello" } },
			{ event: "tool.call", data: { id: "t1", name: "read", title: "Reading a.md", input: { path: "a.md" } } },
		]);
		heardUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } }, tracker);
		expect(flushText(tracker)).toEqual([{ event: "message", data: { text: "Done" } }]);
		expect(flushText(tracker)).toEqual([]);
	});

	test("a tool call's end is its result; an edit's files are told once as file.changed; a failure is an error", () => {
		const tracker = newTracker();
		heardUpdate({ sessionUpdate: "tool_call", toolCallId: "e1", title: "Editing a.md", kind: "edit", locations: [{ path: "/deck/a.md" }] }, tracker);
		const done = heardUpdate({ sessionUpdate: "tool_call_update", toolCallId: "e1", status: "completed", content: [{ type: "diff", path: "/deck/a.md", newText: "x" }] }, tracker);
		expect(done).toEqual([
			{ event: "tool.result", data: { use: "e1", content: "Changed /deck/a.md", error: false } },
			{ event: "file.changed", data: { path: "/deck/a.md", tool: "Editing a.md" } },
		]);
		expect(heardUpdate({ sessionUpdate: "tool_call_update", toolCallId: "e1", status: "completed" }, tracker)).toEqual([]);
		heardUpdate({ sessionUpdate: "tool_call", toolCallId: "x1", title: "ls", kind: "execute" }, tracker);
		expect(heardUpdate({ sessionUpdate: "tool_call_update", toolCallId: "x1", status: "failed", rawOutput: { code: 1 } }, tracker)).toEqual([{ event: "tool.result", data: { use: "x1", content: '{"code":1}', error: true } }]);
	});

	test("commands, usage, compacting and model lists are lines of their own", () => {
		const tracker = newTracker();
		expect(heardUpdate({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact", description: "Shorten", input: { hint: "[focus]" } }] }, tracker)).toEqual([
			{ say: { type: "commands", commands: [{ name: "compact", args: "[focus]", about: "Shorten", from: "runtime" }] } },
		]);
		expect(heardUpdate({ sessionUpdate: "usage_update", used: 10, size: 100, cost: { amount: 0.5, currency: "USD" } }, tracker)).toEqual([{ say: { type: "usage", context: { used: 10, max: 100 }, cost: 0.5 } }]);
		expect(heardUpdate({ sessionUpdate: "compaction_update", compactionId: "c", status: "completed" }, tracker)).toEqual([{ say: { type: "compacted", before: null, after: null } }]);
	});

	test("a plan is the turn's to-do list, whole, in the contract's states; message chunks are also streamed as deltas", () => {
		const tracker = newTracker();
		const plan = { sessionUpdate: "plan", entries: [{ content: "Read", priority: "high", status: "completed" }, { content: "Write", priority: "medium", status: "in_progress" }, { content: "Check", priority: "low", status: "pending" }, { content: "  ", status: "pending" }] };
		expect(heardUpdate(plan, tracker)).toEqual([{ event: "todo", data: { items: [{ text: "Read", state: "done" }, { text: "Write", state: "active" }, { text: "Check", state: "pending" }] } }]);
		expect(todoOf({ entries: [] })).toEqual([{ event: "todo", data: { items: [] } }]);
		heardUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" } }, tracker);
		heardUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" } }, tracker);
		expect(takeDelta(tracker)).toEqual([{ event: "delta", data: { text: "Hello" } }]);
		expect(takeDelta(tracker)).toEqual([]);
		heardUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " there" } }, tracker);
		// the closing message holds every word; what was not streamed yet is not streamed after it
		expect(flushText(tracker)).toEqual([{ event: "message", data: { text: "Hello there" } }]);
		expect(takeDelta(tracker)).toEqual([]);
		expect(heardUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } }, tracker)).toEqual([]);
		expect(heardUpdate({ sessionUpdate: "session_info_update", title: "A title" }, tracker)).toEqual([]);
	});

	test("models, thinking levels and modes are read from config options, else the older session states", () => {
		const configOptions = [
			{ id: "model", category: "model", currentValue: "m1", options: [{ group: "g", name: "G", options: [{ value: "m1", name: "Model one" }] }, { value: "m2", name: "Model two" }] },
			{ id: "thought_level", category: "thought_level", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "xhigh", name: "Extra" }] },
		];
		expect(modelsOf({ configOptions })).toEqual([
			{ id: "m1", title: "Model one", effort: ["low", "high", "xhigh"] },
			{ id: "m2", title: "Model two", effort: ["low", "high", "xhigh"] },
		]);
		expect(modelsOf({ models: { availableModels: [{ modelId: "a", name: "A" }] } })).toEqual([{ id: "a", title: "A" }]);
		expect(effortLevels(configOptions)).toEqual(["low", "high", "xhigh"]);
		expect(pickEffort("max", configOptions)).toBe("xhigh");
		expect(pickEffort("medium", configOptions)).toBe("low");
		expect(modeFor("edit", [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }])).toBe("accept-edits");
		expect(modeFor("auto", [{ id: "default" }, { id: "autoEdit" }, { id: "yolo" }])).toBe("yolo");
		expect(modeFor("edit", [{ id: "default" }])).toBeUndefined();
	});
});

describe("permissions and questions", () => {
	const options = [
		{ optionId: "a1", name: "Allow", kind: "allow_once" },
		{ optionId: "a2", name: "Always allow", kind: "allow_always" },
		{ optionId: "r1", name: "Reject", kind: "reject_once" },
	];
	const request = (kind: string, path?: string) => ({ sessionId: "s", options, toolCall: { toolCallId: "t", title: `A ${kind}`, kind, ...(path ? { locations: [{ path }] } : {}), rawInput: { path } } });
	const inDeck = (path: string) => path.startsWith("/deck/");

	test("auto allows everything; edit allows reading and edits inside the writable folders; ask allows only reading", () => {
		expect(autoAnswer("auto", request("execute"), inDeck)).toBe("a1");
		expect(autoAnswer("edit", request("edit", "/deck/a.md"), inDeck)).toBe("a1");
		expect(autoAnswer("edit", request("edit", "/etc/hosts"), inDeck)).toBeUndefined();
		expect(autoAnswer("edit", request("execute"), inDeck)).toBeUndefined();
		expect(autoAnswer("ask", request("read", "/deck/a.md"), inDeck)).toBe("a1");
		expect(autoAnswer("ask", request("edit", "/deck/a.md"), inDeck)).toBeUndefined();
	});

	test("an ask's choices are the options' names, its detail the tool and input; the answer picks that option", () => {
		expect(permissionAsk(request("execute"))).toEqual({ question: "Allow A execute?", choices: ["Allow", "Always allow", "Reject"], detail: { tool: "execute", input: { path: undefined } } });
		expect(outcomeOf(request("execute"), "Always allow")).toEqual({ outcome: { outcome: "selected", optionId: "a2" } });
		expect(outcomeOf(request("execute"), null)).toEqual({ outcome: { outcome: "cancelled" } });
		expect(outcomeOf(request("execute"), "Something else")).toEqual({ outcome: { outcome: "cancelled" } });
	});

	test("a form the agent asks is one question per field, answered in the field's type", () => {
		const fields = formQuestions({ message: "Which colour?", requestedSchema: { type: "object", properties: { colour: { type: "string", oneOf: [{ const: "r", title: "Red" }, { const: "b", title: "Blue" }] } } } });
		expect(fields).toEqual([{ key: "colour", question: "Which colour?", choices: ["Red", "Blue"], type: "string", values: ["r", "b"] }]);
		expect(formValue(fields[0]!, "Blue")).toBe("b");
		expect(formValue({ type: "boolean", choices: ["Yes", "No"], values: ["true", "false"] }, "Yes")).toBe(true);
	});
});

describe("the sandbox's rules", () => {
	const rules: Rules = {
		deck: "/Users/me/Deck",
		temp: ["/tmp"],
		home: "/Users/me",
		folders: [
			{ path: "/Users/me/Research", access: "read" },
			{ path: "/Users/me/Site", access: "write" },
			{ path: "/Users/me/Site/.env", access: "block" },
		],
	};
	const same = (path: string) => path;

	test("fs/* may write in the deck, writable and temporary folders, read the read-only ones, and nothing else", () => {
		expect(accessOf(rules, "/Users/me/Deck/cards/a/index.html", "linux", same)).toBe("write");
		expect(accessOf(rules, "/Users/me/Site/page.html", "linux", same)).toBe("write");
		expect(accessOf(rules, "/tmp/scratch", "linux", same)).toBe("write");
		expect(accessOf(rules, "/Users/me/Research/paper.md", "linux", same)).toBe("read");
		expect(accessOf(rules, "/Users/me/Site/.env", "linux", same)).toBe("none");
		expect(accessOf(rules, "/Users/me/.zshrc", "linux", same)).toBe("none");
		expect(accessOf(rules, "relative/path", "linux", same)).toBe("none");
		expect(accessOf(null, "/anywhere", "linux", same)).toBe("write");
	});

	test("letter case is ignored on macOS, and a path is judged where its links lead", () => {
		expect(accessOf(rules, "/users/ME/deck/a.md", "darwin", same)).toBe("write");
		expect(accessOf(rules, "/users/ME/deck/a.md", "linux", same)).toBe("none");
		const root = realpathSync(mkdtempSync(join(tmpdir(), "zc-acp-")));
		mkdirSync(join(root, "deck"));
		mkdirSync(join(root, "secret"));
		symlinkSync(join(root, "secret"), join(root, "deck", "door"));
		const linked: Rules = { deck: join(root, "deck"), temp: [], home: null, folders: [] };
		expect(accessOf(linked, join(root, "deck", "door", "key.txt"), "linux")).toBe("none");
		expect(accessOf(linked, join(root, "deck", "new", "file.txt"), "linux")).toBe("write");
	});

	test("reads give the lines asked for", () => {
		expect(linesOf("a\nb\nc\nd", 2, 2)).toBe("b\nc");
		expect(linesOf("a\nb", null, null)).toBe("a\nb");
	});

	test("on macOS the agent runs in Seatbelt: writes only where allowed, home unread but the listed, blocked paths shut", () => {
		const profile = seatbeltProfile(rules, { state: ["/Users/me/.gemini"], read: ["/opt/agy"] }, same, "/var/folders/x/T");
		expect(profile).toContain("(deny file-write*)");
		expect(profile).toMatch(/\(allow file-write\* [^\n]*\(subpath "\/Users\/me\/Deck"\)[^\n]*\(subpath "\/Users\/me\/Site"\)[^\n]*\(subpath "\/Users\/me\/\.gemini"\)/);
		expect(profile).toContain('(deny file-read-data (subpath "/Users/me"))');
		expect(profile).toMatch(/\(allow file-read-data [^\n]*\(subpath "\/Users\/me\/Research"\)[^\n]*\(subpath "\/opt\/agy"\)/);
		expect(profile.trim().split("\n").at(-1)).toBe('(deny file-read* file-write* (subpath "/Users/me/Site/.env"))');
		expect(acpConfines("darwin")).toEqual({ files: true, commands: "all" });
		expect(acpConfines("linux")).toMatchObject({ files: false, commands: "none" });
	});
});

describe("agents and what they declare", () => {
	test("Antigravity installs from Google's build in the ACP registry for this system", () => {
		const registry = { agents: [{ id: "antigravity-acp", name: "Google Antigravity", version: "1.5.29", distribution: { binary: { "darwin-aarch64": { archive: "https://x/cli_mac_arm64.tar.gz", cmd: "./antigravity", sha256: "ab" } } } }] };
		expect(buildOf(registry, "antigravity-acp", "darwin-aarch64")).toEqual({ archive: "https://x/cli_mac_arm64.tar.gz", sha256: "ab", cmd: "./antigravity", version: "1.5.29" });
		expect(() => buildOf(registry, "antigravity-acp", "linux-riscv64")).toThrow(/no build/);
		expect(platformKey("darwin", "arm64")).toBe("darwin-aarch64");
		expect(platformKey("win32", "x64")).toBe("windows-x86_64");
	});

	test("each agent is a runtime of its own, with its key variable; `can` follows what the agent said", () => {
		// Gemini CLI is gone: Google stopped it for personal accounts on 2026-06-18, for Antigravity
		expect(acpModules.map((one) => one.id)).toEqual(["antigravity"]);
		const antigravity = AGENTS[0]!;
		expect(antigravity.auth.key).toBe("GEMINI_API_KEY");
		expect(staticCan(antigravity)).toMatchObject({ steer: "none", rewind: false, fork: false, context: false, mcp: true, todo: true, stream: true });
		const can = canOf(antigravity, { loadSession: false, promptCapabilities: { image: false } }, { models: { availableModels: [] } });
		expect(can).toMatchObject({ resume: false, images: false, effort: [], live: ["model", "permission"], fork: false });
		// ACP's fork copies the whole session, so it is from the newest turn alone
		expect(canOf(antigravity, { sessionCapabilities: { fork: {} } }, {})).toMatchObject({ fork: "latest" });
	});

	test("skills are ZimmoCanvas's own; cost and /compact are declared from what the agent shows", () => {
		const antigravity = AGENTS[0]!;
		expect(staticCan(antigravity)).toMatchObject({ skills: ["own"], compact: "manual", usage: ["tokens", "context"] });
		expect(canOf(antigravity, {}, {}, { cost: true, commands: ["goal"] })).toMatchObject({ compact: "none", usage: ["tokens", "context", "cost"] });
		expect(canOf(antigravity, {}, {}, { commands: ["goal", "compact"] })).toMatchObject({ compact: "manual", usage: ["tokens", "context"] });
	});

	test("Antigravity's sandbox opens its own data folder alone, nothing else of ~/.gemini", () => {
		const antigravity = AGENTS[0]!;
		expect(antigravity.state).toEqual([join(homedir(), ".gemini", "zimmocanvas")]);
		expect(antigravity.reads.every((one) => !one.includes(".gemini"))).toBe(true);
	});
});

// ── whole turns through the sidecar, against the stand-in agent ────────────────────────────────

const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));
const STANDIN = fileURLToPath(new URL("./stand-ins/acp-agent.mjs", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "zc-acp-run-")));
const deck = join(scratch, "deck");
mkdirSync(deck);
const children: ChildProcessWithoutNullStreams[] = [];
afterAll(() => children.forEach((child) => child.kill()));

/** One agent's sidecar, as the core runs it: lines in, lines out. */
function sidecar(log: string, env: Record<string, string> = {}) {
	const child = spawn(process.execPath, [MAIN, "antigravity"], { env: { ...process.env, ZIMMO_ACP_STANDIN: STANDIN, ACP_STANDIN_LOG: log, ZIMMO_RUNTIMES: join(scratch, "runtimes"), ...env } });
	children.push(child);
	const lines: any[] = [];
	let buffer = "";
	const waiters: { test(line: any): boolean; resolve(line: any): void }[] = [];
	child.stdout.on("data", (chunk) => {
		buffer += chunk.toString();
		let at: number;
		while ((at = buffer.indexOf("\n")) >= 0) {
			const line = JSON.parse(buffer.slice(0, at));
			buffer = buffer.slice(at + 1);
			lines.push(line);
			for (const waiter of [...waiters]) if (waiter.test(line)) waiters.splice(waiters.indexOf(waiter), 1), waiter.resolve(line);
		}
	});
	return {
		lines,
		send: (line: any) => child.stdin.write(`${JSON.stringify(line)}\n`),
		next: (test: (line: any) => boolean, ms = 8000) =>
			new Promise<any>((resolve, reject) => {
				const found = lines.find(test);
				if (found) return resolve(found);
				const timer = setTimeout(() => reject(new Error(`no such line in ${ms} ms; had ${JSON.stringify(lines).slice(0, 1500)}`)), ms);
				waiters.push({ test, resolve: (line) => (clearTimeout(timer), resolve(line)) });
			}),
		end: () => child.stdin.end(),
	};
}

const logged = (log: string) => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const startLine = (extra: any = {}) => ({ type: "start", agent: "a1", session: null, cwd: deck, permission: "edit", mcp: { url: "http://127.0.0.1:1/mcp/a1", key: "secret-key" }, name: "Ada", brief: "", model: "default", effort: "low", servers: null, sandbox: null, ...extra });
const done = (turn: string) => (line: any) => line.type === "done" && line.turn === turn;

describe("whole turns with the stand-in agent", () => {
	test("start, ready, a turn's events and exactly one done; the deck's tools carry the agent's key", async () => {
		const log = join(scratch, "one.jsonl");
		const run = sidecar(log);
		run.send(startLine());
		const ready = await run.next((line) => line.type === "ready");
		expect(ready.can).toMatchObject({ resume: true, images: true, models: "listed", effort: ["low", "high"], live: ["model", "effort", "permission"] });
		const session = (await run.next((line) => line.type === "session")).session;
		expect(await run.next((line) => line.type === "effort")).toEqual({ type: "effort", level: "low", model: "stand-model" });
		run.send({ type: "turn", turn: "u1", message: "hello", context: { subject: "#canvas/home" } });
		const end = await run.next(done("u1"));
		expect(end).toMatchObject({ usage: { tokens: 42 }, session });
		const events = run.lines.filter((line) => line.type === "event" && line.kind !== "delta" && line.turn === "u1").map((line) => [line.kind, line.data.text ?? line.data.title ?? line.data.content]);
		expect(events).toEqual([
			["message", "Hello there."],
			["tool.call", "Reading notes.md"],
			["tool.result", "the notes"],
			["message", "Done."],
		]);
		expect(run.lines.filter((line) => line.type === "done")).toHaveLength(1);
		expect((await run.next((line) => line.type === "commands")).commands[0]).toMatchObject({ name: "compact", from: "runtime" });
		const sent = logged(log);
		const opened = sent.find((one) => one.method === "session/new");
		expect(opened.params.mcpServers).toEqual([{ type: "http", name: "zimmo", url: "http://127.0.0.1:1/mcp/a1", headers: [{ name: "Authorization", value: "Bearer secret-key" }] }]);
		// edit is the mode for "edit", and the thinking level asked for is set
		expect(sent.filter((one) => one.method === "session/set_config_option").map((one) => [one.params.configId, one.params.value])).toEqual([["thought_level", "low"], ["mode", "accept-edits"]]);
		// the context rides with the words, and the guide with the first prompt, as this agent takes no system prompt
		const words = sent.find((one) => one.method === "session/prompt").params.prompt[0].text;
		expect(words).toContain("This is about #canvas/home.");
		expect(words).toMatch(/^<zimmocanvas>\nYou are Ada, working inside ZimmoCanvas/);
		run.end();
	});

	test("a write through fs/write_text_file is told as file.changed; outside the sandbox it is refused", async () => {
		const log = join(scratch, "write.jsonl");
		const run = sidecar(log);
		run.send(startLine({ sandbox: process.platform === "darwin" ? { deck, temp: [], home: null, folders: [] } : null }));
		await run.next((line) => line.type === "ready", 15000);
		run.send({ type: "turn", turn: "u1", message: `write ${join(deck, "notes.md")}`, context: {} });
		await run.next(done("u1"), 15000);
		expect(readFileSync(join(deck, "notes.md"), "utf8")).toBe("written by the stand-in\n");
		const changed = run.lines.filter((line) => line.kind === "file.changed");
		expect(changed).toEqual([{ type: "event", turn: "u1", kind: "file.changed", data: { path: join(deck, "notes.md"), tool: "write" } }]);
		if (process.platform === "darwin") {
			const outside = join(scratch, "outside.md");
			run.send({ type: "turn", turn: "u2", message: `write ${outside}`, context: {} });
			await run.next(done("u2"), 15000);
			expect(existsSync(outside)).toBe(false);
			expect(run.lines.find((line) => line.turn === "u2" && line.kind === "message")?.data.text).toMatch(/refused: .*outside the folders/);
		}
		run.end();
	});

	test("a permission is an ask with the agent's options; the answer lets the turn go on", async () => {
		const log = join(scratch, "ask.jsonl");
		const run = sidecar(log);
		run.send(startLine({ permission: "ask" }));
		await run.next((line) => line.type === "ready");
		run.send({ type: "turn", turn: "u1", message: "ask", context: {} });
		const ask = await run.next((line) => line.type === "ask");
		expect(ask).toMatchObject({ turn: "u1", question: "Allow Run rm -rf build?", choices: ["Allow once", "Always allow", "Reject"], detail: { tool: "execute", input: { command: "rm -rf build" } } });
		run.send({ type: "answer", ask: ask.ask, value: "Allow once" });
		await run.next(done("u1"));
		expect(run.lines.filter((line) => line.turn === "u1" && line.kind === "message").map((line) => line.data.text)).toEqual(["permission: yes"]);
		// with auto, the same request is answered without asking
		run.send({ type: "set", permission: "auto" });
		run.send({ type: "turn", turn: "u2", message: "ask", context: {} });
		await run.next(done("u2"));
		expect(run.lines.filter((line) => line.type === "ask")).toHaveLength(1);
		expect(run.lines.find((line) => line.turn === "u2" && line.kind === "message")?.data.text).toBe("permission: yes");
		run.end();
	});

	test("stop cancels the prompt and ends the turn with done { stopped }, also under a question, which is withdrawn", async () => {
		const log = join(scratch, "stop.jsonl");
		const run = sidecar(log);
		run.send(startLine({ permission: "ask" }));
		await run.next((line) => line.type === "ready");
		run.send({ type: "turn", turn: "u1", message: "slow", context: {} });
		await run.next((line) => line.type === "usage" && line.turn === "u1");
		const stoppedAt = Date.now();
		run.send({ type: "stop" });
		expect(await run.next(done("u1"), 5000)).toMatchObject({ stopped: true });
		expect(Date.now() - stoppedAt).toBeLessThan(5000);
		expect(logged(log).some((one) => one.method === "session/cancel")).toBe(true);
		run.send({ type: "turn", turn: "u2", message: "ask", context: {} });
		const ask = await run.next((line) => line.type === "ask");
		run.send({ type: "stop" });
		await run.next((line) => line.type === "withdrawn" && line.ask === ask.ask);
		expect(await run.next(done("u2"), 5000)).toMatchObject({ stopped: true });
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(run.lines.filter((line) => line.type === "done").map((line) => line.turn)).toEqual(["u1", "u2"]);
		run.end();
	});

	test("Stop frees the turn at once: a new turn starts straight away, and the stopped prompt's last words are not its", async () => {
		const log = join(scratch, "stop-then-turn.jsonl");
		const run = sidecar(log);
		run.send(startLine());
		await run.next((line) => line.type === "ready");
		run.send({ type: "turn", turn: "u1", message: "slow", context: {} });
		await run.next((line) => line.type === "usage" && line.turn === "u1");
		run.send({ type: "stop" });
		run.send({ type: "turn", turn: "u2", message: "hello", context: {} });
		expect(await run.next(done("u1"), 2000)).toMatchObject({ stopped: true });
		const second = await run.next(done("u2"), 5000);
		expect(second.error).toBeUndefined();
		expect(second.stopped).toBeUndefined();
		expect(run.lines.filter((line) => line.type === "event" && line.kind !== "delta" && line.turn === "u2").map((line) => line.data.text ?? line.data.title ?? line.data.content)).toEqual(["Hello there.", "Reading notes.md", "the notes", "Done."]);
		expect(run.lines.some((line) => line.data?.text === "late words")).toBe(false);
		expect(run.lines.filter((line) => line.type === "done").map((line) => line.turn)).toEqual(["u1", "u2"]);
		run.end();
	});

	test("ended mid-turn, the turn gets one done { stopped } and the agent's session is closed", async () => {
		const log = join(scratch, "close.jsonl");
		const run = sidecar(log);
		run.send(startLine());
		await run.next((line) => line.type === "ready");
		run.send({ type: "turn", turn: "u1", message: "slow", context: {} });
		await run.next((line) => line.type === "usage" && line.turn === "u1");
		run.send({ type: "end" });
		expect(await run.next(done("u1"), 3000)).toMatchObject({ stopped: true });
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(run.lines.filter((line) => line.type === "done")).toHaveLength(1);
		const methods = logged(log).map((one) => one.method);
		expect(methods).toContain("session/cancel");
		expect(methods.indexOf("session/close")).toBeGreaterThan(methods.indexOf("session/cancel"));
		run.end();
	});

	test("an agent's own mode change is known, so a later permission sets the mode again; cost and /compact follow what it shows", async () => {
		const log = join(scratch, "mode.jsonl");
		const run = sidecar(log, { ACP_STANDIN_OLDER: "1" });
		run.send(startLine());
		await run.next((line) => line.type === "ready" && line.can.compact === "none");
		const modes = () => logged(log).filter((one) => one.method === "session/set_mode").map((one) => one.params.modeId);
		expect(modes()).toEqual(["accept-edits"]);
		run.send({ type: "turn", turn: "u1", message: "mode", context: {} });
		await run.next(done("u1"));
		expect((await run.next((line) => line.type === "ready" && line.can.usage.includes("cost"))).can).toMatchObject({ compact: "none", usage: ["tokens", "context", "cost"] });
		run.send({ type: "set", permission: "edit" });
		for (let i = 0; i < 40 && modes().length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 50));
		expect(modes()).toEqual(["accept-edits", "accept-edits"]);
		run.end();
	});

	test("restarted with its session, the conversation goes on through session/load, its replay not told again", async () => {
		const log = join(scratch, "resume.jsonl");
		const first = sidecar(log);
		first.send(startLine());
		const session = (await first.next((line) => line.type === "session")).session;
		first.send({ type: "turn", turn: "u1", message: "remember", context: {} });
		await first.next(done("u1"));
		first.end();
		await new Promise((resolve) => setTimeout(resolve, 300));
		const second = sidecar(log);
		second.send(startLine({ session }));
		expect((await second.next((line) => line.type === "session")).session).toBe(session);
		second.send({ type: "turn", turn: "u2", message: "remember", context: {} });
		await second.next(done("u2"));
		expect(second.lines.filter((line) => line.type === "event" && line.kind !== "delta").map((line) => line.data.text)).toEqual(["This session has had 2 prompts."]);
		const loaded = logged(log).filter((one) => one.method === "session/load");
		expect(loaded).toHaveLength(1);
		expect(loaded[0].params).toMatchObject({ sessionId: session, cwd: deck });
		second.end();
	});

	test("a plan is the turn's to-do list, each time it changes; words stream as coalesced deltas, the message kept whole", async () => {
		const log = join(scratch, "plan.jsonl");
		const run = sidecar(log);
		run.send(startLine());
		const ready = await run.next((line) => line.type === "ready");
		expect(ready.can).toMatchObject({ todo: true, stream: true, fork: "latest" });
		run.send({ type: "turn", turn: "u1", message: "plan", context: {} });
		await run.next(done("u1"));
		const todos = run.lines.filter((line) => line.type === "event" && line.kind === "todo");
		expect(todos.map((line) => line.data.items.map((item: any) => item.state))).toEqual([
			["active", "pending", "pending"],
			["done", "active", "pending"],
			["done", "done", "done"],
		]);
		expect(todos[0]).toMatchObject({ turn: "u1", data: { items: [{ text: "Read the notes" }, { text: "Write the card" }, { text: "Check it" }] } });
		run.send({ type: "turn", turn: "u2", message: "stream", context: {} });
		await run.next(done("u2"));
		const deltas = run.lines.filter((line) => line.type === "event" && line.turn === "u2" && line.kind === "delta");
		const message = run.lines.find((line) => line.type === "event" && line.turn === "u2" && line.kind === "message");
		const whole = Array.from({ length: 40 }, (_, i) => `w${i + 1} `).join("");
		expect(message.data.text).toBe(whole);
		// forty chunks over about 200 ms: a handful of deltas, each of new words, in order, before the message
		expect(deltas.length).toBeGreaterThan(1);
		expect(deltas.length).toBeLessThan(15);
		expect(whole.startsWith(deltas.map((line) => line.data.text).join(""))).toBe(true);
		expect(run.lines.indexOf(deltas.at(-1))).toBeLessThan(run.lines.indexOf(message));
		run.end();
	});

	test("a fork from the newest turn copies the session for the new agent, which resumes it; an older turn is refused in words", async () => {
		const log = join(scratch, "fork.jsonl");
		const run = sidecar(log);
		run.send(startLine());
		const session = (await run.next((line) => line.type === "session")).session;
		for (const turn of ["u1", "u2"]) {
			run.send({ type: "turn", turn, message: "remember", context: {} });
			await run.next(done(turn));
		}
		expect(run.lines.filter((line) => line.type === "mark")).toEqual([
			{ type: "mark", turn: "u1", message: session },
			{ type: "mark", turn: "u2", message: session },
		]);
		run.send({ type: "fork", fromTurn: "u1", agent: "a2", marks: {} });
		const refused = await run.next((line) => line.type === "failed");
		expect(refused).toMatchObject({ of: "fork", message: expect.stringMatching(/only from its newest message \(u2\), not u1/) });
		run.send({ type: "fork", fromTurn: "u2", agent: "a2", marks: { u1: session, u2: session } });
		const forked = await run.next((line) => line.type === "forked");
		expect(forked.agent).toBe("a2");
		expect(forked.session).not.toBe(session);
		const sent = logged(log);
		expect(sent.filter((one) => one.method === "session/fork").map((one) => one.params)).toEqual([expect.objectContaining({ sessionId: session, cwd: deck })]);
		// this process lets the copy go: the new agent's own process resumes it
		expect(sent.some((one) => one.method === "session/close" && one.params.sessionId === forked.session)).toBe(true);
		run.end();
		// the new agent, started on the copy with its parent's marks, goes on from the whole conversation
		const copy = sidecar(log);
		copy.send(startLine({ agent: "a2", session: forked.session, marks: { u1: session, u2: session } }));
		expect((await copy.next((line) => line.type === "session")).session).toBe(forked.session);
		copy.send({ type: "turn", turn: "u3", message: "remember", context: {} });
		await copy.next(done("u3"));
		expect(copy.lines.filter((line) => line.type === "event" && line.kind === "message").map((line) => line.data.text)).toEqual(["This session has had 3 prompts."]);
		copy.end();
	});

	test("an agent that does not fork sessions says so in its can", async () => {
		const run = sidecar(join(scratch, "nofork.jsonl"), { ACP_STANDIN_OLDER: "1" });
		run.send(startLine());
		expect((await run.next((line) => line.type === "ready" && line.can.compact === "none")).can.fork).toBe(false);
		run.end();
	});

	test("an agent without HTTP MCP gets the bridge, and the bridge carries calls to the tools with the key", async () => {
		const mcp = spawn(process.execPath, [fileURLToPath(new URL("./stand-ins/acp-mcp.mjs", import.meta.url)), "secret-key", "--sse"]);
		children.push(mcp as ChildProcessWithoutNullStreams);
		const url = await new Promise<string>((resolve) => mcp.stdout.once("data", (data) => resolve(data.toString().trim())));
		let calls = "";
		mcp.stderr.on("data", (data) => (calls += data.toString()));
		const log = join(scratch, "bridge.jsonl");
		const run = sidecar(log, { ACP_STANDIN_HTTP: "0" });
		run.send(startLine({ mcp: { url, key: "secret-key" } }));
		await run.next((line) => line.type === "ready");
		const zimmo = logged(log).find((one) => one.method === "session/new").params.mcpServers[0];
		expect(zimmo.command).toBe(process.execPath);
		// run the bridge as the agent would, and call the tool through it
		const env = Object.fromEntries(zimmo.env.map((one: any) => [one.name, one.value]));
		const bridged = spawn(zimmo.command, zimmo.args, { env: { ...process.env, ...env } });
		children.push(bridged as ChildProcessWithoutNullStreams);
		const answers: any[] = [];
		bridged.stdout.on("data", (data) => data.toString().trim().split("\n").forEach((line: string) => answers.push(JSON.parse(line))));
		bridged.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } })}\n`);
		bridged.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
		bridged.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ping", arguments: {} } })}\n`);
		for (let i = 0; i < 50 && answers.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 100));
		expect(answers.find((one) => one.id === 2)?.result.content[0].text).toBe("The secret word is marmalade-42.");
		expect(calls).toContain('"tool":"ping","key":true');
		expect(calls).not.toContain('"key":false');
		bridged.stdin.end();
		run.end();
	});
});

// ── Google sign-in from ZimmoCanvas (acp-login.ts), against the stand-in CLI ──────────────────────

describe("signing in with Google", () => {
	test("the page, the email and what went wrong are read from terminal output, escapes and prompts left out", () => {
		const url = "https://accounts.google.com/o/oauth2/auth?client_id=x&state=y";
		const said = `\u001B[?1049h\u001B[2J\u001B[H\u001B[<uPlease visit the following URL to authorize the application:\r\n\r\n\u001B]8;;${url}\u0007\u001B[4m${url}\u001B[0m\u001B]8;;\u0007\r\n\r\nEnter the authorization code: `;
		expect(linkIn(said)).toBe(url);
		// an address still arriving is not taken until it has ended
		expect(linkIn("Open this link:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=x&sta")).toBeUndefined();
		expect(linkIn("see https://example.com/help \nthen https://accounts.google.com/o/x \n")).toBe("https://accounts.google.com/o/x");
		expect(plainOf("a\u001B[31mb\u001B[0m\rc")).toBe("ab\nc");
		expect(lastWords(`${said}\nError: oauth2: "invalid_grant"\n`)).toBe('oauth2: "invalid_grant"');
		expect(lastWords(said)).toBeUndefined();
		expect(emailIn("Logged in as ada@example.com.\n")).toBe("ada@example.com");
		expect(emailIn("Signed in as bo@corp.example (Google OAuth).")).toBe("bo@corp.example");
		expect(emailIn("Signed in.")).toBeUndefined();
	});

	test("Antigravity offers its Google sign-in as the server's own login, keeping no account folder", () => {
		const [antigravity] = AGENTS;
		// Antigravity keeps no account folder: its one sign-in is its own, never moved (Google's terms)
		expect(antigravity!.auth).toEqual({ key: "GEMINI_API_KEY", keyTitle: "Gemini API key", login: [{ method: "google", title: "Google AI subscription", sub: expect.any(String), shared: true }] });
		expect(acpModules.every((one) => typeof one.login === "function")).toBe(true);
	});

	test("Antigravity runs as it is, with no folder or internal switch of ZimmoCanvas's", () => {
		const [antigravity] = AGENTS;
		// --disable-telemetry is a documented flag of `agy acp` (its --help)
		expect(antigravity!.args).toEqual(["acp", "--app-data-dir", "zimmocanvas", "--disable-telemetry"]);
	});

	const LOGIN_STANDIN = fileURLToPath(new URL("./stand-ins/acp-login.mjs", import.meta.url));
	let logins = 0;

	/** `main.ts login <runtime> google <folder>` as the core runs it, against the stand-in CLI. */
	function login(runtime: string, env: Record<string, string> = {}) {
		const at = join(scratch, `login-${++logins}`);
		const folder = join(at, "folder");
		mkdirSync(folder, { recursive: true });
		const files = { pid: join(at, "pid"), log: join(at, "log.json") };
		const child = spawn(process.execPath, [MAIN, "login", runtime, "google", folder], {
			env: { ...process.env, ZIMMO_ACP_LOGIN_STANDIN: LOGIN_STANDIN, ZIMMO_RUNTIMES: join(scratch, "runtimes"), ACP_LOGIN_PIDFILE: files.pid, ACP_LOGIN_LOG: files.log, ...env },
		});
		children.push(child);
		const lines: any[] = [];
		let buffer = "";
		child.stdout.on("data", (chunk) => {
			buffer += chunk.toString();
			let end: number;
			while ((end = buffer.indexOf("\n")) >= 0) {
				lines.push(JSON.parse(buffer.slice(0, end)));
				buffer = buffer.slice(end + 1);
			}
		});
		const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
		const next = async (type: string, ms = 8000) => {
			for (let waited = 0; waited < ms; waited += 50) {
				const found = lines.find((line) => line.type === type);
				if (found) return found;
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			throw new Error(`no ${type} line in ${ms} ms; had ${JSON.stringify(lines)}`);
		};
		const started = () => JSON.parse(readFileSync(files.log, "utf8"));
		const cliGone = async () => {
			const pid = Number(readFileSync(files.pid, "utf8"));
			for (let waited = 0; waited < 3000; waited += 50) {
				try {
					process.kill(pid, 0);
				} catch {
					return true;
				}
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			return false;
		};
		return { folder, lines, next, started, cliGone, exited, code: (code: string) => child.stdin.write(`${JSON.stringify({ type: "code", code })}\n`), cancel: () => child.stdin.end() };
	}

	test("Antigravity: its own ACP terminal sign-in, as it names it at initialize; the code on its stdin, then done with the email", async () => {
		const run = login("antigravity");
		const link = await run.next("link");
		expect(link).toEqual({ type: "link", url: "https://accounts.google.com/o/oauth2/auth?client_id=stand-in&state=s1&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback", paste: true });
		// the agent's own command and the arguments its "terminal" method named, nothing else
		expect(run.started()).toMatchObject({ tty: false, args: ["acp", "--app-data-dir", "zimmocanvas", "--disable-telemetry", "--login"], env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: null } });
		run.code("  good\n");
		expect(await run.next("done")).toEqual({ type: "done", method: "google", email: "ada@example.com" });
		expect(await run.exited).toBe(0);
	});

	test("the terminal sign-in's arguments come from the agent at initialize, and only a client that can run one is offered it", async () => {
		expect(await terminalAuthArgs(process.execPath, [LOGIN_STANDIN, "acp", "--app-data-dir", "zimmocanvas"])).toEqual(["--login"]);
		// a program that names no terminal method is not signed in to some other way
		await expect(terminalAuthArgs(process.execPath, ["-e", "process.stdin.on('data', () => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { authMethods: [{ id: 'oauth-personal' }] } }) + '\\n'))"])).rejects.toThrow(/no terminal sign-in/);
	});

	test("Antigravity: a code Google refuses fails in the CLI's words", async () => {
		const run = login("antigravity");
		await run.next("link");
		run.code("nope");
		const failed = await run.next("failed");
		expect(failed.message).toMatch(/Antigravity's sign-in failed: .*invalid_grant/);
		expect(await run.exited).toBe(0);
	});

	test("cancel (stdin closed) kills the CLI and says so", async () => {
		const run = login("antigravity");
		await run.next("link");
		run.cancel();
		expect(await run.next("failed")).toEqual({ type: "failed", message: "Cancelled" });
		expect(await run.cliGone()).toBe(true);
		expect(await run.exited).toBe(0);
	});

	test("an unknown sign-in method fails in words", async () => {
		const child = spawn(process.execPath, [MAIN, "login", "antigravity", "github", join(scratch, "nope")], { env: { ...process.env, ZIMMO_RUNTIMES: join(scratch, "runtimes") } });
		children.push(child);
		let out = "";
		child.stdout.on("data", (data) => (out += data.toString()));
		await new Promise((resolve) => child.on("exit", resolve));
		expect(JSON.parse(out.trim())).toEqual({ type: "failed", message: 'Antigravity has no sign-in called "github". It offers: google.' });
	});

});

// a file the checks write lands only in their own scratch folder
writeFileSync(join(scratch, ".keep"), "");

test("`models antigravity` lists the signed-in account's models from a session of its own, with no prompt sent", async () => {
	const child = spawn(process.execPath, [MAIN, "models", "antigravity"], { env: { ...process.env, ZIMMO_ACP_STANDIN: STANDIN }, stdio: ["ignore", "pipe", "ignore"] });
	let out = "";
	child.stdout.on("data", (data: Buffer) => (out += data.toString()));
	const code = await new Promise((resolve) => child.on("exit", resolve));
	expect(code).toBe(0);
	const said = JSON.parse(out.trim().split("\n").at(-1)!);
	expect(said.type).toBe("models");
	expect(said.models[0]).toEqual({ id: "default", title: "Default" });
	expect(said.models.length).toBeGreaterThan(1);
});
