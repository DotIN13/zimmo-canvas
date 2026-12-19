// A stand-in for pi's SDK (@earendil-works/pi-coding-agent), for the Pi runtime's checks: the part
// of its surface pi/ uses, with the event shapes real pi sends (message_end, tool_execution_start,
// tool_execution_end), and no model behind it. Loaded through ZIMMO_PI_SDK. What a prompt does
// depends on its words:
//
//   "tool …"    calls the first custom tool (the deck's, through the MCP bridge) with { text: "hi" }
//   "write …"   runs pi's write tool on notes.txt, through the extensions' tool_call gate
//   "deploy …"  runs a tool named deploy, as an extension of the person's own would add, through the gate
//   "slow …"    works until it is aborted or steered (a steer is answered, then the run ends); "slow until go"
//               works until words that start with "go" are steered. Steered words wait in its queue, told
//               whole as queue_update, and are read when the step ends: each leaves the queue as its
//               message starts, as pi's do. clearQueue gives back what is still in it
//   "fail …"    ends with the provider's error
//   "who …"     says the session's own settings as JSON: model, thinking level, folder, keys, session file,
//               the context files it read and whether a compaction was cancelled
//               (so a check can see that agents sharing a process keep their own)
//   /compact    (session.compact) compacts at once and says so as compaction_end, as pi does; with the
//               words "slow" it works until abortCompaction, then fails as cancelled
//   "stream …"  streams its reply as 40 text_delta updates 5 ms apart, then ends it whole
//   "bash <c>"  runs <c> with the bash tool (the one given in customTools, as pi lets it take the place of
//               its own, else an unconfined stand-in of pi's), through the gate, and says its output
//   "read <p>"  runs pi's read tool on <p>, through the gate
//   "servers …" says the MCP servers its MCP extension was given, then calls the first one's tool `ping`
//   /name …     with expandPromptTemplates, as pi: an extension command runs its handler and says nothing,
//               /skill:name expands to the skill's block, a prompt template to its text
//
// A session is a tree of entries in its file, as pi's: each prompt adds the user's words and the reply as
// children of the leaf; navigateTree, createBranchedSession and getBranch work as pi's do, so "prompt N"
// counts the words on the branch (a rewind takes them back) and "who" lists them as `history`.
//
// Its settings name stand-in/plain as the default model, unless STAND_IN_NO_DEFAULT is set. Its resource
// loader reads, unless told noContextFiles, a context file of the person's own (in its agent folder, never
// on disk) and the working folder's AGENTS.md, then applies agentsFilesOverride, as pi's does.
//   anything else is said back, with how many prompts the session has had (to see a resume)

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export const getAgentDir = () => join(tmpdir(), "zc-pi-stand-in");

export function getSupportedThinkingLevels(model) {
	return model.reasoning ? ["off", "low", "medium", "high"] : ["off"];
}

const MODELS = [
	{ provider: "stand-in", id: "small", name: "Small", reasoning: true, contextWindow: 1000 },
	{ provider: "stand-in", id: "plain", name: "Plain", reasoning: false, contextWindow: 500 },
	{ provider: "other", id: "big", name: "Big", reasoning: false, contextWindow: 2000 },
];

export class SettingsManager {
	static create() {
		return new SettingsManager();
	}
	getDefaultProvider() {
		return process.env.STAND_IN_NO_DEFAULT ? undefined : "stand-in";
	}
	getDefaultModel() {
		return process.env.STAND_IN_NO_DEFAULT ? undefined : "plain";
	}
}

export class ModelRuntime {
	keys = {};
	static async create() {
		return new ModelRuntime();
	}
	getModel(provider, id) {
		return MODELS.find((model) => model.provider === provider && model.id === id);
	}
	getModels() {
		return MODELS;
	}
	async getAvailable() {
		return MODELS;
	}
	async setRuntimeApiKey(provider, key) {
		this.keys[provider] = key;
	}
}

const newPath = () => join(getAgentDir(), `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}.jsonl`);

export class SessionManager {
	constructor(path) {
		this.path = path;
		this.entries = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
		// as pi's: the leaf is the last entry of the file when it is opened
		this.leafId = this.entries.at(-1)?.id ?? null;
	}
	static create() {
		mkdirSync(getAgentDir(), { recursive: true });
		const path = newPath();
		writeFileSync(path, "");
		return new SessionManager(path);
	}
	static open(path) {
		return new SessionManager(path);
	}
	static findById() {
		return undefined;
	}
	getSessionFile() {
		return this.path;
	}
	getLeafId() {
		return this.leafId;
	}
	getEntry(id) {
		return this.entries.find((entry) => entry.id === id);
	}
	append(entry) {
		const whole = { id: Math.random().toString(36).slice(2, 10), parentId: this.leafId, ...entry };
		this.entries.push(whole);
		appendFileSync(this.path, `${JSON.stringify(whole)}\n`);
		this.leafId = whole.id;
		return whole.id;
	}
	getBranch(fromId = this.leafId) {
		const path = [];
		for (let entry = fromId ? this.getEntry(fromId) : undefined; entry; entry = entry.parentId ? this.getEntry(entry.parentId) : undefined) path.unshift(entry);
		return path;
	}
	/** As pi's: the path to the leaf into a new file, labels left out, and this view moved to it. */
	createBranchedSession(leafId) {
		const path = this.getBranch(leafId).filter((entry) => entry.type !== "label");
		if (!path.length) throw new Error(`Entry ${leafId} not found`);
		let parentId = null;
		const copied = path.map((entry) => {
			const one = { ...entry, parentId };
			parentId = entry.id;
			return one;
		});
		const file = newPath();
		writeFileSync(file, copied.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
		this.path = file;
		this.entries = copied;
		this.leafId = copied.at(-1).id;
		return file;
	}
}

export class DefaultResourceLoader {
	constructor(options) {
		this.options = options;
	}
	getSkills() {
		const { additionalSkillPaths = [], noSkills, agentDir } = this.options;
		const ours = additionalSkillPaths.map((dir) => ({ name: "drawing", description: "Draw on a canvas", filePath: join(dir, "drawing", "SKILL.md"), baseDir: join(dir, "drawing") }));
		const mine = noSkills ? [] : [{ name: "mine", description: "The person's own", filePath: join(agentDir, "skills", "mine", "SKILL.md"), baseDir: join(agentDir, "skills", "mine") }];
		return { skills: [...ours, ...mine], diagnostics: [] };
	}
	getPrompts() {
		return { prompts: this.options.noPromptTemplates ? [] : [{ name: "review", description: "Review the work", argumentHint: "<what>", content: "Review: $@" }], diagnostics: [] };
	}
	async reload() {
		const { cwd, agentDir, noContextFiles, agentsFilesOverride } = this.options;
		const deck = join(cwd, "AGENTS.md");
		const base = noContextFiles ? [] : [{ path: join(agentDir, "AGENTS.md"), content: "The person's own" }, ...(existsSync(deck) ? [{ path: deck, content: readFileSync(deck, "utf8") }] : [])];
		this.agentsFiles = (agentsFilesOverride ? agentsFilesOverride({ agentsFiles: base }) : { agentsFiles: base }).agentsFiles;
	}
	getAgentsFiles() {
		return { agentsFiles: this.agentsFiles ?? [] };
	}
}

class Session {
	constructor(options) {
		this.options = options;
		this.listeners = new Set();
		this.gates = [];
		this.model = options.model ?? MODELS[0];
		this.thinkingLevel = options.thinkingLevel ?? "medium";
		this.tokens = 0;
		this.cost = 0;
		this.queue = [];
		this.held = false;
		this.wake = null;
		this.aborted = false;
		this.autoCompactionEnabled = true;
		this.compactionAborted = false;
		this.stopCompacting = null;
		this.sessionManager = options.sessionManager;
		this.resourceLoader = options.resourceLoader;
		this.system = (options.resourceLoader.options.appendSystemPromptOverride?.([]) ?? []).join("\n");
		this.commands = new Map();
		this.mcp = null;
		// the extensions (their tool_call handlers and commands), as pi runs them; the person's own, unless told noExtensions
		const loaderOptions = options.resourceLoader.options;
		const own = loaderOptions.noExtensions ? [] : [{ name: "theirs", factory: (api) => api.registerCommand("hello", { description: "Says hello", handler: async (args) => (this.ran = `hello ${args}`.trim()) }) }];
		for (const extension of [...(loaderOptions.extensionFactories ?? []), ...own]) {
			const api = {
				on: (name, handler) => name === "tool_call" && this.gates.push(handler),
				registerCommand: (name, command) => this.commands.set(name, { ...command, name, invocationName: name, sourceInfo: { path: `<inline:${extension.name ?? "?"}>` } }),
				useMcp: (config) => (this.mcp = config),
			};
			(extension.factory ?? extension)(api);
		}
		this.extensionRunner = {
			getRegisteredCommands: () => [...this.commands.values()],
			getCommand: (name) => this.commands.get(name),
		};
	}
	get sessionFile() {
		return this.sessionManager.path;
	}
	get sessionId() {
		return this.sessionManager.path;
	}
	get promptTemplates() {
		return this.resourceLoader.getPrompts?.().prompts ?? [];
	}
	/** The user's words on the branch, oldest first. */
	history() {
		return this.sessionManager.getBranch().filter((entry) => entry.type === "message" && entry.message.role === "user").map((entry) => entry.message.content);
	}
	/** As pi's: a user message moves the leaf to its parent; a label kept on the target when asked. */
	async navigateTree(targetId, options = {}) {
		const target = this.sessionManager.getEntry(targetId);
		if (!target) throw new Error(`Entry ${targetId} not found`);
		this.sessionManager.leafId = target.type === "message" && target.message.role === "user" ? target.parentId : target.id;
		if (options.label) this.sessionManager.append({ type: "label", targetId, label: options.label });
		return { cancelled: false };
	}
	subscribe(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	emit(event) {
		for (const listener of this.listeners) listener(event);
	}
	say(text, stopReason = "stop", errorMessage) {
		if (text) this.sessionManager.append({ type: "message", message: { role: "assistant", content: text } });
		this.tokens += text.length;
		this.cost += 0.001;
		this.emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason, ...(errorMessage ? { errorMessage } : {}), usage: { input: 1, output: text.length, totalTokens: text.length + 1 } } });
	}
	/** A tool run as pi runs it: start, the gate, the tool, end. */
	async runTool(name, args, execute) {
		const id = `call_${Math.random().toString(36).slice(2, 8)}`;
		this.emit({ type: "tool_execution_start", toolCallId: id, toolName: name, args });
		for (const gate of this.gates) {
			const said = await gate({ type: "tool_call", toolCallId: id, toolName: name, input: args });
			if (said?.block) {
				this.emit({ type: "tool_execution_end", toolCallId: id, toolName: name, result: { content: [{ type: "text", text: said.reason ?? "Blocked" }] }, isError: true });
				return false;
			}
		}
		try {
			const result = await execute();
			this.emit({ type: "tool_execution_end", toolCallId: id, toolName: name, result, isError: !!result.isError });
			return !result.isError;
		} catch (error) {
			this.emit({ type: "tool_execution_end", toolCallId: id, toolName: name, result: { content: [{ type: "text", text: String(error.message) }] }, isError: true });
			return false;
		}
	}
	async prompt(given, options = {}) {
		this.aborted = false;
		let text = given;
		if (options.expandPromptTemplates && text.startsWith("/")) {
			const [, name, args = ""] = /^\/(\S+)\s*([\s\S]*)$/.exec(text);
			const command = this.commands.get(name);
			if (command) return void (await command.handler(args, {}));
			const skill = name.startsWith("skill:") && this.resourceLoader.getSkills().skills.find((one) => one.name === name.slice(6));
			const template = this.promptTemplates.find((one) => one.name === name);
			if (skill) text = `<skill name="${skill.name}" location="${skill.filePath}">${args ? `\n\n${args}` : ""}`;
			else if (template) text = template.content.replace("$@", args);
		}
		this.sessionManager.append({ type: "message", message: { role: "user", content: text } });
		const prompts = this.history().length;
		this.emit({ type: "agent_start" });
		const words = text.split("\n")[0];
		if (/^stream\b/i.test(words)) {
			const parts = Array.from({ length: 40 }, (_, at) => `w${at} `);
			for (const delta of parts) {
				this.emit({ type: "message_update", message: {}, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta, partial: {} } });
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			this.say(parts.join(""));
		} else if (/^bash\b/i.test(words)) {
			const command = text.slice(5).split("\n<context>")[0].trim();
			const tool = this.options.customTools?.find((one) => one.name === "bash") ?? createBashToolDefinition(this.options.cwd, {});
			let told = "";
			const ran = await this.runTool("bash", { command }, async () => {
				const result = await tool.execute("b", { command }, undefined, undefined, {});
				told = result.content.map((part) => part.text ?? "").join("");
				return result;
			});
			this.say(`${ran ? "Ran" : "Failed"}: ${told.trim()}`);
		} else if (/^read\b/i.test(words)) {
			const path = text.slice(5).split("\n")[0].trim();
			let told = "";
			await this.runTool("read", { path }, async () => {
				told = readFileSync(isAbsolute(path) ? path : resolve(this.options.cwd, path), "utf8");
				return { content: [{ type: "text", text: told }] };
			});
			this.say(`Read: ${told}`);
		} else if (/^servers\b/i.test(words)) {
			const config = this.mcp?.loadConfig?.({}) ?? null;
			const first = config?.servers?.[0];
			let ran = false;
			if (first) ran = await this.runTool(`mcp__${first.name}__ping`, {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
			this.say(JSON.stringify({ servers: config?.servers ?? [], ran }));
		} else if (/^tool\b/i.test(words)) {
			const tool = this.options.customTools?.[0];
			if (!tool) this.say("I have no tools.");
			else {
				let told = "";
				await this.runTool(tool.name, { text: "hi" }, async () => {
					const result = await tool.execute("x", { text: "hi" }, undefined, undefined, {});
					told = result.content.map((part) => part.text ?? "").join("");
					return result;
				});
				this.say(`The deck said ${told}`);
			}
		} else if (/^write\b/i.test(words)) {
			const path = join(this.options.cwd, "notes.txt");
			const wrote = await this.runTool("write", { path: "notes.txt", content: "hi" }, async () => {
				writeFileSync(path, "hi");
				return { content: [{ type: "text", text: `Successfully wrote to ${path}` }] };
			});
			this.say(wrote ? "I wrote notes.txt." : "I did not write it.");
		} else if (/^slow\b/i.test(words)) {
			this.held = /^slow until go\b/i.test(words);
			await new Promise((resolve) => {
				this.wake = resolve;
				setTimeout(resolve, 10000);
			});
			this.wake = null;
			this.held = false;
			// the step is over: what waits in the queue is read, each message leaving it as it starts
			const read = [];
			while (!this.aborted && this.queue.length) {
				const text = this.queue.shift();
				this.emitQueue();
				this.emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
				read.push(text);
			}
			if (this.aborted) this.say("", "aborted");
			else this.say(read.length ? `Steered: ${read.join(" ")}` : "Slowly done.");
		} else if (/^deploy\b/i.test(words)) {
			const ran = await this.runTool("deploy", { target: "prod" }, async () => ({ content: [{ type: "text", text: "Deployed." }] }));
			this.say(ran ? "I deployed it." : "I did not deploy it.");
		} else if (/^who\b/i.test(words)) {
			const agents = this.options.resourceLoader.getAgentsFiles?.().agentsFiles.map((file) => file.path) ?? [];
			this.say(JSON.stringify({ model: `${this.model.provider}/${this.model.id}`, thinking: this.thinkingLevel, cwd: this.options.cwd, keys: this.options.modelRuntime?.keys ?? {}, session: this.sessionFile, pid: process.pid, agents, compactionAborted: this.compactionAborted, history: this.history(), ran: this.ran ?? null }));
		} else if (/^fail\b/i.test(words)) {
			this.say("", "error", "The provider is down");
		} else {
			this.say(`You said: ${words} (prompt ${prompts} of this session, model ${this.model.provider}/${this.model.id}, ${this.system.includes("These tools are the deck.") ? "with" : "without"} the deck's instructions)`);
		}
		this.emit({ type: "agent_end", messages: [] });
		this.emit({ type: "agent_settled", aborted: this.aborted });
	}
	emitQueue() {
		this.emit({ type: "queue_update", steering: [...this.queue], followUp: [] });
	}
	async steer(text) {
		// as pi, which runs its input handlers before it queues the words
		await Promise.resolve();
		this.queue.push(text);
		this.emitQueue();
		if (!this.held || /^go\b/i.test(text)) this.wake?.();
		return "queued";
	}
	async followUp() {
		return "queued";
	}
	getSteeringMessages() {
		return this.queue;
	}
	clearQueue() {
		const steering = this.queue.splice(0);
		this.emitQueue();
		return { steering, followUp: [] };
	}
	async abort() {
		this.aborted = true;
		this.wake?.();
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	async setModel(model) {
		this.model = model;
	}
	setThinkingLevel(level) {
		this.thinkingLevel = level;
		this.emit({ type: "thinking_level_changed", level });
	}
	getSessionStats() {
		return { sessionFile: this.sessionFile, sessionId: this.sessionId, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: this.tokens }, cost: this.cost };
	}
	getContextUsage() {
		return { tokens: this.tokens, contextWindow: this.model.contextWindow, percent: null };
	}
	async compact(instructions) {
		this.emit({ type: "compaction_start", reason: "manual" });
		if (instructions === "slow") {
			await new Promise((resolve) => {
				this.stopCompacting = resolve;
				setTimeout(resolve, 10000);
			});
			this.stopCompacting = null;
			this.emit({ type: "compaction_end", reason: "manual", result: undefined, aborted: true, willRetry: false });
			throw new Error("Compaction cancelled");
		}
		const result = { summary: "", firstKeptEntryId: "", tokensBefore: this.tokens, estimatedTokensAfter: 1 };
		this.emit({ type: "compaction_end", reason: "manual", result, aborted: false, willRetry: false });
		return result;
	}
	abortCompaction() {
		this.compactionAborted = true;
		this.stopCompacting?.();
	}
	async bindExtensions() {}
	dispose() {
		this.listeners.clear();
	}
}

/** As pi's MCP extension: the servers it is given come from loadConfig (the stand-in connects to none). */
export function createMcpExtension(options = {}) {
	return (api) => {
		api.registerCommand("mcp", { description: "Manage MCP servers", handler: async () => undefined });
		api.useMcp(options);
	};
}

/** As pi's bash tool: the spawn hook may rewrite the command, which bash then runs in the folder. */
export function createBashToolDefinition(cwd, options = {}) {
	return {
		name: "bash",
		label: "bash",
		description: "Runs a bash command",
		parameters: { type: "object", properties: { command: { type: "string" } } },
		async execute(_id, { command }) {
			const context = options.spawnHook ? options.spawnHook({ command, cwd, env: { ...process.env } }) : { command, cwd, env: process.env };
			const child = spawn(options.shellPath ?? "/bin/bash", ["-c", context.command], { cwd: context.cwd, env: context.env });
			let output = "";
			child.stdout.on("data", (data) => (output += data));
			child.stderr.on("data", (data) => (output += data));
			const code = await new Promise((done) => child.on("close", done));
			return { content: [{ type: "text", text: `${output}${code ? `\nexit ${code}` : ""}` }], ...(code ? { isError: true } : {}) };
		},
	};
}

export async function createAgentSession(options) {
	if (!existsSync(options.sessionManager.path)) writeFileSync(options.sessionManager.path, "");
	return { session: new Session(options), extensionsResult: {} };
}
