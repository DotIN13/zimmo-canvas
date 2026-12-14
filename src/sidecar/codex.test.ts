// @vitest-environment node
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, expect, test } from "vitest";
import { approvalOf, CAN, callOf, commandsOf, costOf, DELTA_GAP, skillCommandsOf, slashOf, todoOf, todoOfText, choicesOf, closeAll, codex, codexListed, collabStateOf, defaultsOf, helperEndOf, helperNameOf, summaryOf, isOwnSkill, sharedState, skillsConfigOf, skillsOffOf, deviceCodeOf, identityOf, commandOf, configOf, decisionOf, failureOf, inputOf, limitsOf, linesOf, modelsOf, profileOf, PROFILE, serversOf, threadParamsOf } from "./codex.ts";
import type { Json, Runtime } from "./main.ts";
import type { Rules } from "./sandbox.ts";

const STAND_IN = fileURLToPath(new URL("./stand-ins/codex-app-server.mjs", import.meta.url));
const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));

const rules: Rules = {
	deck: "/Users/me/ZimmoCanvas",
	temp: ["/var/folders/x/T"],
	home: "/Users/me",
	folders: [
		{ path: "/Users/me/Research", access: "read" },
		{ path: "/Users/me/Projects/site", access: "write" },
		{ path: "/Users/me/Projects/site/.env", access: "block" },
	],
};

// ---------------------------------------------------------------------------------------------
// The mapping, piece by piece

test("ZimmoCanvas's permission becomes Codex's approval policy; with the sandbox on nothing may ask to leave it", () => {
	expect(approvalOf("ask", false)).toBe("untrusted");
	expect(approvalOf("edit", false)).toBe("on-request");
	expect(approvalOf("auto", false)).toBe("never");
	expect(approvalOf("edit", false, true)).toBe("never");
	const sandboxed = approvalOf("ask", true);
	expect(sandboxed.granular).toEqual({ sandbox_approval: false, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false });
	expect(approvalOf("auto", true)).toBe("never");
});

test("the sandbox's folder rules become a Codex permission profile (E.9)", () => {
	const config = profileOf(rules);
	expect(config.default_permissions).toBe(PROFILE);
	const filesystem = config.permissions[PROFILE].filesystem;
	expect(filesystem).toMatchObject({
		":root": "read",
		":minimal": "read",
		"/Users/me": "deny",
		"/Users/me/ZimmoCanvas": "write",
		":tmpdir": "write",
		":slash_tmp": "write",
		"/var/folders/x/T": "write",
		"/Users/me/Research": "read",
		"/Users/me/Projects/site": "write",
		"/Users/me/Projects/site/.env": "deny",
	});
	// a narrator or an assistant writes nowhere, sandbox or not
	expect(profileOf(rules, true).permissions[PROFILE].filesystem["/Users/me/ZimmoCanvas"]).toBe("read");
});

test("the deck's tools are an MCP server with the agent's own key in its thread's config; the person's own Codex servers are turned off", () => {
	const servers = serversOf({ url: "http://127.0.0.1:4747/mcp", key: "k" }, { notes: { type: "http", url: "https://notes.example/mcp", headers: { "X-A": "1" } }, local: { command: "node", args: ["s.js"] }, old: { type: "sse", url: "https://x" } }, ["pencil"]);
	expect(servers.zimmo).toEqual({ url: "http://127.0.0.1:4747/mcp", http_headers: { Authorization: "Bearer k" }, required: true, default_tools_approval_mode: "approve", startup_timeout_sec: 30 });
	// no key, no header: never an empty Bearer
	expect(serversOf({ url: "u" }, null, []).zimmo.http_headers).toBeUndefined();
	expect(servers.pencil).toEqual({ enabled: false });
	expect(servers.notes).toEqual({ url: "https://notes.example/mcp", http_headers: { "X-A": "1" } });
	expect(servers.local).toEqual({ command: "node", args: ["s.js"] });
	expect(servers.old).toBeUndefined();
	// a narrator gets the deck's tools alone
	expect(Object.keys(serversOf({ url: "u" }, { notes: { url: "n" } }, [], true))).toEqual(["zimmo"]);
});

test("a thread starts with the profile alone when sandboxed, and with Codex's sandbox modes when not", () => {
	const sandboxed = threadParamsOf({ cwd: "/deck", permission: "edit", mcp: { url: "u", key: "k" }, sandbox: rules, servers: { notes: { url: "n" } } }, [], {});
	expect(sandboxed.sandbox).toBeUndefined();
	expect(sandboxed.config.default_permissions).toBe(PROFILE);
	// the person's servers never come along while sandboxed
	expect(Object.keys(sandboxed.config.mcp_servers)).toEqual(["zimmo"]);
	expect(sandboxed.developerInstructions).toContain("You work in a sandbox");
	expect(sandboxed.config.skills).toBeUndefined();
	const open = threadParamsOf({ cwd: "/deck", permission: "auto", model: "gpt-stand", mcp: { url: "u" } }, [], {});
	expect(open).toMatchObject({ cwd: "/deck", model: "gpt-stand", approvalPolicy: "never", sandbox: "danger-full-access" });
	expect(open.config.default_permissions).toBeUndefined();
	expect(threadParamsOf({ permission: "edit", model: "default" }, [], {}).model).toBeUndefined();
	// ZimmoCanvas's skills are a root of the whole app-server: a narrator's thread turns each of them off
	const off = skillsOffOf();
	expect(off.length).toBeGreaterThan(0);
	expect(off.every((one) => one.enabled === false && one.path.endsWith("SKILL.md"))).toBe(true);
	expect(threadParamsOf({ permission: "edit", role: { narrates: true }, mcp: { url: "u" } }, [], {}).config.skills).toEqual({ config: off });
});

test("an API key goes through a model provider of ZimmoCanvas's own, read from OPENAI_API_KEY", () => {
	expect(configOf({ permission: "edit" }, [], {}).model_provider).toBeUndefined();
	const keyed = configOf({ permission: "edit" }, [], { OPENAI_API_KEY: "sk-x" });
	expect(keyed.model_provider).toBe("zimmocanvas_openai");
	expect(keyed.model_providers.zimmocanvas_openai).toEqual({ name: "OpenAI", base_url: "https://api.openai.com/v1", env_key: "OPENAI_API_KEY", wire_api: "responses" });
	expect(JSON.stringify(keyed)).not.toContain("sk-x");
});

test("a turn's input is its words with what it is about, and attached pictures as local images", () => {
	const input = inputOf("Make it blue", { subject: "#card/hero", attachments: ["#asset/p/x.png", "#asset/../escape.png"] }, "/nowhere");
	expect(input[0]).toEqual({ type: "text", text: "Make it blue\n\n<context>\nThis is about #card/hero.\nAttached: #asset/p/x.png, #asset/../escape.png.\n</context>", text_elements: [] });
	// a missing file, or one outside the deck's assets, is left to its address
	expect(input).toHaveLength(1);
});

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

test("list says Codex can run, what it can do, and which variable an API key goes in, without installing anything", async () => {
	const listed = await codexListed();
	expect(listed).toMatchObject({ runtime: "codex", ready: true, auth: { key: "OPENAI_API_KEY", keyTitle: "OpenAI API key" } });
	expect(listed.can).toMatchObject({ resume: true, steer: "next-step", mcp: true });
	expect(listed.can.sandbox).toBeDefined();
});

// ---------------------------------------------------------------------------------------------
// Whole turns, against the stand-in app-server

let log = "";
beforeAll(() => {
	process.env.ZIMMO_CODEX_BIN = STAND_IN;
});
const opened: Runtime[] = [];
afterEach(() => {
	for (const one of opened.splice(0)) one.close();
	closeAll();
	delete process.env.CODEX_STANDIN_SIGNED_OUT;
	delete process.env.CODEX_STANDIN_NO_COST;
	delete process.env.CODEX_STANDIN_OWN_SANDBOX;
});

/** A runtime on the stand-in, with a wire that keeps every line and answers asks when told. */
function harness() {
	log = join(mkdtempSync(join(tmpdir(), "zc-codex-")), "calls.jsonl");
	process.env.CODEX_STANDIN_LOG = log;
	const lines: Json[] = [];
	const answers = new Map<string, (value: Json) => void>();
	let asks = 0;
	const seen: (() => void)[] = [];
	const wire = {
		say(line: Json) {
			lines.push(line);
			for (const then of seen.splice(0)) then();
		},
		ask(turn: string, question: string, choices: string[], detail?: Json, extra?: { helper?: string }) {
			const id = `a${++asks}`;
			const answer = new Promise<Json>((resolve) => answers.set(id, resolve));
			wire.say({ type: "ask", ask: id, turn, question, choices, ...(detail ? { detail } : {}), ...(extra?.helper ? { helper: extra.helper } : {}) });
			return { id, answer, withdraw: () => { const then = answers.get(id); if (answers.delete(id)) { wire.say({ type: "withdrawn", ask: id }); then?.(null); } } };
		},
	};
	const runtime = codex(wire);
	opened.push(runtime);
	/** Waits for a line that matches. */
	const until = (match: (line: Json) => boolean, ms = 5000) =>
		new Promise<Json>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`no such line; said: ${JSON.stringify(lines).slice(-600)}`)), ms);
			const look = () => {
				const found = lines.find(match);
				if (found) {
					clearTimeout(timer);
					resolve(found);
				} else seen.push(look);
			};
			look();
		});
	const calls = () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
	return { runtime, lines, until, answer: (id: string, value: Json) => answers.get(id)?.(value), calls };
}

const START = { type: "start", agent: "a1", session: null, cwd: "/deck", permission: "edit", mcp: { url: "http://127.0.0.1:1/mcp", key: "secret-key" }, name: "Ada", model: "default", sandbox: null, servers: null };

test("start, ready, a turn of events and exactly one done, with usage", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	expect(lines.find((line) => line.type === "session")?.session).toBe("th1");
	expect((await until((line) => line.type === "ready")).can.resume).toBe(true);
	await until((line) => line.type === "models");
	expect(lines.find((line) => line.type === "models").models.map((one: Json) => one.id)).toEqual(["default", "gpt-stand", "gpt-other"]);
	await runtime.turn("u1", "hello", { subject: "#card/a" });
	const done = await until((line) => line.type === "done");
	expect(lines.filter((line) => line.type === "event" && line.kind === "message").map((line) => line.data.text)).toEqual(["You said: hello"]);
	expect(done).toMatchObject({ turn: "u1", session: "th1", usage: { tokens: 120, context: { used: 120, max: 258400 } } });
	expect(lines.find((line) => line.type === "mark")).toEqual({ type: "mark", turn: "u1", message: "turn1" });
	// the thread was started with the deck's tools, and the person's own Codex servers off
	const started = calls().find((call) => call.method === "thread/start").params;
	expect(started.config.mcp_servers.personal).toEqual({ enabled: false });
	expect(started.config.mcp_servers.zimmo.url).toBe("http://127.0.0.1:1/mcp");
	// the key goes with the thread alone, as its tools server's header
	expect(started.config.mcp_servers.zimmo.http_headers).toEqual({ Authorization: "Bearer secret-key" });
	expect(JSON.stringify(calls().filter((call) => call.method !== "thread/start"))).not.toContain("secret-key");
	expect(calls().some((call) => call.method === "skills/extraRoots/set")).toBe(true);
	await runtime.turn("u2", "edit it", {});
	await until((line) => line.type === "done" && line.turn === "u2");
	expect(lines.filter((line) => line.kind === "file.changed").map((line) => line.data.path)).toEqual(["/deck/cards/a/index.html"]);
	expect(lines.filter((line) => line.type === "done")).toHaveLength(2);
	expect(lines.find((line) => line.type === "done" && line.turn === "u2").usage.tokens).toBe(120);
});

test("an approval is an ask with the tool and its input; the answer lets the turn go on", async () => {
	const { runtime, lines, until, answer } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "ask first", {});
	const asked = await until((line) => line.type === "ask");
	expect(asked).toMatchObject({ turn: "u1", question: "Allow Running touch made.txt?", choices: ["Allow", "Always allow", "Deny"], detail: { tool: "Bash", input: { command: "touch made.txt", cwd: "/deck" } } });
	answer(asked.ask, "Allow");
	await until((line) => line.type === "done");
	expect(lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["Ran it."]);
	expect(lines.find((line) => line.kind === "tool.result")?.data).toEqual({ use: "cmd1", content: "ok\n", error: false });
});

test("a stop under a question withdraws it, then the turn ends with done { stopped }", async () => {
	const { runtime, lines, until } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "ask first", {});
	await until((line) => line.type === "ask");
	await runtime.stop();
	const done = await until((line) => line.type === "done");
	expect(done.stopped).toBe(true);
	expect(done.error).toBeUndefined();
	const order = lines.map((line) => line.type);
	expect(order.indexOf("withdrawn")).toBeGreaterThan(-1);
	expect(order.indexOf("withdrawn")).toBeLessThan(order.indexOf("done"));
	expect(lines.filter((line) => line.type === "done")).toHaveLength(1);
});

test("stop ends a running turn within 5 s; steering reaches it first", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "slow work", {});
	await runtime.steer!("u1", "and make it red", {});
	await until((line) => line.kind === "message" && line.data.text === "Heard: and make it red");
	const asked = Date.now();
	await runtime.stop();
	const done = await until((line) => line.type === "done");
	expect(Date.now() - asked).toBeLessThan(5000);
	expect(done).toMatchObject({ turn: "u1", stopped: true });
	expect(calls().find((call) => call.method === "turn/interrupt").params).toEqual({ threadId: "th1", turnId: "turn1" });
	expect(lines.filter((line) => line.type === "done")).toHaveLength(1);
});

test("a failed turn ends with done { error } in words a person can act on; a missing sign-in says so", async () => {
	const { runtime, until } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "fail now", {});
	expect((await until((line) => line.type === "done")).error).toMatch(/OpenAI refused Codex/);
	// a process is one account: the signed-out one is another process, so this one's app-server ends first
	runtime.close();
	process.env.CODEX_STANDIN_SIGNED_OUT = "1";
	const out = harness();
	await out.runtime.start(START);
	await out.until((line) => line.type === "ready");
	await out.runtime.turn("u1", "hello", {});
	expect((await out.until((line) => line.type === "done")).error).toMatch(/not signed in/);
});

test("the sandbox goes in as Codex's permission profile, and a resumed thread keeps it", async () => {
	const { runtime, until, calls } = harness();
	await runtime.start({ ...START, session: "th7", sandbox: rules, servers: { notes: { url: "https://n" } } });
	expect((await until((line) => line.type === "session")).session).toBe("th7");
	const resumed = calls().find((call) => call.method === "thread/resume").params;
	expect(resumed.threadId).toBe("th7");
	expect(resumed.sandbox).toBeUndefined();
	expect(resumed.config.default_permissions).toBe(PROFILE);
	expect(resumed.config.mcp_servers.notes).toBeUndefined();
	expect(resumed.approvalPolicy).toEqual({ granular: { sandbox_approval: false, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false } });
});

test("a thread Codex opens under a sandbox of its own never runs a turn, however often it is asked", async () => {
	process.env.CODEX_STANDIN_OWN_SANDBOX = "1";
	const { runtime, lines, until, calls } = harness();
	await runtime.start({ ...START, session: "th7", sandbox: rules });
	await until((line) => line.type === "ready");
	for (const turn of ["u1", "u2", "u3"]) {
		await runtime.turn(turn, "hello", {});
		expect((await until((line) => line.type === "done" && line.turn === turn)).error).toMatch(/would not take ZimmoCanvas's sandbox/);
	}
	expect(calls().filter((call) => call.method === "turn/start")).toHaveLength(0);
	expect(lines.filter((line) => line.kind === "message")).toHaveLength(0);
	// each thread it opened so is let go
	expect(calls().filter((call) => call.method === "thread/unsubscribe").length).toBeGreaterThan(0);
});

test("an agent that ends while its thread opens leaves no thread followed", async () => {
	const other = harness();
	await other.runtime.start({ ...START, agent: "B" });
	const { runtime } = harness();
	const starting = runtime.start({ ...START, agent: "A" });
	runtime.close();
	await starting;
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(sharedState().threads).toBe(1);
	other.runtime.close();
});

test("a thread that cannot be resumed starts anew; rewind and fork cut at the marked Codex turn", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start({ ...START, session: "gone-thread" });
	expect((await until((line) => line.type === "session")).session).toBe("th1");
	await runtime.turn("u1", "hello", {});
	await until((line) => line.type === "done");
	await runtime.fork!("u1", "a2", {});
	expect(await until((line) => line.type === "forked")).toEqual({ type: "forked", agent: "a2", session: "th2" });
	expect(calls().find((call) => call.method === "thread/fork").params).toMatchObject({ threadId: "th1", lastTurnId: "turn1" });
	await runtime.rewind!("u9", { u9: "turn-from-an-earlier-run" });
	expect(calls().find((call) => call.method === "thread/revert").params).toEqual({ threadId: "th1", beforeTurnId: "turn-from-an-earlier-run" });
	expect(lines.filter((line) => line.type === "done")).toHaveLength(1);
});

test("the sidecar program runs Codex as a runtime: lines in, lines out, one done per turn", async () => {
	harness();
	const child = spawn(process.execPath, [MAIN, "codex"], { env: { ...process.env, ZIMMO_CODEX_BIN: STAND_IN }, stdio: ["pipe", "pipe", "pipe"] });
	const said: Json[] = [];
	let buffer = "";
	const done = new Promise<void>((resolve) => {
		child.stdout.on("data", (data: Buffer) => {
			buffer += data.toString();
			let at: number;
			while ((at = buffer.indexOf("\n")) >= 0) {
				const line = JSON.parse(buffer.slice(0, at));
				buffer = buffer.slice(at + 1);
				said.push(line);
				if (line.type === "ask") child.stdin.write(`${JSON.stringify({ type: "answer", ask: line.ask, value: "Deny" })}\n`);
				if (line.type === "done") resolve();
			}
		});
	});
	child.stdin.write(`${JSON.stringify(START)}\n`);
	child.stdin.write(`${JSON.stringify({ type: "turn", turn: "u1", message: "ask first", context: {} })}\n`);
	await done;
	child.stdin.end();
	await new Promise((resolve) => child.on("exit", resolve));
	expect(said.map((line) => line.type).filter((type) => ["session", "ready", "ask", "done"].includes(type))).toEqual(["session", "ready", "ask", "done"]);
	expect(said.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["Skipped it."]);
}, 15000);

// ---------------------------------------------------------------------------------------------
// Defaults, skills, usage, approvals and stops, as Codex really behaves

const OWN = fileURLToPath(new URL("../../plugin/skills/drawing/SKILL.md", import.meta.url));
const LISTED = [
	{ name: "zimmo:drawing", path: OWN, scope: "user" },
	{ name: "mine", path: "/Users/me/.agents/skills/mine/SKILL.md", scope: "user" },
	{ name: "imagegen", path: "/Users/me/.codex/skills/.system/imagegen/SKILL.md", scope: "system" },
	{ name: "deck-skill", path: "/deck/.agents/skills/deck-skill/SKILL.md", scope: "repo" },
	{ name: "policy", path: "/etc/codex/skills/policy/SKILL.md", scope: "admin" },
];

test("the person's own Codex skills are turned off for a thread unless allowed; ZimmoCanvas's own are told by their folder", () => {
	expect(isOwnSkill(OWN)).toBe(true);
	expect(isOwnSkill("/Users/me/.agents/skills/mine/SKILL.md")).toBe(false);
	const off = (options: Json) => skillsConfigOf(options, LISTED).map((one) => one.path);
	// Codex's bundled ("system") skills are its own and stay on
	expect(off({ permission: "edit" })).toEqual(["/Users/me/.agents/skills/mine/SKILL.md"]);
	expect(off({ permission: "edit", skills: ["own"] })).toEqual(["/Users/me/.agents/skills/mine/SKILL.md"]);
	expect(off({ permission: "edit", skills: ["own", "user"] })).toEqual([]);
	// a narrator gets none, ZimmoCanvas's own included
	expect(off({ role: { narrates: true }, skills: ["user"] })).toEqual(LISTED.map((one) => one.path));
	expect(skillsConfigOf({}, LISTED).every((one) => one.enabled === false)).toBe(true);
	// Codex could not list them: a narrator still turns ZimmoCanvas's off by their folders
	expect(skillsConfigOf({}, null)).toEqual([]);
	expect(skillsConfigOf({ role: { narrates: true } }, null)).toEqual(skillsOffOf());
	expect(configOf({ permission: "edit", skills: ["user"] }, [], {}, LISTED).skills).toBeUndefined();
	expect(threadParamsOf({ permission: "edit" }, [], {}, LISTED).config.skills.config).toHaveLength(1);
});

test("a thread is started with the skills Codex listed, turned off as the agent's allowance says", async () => {
	const { runtime, until, calls } = harness();
	await runtime.start({ ...START, skills: ["own"] });
	await until((line) => line.type === "ready");
	expect(calls().find((call) => call.method === "skills/list").params).toEqual({ cwds: ["/deck"] });
	expect(calls().find((call) => call.method === "thread/start").params.config.skills.config).toEqual([
		{ path: "/Users/me/.agents/skills/mine/SKILL.md", enabled: false },
	]);
	runtime.close();
	const allowed = harness();
	await allowed.runtime.start({ ...START, skills: ["own", "user"] });
	await allowed.until((line) => line.type === "ready");
	expect(allowed.calls().find((call) => call.method === "thread/start").params.config.skills).toBeUndefined();
	expect((await codexListed()).can.skills).toEqual(["own", "user"]);
});

test("back to Default sends the default model and its own thinking level, so an earlier turn's choice does not stay", async () => {
	expect(defaultsOf([{ id: "a", isDefault: true, defaultReasoningEffort: "low" }, { id: "b", defaultReasoningEffort: "medium" }], "default", "default")).toEqual({ model: "a", effort: "low" });
	expect(defaultsOf([{ id: "a", isDefault: true, defaultReasoningEffort: "low" }, { id: "b", defaultReasoningEffort: "medium" }], "b", undefined)).toEqual({ model: "b", effort: "medium" });
	expect(defaultsOf(null, "default", "high")).toEqual({ model: null, effort: "high" });
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	await runtime.set!({ model: "gpt-other", effort: "high" });
	await runtime.turn("u1", "one", {});
	await until((line) => line.type === "done" && line.turn === "u1");
	await runtime.set!({ effort: "default" });
	expect(lines.filter((line) => line.type === "effort").at(-1)).toEqual({ type: "effort", level: "medium", model: "gpt-other" });
	await runtime.turn("u2", "two", {});
	await until((line) => line.type === "done" && line.turn === "u2");
	await runtime.set!({ model: "default" });
	await runtime.turn("u3", "three", {});
	await until((line) => line.type === "done" && line.turn === "u3");
	const turns = calls().filter((call) => call.method === "turn/start").map((call) => [call.params.model, call.params.effort]);
	expect(turns).toEqual([
		["gpt-other", "high"],
		["gpt-other", "medium"],
		["gpt-stand", "low"],
	]);
});

test("a turn counts its own tokens after a resume and after a rewind", async () => {
	const { runtime, lines, until } = harness();
	// th3 has 5000 tokens of history in the stand-in; the first turn after resuming it took 120
	await runtime.start({ ...START, session: "th3" });
	await runtime.turn("u1", "hello", {});
	expect((await until((line) => line.type === "done" && line.turn === "u1")).usage.tokens).toBe(120);
	await runtime.turn("u2", "again", {});
	expect((await until((line) => line.type === "done" && line.turn === "u2")).usage.tokens).toBe(120);
	// the rewind takes the thread's total back; the next turn still took 120
	await runtime.rewind!("u2", {});
	await runtime.turn("u3", "after", {});
	expect((await until((line) => line.type === "done" && line.turn === "u3")).usage.tokens).toBe(120);
	expect(lines.filter((line) => line.type === "usage" && line.turn === "u3").every((line) => line.tokens === 120)).toBe(true);
});

test("a steer under a turn whose turn/start fails is refused, never left waiting", async () => {
	const { runtime, until } = harness();
	await runtime.start(START);
	await until((line) => line.type === "ready");
	const turn = runtime.turn("u1", "reject this", {});
	const steered = runtime.steer!("u1", "and more", {}).then(
		() => "steered",
		(error: Error) => error.message,
	);
	const said = await Promise.race([steered, new Promise((resolve) => setTimeout(() => resolve("still waiting"), 3000))]);
	await turn;
	expect(said).toMatch(/ended before Codex started it|no turn running/);
	expect((await until((line) => line.type === "done")).error).toMatch(/turn refused/);
});

test("an approval offers only the decisions Codex allows, and Deny goes as the refusal it allows", async () => {
	expect(choicesOf(["accept", "decline"])).toEqual(["Allow", "Deny"]);
	expect(choicesOf(["accept", { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["touch"] } }, "cancel"])).toEqual(["Allow", "Deny"]);
	expect(choicesOf(null)).toEqual(["Allow", "Always allow", "Deny"]);
	expect(decisionOf("Deny", ["accept", "cancel"])).toBe("cancel");
	expect(decisionOf("Always allow", ["accept", "decline"])).toBe("accept");
	expect(decisionOf(null, ["accept", "decline"])).toBe("decline");
	const { runtime, lines, until, answer } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "askonce please", {});
	const asked = await until((line) => line.type === "ask");
	expect(asked.choices).toEqual(["Allow", "Deny"]);
	answer(asked.ask, "Deny");
	await until((line) => line.type === "done");
	expect(lines.find((line) => line.kind === "message")?.data.text).toBe("Decision: cancel");
});

test("a helper thread's question is withdrawn when Codex takes it back", async () => {
	const { runtime, lines, until } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "helper work", {});
	const asked = await until((line) => line.type === "ask");
	expect(asked.question).toBe("Helper asks?");
	expect(await until((line) => line.type === "withdrawn")).toEqual({ type: "withdrawn", ask: asked.ask });
	await until((line) => line.type === "done");
	expect(lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["The helper gave up."]);
});

test("a turn after a stop Codex outlived waits for the thread to go idle instead of colliding with it", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "stubborn work", {});
	await until((line) => line.kind === undefined && line.type === "mark");
	await runtime.stop();
	// ZimmoCanvas ends the turn after 4 s; Codex goes on half a second longer
	expect(await until((line) => line.type === "done" && line.turn === "u1", 6000)).toMatchObject({ stopped: true });
	await runtime.turn("u2", "hello after", {});
	const done = await until((line) => line.type === "done" && line.turn === "u2", 6000);
	expect(done.error).toBeUndefined();
	expect(lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["You said: hello after"]);
	expect(calls().filter((call) => call.method === "turn/start")).toHaveLength(2);
}, 15000);

test("a thread that cannot be resumed starts anew, and the person is told so in the next turn", async () => {
	const { runtime, lines, until } = harness();
	await runtime.start({ ...START, session: "gone-thread" });
	expect((await until((line) => line.type === "session")).session).toBe("th1");
	// nothing is said before a turn: a note belongs to one
	expect(lines.some((line) => line.kind === "status")).toBe(false);
	await runtime.turn("u1", "hello", {});
	await until((line) => line.type === "done");
	const notes = lines.filter((line) => line.kind === "status");
	expect(notes).toEqual([{ type: "event", turn: "u1", kind: "status", data: { note: "Codex could not reopen the earlier conversation (no rollout found for thread id gone-thread), so this one starts fresh." } }]);
	// said before the turn's own events, and only once
	expect(lines.indexOf(notes[0])).toBeLessThan(lines.findIndex((line) => line.kind === "message"));
	await runtime.turn("u2", "again", {});
	await until((line) => line.type === "done" && line.turn === "u2");
	expect(lines.filter((line) => line.kind === "status")).toHaveLength(1);
	// a thread resumed as asked says nothing
	runtime.close();
	const fine = harness();
	await fine.runtime.start({ ...START, session: "th1" });
	await fine.runtime.turn("u1", "hello", {});
	await fine.until((line) => line.type === "done");
	expect(fine.lines.some((line) => line.kind === "status")).toBe(false);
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

test("a helper is a live row: announced with its task, its steps and question tagged with it and its turn, also after that turn's done, ended with a summary", async () => {
	const { runtime, lines, until, answer } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "spawn a counter", {});
	const done = await until((line) => line.type === "done" && line.turn === "u1");
	expect(done.error).toBeUndefined();
	const helpersSaid = () => lines.filter((line) => line.kind === "helper");
	// announced once its thread started, then named by the task it was given
	expect(helpersSaid().slice(0, 2)).toEqual([
		{ type: "event", turn: "u1", kind: "helper", data: { id: "th1-h1", title: "Ramanujan", state: "running" } },
		{ type: "event", turn: "u1", kind: "helper", data: { id: "th1-h1", title: "Count the cards on the home canvas", state: "running" } },
	]);
	// the parent's own steps do not include the helper machinery
	expect(lines.filter((line) => line.kind === "tool.call" && !line.helper)).toEqual([]);
	// the helper asks after the turn ended: under the turn that started it, naming the helper
	const asked = await until((line) => line.type === "ask");
	expect(lines.indexOf(asked)).toBeGreaterThan(lines.indexOf(done));
	expect(asked).toMatchObject({ turn: "u1", question: "Allow Running ls cards?", detail: { tool: "Bash" }, helper: "th1-h1" });
	answer(asked.ask, "Allow");
	const ended = await until((line) => line.kind === "helper" && line.data.state !== "running");
	expect(ended).toEqual({ type: "event", turn: "u1", kind: "helper", data: { id: "th1-h1", title: "Count the cards on the home canvas", state: "done", summary: "Found 3 cards." } });
	const steps = lines.filter((line) => line.helper && line.type === "event");
	expect(steps.map((line) => line.kind)).toEqual(["tool.call", "tool.result", "tool.call", "tool.result", "file.changed", "message"]);
	expect(steps.every((line) => line.type === "event" && line.turn === "u1" && line.helper === "th1-h1")).toBe(true);
	expect(steps.find((line) => line.kind === "file.changed").data).toEqual({ path: "/deck/cards/count/index.html", tool: "Edit" });
	expect(steps.find((line) => line.kind === "tool.result").data).toEqual({ use: "hcmd", content: "a\nb\nc\n", error: false });
	// told once each: running, a better title, its end; the parent's turn had exactly one done and Codex began nothing
	expect(helpersSaid()).toHaveLength(3);
	expect(lines.filter((line) => line.type === "done")).toHaveLength(1);
	expect(lines.some((line) => line.type === "begun")).toBe(false);
	// the next turn is the person's as usual
	await runtime.turn("u2", "hello", {});
	await until((line) => line.type === "done" && line.turn === "u2");
});

test("when a helper's result makes Codex go on by itself, that turn is begun with an r- id and ends with one done", async () => {
	const { runtime, lines, until, answer } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "spawn and wake", {});
	await until((line) => line.type === "done" && line.turn === "u1");
	answer((await until((line) => line.type === "ask")).ask, "Allow");
	const begun = await until((line) => line.type === "begun");
	expect(begun.turn).toMatch(/^r-/);
	expect(begun.why).toMatch(/helper/);
	// the helper ended first, then the turn Codex began
	expect(lines.findIndex((line) => line.kind === "helper" && line.data.state === "done")).toBeLessThan(lines.indexOf(begun));
	const done = await until((line) => line.type === "done" && line.turn === begun.turn);
	expect(done).toMatchObject({ session: "th1", usage: { tokens: 50 } });
	expect(done.error).toBeUndefined();
	expect(lines.filter((line) => line.turn === begun.turn && line.kind === "message").map((line) => line.data.text)).toEqual(["The helper found 3 cards."]);
	expect(lines.find((line) => line.type === "mark" && line.turn === begun.turn)?.message).toBe("turn3");
	expect(lines.filter((line) => line.type === "done" && line.turn === begun.turn)).toHaveLength(1);
	// the person's next turn starts as usual after it, and a rewind can go back to the begun one
	await runtime.turn("u2", "thanks", {});
	expect((await until((line) => line.type === "done" && line.turn === "u2")).error).toBeUndefined();
	await runtime.rewind!(begun.turn, {});
});

test("a stop interrupts helper threads too, also after the turn that started them ended", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "spawnlong watch", {});
	await until((line) => line.type === "done" && line.turn === "u1");
	await until((line) => line.helper === "th1-h1" && line.kind === "message");
	await runtime.stop();
	const ended = await until((line) => line.kind === "helper" && line.data.state !== "running", 3000);
	expect(ended.data).toEqual({ id: "th1-h1", title: "Watch the build", state: "stopped", summary: "Still looking." });
	expect(calls().filter((call) => call.method === "turn/interrupt").map((call) => call.params)).toEqual([{ threadId: "th1-h1", turnId: "turn2" }]);
	expect(lines.filter((line) => line.type === "done")).toHaveLength(1);
});

test("a helper as Codex's second multi-agent runtime tells it: no thread start, its question routed by its activity item, its end heard after the turn", async () => {
	const { runtime, lines, until, answer } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "spawn v2 counter", {});
	await until((line) => line.type === "done" && line.turn === "u1");
	expect(lines.filter((line) => line.kind === "helper").map((line) => line.data)).toEqual([{ id: "th1-h1", title: "counter", state: "running" }]);
	// with no thread/started, the activity item alone makes the helper's thread this agent's
	const asked = await until((line) => line.type === "ask");
	expect(asked).toMatchObject({ turn: "u1", helper: "th1-h1" });
	answer(asked.ask, "Allow");
	// the parent tells its end under the turn that started it, which has ended: heard all the same, once
	const ended = await until((line) => line.kind === "helper" && line.data.state === "done");
	expect(ended).toEqual({ type: "event", turn: "u1", kind: "helper", data: { id: "th1-h1", title: "counter", state: "done", summary: "Found 3 cards." } });
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(lines.filter((line) => line.kind === "helper")).toHaveLength(2);
	expect(lines.filter((line) => line.helper && line.type === "event").map((line) => line.kind)).toEqual(["tool.call", "tool.result", "tool.call", "tool.result", "file.changed", "message"]);
});

test("a helper told only by the parent's items is tracked by them: its task, and its end as the parent heard it", async () => {
	const { runtime, lines, until } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "quiet links", {});
	await until((line) => line.type === "done");
	expect(lines.filter((line) => line.kind === "helper").map((line) => line.data)).toEqual([
		{ id: "th1-q1", title: "Check the links", state: "running" },
		{ id: "th1-q1", title: "Check the links", state: "done", summary: "All 12 links work." },
	]);
	expect(lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["Links checked."]);
});

test("a stop reaches a helper whose turn Codex never named, by reading its thread; one that says nothing is told stopped", async () => {
	const { runtime, until, calls } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "quietlong links", {});
	await until((line) => line.type === "done");
	await new Promise((resolve) => setTimeout(resolve, 50));
	await runtime.stop();
	await settleFor(() => calls().some((call) => call.method === "turn/interrupt"));
	expect(calls().find((call) => call.method === "thread/read").params).toEqual({ threadId: "th1-q1", includeTurns: true });
	expect(calls().find((call) => call.method === "turn/interrupt").params).toEqual({ threadId: "th1-q1", turnId: "turn2" });
	const ended = await until((line) => line.kind === "helper" && line.data.state === "stopped", 6000);
	expect(ended.data).toEqual({ id: "th1-q1", title: "Check the links", state: "stopped", summary: "Stopped" });
}, 10000);

/** Waits until a check holds, at most `ms`. */
async function settleFor(check: () => boolean, ms = 3000) {
	for (const until = Date.now() + ms; Date.now() < until && !check(); ) await new Promise((resolve) => setTimeout(resolve, 25));
	return check();
}

// ---------------------------------------------------------------------------------------------
// Many agents on one app-server (the module is shared)

const pidsIn = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(Number) : []);
const isRunning = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const settle = async (check: () => boolean, ms = 3000) => {
	for (const until = Date.now() + ms; Date.now() < until && !check(); ) await new Promise((resolve) => setTimeout(resolve, 25));
	return check();
};

test("two agents share one app-server, each with its own thread, events and tools key; one ending leaves the other", async () => {
	const pids = join(mkdtempSync(join(tmpdir(), "zc-codex-pids-")), "pids");
	process.env.CODEX_STANDIN_PIDS = pids;
	try {
		const a = harness();
		const b = harness();
		await a.runtime.start({ ...START, agent: "A", mcp: { url: "http://127.0.0.1:1/mcp", key: "key-A" } });
		await b.runtime.start({ ...START, agent: "B", mcp: { url: "http://127.0.0.1:1/mcp", key: "key-B" } });
		expect(pidsIn(pids)).toHaveLength(1);
		const sessionA = (await a.until((line) => line.type === "session")).session;
		const sessionB = (await b.until((line) => line.type === "session")).session;
		expect(sessionA).not.toBe(sessionB);
		expect(sharedState()).toMatchObject({ agents: 2, threads: 2, pid: pidsIn(pids)[0] });
		// both at once: each hears only its own turn, with its own key
		await Promise.all([a.runtime.turn("u1", "who am I", {}), b.runtime.turn("u1", "who am I", {})]);
		await Promise.all([a.until((line) => line.type === "done"), b.until((line) => line.type === "done")]);
		expect(a.lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["Key: key-A"]);
		expect(b.lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["Key: key-B"]);
		expect(a.lines.find((line) => line.type === "done").session).toBe(sessionA);
		expect(b.lines.find((line) => line.type === "done").session).toBe(sessionB);
		// a stop of one leaves the other's turn running
		await a.runtime.turn("u2", "slow work", {});
		await b.runtime.turn("u2", "slow work", {});
		await a.runtime.stop();
		expect(await a.until((line) => line.type === "done" && line.turn === "u2")).toMatchObject({ stopped: true });
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(b.lines.some((line) => line.type === "done" && line.turn === "u2")).toBe(false);
		await b.runtime.stop();
		await b.until((line) => line.type === "done" && line.turn === "u2");
		// A ends; B goes on, on the same app-server
		a.runtime.close();
		expect(sharedState()).toMatchObject({ agents: 1, threads: 1 });
		await b.runtime.turn("u3", "hello again", {});
		expect((await b.until((line) => line.type === "done" && line.turn === "u3")).error).toBeUndefined();
		expect(a.lines.filter((line) => line.turn === "u3")).toEqual([]);
		expect(pidsIn(pids)).toHaveLength(1);
		const pid = pidsIn(pids)[0]!;
		expect(isRunning(pid)).toBe(true);
		// the last one ends: the app-server goes with it
		b.runtime.close();
		expect(sharedState()).toEqual({ agents: 0, threads: 0, pid: null });
		expect(await settle(() => !isRunning(pid))).toBe(true);
	} finally {
		delete process.env.CODEX_STANDIN_PIDS;
	}
});

test("a question naming no thread goes to the only agent with a turn running", async () => {
	const a = harness();
	const b = harness();
	await a.runtime.start({ ...START, agent: "A" });
	await b.runtime.start({ ...START, agent: "B" });
	await b.runtime.turn("u1", "lone question", {});
	const asked = await b.until((line) => line.type === "ask");
	expect(asked).toMatchObject({ turn: "u1", question: "Which colour?", choices: ["Red", "Blue"] });
	expect(a.lines.some((line) => line.type === "ask")).toBe(false);
	b.answer(asked.ask, "Blue");
	await b.until((line) => line.type === "done");
	expect(b.lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["Picked: Blue"]);
});

test("an app-server that stopped ends the running turns with an error; the next turn starts one again and resumes each thread", async () => {
	const pids = join(mkdtempSync(join(tmpdir(), "zc-codex-pids-")), "pids");
	process.env.CODEX_STANDIN_PIDS = pids;
	try {
		const a = harness();
		const b = harness();
		await a.runtime.start({ ...START, agent: "A", mcp: { url: "u", key: "key-A" } });
		await b.runtime.start({ ...START, agent: "B", mcp: { url: "u", key: "key-B" } });
		const sessionA = (await a.until((line) => line.type === "session")).session;
		await a.runtime.turn("u1", "slow work", {});
		process.kill(pidsIn(pids)[0]!, "SIGKILL");
		expect((await a.until((line) => line.type === "done")).error).toMatch(/Codex stopped/);
		await a.runtime.turn("u2", "who now", {});
		await a.until((line) => line.type === "done" && line.turn === "u2");
		expect(a.lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["Key: key-A"]);
		await b.runtime.turn("u1", "who now", {});
		await b.until((line) => line.type === "done");
		expect(b.lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["Key: key-B"]);
		// one new app-server for both, each resuming its own thread
		expect(pidsIn(pids)).toHaveLength(2);
		const resumed = a.calls().filter((call) => call.method === "thread/resume").map((call) => call.params.threadId);
		expect(resumed).toContain(sessionA);
		expect(resumed).toHaveLength(2);
	} finally {
		delete process.env.CODEX_STANDIN_PIDS;
	}
});

test("`main.ts codex --shared` runs two agents on one app-server, ends one alone, and leaves nothing when its input closes", async () => {
	const dir = mkdtempSync(join(tmpdir(), "zc-codex-shared-"));
	const pids = join(dir, "pids");
	const child = spawn(process.execPath, [MAIN, "codex", "--shared"], { env: { ...process.env, ZIMMO_CODEX_BIN: STAND_IN, CODEX_STANDIN_PIDS: pids, CODEX_STANDIN_LOG: join(dir, "calls.jsonl") }, stdio: ["pipe", "pipe", "pipe"] });
	const said: Json[] = [];
	const waiters: (() => void)[] = [];
	let buffer = "";
	child.stdout.on("data", (data: Buffer) => {
		buffer += data.toString();
		let at: number;
		while ((at = buffer.indexOf("\n")) >= 0) {
			said.push(JSON.parse(buffer.slice(0, at)));
			buffer = buffer.slice(at + 1);
			for (const then of waiters.splice(0)) then();
		}
	});
	const until = (match: (line: Json) => boolean) =>
		new Promise<Json>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`no such line; said: ${JSON.stringify(said).slice(-600)}`)), 5000);
			const look = () => {
				const found = said.find(match);
				if (found) {
					clearTimeout(timer);
					resolve(found);
				} else waiters.push(look);
			};
			look();
		});
	const write = (line: Json) => child.stdin.write(`${JSON.stringify(line)}\n`);
	write({ ...START, for: "A", agent: "A", mcp: { url: "u", key: "key-A" } });
	write({ ...START, for: "B", agent: "B", mcp: { url: "u", key: "key-B" } });
	write({ type: "turn", for: "A", turn: "u1", message: "who", context: {} });
	write({ type: "turn", for: "B", turn: "u1", message: "who", context: {} });
	await until((line) => line.type === "done" && line.for === "A");
	await until((line) => line.type === "done" && line.for === "B");
	const words = (agent: string) => said.filter((line) => line.for === agent && line.kind === "message").map((line) => line.data.text);
	expect(words("A")).toEqual(["Key: key-A"]);
	expect(words("B")).toEqual(["Key: key-B"]);
	expect(pidsIn(pids)).toHaveLength(1);
	const pid = pidsIn(pids)[0]!;
	write({ type: "end", for: "A" });
	write({ type: "turn", for: "B", turn: "u2", message: "still here", context: {} });
	await until((line) => line.type === "done" && line.for === "B" && line.turn === "u2");
	expect(words("B")).toContain("You said: still here");
	expect(isRunning(pid)).toBe(true);
	child.stdin.end();
	await new Promise((resolve) => child.on("exit", resolve));
	expect(await settle(() => !isRunning(pid))).toBe(true);
	expect(pidsIn(pids)).toHaveLength(1);
}, 15000);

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

test("each turn ends with what the thread has cost so far, in dollars, in its usage and its done", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "hello", {});
	expect((await until((line) => line.type === "done" && line.turn === "u1")).usage.cost).toBe(0.025);
	expect(lines.find((line) => line.type === "usage" && line.cost !== undefined)).toMatchObject({ turn: "u1", tokens: 120, cost: 0.025 });
	await runtime.turn("u2", "again", {});
	// a running total: the core takes a turn's cost as what it added
	expect((await until((line) => line.type === "done" && line.turn === "u2")).usage.cost).toBe(0.05);
	expect(calls().filter((call) => call.method === "account/usage/read").map((call) => call.params)).toEqual([{ threadId: "th1" }, { threadId: "th1" }]);
});

test("a server that cannot say what a thread costs leaves the cost out, and is asked once", async () => {
	process.env.CODEX_STANDIN_NO_COST = "1";
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "hello", {});
	expect((await until((line) => line.type === "done" && line.turn === "u1")).usage.cost).toBeUndefined();
	await runtime.turn("u2", "again", {});
	await until((line) => line.type === "done" && line.turn === "u2");
	expect(lines.some((line) => line.type === "usage" && "cost" in line)).toBe(false);
	expect(calls().filter((call) => call.method === "account/usage/read")).toHaveLength(1);
});

test("Codex's commands are told at the start; a skill runs by name as a skill part of the turn", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	const told = await until((line) => line.type === "commands");
	expect(told.commands.map((one: Json) => `${one.from}:${one.name}`)).toEqual(["runtime:compact", "runtime:review", "skill:zimmo:drawing", "skill:imagegen", "skill:deck-skill"]);
	await runtime.turn("u1", "/deck-skill tidy up", { subject: "#card/a" });
	await until((line) => line.type === "done");
	const input = calls().find((call) => call.method === "turn/start").params.input;
	expect(input[0].text).toMatch(/^\$deck-skill tidy up\n\n<context>/);
	expect(input.at(-1)).toEqual({ type: "skill", name: "deck-skill", path: "/deck/.agents/skills/deck-skill/SKILL.md" });
	// a command Codex does not have goes as words
	await runtime.turn("u2", "/mine please", {});
	await until((line) => line.type === "done" && line.turn === "u2");
	expect(calls().filter((call) => call.method === "turn/start").at(-1).params.input).toHaveLength(1);
	expect(lines.filter((line) => line.type === "done")).toHaveLength(2);
});

test("/compact runs Codex's compaction as its turn, told with the window before and after; one Codex does by itself is told the same", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "hello", {});
	await until((line) => line.type === "done" && line.turn === "u1");
	await runtime.turn("u2", "/compact", {});
	const done = await until((line) => line.type === "done" && line.turn === "u2");
	expect(done.error).toBeUndefined();
	expect(calls().find((call) => call.method === "thread/compact/start").params).toEqual({ threadId: "th1" });
	expect(calls().filter((call) => call.method === "turn/start")).toHaveLength(1);
	expect(lines.filter((line) => line.type === "compacted")).toEqual([{ type: "compacted", turn: "u2", before: 120, after: 900 }]);
	// nothing goes back to before a compaction alone
	expect(lines.some((line) => line.type === "mark" && line.turn === "u2")).toBe(false);
	expect(lines.some((line) => line.type === "begun")).toBe(false);
	await runtime.turn("u3", "compactauto", {});
	await until((line) => line.type === "done" && line.turn === "u3");
	expect(lines.filter((line) => line.type === "compacted").at(-1)).toEqual({ type: "compacted", turn: "u3", before: 240000, after: 12000 });
	expect(lines.filter((line) => line.turn === "u3" && line.kind === "message").map((line) => line.data.text)).toEqual(["Went on after compacting."]);
});

test("/review reviews the uncommitted changes, its findings the turn's one message; a stop reaches its inner turn", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "/review", {});
	const done = await until((line) => line.type === "done" && line.turn === "u1");
	expect(done.error).toBeUndefined();
	expect(calls().find((call) => call.method === "review/start").params).toEqual({ threadId: "th1", target: { type: "uncommittedChanges" }, delivery: "inline" });
	// told once, though Codex says the findings twice, and the reviewer's own raw words are not streamed
	expect(lines.filter((line) => line.kind === "message").map((line) => line.data.text)).toEqual(["1. [P1] cards/a/index.html: the button has no label."]);
	expect(lines.some((line) => line.kind === "delta")).toBe(false);
	// the inner turn Codex runs the review in is the review's, never a turn Codex began by itself
	expect(lines.some((line) => line.type === "begun")).toBe(false);
	expect(lines.find((line) => line.type === "mark")).toEqual({ type: "mark", turn: "u1", message: "turn1" });
	expect(done.usage.cost).toBe(0.025);
	await runtime.turn("u2", "/review slow and careful", {});
	await until((line) => line.type === "mark" && line.turn === "u2");
	await new Promise((resolve) => setTimeout(resolve, 50));
	await expect(runtime.steer!("u2", "and the footer", {})).rejects.toThrow(/reviewing/);
	await runtime.stop();
	expect(await until((line) => line.type === "done" && line.turn === "u2")).toMatchObject({ stopped: true });
	// Codex refuses an interrupt of the review's root turn: the inner one is interrupted
	expect(calls().filter((call) => call.method === "turn/interrupt").map((call) => call.params.turnId)).toEqual(["turn4"]);
	expect(lines.filter((line) => line.type === "done")).toHaveLength(2);
});

test("the model's plan is the turn's to-do list, whole each time it changes", async () => {
	const { runtime, lines, until } = harness();
	await runtime.start(START);
	await runtime.turn("u1", "plan it", {});
	await until((line) => line.type === "done" && line.turn === "u1");
	const lists = lines.filter((line) => line.kind === "todo").map((line) => line.data.items.map((one: Json) => one.state).join(","));
	expect(lists).toEqual(["active,pending,pending", "done,active,pending", "done,done,active", "done,done,done"]);
	expect(lines.find((line) => line.kind === "todo")).toMatchObject({ type: "event", turn: "u1", data: { items: [{ text: "Read the card", state: "active" }, { text: "Change the colour" }, { text: "Check it" }] } });
	// a plan Codex wrote out in Markdown is a to-do list too
	await runtime.turn("u2", "planitem", {});
	await until((line) => line.type === "done" && line.turn === "u2");
	expect(lines.filter((line) => line.kind === "todo" && line.turn === "u2").map((line) => line.data.items)).toEqual([
		[
			{ text: "Read the card", state: "done" },
			{ text: "Change the colour", state: "pending" },
			{ text: "Check it", state: "pending" },
		],
	]);
});

test("the reply is streamed as deltas of new words, at most 20 a second, and its closing message holds it whole", async () => {
	const { runtime, lines, until } = harness();
	const times: number[] = [];
	const before = lines.push.bind(lines);
	lines.push = (...added: Json[]) => {
		for (const one of added) if (one.kind === "delta") times.push(Date.now());
		return before(...added);
	};
	await runtime.start(START);
	await runtime.turn("u1", "stream it", {});
	await until((line) => line.type === "done");
	const deltas = lines.filter((line) => line.kind === "delta");
	const message = lines.find((line) => line.kind === "message");
	// what was streamed is the reply's start; the rest comes with the closing message, never after it
	expect(message.data.text.startsWith(deltas.map((line) => line.data.text).join(""))).toBe(true);
	expect(deltas[0].data.text.startsWith("one")).toBe(true);
	expect(message.data.text.split(" ")).toHaveLength(30);
	// 30 pieces from Codex, coalesced
	expect(deltas.length).toBeGreaterThan(1);
	expect(deltas.length).toBeLessThan(15);
	for (let at = 1; at < times.length; at++) expect(times[at]! - times[at - 1]!).toBeGreaterThanOrEqual(DELTA_GAP - 5);
	expect(deltas.every((line) => line.turn === "u1")).toBe(true);
	expect(lines.indexOf(message)).toBeGreaterThan(lines.indexOf(deltas.at(-1)));
});

test("a model or thinking level set during a turn reaches that turn; a permission waits for the next", async () => {
	const { runtime, lines, until, calls } = harness();
	await runtime.start(START);
	expect((await until((line) => line.type === "ready")).can.live).toEqual(["model", "effort"]);
	await runtime.turn("u1", "live work", {});
	await until((line) => line.type === "mark");
	await new Promise((resolve) => setTimeout(resolve, 30));
	await runtime.set!({ model: "gpt-other" });
	await until((line) => line.kind === "message" && line.data.text === "Now on gpt-other at medium");
	await runtime.set!({ effort: "high" });
	await until((line) => line.kind === "message" && line.data.text === "Now on gpt-other at high");
	await runtime.set!({ permission: "auto" });
	expect(calls().filter((call) => call.method === "turn/settings/update").map((call) => call.params)).toEqual([
		{ threadId: "th1", turnId: "turn1", model: "gpt-other", effort: "medium" },
		{ threadId: "th1", turnId: "turn1", model: "gpt-other", effort: "high" },
	]);
	await runtime.stop();
	await until((line) => line.type === "done");
	// the next turn carries all three
	await runtime.turn("u2", "hello", {});
	await until((line) => line.type === "done" && line.turn === "u2");
	expect(calls().filter((call) => call.method === "turn/start").at(-1).params).toMatchObject({ model: "gpt-other", effort: "high", approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } });
	// between turns there is no turn to change
	await runtime.set!({ model: "gpt-stand" });
	expect(calls().filter((call) => call.method === "turn/settings/update")).toHaveLength(2);
	expect(lines.filter((line) => line.type === "done")).toHaveLength(2);
}, 15000);

// ---------------------------------------------------------------------------------------------
// Signing in with ChatGPT (device code)

const LOGIN_STAND_IN = fileURLToPath(new URL("./stand-ins/codex-login.mjs", import.meta.url));

test("the device code and its page are read from what `codex login --device-auth` prints, escapes and all", () => {
	const printed =
		"\nWelcome to Codex [v\u001b[90m0.177.4\u001b[0m]\n\u001b[90mOpenAI's command-line coding agent\u001b[0m\n\nFollow these steps to sign in with ChatGPT using device code authorization:\n\n" +
		"1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n";
	expect(deviceCodeOf(printed)).toBeNull();
	const more = printed + "2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94m08VS-IOSRH\u001b[0m\n\n";
	expect(deviceCodeOf(more)).toEqual({ url: "https://auth.openai.com/codex/device", code: "08VS-IOSRH" });
});

test("who signed in comes from the id token's claims; a folder without one says nothing", () => {
	const folder = mkdtempSync(join(tmpdir(), "zc-codex-id-"));
	expect(identityOf(folder)).toEqual({});
	const claims = { email: "ada@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "plus" } };
	writeFileSync(join(folder, "auth.json"), JSON.stringify({ tokens: { id_token: `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s` } }));
	expect(identityOf(folder)).toEqual({ email: "ada@example.com", plan: "Plus" });
});

test("Codex offers a ChatGPT sign-in into a folder of the account's own, handed over as CODEX_HOME", async () => {
	const listed = await codexListed();
	expect(listed.auth).toEqual({ key: "OPENAI_API_KEY", keyTitle: "OpenAI API key", login: [{ method: "chatgpt", title: "ChatGPT subscription", sub: "Plus, Pro, Business or Enterprise, for Codex" }], folderEnv: ["CODEX_HOME"] });
});

/** Runs `main.ts login codex chatgpt <folder>` on the stand-in; the lines it said, once it ends. */
function loginRun(mode: string, folder: string, extra: Record<string, string> = {}) {
	const child = spawn(process.execPath, [MAIN, "login", "codex", "chatgpt", folder], { env: { ...process.env, ZIMMO_CODEX_BIN: LOGIN_STAND_IN, ZIMMO_STAND_IN_LOGIN: mode, OPENAI_API_KEY: "sk-other", ...extra }, stdio: ["pipe", "pipe", "pipe"] });
	const lines: Json[] = [];
	let buffer = "";
	child.stdout.on("data", (data: Buffer) => {
		buffer += data.toString();
		const parts = buffer.split("\n");
		buffer = parts.pop()!;
		for (const part of parts) if (part.trim()) lines.push(JSON.parse(part));
	});
	const ended = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
	return { child, lines, ended };
}

test("a sign-in says the page and the code, then who signed in, with the sign-in kept in the account's folder", async () => {
	const folder = join(mkdtempSync(join(tmpdir(), "zc-codex-login-")), "account");
	const run = loginRun("ok", folder);
	expect(await run.ended).toBe(0);
	expect(run.lines).toEqual([
		{ type: "link", url: "https://auth.openai.com/codex/device", code: "ABCD-12345", paste: false },
		{ type: "done", method: "chatgpt", email: "ada@example.com", plan: "Pro", kind: "subscription" },
	]);
	expect(readFileSync(join(folder, "config.toml"), "utf8")).toContain('cli_auth_credentials_store = "file"');
	expect(existsSync(join(folder, "auth.json"))).toBe(true);
}, 15_000);

test("a sign-in Codex gives up on fails in words a person can act on", async () => {
	const run = loginRun("fail", mkdtempSync(join(tmpdir(), "zc-codex-login-")));
	expect(await run.ended).toBe(0);
	expect(run.lines[0].type).toBe("link");
	expect(run.lines[1].type).toBe("failed");
	expect(run.lines[1].message).toMatch(/device code expired.*Try again/);
}, 15_000);

test("closing stdin cancels the sign-in and ends Codex with it", async () => {
	const dir = mkdtempSync(join(tmpdir(), "zc-codex-login-"));
	const pidFile = join(dir, "pid");
	const run = loginRun("hang", join(dir, "account"), { ZIMMO_STAND_IN_PID: pidFile });
	while (!run.lines.length) await new Promise((resolve) => setTimeout(resolve, 50));
	expect(run.lines[0]).toMatchObject({ type: "link", code: "ABCD-12345", paste: false });
	run.child.stdin.end();
	await run.ended;
	expect(run.lines.at(-1)).toEqual({ type: "failed", message: "Cancelled" });
	const pid = Number(readFileSync(pidFile, "utf8"));
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(() => process.kill(pid, 0)).toThrow();
}, 15_000);

test("an unknown sign-in method is refused", async () => {
	const child = spawn(process.execPath, [MAIN, "login", "codex", "sso", "/tmp/nowhere-zc"], { env: { ...process.env, ZIMMO_CODEX_BIN: LOGIN_STAND_IN }, stdio: ["pipe", "pipe", "pipe"] });
	let out = "";
	child.stdout.on("data", (data: Buffer) => (out += data.toString()));
	await new Promise((resolve) => child.on("exit", resolve));
	expect(JSON.parse(out.trim())).toMatchObject({ type: "failed" });
});

test("`models codex` lists the account's models with no session, as the core asks before any agent has run", async () => {
	const child = spawn(process.execPath, [MAIN, "models", "codex"], { env: { ...process.env, ZIMMO_CODEX_BIN: STAND_IN }, stdio: ["ignore", "pipe", "ignore"] });
	let out = "";
	child.stdout.on("data", (data: Buffer) => (out += data.toString()));
	const code = await new Promise((resolve) => child.on("exit", resolve));
	expect(code).toBe(0);
	const said = JSON.parse(out.trim().split("\n").at(-1)!);
	expect(said.type).toBe("models");
	expect(said.models.map((one: Json) => one.id)).toEqual(["default", "gpt-stand", "gpt-other"]);
});
