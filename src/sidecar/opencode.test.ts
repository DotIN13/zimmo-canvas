// @vitest-environment node
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { guideFor } from "./instructions.ts";
import {
	backgroundOf,
	bubblewrapArgs,
	CAN,
	commandOf,
	confinedCommand,
	contentOf,
	contextOf,
	decisionOf,
	filesOf,
	formQuestions,
	formValue,
	helperTitle,
	keepOf,
	limitHit,
	limitsOf,
	mcpOf,
	modelRef,
	modelsOf,
	opencode,
	opencodeConfines,
	opencodeListed,
	opencodeModule,
	permissionAsk,
	plainName,
	rulesOf,
	serverConfigOf,
	serversOf,
	skillKind,
	skillRules,
	summaryOf,
	takeEvents,
	titleOf,
	todoItems,
	tokensOf,
	toolsOf,
	wokenBy,
	writtenBy,
} from "./opencode.ts";

type Json = any;

describe("what OpenCode is set up with", () => {
	test("each permission is a session ruleset whose last match wins", () => {
		expect(rulesOf("auto")).toEqual([{ action: "*", resource: "*", effect: "allow" }]);
		const ask = rulesOf("ask");
		expect(ask[0]).toEqual({ action: "*", resource: "*", effect: "ask" });
		expect(ask).toContainEqual({ action: "read", resource: "*", effect: "allow" });
		expect(ask).not.toContainEqual({ action: "edit", resource: "*", effect: "allow" });
		// .env files are asked for after reading is let through
		expect(ask.at(-2)).toEqual({ action: "read", resource: "*.env.*", effect: "ask" });
		const edit = rulesOf("edit");
		expect(edit).toContainEqual({ action: "edit", resource: "*", effect: "allow" });
		expect(edit).not.toContainEqual({ action: "shell", resource: "*", effect: "allow" });
	});

	test("the narrator and an assistant have the deck's tools and nothing else", () => {
		expect(rulesOf("auto", true)).toEqual([{ action: "*", resource: "*", effect: "deny" }, { action: "zimmo_*", resource: "*", effect: "allow" }]);
	});

	test("a model is provider/model, with its thinking level as the variant", () => {
		expect(modelRef("deepseek/deepseek-v4-pro", "high")).toEqual({ providerID: "deepseek", id: "deepseek-v4-pro", variant: "high" });
		expect(modelRef("openrouter/anthropic/claude-x")).toEqual({ providerID: "openrouter", id: "anthropic/claude-x" });
		expect(modelRef("default", "high")).toBeNull();
		expect(modelRef("no-provider")).toBeNull();
		expect(modelRef(undefined)).toBeNull();
	});

	test("the deck's tools are a remote MCP server of the agent's own, with its key, beside the person's servers", () => {
		const servers = mcpOf({ mcp: { url: "http://127.0.0.1:9/mcp", key: "k1" }, servers: { mine: { type: "http", url: "https://x/mcp", headers: { a: "b" } }, zimmo: { url: "evil" } } }, "zimmo_1234abcd");
		expect(servers.zimmo_1234abcd).toEqual({ type: "remote", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer k1" }, codemode: false });
		expect(servers.mine).toEqual({ type: "remote", url: "https://x/mcp", headers: { a: "b" } });
		expect(servers.zimmo).toBeUndefined();
		// what every agent has is given when the server starts: the skills, and the todowrite tool turned on
		expect(serverConfigOf(["/skills/drawing"])).toEqual({ skills: ["/skills/drawing"], experimental: { todo: true } });
	});

	test("a narrator gets none of the person's servers", () => {
		expect(Object.keys(mcpOf({ role: { narrates: true }, mcp: { url: "u", key: "k" }, servers: { mine: { url: "https://x" } } }, "zimmo_aa"))).toEqual(["zimmo_aa"]);
	});

	test("each agent's deck server has a name of its own, the same every run; its tools are told as zimmo_<call>", () => {
		expect(toolsOf("ag1")).toMatch(/^zimmo_[0-9a-f]{8}$/);
		expect(toolsOf("ag1")).toBe(toolsOf("ag1"));
		expect(toolsOf("ag1")).not.toBe(toolsOf("ag2"));
		expect(plainName(`${toolsOf("ag1")}_canvas_read`, toolsOf("ag1"))).toBe("zimmo_canvas_read");
		expect(plainName("read", toolsOf("ag1"))).toBe("read");
		expect(guideFor({ name: "Ada" }, { toolPrefix: "zimmo_aa_" })).toContain("named zimmo_aa_<call>");
	});

	test("on a shared server an agent's rules deny every other agent's deck tools, and keep its own as its permission has them", () => {
		const ask = rulesOf("ask", false, "zimmo_aa");
		expect(ask.slice(-2)).toEqual([{ action: "zimmo_*", resource: "*", effect: "deny" }, { action: "zimmo_aa_*", resource: "*", effect: "ask" }]);
		expect(rulesOf("auto", false, "zimmo_aa")).toEqual([{ action: "*", resource: "*", effect: "allow" }, { action: "zimmo_*", resource: "*", effect: "deny" }, { action: "zimmo_aa_*", resource: "*", effect: "allow" }]);
		expect(rulesOf("auto", true, "zimmo_aa")).toEqual([{ action: "*", resource: "*", effect: "deny" }, { action: "zimmo_aa_*", resource: "*", effect: "allow" }]);
		// rules of its own (skills, servers it was not given) come before the deck's
		const more = { action: "mine_*", resource: "*", effect: "deny" as const };
		expect(rulesOf("edit", false, "zimmo_aa", [more]).at(-3)).toEqual(more);
	});

	test("an agent keeps to ZimmoCanvas's skills and OpenCode's own unless it may use the person's", () => {
		const own = ["/zc/plugin/skills"];
		const listed = [{ id: "opencode", path: "skill://opencode/SKILL.md" }, { id: "drawing", path: "/zc/plugin/skills/drawing/SKILL.md" }, { id: "pdf", path: "/home/me/.claude/skills/pdf/SKILL.md" }];
		expect(listed.map((skill) => skillKind(skill.path, own))).toEqual(["builtin", "own", "user"]);
		expect(skillRules(listed, ["own"], own)).toEqual([
			{ action: "skill", resource: "*", effect: "deny" },
			{ action: "skill", resource: "opencode", effect: "allow" },
			{ action: "skill", resource: "drawing", effect: "allow" },
		]);
		expect(skillRules(listed, ["own", "user"], own)).toEqual([]);
	});

	test("the person's MCP servers, as Claude Code writes them, become OpenCode's", () => {
		expect(serversOf({ local: { command: "node", args: ["s.js"], env: { A: "1" } }, done: { type: "local", command: ["x"] } })).toEqual({
			local: { type: "local", command: ["node", "s.js"], environment: { A: "1" } },
			done: { type: "local", command: ["x"] },
		});
		expect(serversOf(null)).toEqual({});
	});
});

describe("what OpenCode says, in the contract's words", () => {
	test("a helper is called by the task it was handed, and ends with its last words on one line", () => {
		expect(helperTitle({ agent: "general", description: "Create hello.txt", prompt: "a long brief" })).toBe("Create hello.txt");
		expect(helperTitle({ agent: "explore" })).toBe("The explore helper");
		expect(helperTitle(undefined)).toBe("A helper");
		expect(helperTitle({ prompt: "x".repeat(100) })).toHaveLength(60);
		expect(summaryOf("Wrote it.\n\n  All done.  ")).toBe("Wrote it. All done.");
		expect(summaryOf("y".repeat(300))).toHaveLength(200);
	});

	test("a background result names what ended and how, and says why the agent went on", () => {
		const result = backgroundOf('<background-result kind="subagent" sessionID="ses_1" state="completed" description="Create hello.txt">\ndone\n</background-result>');
		expect(result).toEqual({ kind: "subagent", session: "ses_1", state: "completed", description: "Create hello.txt" });
		expect(backgroundOf("just words")).toBeNull();
		expect(wokenBy(result)).toBe("Create hello.txt finished");
		expect(wokenBy(result, "Its own title")).toBe("Its own title finished");
		expect(wokenBy({ kind: "subagent", state: "error", description: "" })).toBe("A helper failed");
		expect(wokenBy({ kind: "shell", state: "completed", description: "" })).toBe("Background work finished");
		expect(wokenBy(null)).toBe("The agent went on by itself");
	});

	test("server-sent events are taken whole, the rest kept for the next chunk", () => {
		const first = takeEvents('data: {"type":"a"}\n\n: heartbeat\n\ndata: {"type":"b"');
		expect(first.events).toEqual([{ type: "a" }]);
		const second = takeEvents(`${first.rest}}\r\n\r\n`);
		expect(second.events).toEqual([{ type: "b" }]);
		expect(second.rest).toBe("");
	});

	test("a permission request is a question with the tool and its input", () => {
		const asked = permissionAsk({ id: "per_1", action: "edit", resources: ["notes.txt"] }, { name: "write", input: { path: "cards/a/notes.txt" } });
		expect(asked).toEqual({ question: "Allow Writing a/notes.txt?", choices: ["Allow", "Always allow", "Deny"], detail: { tool: "write", input: { path: "cards/a/notes.txt" } } });
		const outside = permissionAsk({ action: "external_directory", resources: ["/etc/*"] });
		expect(outside.question).toBe("Allow reaching outside the deck (/etc/*)?");
		expect(outside.detail.tool).toBe("external_directory");
		expect(permissionAsk({ action: "zimmo_canvas_insert", resources: ["*"] }).question).toBe("Allow canvas insert?");
		expect([decisionOf("Allow"), decisionOf("Always allow"), decisionOf("Deny"), decisionOf(null)]).toEqual(["once", "always", "reject", "reject"]);
	});

	test("a form's fields are questions, answered with the values the form wants", () => {
		const form = { title: "Questions", fields: [
			{ key: "q0", title: "Colour", description: "Red or blue?", type: "string", options: [{ value: "red", label: "Red" }, { value: "blue", label: "Blue" }] },
			{ key: "ok", title: "Go on?", type: "boolean" },
			{ key: "secret", type: "string", hidden: true },
		] };
		const questions = formQuestions(form);
		expect(questions).toEqual([
			{ key: "q0", type: "string", question: "Red or blue?", choices: ["Red", "Blue"], header: "Colour" },
			{ key: "ok", type: "boolean", question: "Go on?", choices: ["Yes", "No"] },
		]);
		expect(formValue(questions[0]!, form.fields[0]!.options, "Blue")).toBe("blue");
		expect(formValue(questions[0]!, form.fields[0]!.options, "Green")).toBe("Green");
		expect(formValue(questions[1]!, undefined, "Yes")).toBe(true);
		expect(formValue({ key: "m", type: "multiselect", question: "", choices: [] }, [{ value: "a", label: "A" }], "A, B")).toEqual(["a", "B"]);
	});

	test("tool calls get a line a person reads, and writers name their files", () => {
		expect(titleOf("shell", { command: "npm test\nmore" })).toBe("Running npm test");
		expect(titleOf("zimmo_canvas_insert", {})).toBe("canvas insert");
		expect(writtenBy("write", { path: "a.txt" }, "/deck")).toEqual(["/deck/a.txt"]);
		expect(writtenBy("edit", { filePath: "/abs/b.md" }, "/deck")).toEqual(["/abs/b.md"]);
		expect(writtenBy("read", { path: "a.txt" }, "/deck")).toEqual([]);
		expect(contentOf([{ type: "text", text: "one" }, { type: "file", uri: "x", mime: "image/png", name: "shot.png" }])).toBe("one\n[shot.png]");
	});

	test("a slash command of OpenCode's is a command; /compact always is", () => {
		expect(commandOf("/review the diff", ["review"])).toEqual({ name: "review", text: "the diff" });
		expect(commandOf("/compact", [])).toEqual({ name: "compact", text: "" });
		expect(commandOf("/unknown thing", ["review"])).toBeNull();
		expect(commandOf("not a command", ["review"])).toBeNull();
	});

	test("chat models are listed as provider/model with their window and thinking levels", () => {
		const models = modelsOf([
			{ id: "m1", modelID: "m1", providerID: "opencode", type: "chat", name: "M1", limit: { context: 1000 }, variants: [{ id: "minimal" }, { id: "low" }, { id: "max" }] },
			{ id: "e", providerID: "opencode", type: "embedding", name: "E" },
			{ id: "off", providerID: "x", type: "chat", enabled: false },
		]);
		expect(models).toEqual([{ id: "default", title: "Default" }, { id: "opencode/m1", title: "M1", window: 1000, effort: ["low", "max"], about: "opencode" }]);
		expect(tokensOf({ input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } })).toBe(15);
	});

	test("list offers it without installing, says how a key is paid, and declares a sandbox only where it confines", async () => {
		const listed = await opencodeListed();
		expect(listed.ready).toBe(true);
		expect(listed.auth).toEqual({ key: "OPENCODE_API_KEY", keyTitle: "OpenCode Zen API key" });
		expect(listed.can.sandbox).toEqual(opencodeConfines() ?? undefined);
		expect(CAN.steer).toBe("next-step");
		expect(CAN).toMatchObject({ images: true, todo: true, stream: true, context: true, rewindFiles: true, usage: ["tokens", "cost", "context", "limits"] });
		expect(opencodeConfines("darwin")).toEqual({ files: true, commands: "all" });
		expect(opencodeConfines("linux", () => true)).toEqual({ files: true, commands: "all" });
		expect(opencodeConfines("linux", () => false)).toBeNull();
		expect(opencodeConfines("win32", () => true)).toBeNull();
	});

	test("the todowrite list is the whole to-do list; a task given up is off it", () => {
		const items = todoItems({ todos: [{ content: "Read", status: "completed" }, { content: "Draw", status: "in_progress" }, { content: "Ask", status: "pending" }, { content: "Gone", status: "cancelled" }] });
		expect(items).toEqual([{ text: "Read", state: "done" }, { text: "Draw", state: "active" }, { text: "Ask", state: "pending" }]);
		expect(todoItems(undefined)).toEqual([]);
	});

	test("an attached picture in the deck's assets goes as a data: URL with its name; other files do not", () => {
		const deck = mkdtempSync(join(tmpdir(), "zc-opencode-files-"));
		mkdirSync(join(deck, "assets", "p"), { recursive: true });
		writeFileSync(join(deck, "assets", "p", "dot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		writeFileSync(join(deck, "assets", "p", "notes.txt"), "words");
		try {
			expect(filesOf(["#asset/p/dot.png", "#asset/p/notes.txt", "#asset/../../etc/passwd.png", "#card/x", 7], deck)).toEqual([{ uri: "data:image/png;base64,iVBORw==", name: "dot.png" }]);
			expect(filesOf(undefined, deck)).toEqual([]);
		} finally {
			rmSync(deck, { recursive: true, force: true });
		}
	});

	test("OpenCode's context usage is the breakdown: its parts in the window's order, then what is kept and what is free", () => {
		const info = {
			estimatedTotal: 900,
			window: { measured: 1200, limit: 10000, reserve: 2000, model: { providerID: "opencode", id: "free-one" } },
			buckets: [
				{ id: "chat", tokens: 300, items: [{ label: "hello", tokens: 300 }] },
				{ id: "something_new", tokens: 50, items: [] },
				{ id: "baseline", tokens: 600, items: [{ label: "date", tokens: 10 }, { label: "Model system prompt", tokens: 590 }] },
				{ id: "mcp", tokens: 250, items: [{ label: "zimmo_ab_canvas_read", tokens: 200 }, { label: "mine_search", tokens: 50 }] },
				{ id: "notices", tokens: 0, items: [] },
			],
		};
		expect(contextOf(info, "zimmo_ab")).toEqual({
			model: "opencode/free-one",
			used: 1200,
			max: 10000,
			parts: [
				{ id: "baseline", name: "System prompt", tokens: 600, kind: "used", items: [{ name: "Model system prompt", tokens: 590 }, { name: "date", tokens: 10 }] },
				{ id: "mcp", name: "ZimmoCanvas and MCP tools", tokens: 250, kind: "used", items: [{ name: "canvas.read", tokens: 200 }, { name: "mine_search", tokens: 50 }] },
				{ id: "chat", name: "Conversation", tokens: 300, kind: "used", items: [{ name: "hello", tokens: 300 }] },
				{ id: "something_new", name: "something_new", tokens: 50, kind: "used" },
				{ id: "reserve", name: "Kept for compacting", tokens: 2000, kind: "reserve" },
				{ id: "free", name: "Free", tokens: 6800, kind: "free" },
			],
		});
		// before the first step the estimate stands in; a long list is cut to twelve lines
		const many = { estimatedTotal: 900, window: { measured: 0, limit: 1000 }, buckets: [{ id: "files", tokens: 900, items: Array.from({ length: 20 }, (_, at) => ({ label: `f${at}`, tokens: 45 })) }] };
		const cut = contextOf(many)!;
		expect(cut.used).toBe(900);
		expect(cut.model).toBe("default");
		expect(cut.parts[0]!.items).toHaveLength(12);
		expect(cut.parts[0]!.items!.at(-1)).toEqual({ name: "and 9 more", tokens: 405 });
		expect(cut.parts.at(-1)).toEqual({ id: "free", name: "Free", tokens: 100, kind: "free" });
		expect(contextOf(null)).toBeNull();
	});

	test("OpenCode Go's meters and the Console's budgets are plan limits; a turn that failed at one is told as a limit", () => {
		const limits = limitsOf({
			workspace: { id: "w" },
			go: { rolling: { percent: 100, limited: true, resetsAt: 5 }, weekly: { percent: 85, limited: false, resetsAt: 6 }, monthly: { percent: 10, limited: false, resetsAt: 7 } },
			budgets: [{ id: "b1", limit: 20, spent: 5, picked: true, resetsAt: 8 }, { id: "b2", limit: 10, spent: 10, picked: false, resetsAt: 9 }],
		});
		expect(limits).toEqual([
			{ window: "five_hour", used: 1, resets: 5, status: "rejected" },
			{ window: "seven_day", used: 0.85, resets: 6, status: "warning" },
			{ window: "monthly", used: 0.1, resets: 7, status: "allowed" },
			{ window: "budget_b1", used: 0.25, resets: 8, status: "allowed" },
			{ window: "budget_b2", used: 1, resets: 9, status: "rejected", picked: false },
		]);
		expect(limitHit(limits)).toEqual({ window: "five_hour", resets: 5 });
		// a budget that does not apply to the model in use stops nothing
		expect(limitHit(limits.slice(1))).toBeNull();
		expect(limitsOf(null)).toEqual([]);
	});
});

describe("the sandbox", () => {
	const rules = { deck: "/d/deck", temp: ["/tmp"], home: "/home/me", folders: [{ path: "/home/me/notes", access: "read" as const }, { path: "/home/me/out", access: "write" as const }, { path: "/d/deck/secret", access: "block" as const }, { path: "/d/deck/key.pem", access: "block" as const }] };
	const keep = { state: ["/home/me/.local/share/opencode"], read: ["/home/me/.config/opencode"] };
	const same = (path: string) => path;

	test("OpenCode keeps its state where XDG says, and reads its configuration, program and git's settings", () => {
		const kept = keepOf("/zc/runtimes/opencode/node_modules/.bin/opencode", "/zc/db/opencode.db", { XDG_CACHE_HOME: "/var/cache/me", XDG_DATA_HOME: "relative" }, "/home/me");
		expect(kept.state).toEqual(["/home/me/.local/share/opencode", "/var/cache/me/opencode", "/home/me/.local/state/opencode", "/zc/db"]);
		expect(kept.read).toContain("/home/me/.config/opencode");
		expect(kept.read).toContain("/zc/runtimes/opencode/node_modules/.bin");
		expect(kept.read).toContain("/home/me/.gitconfig");
	});

	test("on Linux bubblewrap hides the home folder, binds back the open folders, and hides blocked paths last", () => {
		const args = bubblewrapArgs(rules, keep, same, (path) => (path.endsWith(".pem") ? "file" : "dir"), "/tmp");
		expect(args.slice(0, 8)).toEqual(["--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"]);
		const at = (...seq: string[]) => args.findIndex((_, i) => seq.every((one, j) => args[i + j] === one));
		expect(at("--tmpfs", "/home/me")).toBeGreaterThan(0);
		expect(at("--ro-bind-try", "/home/me/notes", "/home/me/notes")).toBeGreaterThan(at("--tmpfs", "/home/me"));
		expect(at("--ro-bind-try", "/home/me/.config/opencode", "/home/me/.config/opencode")).toBeGreaterThan(0);
		for (const path of ["/d/deck", "/tmp", "/home/me/out", "/home/me/.local/share/opencode"]) expect(at("--bind-try", path, path)).toBeGreaterThan(at("--tmpfs", "/home/me"));
		expect(at("--tmpfs", "/d/deck/secret")).toBeGreaterThan(at("--bind-try", "/d/deck", "/d/deck"));
		expect(at("--ro-bind", "/dev/null", "/d/deck/key.pem")).toBeGreaterThan(at("--bind-try", "/d/deck", "/d/deck"));
		// nothing to hide where a blocked path is not there
		expect(bubblewrapArgs(rules, keep, same, () => null, "/tmp")).not.toContain("/d/deck/secret");
	});

	test("the server's command goes inside sandbox-exec on macOS and bwrap on Linux; nowhere else", () => {
		const mac = confinedCommand(["/bin/opencode", "serve"], rules, keep, "darwin")!;
		expect(mac.slice(0, 2)).toEqual(["/usr/bin/sandbox-exec", "-p"]);
		expect(mac[2]).toContain('(deny file-write*)');
		expect(mac.slice(3)).toEqual(["/bin/opencode", "serve"]);
		const linux = confinedCommand(["/bin/opencode", "serve"], rules, keep, "linux")!;
		expect(linux[0]).toBe("bwrap");
		expect(linux.slice(-3)).toEqual(["--", "/bin/opencode", "serve"]);
		expect(confinedCommand(["x"], rules, keep, "win32")).toBeNull();
	});
});

// ——— one agent's process, against the stand-in server ————————————————————————————————————

const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));
const STAND_IN = fileURLToPath(new URL("./stand-ins/opencode.mjs", import.meta.url));

interface Agent {
	child: ChildProcessWithoutNullStreams;
	lines: Json[];
	send(line: Json): void;
	until(test: (line: Json) => boolean, ms?: number): Promise<Json>;
	state(): Promise<Json>;
	url(): string;
}

const running: { agent: Agent; folder: string }[] = [];

afterEach(() => {
	for (const { agent, folder } of running.splice(0)) {
		agent.child.stdin.end();
		agent.child.kill();
		rmSync(folder, { recursive: true, force: true });
	}
});

function agent(shared = false): Agent {
	const folder = mkdtempSync(join(tmpdir(), "zc-opencode-test-"));
	const urlFile = join(folder, "url");
	const child = spawn(process.execPath, [MAIN, "opencode", ...(shared ? ["--shared"] : [])], { env: { ...process.env, ZIMMO_OPENCODE_BIN: STAND_IN, STAND_IN_URL_FILE: urlFile, ZIMMO_RUNTIMES: folder, OPENCODE_DB: "" }, stdio: ["pipe", "pipe", "pipe"] });
	const lines: Json[] = [];
	const waiting = new Set<() => void>();
	let buffer = "";
	child.stdout.on("data", (data: Buffer) => {
		buffer += data.toString();
		let cut: number;
		while ((cut = buffer.indexOf("\n")) >= 0) {
			const text = buffer.slice(0, cut);
			buffer = buffer.slice(cut + 1);
			try {
				lines.push(JSON.parse(text));
			} catch {}
		}
		for (const wake of waiting) wake();
	});
	const made: Agent = {
		child,
		lines,
		send: (line) => child.stdin.write(`${JSON.stringify(line)}\n`),
		until(test, ms = 8000) {
			return new Promise((resolve, reject) => {
				const look = () => {
					const found = lines.find(test);
					if (!found) return;
					waiting.delete(look);
					clearTimeout(timer);
					resolve(found);
				};
				const timer = setTimeout(() => {
					waiting.delete(look);
					reject(new Error(`no such line; saw ${JSON.stringify(lines).slice(-1500)}`));
				}, ms);
				waiting.add(look);
				look();
			});
		},
		async state() {
			const url = readFileSync(urlFile, "utf8");
			return (await fetch(`${url}/stand-in/state`)).json();
		},
		url: () => readFileSync(urlFile, "utf8"),
	};
	running.push({ agent: made, folder });
	return made;
}

const START = { type: "start", agent: "ag1", session: null, cwd: "/tmp/zc-deck", permission: "ask", mcp: { url: "http://127.0.0.1:1/mcp", key: "key-1" }, name: "Ada", brief: "Helps.", model: "opencode/free-one", effort: "high", role: null, assistant: null, skills: ["own"], servers: null, marks: {}, previous: null, sandbox: null };

// the agent's working folder is where its server is started, so it has to be there
mkdirSync(START.cwd, { recursive: true });

describe("one agent against the stand-in server", () => {
	test("start, a turn that streams, exactly one done with usage", async () => {
		const one = agent();
		one.send(START);
		const ready = await one.until((line) => line.type === "ready");
		expect(ready.can).toEqual(CAN);
		const session = (await one.until((line) => line.type === "session")).session;
		expect(session).toMatch(/^ses_/);
		await one.until((line) => line.type === "effort" && line.level === "high");
		const models = await one.until((line) => line.type === "models");
		expect(models.models.map((model: Json) => model.id)).toEqual(["default", "opencode/free-one", "deepseek/pro"]);
		await one.until((line) => line.type === "commands");

		// the server was started with the skills; the agent's tools, words and permission were given to it after
		const state = await one.state();
		expect(state.password).toBe(true);
		expect(state.db).toMatch(/opencode[\\/]opencode\.db$/);
		expect(state.config.mcp).toBeUndefined();
		expect(state.config.skills.some((path: string) => path.endsWith("drawing"))).toBe(true);
		expect(state.mcp[START.cwd]).toEqual({ [toolsOf("ag1")]: { type: "remote", url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer key-1" }, codemode: false } });
		expect(state.sessions[0].directory).toBe(START.cwd);
		expect(state.sessions[0].instructions.zimmocanvas).toContain("You are Ada");
		expect(state.sessions[0].instructions.zimmocanvas).toContain(`named ${toolsOf("ag1")}_<call>`);
		const rules = state.sessions[0].permissions;
		expect(rules.slice(0, rulesOf("ask").length)).toEqual(rulesOf("ask"));
		// the person's own skills are denied unless allowed; ZimmoCanvas's and OpenCode's are kept
		expect(rules).toContainEqual({ action: "skill", resource: "*", effect: "deny" });
		expect(rules).toContainEqual({ action: "skill", resource: "drawing", effect: "allow" });
		expect(rules).not.toContainEqual({ action: "skill", resource: "persons-own", effect: "allow" });
		expect(rules.slice(-2)).toEqual([{ action: "zimmo_*", resource: "*", effect: "deny" }, { action: `${toolsOf("ag1")}_*`, resource: "*", effect: "ask" }]);
		expect(state.sessions[0].model).toEqual({ providerID: "opencode", id: "free-one", variant: "high" });

		one.send({ type: "turn", turn: "u1", message: "hello there", context: { subject: "#canvas/home" } });
		const done = await one.until((line) => line.type === "done" && line.turn === "u1");
		expect(done.session).toBe(session);
		expect(done.usage.tokens).toBe(24);
		expect(done.usage.context).toEqual({ used: 1200, max: 200000 });
		expect(one.lines).toContainEqual({ type: "event", turn: "u1", kind: "message", data: { text: "You said: hello there\n\n<context>\nThis is about #canvas/home.\n</context>" } });
		expect(one.lines.find((line) => line.type === "mark" && line.turn === "u1")?.message).toMatch(/^msg_/);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(one.lines.filter((line) => line.type === "done")).toHaveLength(1);
	});

	test("a permission is an ask with the tool and input; Allow lets it write, told as file.changed", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "ask to write", context: {} });
		const ask = await one.until((line) => line.type === "ask");
		expect(ask).toMatchObject({ turn: "u1", question: "Allow Writing notes.txt?", choices: ["Allow", "Always allow", "Deny"], detail: { tool: "write", input: { path: "notes.txt", content: "hello" } } });
		expect(one.lines).toContainEqual(expect.objectContaining({ type: "event", kind: "tool.call", data: expect.objectContaining({ name: "write", title: "Writing notes.txt" }) }));
		one.send({ type: "answer", ask: ask.ask, value: "Allow" });
		const done = await one.until((line) => line.type === "done");
		expect(done.error).toBeUndefined();
		expect(one.lines).toContainEqual({ type: "event", turn: "u1", kind: "file.changed", data: { path: "/tmp/zc-deck/notes.txt", tool: "write" } });
		// the step's own file list names the same file, told once
		expect(one.lines.filter((line) => line.kind === "file.changed")).toHaveLength(1);
		expect(one.lines).toContainEqual(expect.objectContaining({ kind: "tool.result", data: expect.objectContaining({ error: false }) }));
	});

	test("Deny refuses the tool and the turn goes on to its end", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "ask to write", context: {} });
		const ask = await one.until((line) => line.type === "ask");
		one.send({ type: "answer", ask: ask.ask, value: "Deny" });
		await one.until((line) => line.type === "done");
		expect(one.lines).toContainEqual(expect.objectContaining({ kind: "tool.result", data: expect.objectContaining({ error: true }) }));
		expect(one.lines.some((line) => line.kind === "file.changed")).toBe(false);
	});

	test("the agent's own question is an ask, answered back into its form", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "question please", context: {} });
		const ask = await one.until((line) => line.type === "ask");
		expect(ask).toMatchObject({ question: "Red or blue?", choices: ["Red", "Blue"], detail: { header: "Colour" } });
		one.send({ type: "answer", ask: ask.ask, value: "Blue" });
		await one.until((line) => line.type === "done");
		expect(one.lines).toContainEqual({ type: "event", turn: "u1", kind: "message", data: { text: "You chose blue." } });
		// the question tool is not shown as a tool call of its own
		expect(one.lines.some((line) => line.kind === "tool.call")).toBe(false);
	});

	test("stop under an ask withdraws it and ends the turn with done { stopped }", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "ask to write", context: {} });
		const ask = await one.until((line) => line.type === "ask");
		const asked = Date.now();
		one.send({ type: "stop" });
		await one.until((line) => line.type === "withdrawn" && line.ask === ask.ask);
		const done = await one.until((line) => line.type === "done");
		expect(done.stopped).toBe(true);
		expect(Date.now() - asked).toBeLessThan(5000);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(one.lines.filter((line) => line.type === "done")).toHaveLength(1);
	});

	test("a running turn takes steered words, and stops", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "slow work", context: {} });
		await one.until((line) => line.kind === "message");
		one.send({ type: "steer", turn: "u1", message: "and also this", context: {} });
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect((await one.state()).sent.at(-1)).toMatchObject({ text: "and also this", delivery: "steer" });
		one.send({ type: "stop" });
		expect((await one.until((line) => line.type === "done")).stopped).toBe(true);
	});

	test("a steer that comes after the run ended on the server is kept for the next turn, never starting a run of its own", async () => {
		const one = agent();
		one.send(START);
		const session = (await one.until((line) => line.type === "session")).session;
		await one.until((line) => line.type === "ready");
		// the run is over on the server, but the turn is not yet told as done
		one.send({ type: "turn", turn: "u1", message: "lag a little", context: {} });
		await one.until((line) => line.kind === "message" && line.data.text === "Quick.");
		one.send({ type: "steer", turn: "u1", message: "and this too", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u1");
		const state = await one.state();
		expect(state.sent.at(-1)).toMatchObject({ text: "and this too", delivery: "steer", resume: false });
		const mine = state.sessions.find((one: Json) => one.id === session);
		expect(mine.runs).toBe(1);
		expect(mine.inbox).toEqual(["and this too"]);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(one.lines.filter((line) => line.type === "done")).toHaveLength(1);
		// the next turn takes the words
		one.send({ type: "turn", turn: "u2", message: "next", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u2");
		expect(one.lines).toContainEqual({ type: "event", turn: "u2", kind: "message", data: { text: "You said: next (kept for this turn: and this too)" } });
	});

	test("a step that failed still tells the files it changed", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "fail please", context: {} });
		const done = await one.until((line) => line.type === "done");
		expect(done.error).toBe("the model went away");
		expect(one.lines).toContainEqual({ type: "event", turn: "u1", kind: "file.changed", data: { path: "/tmp/zc-deck/broken.txt", tool: "opencode" } });
	});

	test("settings change live: model, thinking level and permission", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "set", model: "deepseek/pro", effort: "low", permission: "auto" });
		await one.until((line) => line.type === "effort" && line.level === "low" && line.model === "deepseek/pro");
		await new Promise((resolve) => setTimeout(resolve, 100));
		const state = await one.state();
		expect(state.sessions[0].model).toEqual({ providerID: "deepseek", id: "pro", variant: "low" });
		expect(state.sessions[0].permissions[0]).toEqual({ action: "*", resource: "*", effect: "allow" });
		expect(state.sessions[0].permissions.at(-1)).toEqual({ action: `${toolsOf("ag1")}_*`, resource: "*", effect: "allow" });
	});

	test("rewind goes on from a copy cut before the turn; fork copies through it", async () => {
		const one = agent();
		one.send(START);
		const first = (await one.until((line) => line.type === "session")).session;
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "one", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u1");
		one.send({ type: "turn", turn: "u2", message: "two", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u2");
		const marks = Object.fromEntries(one.lines.filter((line) => line.type === "mark").map((line) => [line.turn, line.message]));
		one.send({ type: "fork", fromTurn: "u1", agent: "ag2", marks });
		const forked = await one.until((line) => line.type === "forked");
		expect(forked.agent).toBe("ag2");
		one.send({ type: "rewind", toTurn: "u2", marks });
		const moved = await one.until((line) => line.type === "session" && line.session !== first);
		const sent = (await one.state()).sent.filter((one: Json) => one.kind === "fork");
		// the fork copies through u1, so it is cut before u2's message; the rewind is cut before u2 too
		expect(sent).toEqual([
			{ session: first, kind: "fork", before: marks.u2, made: forked.session },
			{ session: first, kind: "fork", before: marks.u2, made: moved.session },
		]);
	});

	test("after a rewind the next turn counts only its own tokens, not the history the copy came with", async () => {
		const one = agent();
		one.send(START);
		const first = (await one.until((line) => line.type === "session")).session;
		await one.until((line) => line.type === "ready");
		for (const [turn, message] of [["u1", "one"], ["u2", "two"]]) {
			one.send({ type: "turn", turn, message, context: {} });
			await one.until((line) => line.type === "done" && line.turn === turn);
		}
		const marks = Object.fromEntries(one.lines.filter((line) => line.type === "mark").map((line) => [line.turn, line.message]));
		one.send({ type: "rewind", toTurn: "u2", marks });
		await one.until((line) => line.type === "session" && line.session !== first);
		// the copy comes with both turns' totals (48 tokens); the next turn uses 24
		one.send({ type: "turn", turn: "u3", message: "three", context: {} });
		const done = await one.until((line) => line.type === "done" && line.turn === "u3");
		expect(done.usage.tokens).toBe(24);
		expect(one.lines.filter((line) => line.type === "usage" && line.turn === "u3").every((line) => line.tokens === 24)).toBe(true);
	});

	test("restarted with its session, the conversation goes on in it", async () => {
		const one = agent();
		one.send(START);
		const session = (await one.until((line) => line.type === "session")).session;
		await one.until((line) => line.type === "ready");
		// a new process does not know the old server's sessions, so it starts a new one, and says which
		const two = agent();
		two.send({ ...START, session: "ses_gone" });
		const fresh = (await two.until((line) => line.type === "session")).session;
		expect(fresh).not.toBe("ses_gone");
		expect(session).toMatch(/^ses_/);
	});

	test("/compact shortens the conversation and ends its turn", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "/compact", context: {} });
		await one.until((line) => line.type === "compacted");
		const done = await one.until((line) => line.type === "done" && line.turn === "u1");
		// nothing has been measured before the first step: the estimate is the context used
		expect(done.usage.context).toEqual({ used: 1234, max: 200000 });
	});

	test.skipIf(opencodeConfines() !== null)("with the sandbox on where it cannot confine, it starts but refuses every turn, naming why", async () => {
		const one = agent();
		one.send({ ...START, sandbox: { deck: "/tmp/zc-deck", temp: [], home: null, folders: [] } });
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "hello", context: {} });
		const done = await one.until((line) => line.type === "done");
		expect(done.error).toMatch(/sandbox/);
	});

	test.runIf(process.platform === "darwin")("with the sandbox on, the server runs inside Seatbelt: a turn runs, a write in the deck goes, one outside is refused", async () => {
		const deck = mkdtempSync(join(tmpdir(), "zc-opencode-deck-"));
		const outside = join(homedir(), `.zc-opencode-escape-${process.pid}.txt`);
		try {
			const one = agent();
			one.send({ ...START, cwd: deck, permission: "auto", sandbox: { deck, temp: [], home: homedir(), folders: [] } });
			const ready = await one.until((line) => line.type === "ready");
			expect(ready.can.sandbox).toEqual({ files: true, commands: "all" });
			one.send({ type: "turn", turn: "u1", message: "hello", context: {} });
			expect((await one.until((line) => line.type === "done" && line.turn === "u1")).error).toBeUndefined();
			one.send({ type: "turn", turn: "u2", message: `escape ${join(deck, "inside.txt")}`, context: {} });
			await one.until((line) => line.type === "done" && line.turn === "u2");
			one.send({ type: "turn", turn: "u3", message: `escape ${outside}`, context: {} });
			await one.until((line) => line.type === "done" && line.turn === "u3");
			expect(one.lines).toContainEqual({ type: "event", turn: "u2", kind: "message", data: { text: "wrote" } });
			expect(one.lines).toContainEqual({ type: "event", turn: "u3", kind: "message", data: { text: "refused (EPERM)" } });
			expect(existsSync(join(deck, "inside.txt"))).toBe(true);
			expect(existsSync(outside)).toBe(false);
			// the agent is told its folders
			expect((await one.state()).sessions[0].instructions.zimmocanvas).toContain("You work in a sandbox");
		} finally {
			rmSync(deck, { recursive: true, force: true });
			rmSync(outside, { force: true });
		}
	});

	test("the reply streams as deltas, at most about 20 a second, the whole words in the closing message", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "stream", context: {} });
		const message = await one.until((line) => line.kind === "message" && line.turn === "u1");
		await one.until((line) => line.type === "done" && line.turn === "u1");
		const deltas = one.lines.filter((line) => line.kind === "delta" && line.turn === "u1");
		// 40 pieces over about 400 ms
		expect(deltas.length).toBeGreaterThan(2);
		expect(deltas.length).toBeLessThanOrEqual(14);
		expect(deltas.map((line) => line.data.text).join("")).toBe(message.data.text);
		expect(one.lines.indexOf(deltas.at(-1))).toBeLessThan(one.lines.indexOf(message));
	});

	test("the todowrite list is a todo event each time, whole, and no tool call", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "todo", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u1");
		expect(one.lines.filter((line) => line.kind === "todo").map((line) => line.data.items)).toEqual([
			[{ text: "Read the brief", state: "active" }, { text: "Draw the card", state: "pending" }, { text: "Ask about colours", state: "pending" }],
			[{ text: "Read the brief", state: "done" }, { text: "Draw the card", state: "done" }],
		]);
		expect(one.lines.some((line) => line.kind === "tool.call" || line.kind === "tool.result")).toBe(false);
	});

	test("an attached picture goes with the prompt as a data: URL", async () => {
		const one = agent();
		const deck = mkdtempSync(join(tmpdir(), "zc-opencode-deck-"));
		mkdirSync(join(deck, "assets", "p"), { recursive: true });
		writeFileSync(join(deck, "assets", "p", "dot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		try {
			one.send({ ...START, cwd: deck });
			await one.until((line) => line.type === "ready");
			one.send({ type: "turn", turn: "u1", message: "picture", context: { attachments: ["#asset/p/dot.png"] } });
			await one.until((line) => line.type === "done" && line.turn === "u1");
			expect(one.lines.find((line) => line.kind === "message" && line.turn === "u1")?.data.text).toBe("files: dot.png (data:image/png)");
		} finally {
			rmSync(deck, { recursive: true, force: true });
		}
	});

	test("context answers with OpenCode's breakdown", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "hello", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u1");
		one.send({ type: "context", ask: "c1" });
		const said = await one.until((line) => line.type === "context" && line.ask === "c1");
		expect(said.breakdown.model).toBe("opencode/free-one");
		expect(said.breakdown.used).toBe(1200);
		expect(said.breakdown.max).toBe(200000);
		expect(said.breakdown.parts.map((part: Json) => part.id)).toEqual(["baseline", "mcp", "chat", "reserve", "free"]);
		expect(said.breakdown.parts[1].items).toEqual([{ name: "canvas.read", tokens: 300 }]);
	});

	test("a turn that fails at a plan limit says the limits and a limit line before its done", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "limited", context: {} });
		const done = await one.until((line) => line.type === "done" && line.turn === "u1");
		expect(done.error).toMatch(/allowance/);
		const usage = one.lines.find((line) => line.type === "usage" && line.turn === "u1" && line.limits);
		expect(usage.limits[0]).toEqual({ window: "five_hour", used: 1, resets: 1900000000000, status: "rejected" });
		const limit = one.lines.findIndex((line) => line.type === "limit");
		expect(one.lines[limit]).toEqual({ type: "limit", window: "five_hour", resets: 1900000000000 });
		expect(limit).toBeLessThan(one.lines.indexOf(done));
	});

	test("a helper's tokens are the agent's turn's", async () => {
		const one = agent();
		one.send({ ...START, permission: "auto" });
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "helper", context: {} });
		const done = await one.until((line) => line.type === "done" && line.turn === "u1");
		// its own 33 and its helper's 6
		expect(done.usage.tokens).toBe(39);
		expect(done.usage.cost).toBeCloseTo(0.002);
	});

	test("a helper in the background: told running, its steps tagged after the turn's done, then done, and the run its result wakes is begun with one done", async () => {
		const one = agent();
		one.send({ ...START, permission: "auto" });
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "background", context: {} });
		const running = await one.until((line) => line.kind === "helper" && line.data.state === "running");
		expect(running).toMatchObject({ type: "event", turn: "u1", data: { title: "Write helper.txt" } });
		const id = running.data.id;
		expect(id).toMatch(/^ses_/);
		const done = await one.until((line) => line.kind === "helper" && line.data.state === "done");
		expect(done).toEqual({ type: "event", turn: "u1", kind: "helper", data: { id, title: "Write helper.txt", state: "done", summary: "Wrote helper.txt. All done." } });
		const begun = await one.until((line) => line.type === "begun");
		expect(begun.turn).toMatch(/^r-[0-9a-f]{8}$/);
		expect(begun.why).toBe("Write helper.txt finished");
		const ended = await one.until((line) => line.type === "done" && line.turn === begun.turn);
		// its own 17, and the helper's 44, used after u1 ended: a helper's tokens are the agent's, counted in the next turn
		expect(ended.usage.tokens).toBe(17 + 44);
		await new Promise((resolve) => setTimeout(resolve, 100));

		const at = (test: (line: Json) => boolean) => one.lines.findIndex(test);
		const turnDone = at((line) => line.type === "done" && line.turn === "u1");
		// the helper's steps come after the turn that started it ended, under that turn and tagged with it
		const call = at((line) => line.kind === "tool.call" && line.helper === id);
		expect(one.lines[call]).toMatchObject({ turn: "u1", data: { name: "write", title: "Writing helper.txt" } });
		expect(turnDone).toBeLessThan(call);
		expect(one.lines).toContainEqual({ type: "event", turn: "u1", helper: id, kind: "file.changed", data: { path: "/tmp/zc-deck/helper.txt", tool: "write" } });
		expect(one.lines).toContainEqual({ type: "event", turn: "u1", helper: id, kind: "message", data: { text: "Wrote helper.txt.\nAll done." } });
		expect(at((line) => line.kind === "helper" && line.data.state === "done")).toBeLessThan(at((line) => line.type === "begun"));
		// the begun run is a turn like any: its words under it, exactly one done each
		expect(one.lines).toContainEqual({ type: "event", turn: begun.turn, kind: "message", data: { text: "The helper said: Wrote helper.txt. All done." } });
		expect(one.lines.filter((line) => line.type === "done").map((line) => line.turn)).toEqual(["u1", begun.turn]);
		// the helper's own usage is not the agent's turn's
		expect(one.lines.filter((line) => line.type === "usage" && line.turn === "u1").every((line) => line.tokens === 28)).toBe(true);
	});

	test("a helper's result that comes while a turn runs flows into that turn: nothing is begun", async () => {
		const one = agent();
		one.send({ ...START, permission: "auto" });
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "background busy", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u1");
		expect(one.lines).toContainEqual(expect.objectContaining({ kind: "helper", turn: "u1", data: expect.objectContaining({ state: "done" }) }));
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(one.lines.some((line) => line.type === "begun")).toBe(false);
		expect(one.lines.filter((line) => line.type === "done")).toHaveLength(1);
	});

	test("a helper that fails is told failed with why, and so is the run its result wakes", async () => {
		const one = agent();
		one.send({ ...START, permission: "auto" });
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "background fail", context: {} });
		const failed = await one.until((line) => line.kind === "helper" && line.data.state === "failed");
		expect(failed.data.summary).toBe("the helper's model went away");
		const begun = await one.until((line) => line.type === "begun");
		expect(begun.why).toBe("Write helper.txt failed");
		await one.until((line) => line.type === "done" && line.turn === begun.turn);
	});

	test("stop stops the helpers still working after their turn: their job is cancelled, and the run their result wakes is stopped unseen", async () => {
		const one = agent();
		one.send({ ...START, permission: "auto" });
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "background slow", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u1");
		const running = await one.until((line) => line.kind === "helper" && line.data.state === "running");
		await one.until((line) => line.kind === "tool.result" && line.helper === running.data.id);
		one.send({ type: "stop" });
		const stopped = await one.until((line) => line.kind === "helper" && line.data.state === "stopped");
		expect(stopped).toMatchObject({ turn: "u1", data: { id: running.data.id, title: "Write helper.txt" } });
		const session = one.lines.find((line) => line.type === "session").session;
		expect((await one.state()).sent).toContainEqual({ kind: "cancel", job: running.data.id });
		// OpenCode still hands the cancelled result and wakes the session: that run is interrupted, and nothing is begun
		expect(await eventually(async () => (await one.state()).sent.some((one: Json) => one.kind === "interrupt" && one.session === session))).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(one.lines.some((line) => line.type === "begun")).toBe(false);
		expect(one.lines.filter((line) => line.kind === "helper" && line.data.state !== "running")).toHaveLength(1);
		expect(one.lines.filter((line) => line.type === "done")).toHaveLength(1);
		// and the next turn runs as usual
		one.send({ type: "turn", turn: "u2", message: "hello", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u2");
		expect(one.lines).toContainEqual({ type: "event", turn: "u2", kind: "message", data: { text: "You said: hello" } });
	});

	test("a turn of the core's that arrives while a begun run is going waits for it, then runs as its own", async () => {
		const one = agent();
		one.send({ ...START, permission: "auto" });
		await one.until((line) => line.type === "ready");
		one.send({ type: "turn", turn: "u1", message: "background", context: {} });
		const begun = await one.until((line) => line.type === "begun");
		one.send({ type: "turn", turn: "u2", message: "hello", context: {} });
		await one.until((line) => line.type === "done" && line.turn === "u2");
		const at = (test: (line: Json) => boolean) => one.lines.findIndex(test);
		expect(at((line) => line.type === "done" && line.turn === begun.turn)).toBeLessThan(at((line) => line.turn === "u2"));
		// its words were a prompt of their own, not taken into the begun run
		expect(one.lines).toContainEqual({ type: "event", turn: "u2", kind: "message", data: { text: "You said: hello" } });
		expect(one.lines.filter((line) => line.type === "done").map((line) => line.turn)).toEqual(["u1", begun.turn, "u2"]);
	});

	test("closing stdin ends the process and its server", async () => {
		const one = agent();
		one.send(START);
		await one.until((line) => line.type === "ready");
		const url = readFileSync(join(running[0]!.folder, "url"), "utf8");
		const ended = new Promise((resolve) => one.child.on("exit", resolve));
		one.child.stdin.end();
		await ended;
		await new Promise((resolve) => setTimeout(resolve, 200));
		await expect(fetch(`${url}/stand-in/state`)).rejects.toThrow();
	});
});

// ——— a rewind that puts files back, the runtime driven in this process ————————————————————————

describe("a rewind that puts files back", () => {
	test("the files the agent's tools changed since the turn go back, said in a note; then the conversation goes on from a copy", async () => {
		const folder = mkdtempSync(join(tmpdir(), "zc-opencode-test-"));
		const deck = mkdtempSync(join(tmpdir(), "zc-opencode-deck-"));
		const names = ["ZIMMO_OPENCODE_BIN", "ZIMMO_RUNTIMES", "OPENCODE_DB", "STAND_IN_URL_FILE"] as const;
		const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
		Object.assign(process.env, { ZIMMO_OPENCODE_BIN: STAND_IN, ZIMMO_RUNTIMES: folder, OPENCODE_DB: "", STAND_IN_URL_FILE: join(folder, "url") });
		const lines: Json[] = [];
		const runtime = opencode({ say: (line) => void lines.push(line), ask: () => ({ id: "a", answer: new Promise(() => undefined), withdraw() {} }) });
		const until = async (test: (line: Json) => boolean) => {
			expect(await eventually(() => lines.some(test))).toBe(true);
			return lines.find(test);
		};
		const turn = async (id: string, message: string) => {
			await runtime.turn(id, message, {});
			await until((line) => line.type === "done" && line.turn === id);
		};
		const file = join(deck, "edit.txt");
		writeFileSync(file, "as it was");
		try {
			await runtime.start({ ...START, cwd: deck, permission: "auto" });
			const first = (await until((line) => line.type === "session")).session;
			await turn("u1", "edit one");
			await turn("u2", "edit two");
			expect(readFileSync(file, "utf8")).toBe("edit two");
			const marks = Object.fromEntries(lines.filter((line) => line.type === "mark").map((line) => [line.turn, line.message]));
			await runtime.rewind!("u2", marks, true);
			expect(readFileSync(file, "utf8")).toBe("edit one");
			expect(lines).toContainEqual({ type: "event", turn: "u2", kind: "status", data: { note: "Put back 1 file the agent changed since then." } });
			const moved = lines.filter((line) => line.type === "session").at(-1).session;
			expect(moved).not.toBe(first);
			const sent = (await (await fetch(`${readFileSync(join(folder, "url"), "utf8")}/stand-in/state`)).json()).sent;
			expect(sent.filter((one: Json) => one.kind.startsWith("revert"))).toEqual([
				{ session: first, kind: "revert", messageID: marks.u2, files: true },
				{ session: first, kind: "revert.commit" },
			]);
			// no file changed since a turn: none go back, and it says so
			await turn("u3", "hello");
			const later = Object.fromEntries(lines.filter((line) => line.type === "mark").map((line) => [line.turn, line.message]));
			await runtime.rewind!("u3", later, true);
			expect(lines).toContainEqual({ type: "event", turn: "u3", kind: "status", data: { note: "No files had changed since then, so none were put back." } });
			expect(readFileSync(file, "utf8")).toBe("edit one");
			// a rewind without the files leaves them as they are
			await turn("u4", "edit four");
			const last = Object.fromEntries(lines.filter((line) => line.type === "mark").map((line) => [line.turn, line.message]));
			await runtime.rewind!("u4", last);
			expect(readFileSync(file, "utf8")).toBe("edit four");
			// in a folder not under git OpenCode keeps no copies: the rewind fails, saying why, and the conversation stays
			await turn("u5", "edit nogit");
			const now = lines.filter((line) => line.type === "session").at(-1).session;
			const marks5 = Object.fromEntries(lines.filter((line) => line.type === "mark").map((line) => [line.turn, line.message]));
			await expect(runtime.rewind!("u5", marks5, true)).rejects.toThrow(/under git/);
			expect(lines.filter((line) => line.type === "session").at(-1).session).toBe(now);
			expect(readFileSync(file, "utf8")).toBe("edit nogit");
		} finally {
			await runtime.close();
			for (const name of names) {
				if (before[name] === undefined) delete process.env[name];
				else process.env[name] = before[name];
			}
			rmSync(folder, { recursive: true, force: true });
			rmSync(deck, { recursive: true, force: true });
		}
	});
});

// ——— many agents in one process, sharing one server ——————————————————————————————————————

/** Whether a process is still there. */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Waits until `test` holds, checking every 50 ms; false when it never did within `ms`. */
async function eventually(test: () => boolean | Promise<boolean>, ms = 8000): Promise<boolean> {
	const until = Date.now() + ms;
	while (Date.now() < until) {
		if (await test()) return true;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return false;
}

/** Whether nothing answers at an address any more. */
async function gone(url: string): Promise<boolean> {
	try {
		await fetch(`${url}/stand-in/state`);
		return false;
	} catch {
		return true;
	}
}

describe("many agents in one process", () => {
	test("the module says it runs its agents in one process, and ends what they share", () => {
		expect(opencodeModule.shared).toBe(true);
		expect(typeof opencodeModule.closeAll).toBe("function");
	});

	test("two agents share one server, each with its own session, tools key, words and settings; one ending leaves the other; the server goes with the last", async () => {
		const host = agent(true);
		host.send({ ...START, for: "A", agent: "A", name: "Ada", mcp: { url: "http://127.0.0.1:1/mcp", key: "kA" }, permission: "ask" });
		await host.until((line) => line.for === "A" && line.type === "ready");
		host.send({ ...START, for: "B", agent: "B", name: "Bo", mcp: { url: "http://127.0.0.1:1/mcp", key: "kB" }, permission: "auto", model: "deepseek/pro", effort: null });
		await host.until((line) => line.for === "B" && line.type === "ready");
		const sessionA = (await host.until((line) => line.for === "A" && line.type === "session")).session;
		const sessionB = (await host.until((line) => line.for === "B" && line.type === "session")).session;
		expect(sessionA).not.toBe(sessionB);

		// one server: both sessions are its, and each agent's deck server carries that agent's key
		const url = host.url();
		const state = await host.state();
		expect(state.sessions.map((one: Json) => one.id).sort()).toEqual([sessionA, sessionB].sort());
		const [a, b] = [toolsOf("A"), toolsOf("B")];
		expect(state.mcp[START.cwd][a].headers).toEqual({ Authorization: "Bearer kA" });
		expect(state.mcp[START.cwd][b].headers).toEqual({ Authorization: "Bearer kB" });
		const of = (id: string) => state.sessions.find((one: Json) => one.id === id);
		expect(of(sessionA).instructions.zimmocanvas).toContain("You are Ada");
		expect(of(sessionB).instructions.zimmocanvas).toContain("You are Bo");
		expect(of(sessionA).permissions[0]).toEqual({ action: "*", resource: "*", effect: "ask" });
		expect(of(sessionB).permissions[0]).toEqual({ action: "*", resource: "*", effect: "allow" });
		expect(of(sessionA).model).toEqual({ providerID: "opencode", id: "free-one", variant: "high" });
		expect(of(sessionB).model).toEqual({ providerID: "deepseek", id: "pro" });

		// each sees its own deck tools only, and the events of its session come to it alone
		host.send({ for: "A", type: "turn", turn: "u1", message: "tools", context: {} });
		host.send({ for: "B", type: "turn", turn: "u1", message: "tools", context: {} });
		await host.until((line) => line.for === "A" && line.type === "done" && line.turn === "u1");
		await host.until((line) => line.for === "B" && line.type === "done" && line.turn === "u1");
		const said = (who: string) => host.lines.filter((line) => line.for === who && line.kind === "message").map((line) => line.data.text);
		expect(said("A")).toEqual([`tools: ${a}`]);
		expect(said("B")).toEqual([`tools: ${b}`]);
		expect(host.lines.filter((line) => line.type === "done").map((line) => [line.for, line.session])).toEqual(expect.arrayContaining([["A", sessionA], ["B", sessionB]]));

		// one ending leaves the other running, its deck server taken off
		host.send({ for: "A", type: "end" });
		expect(await eventually(async () => !(await host.state()).mcp[START.cwd][a])).toBe(true);
		host.send({ for: "B", type: "turn", turn: "u2", message: "still here", context: {} });
		const done = await host.until((line) => line.for === "B" && line.type === "done" && line.turn === "u2");
		expect(done.error).toBeUndefined();
		expect(said("B").at(-1)).toBe("You said: still here");

		// the last one ending ends the server, while the process goes on
		host.send({ for: "B", type: "end" });
		expect(await eventually(() => gone(url))).toBe(true);
		expect(host.child.exitCode).toBeNull();

		// and a new agent starts it again
		host.send({ ...START, for: "C", agent: "C" });
		await host.until((line) => line.for === "C" && line.type === "ready");
		expect(host.url()).not.toBe(url);
	});

	test("an agent ended in the middle of a turn has its turn interrupted, so nothing goes on unwatched", async () => {
		const host = agent(true);
		host.send({ ...START, for: "A", agent: "A" });
		host.send({ ...START, for: "B", agent: "B", mcp: { url: "http://127.0.0.1:1/mcp", key: "key-B" } });
		const sessionA = (await host.until((line) => line.for === "A" && line.type === "session")).session;
		await host.until((line) => line.for === "B" && line.type === "ready");
		host.send({ for: "A", type: "turn", turn: "u1", message: "slow work", context: {} });
		await host.until((line) => line.for === "A" && line.type === "event");
		host.send({ for: "A", type: "end" });
		expect(await eventually(async () => (await host.state()).sent.some((one: Json) => one.kind === "interrupt" && one.session === sessionA))).toBe(true);
		host.send({ for: "B", type: "end" });
	});

	test("a later agent's server of the person's is denied to an agent not given it", async () => {
		const host = agent(true);
		host.send({ ...START, for: "A", agent: "A" });
		const sessionA = (await host.until((line) => line.for === "A" && line.type === "session")).session;
		await host.until((line) => line.for === "A" && line.type === "ready");
		host.send({ ...START, for: "B", agent: "B", servers: { mine: { url: "https://example.invalid/mcp" } } });
		await host.until((line) => line.for === "B" && line.type === "ready");
		expect(await eventually(async () => {
			const state = await host.state();
			return state.sessions.find((one: Json) => one.id === sessionA).permissions.some((rule: Json) => rule.action === "mine_*" && rule.effect === "deny");
		})).toBe(true);
		expect((await host.state()).mcp[START.cwd].mine).toEqual({ type: "remote", url: "https://example.invalid/mcp" });
	});

	test("a helper session keeps its owner's rules: it asks as its owner would, through its owner, and never reaches another agent's tools", async () => {
		const host = agent(true);
		host.send({ ...START, for: "A", agent: "A", mcp: { url: "http://127.0.0.1:1/mcp", key: "kA" }, permission: "ask" });
		const sessionA = (await host.until((line) => line.for === "A" && line.type === "session")).session;
		await host.until((line) => line.for === "A" && line.type === "ready");
		host.send({ ...START, for: "B", agent: "B", mcp: { url: "http://127.0.0.1:1/mcp", key: "kB" }, permission: "auto" });
		await host.until((line) => line.for === "B" && line.type === "ready");
		const [a, b] = [toolsOf("A"), toolsOf("B")];

		host.send({ for: "A", type: "turn", turn: "u1", message: "helper, look around", context: {} });
		// the helper's call of its owner's deck tool asks, as the owner's permission says, with the tool and its input
		const ask = await host.until((line) => line.type === "ask");
		expect(ask).toMatchObject({ for: "A", turn: "u1", question: "Allow canvas read?", detail: { tool: "zimmo_canvas_read", input: { canvas: "home" } } });
		// the helper is the line's, not the permission's
		expect(ask.detail.helper).toBeUndefined();
		const helperRow = host.lines.find((line) => line.for === "A" && line.kind === "helper");
		expect(helperRow).toMatchObject({ turn: "u1", data: { state: "running", title: "look around" } });
		expect(ask.helper).toBe(helperRow.data.id);
		host.send({ for: "A", type: "answer", ask: ask.ask, value: "Allow" });
		await host.until((line) => line.for === "A" && line.type === "done" && line.turn === "u1");
		// it saw A's deck server and not B's
		expect(host.lines).toContainEqual(expect.objectContaining({ for: "A", kind: "message", data: { text: `helper tools: ${a}` } }));
		expect(host.lines.some((line) => line.for === "B" && (line.type === "ask" || line.kind === "message"))).toBe(false);

		const helperOf = (state: Json) => state.sessions.find((one: Json) => one.parentID === sessionA);
		const state = await host.state();
		const ownerRules = state.sessions.find((one: Json) => one.id === sessionA).permissions;
		expect(helperOf(state).permissions).toEqual(ownerRules);
		expect(helperOf(state).permissions.slice(-2)).toEqual([{ action: "zimmo_*", resource: "*", effect: "deny" }, { action: `${a}_*`, resource: "*", effect: "ask" }]);
		expect(helperOf(state).permissions).not.toContainEqual(expect.objectContaining({ action: `${b}_*` }));

		// a change of the owner's permission reaches the helper it already made
		host.send({ for: "A", type: "set", permission: "auto" });
		expect(await eventually(async () => {
			const rules = helperOf(await host.state()).permissions;
			return rules[0].effect === "allow" && rules.at(-1).action === `${a}_*` && rules.at(-1).effect === "allow" && rules.at(-2).effect === "deny";
		})).toBe(true);
		// and so does a server of the person's added later that it was not given
		host.send({ ...START, for: "C", agent: "C", servers: { mine: { url: "https://example.invalid/mcp" } } });
		await host.until((line) => line.for === "C" && line.type === "ready");
		expect(await eventually(async () => helperOf(await host.state()).permissions.some((rule: Json) => rule.action === "mine_*" && rule.effect === "deny"))).toBe(true);
	});

	test("the server dies with the sidecar, even one killed outright", async () => {
		const host = agent(true);
		host.send({ ...START, for: "A", agent: "A" });
		await host.until((line) => line.for === "A" && line.type === "ready");
		const { pid } = await host.state();
		expect(alive(pid)).toBe(true);
		const ended = new Promise((resolve) => host.child.on("exit", resolve));
		host.child.kill("SIGKILL");
		await ended;
		expect(await eventually(() => !alive(pid))).toBe(true);
	});
});

test("`models opencode` lists the models from a server of its own, which then ends", async () => {
	const folder = mkdtempSync(join(tmpdir(), "zc-opencode-test-"));
	try {
		const child = spawn(process.execPath, [MAIN, "models", "opencode"], { env: { ...process.env, ZIMMO_OPENCODE_BIN: STAND_IN, STAND_IN_URL_FILE: join(folder, "url"), ZIMMO_RUNTIMES: folder, OPENCODE_DB: "" }, stdio: ["ignore", "pipe", "ignore"] });
		let out = "";
		child.stdout.on("data", (data: Buffer) => (out += data.toString()));
		expect(await new Promise((resolve) => child.on("exit", resolve))).toBe(0);
		const said = JSON.parse(out.trim().split("\n").at(-1)!);
		expect(said.type).toBe("models");
		expect(said.models[0]).toEqual({ id: "default", title: "Default" });
		expect(said.models.length).toBeGreaterThan(1);
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});
