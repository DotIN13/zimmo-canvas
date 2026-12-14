// Runtimes that speak the Agent Client Protocol (spec E.2; agentclientprotocol.com, protocol
// version 1). One generic client drives any ACP agent over its stdio; each agent in AGENTS
// (acp-agents.ts) becomes a runtime of its own: today Google Antigravity (`agy acp`).
//
//   start   → the agent's process, `initialize`, then `session/resume` or `session/load` for the
//             session to go on from, else `session/new` with the deck's tools as an MCP server
//   turn    → `session/prompt`; its `session/update`s become events; its answer is the one `done`
//   stop    → `session/cancel`, open questions withdrawn, then `done { stopped }` at once
//   close   → a running turn ended as stopped, `session/close` when the agent offers it, then its process ends
//   set     → `session/set_config_option` (model, thinking level, mode) or `session/set_mode`
//   fork    → `session/fork` of the whole session, so only from the newest turn (`can.fork: "latest"`);
//             the copy is let go here and said as `forked`, for the new agent to resume
//
// While a turn runs its words are streamed as `delta`s, at most DELTA_EVERY apart, and kept whole for
// its closing `message`; the agent's plan is the turn's to-do list (`todo`), sent whole each time.
//
// The agent asks back while a prompt runs: `session/request_permission` becomes an ask (or is
// answered at once by the permission setting), `elicitation/create` becomes asks, and
// `fs/read_text_file` / `fs/write_text_file` are served here within the sandbox's rules, a write
// told as `file.changed`. It runs commands with its own tools, so no `terminal/*` is offered.
//
// An agent is run unmodified, through its supported interfaces, with its own sign-in as it keeps it:
// signing in from ZimmoCanvas goes through the agent's own ACP terminal sign-in (acp-login.ts), and
// nothing of its credentials is moved, read or switched (Google's Antigravity terms, section 6).
//
//   ZIMMO_ACP_STANDIN         a script run with Node in place of every ACP agent (the suite's stand-in)
//   ZIMMO_ACP_LOGIN_STANDIN   a script run with Node in place of an agent's sign-in CLI

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENTS, type AcpAgent } from "./acp-agents.ts";
import { hasBuild, installBinary, installedBinary } from "./acp-install.ts";
import { acpLogin } from "./acp-login.ts";
import {
	accessOf,
	autoAnswer,
	configOf,
	currentModel,
	effortLevels,
	flushText,
	formQuestions,
	formValue,
	heardUpdate,
	linesOf,
	modeFor,
	modelsOf,
	modesOf,
	newTracker,
	optionValues,
	outcomeOf,
	permissionAsk,
	pickEffort,
	sessionParams,
	takeDelta,
	takesGuide,
	type Bridge,
	type Out,
	type Tracker,
} from "./acp-map.ts";
import { connect, CODES, RpcError, type Connection } from "./acp-rpc.ts";
import { acpConfines, confined } from "./acp-sandbox.ts";
import { assistantGuide, picturesOf } from "./claude.ts";
import { binOf, folderOf, installRuntime } from "./installs.ts";
import type { Runtime, Wire } from "./main.ts";
import type { RuntimeModule } from "./runtimes.ts";
import { sandboxOptions, type Rules } from "./sandbox.ts";

type Json = any;

/** The stdio MCP bridge an agent without HTTP MCP runs to reach the deck's tools. */
export const BRIDGE: Bridge = { command: process.execPath, args: [fileURLToPath(new URL("./acp-bridge.ts", import.meta.url))] };

/** How long the next turn waits for a stopped prompt's answer before its own prompt is sent anyway. */
const STOP_WAIT = 4000;

/** How long closing waits for the agent to answer `session/close` before its process is ended. */
const CLOSE_WAIT = 1000;

/** The least time between two `delta`s of a turn's words: at most 20 a second. */
const DELTA_EVERY = 50;

/** A turn's number ("u7" is 7), or null for a turn the person did not start. */
const turnNumber = (turn: string): number | null => {
	const found = /^u(\d+)$/.exec(turn);
	return found ? Number(found[1]) : null;
};

/** What a started agent has shown of itself beyond `initialize` and `session/new`. */
export interface Heard {
	/** Its usage updates carry a cost in US dollars. */
	cost?: boolean;
	/** The names of the slash commands it last listed, when it has listed them. */
	commands?: string[];
}

/** What an ACP runtime can do, before its agent is asked (the Descriptor's `can`). */
export function staticCan(agent: AcpAgent): Json {
	const effort = [...new Set(agent.models.flatMap((model) => model.effort ?? []))];
	return {
		steer: "none",
		commands: true,
		compact: agent.compact,
		usage: ["tokens", "context"],
		rewind: false,
		// known once the agent says at initialize that it forks sessions (canOf)
		fork: false,
		resume: true,
		models: "listed",
		effort,
		images: true,
		// ZimmoCanvas's own skills reach it as files in the deck (.zc/skills/, named in acpGuide); the person's own do not
		skills: ["own"],
		mcp: true,
		live: ["model", ...(effort.length ? ["effort"] : []), "permission"],
		context: false,
		sandbox: acpConfines(),
		todo: true,
		stream: true,
	};
}

/** What a started ACP runtime can do, from what its agent said at `initialize` and `session/new`, and
 *  what it has shown since: a cost in its usage, and whether the commands it lists include /compact. */
export function canOf(agent: AcpAgent, caps: Json, said: Json, heard: Heard = {}): Json {
	const effort = effortLevels(said?.configOptions);
	const models = !!configOf(said?.configOptions, "model") || !!said?.models;
	const base = staticCan(agent);
	return {
		...base,
		compact: heard.commands ? (heard.commands.includes("compact") ? "manual" : "none") : agent.compact,
		usage: heard.cost ? [...base.usage, "cost"] : base.usage,
		resume: !!(caps?.loadSession || caps?.sessionCapabilities?.resume),
		// ACP's fork copies the whole session, so a fork is from the newest turn alone
		fork: caps?.sessionCapabilities?.fork ? "latest" : false,
		models: models ? "listed" : "fixed",
		effort,
		images: !!caps?.promptCapabilities?.image,
		live: [...(models ? ["model"] : []), ...(effort.length ? ["effort"] : []), "permission"],
	};
}

/** The words an ACP agent is given about where it is, after its own instructions. */
export function acpGuide(options: Json): string {
	if (options?.assistant && typeof options.assistant === "object") return assistantGuide(options);
	const rules = options?.sandbox && typeof options.sandbox === "object" ? (options.sandbox as Rules) : null;
	return [
		`You are ${options?.name ?? "an agent"}, working inside ZimmoCanvas for one person. ${options?.brief ?? ""}`.trim(),
		"ZimmoCanvas is a deck: a folder of canvases, cards, apps and assets. A canvas is a desktop the person pans and zooms; cards are small HTML pieces placed on canvases; apps open as windows.",
		"The tools of the MCP server named zimmo are the deck. Things are named by URL: #canvas/<name>, #item/<canvas>/<id>, #card/<name>, #app/<name>, #asset/<project>/<path>, #agent/<id>. A value a card exposes is #card/<name>/state/<key>.",
		"A card's code is the files in cards/<name>/ of your working folder (index.html, css, js, jsx, json). Edit them with your own tools and the card refreshes; its state is kept. Everything that is not a card's own part goes in assets/<project>/.",
		"Your skills say how to work here: they are files in .zc/skills/<name>/SKILL.md of your working folder (drawing before drawing on a canvas, card-authoring and app-authoring before making a card or an app, and the references canvas-items, bridge and api). Read the one the job needs.",
		options?.role?.narrates
			? "You are the narrator: read other agents' events with agent_events, and keep each task's report with progress_read and progress_update. Write nothing else and never ask."
			: "Answer on the canvas when the answer is something to look at: a card, a drawing, a note. Keep chat to a sentence or two naming what you made.",
		...(rules ? [sandboxOptions(rules).guide] : []),
	].join("\n\n");
}

/** A program by name or path, found on the PATH when it is a bare name. */
function found(program: string): string | undefined {
	if (isAbsolute(program)) return existsSync(program) ? program : undefined;
	for (const folder of (process.env.PATH ?? "").split(delimiter)) {
		for (const name of process.platform === "win32" ? [`${program}.exe`, `${program}.cmd`, program] : [program]) {
			const path = join(folder, name);
			if (folder && existsSync(path)) return path;
		}
	}
	return undefined;
}

/** The program that runs an agent, without installing anything: ZimmoCanvas's own copy first, else the person's. */
export function programOf(agent: AcpAgent): { command: string; args: string[] } | undefined {
	if (process.env.ZIMMO_ACP_STANDIN) return { command: process.execPath, args: [process.env.ZIMMO_ACP_STANDIN, ...agent.args] };
	if (agent.install) {
		const bin = binOf(agent.id, agent.install);
		if (bin) return { command: bin, args: agent.args };
	}
	if (agent.binary) {
		const own = installedBinary(agent.id);
		if (own) return { command: own.path, args: agent.args };
	}
	for (const program of agent.programs ?? []) {
		const path = found(program);
		if (path) return { command: path, args: agent.args };
	}
	return undefined;
}

/** Installs an agent ZimmoCanvas keeps for itself, from npm or the ACP registry; answers its program. */
export async function installAgent(agent: AcpAgent, say: (line: Json) => void): Promise<{ command: string; args: string[] }> {
	if (agent.install) await installRuntime(agent.id, agent.install, say);
	else if (agent.binary) await installBinary(agent.id, agent.binary.registry, say);
	const program = programOf(agent);
	if (!program) throw new Error(`${agent.title} could not be installed on this server`);
	return program;
}

/** An npm agent's own JavaScript (its package's `bin`), run with this Node: no shell or .cmd launcher between. */
function scriptOf(agent: AcpAgent): string | undefined {
	const name = agent.install?.npm[0];
	if (!name) return undefined;
	try {
		const folder = join(folderOf(agent.id), "node_modules", name);
		const bin = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).bin;
		const path = typeof bin === "string" ? bin : bin?.[agent.install?.bin ?? ""];
		return path && existsSync(join(folder, path)) ? join(folder, path) : undefined;
	} catch {
		return undefined;
	}
}

/** The program that signs an agent in: its stand-in, else its own (installed first when it is not there), without the ACP arguments. */
export async function loginProgram(agent: AcpAgent): Promise<{ command: string; args: string[] }> {
	if (process.env.ZIMMO_ACP_LOGIN_STANDIN) return { command: process.execPath, args: [process.env.ZIMMO_ACP_LOGIN_STANDIN] };
	const program = programOf(agent) ?? (await installAgent(agent, (line) => console.error(JSON.stringify(line))));
	const script = scriptOf(agent);
	return script ? { command: process.execPath, args: [script] } : { command: program.command, args: [] };
}

/** The arguments an agent's own ACP terminal sign-in adds to its command: it is started as an ACP server,
 *  told at initialize that this client can run a terminal sign-in (`auth.terminal`), and its method of
 *  type "terminal" names them (Antigravity's "terminal-login": `--login`). Nothing else is asked or run. */
export function terminalAuthArgs(command: string, args: string[], within = 20_000): Promise<string[]> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
		let buffer = "";
		let over = false;
		const end = (error: Error | null, found?: string[]) => {
			if (over) return;
			over = true;
			clearTimeout(timer);
			child.stdin?.end();
			child.kill();
			if (error) reject(error);
			else resolve(found ?? []);
		};
		const timer = setTimeout(() => end(new Error("it did not answer at initialize in time")), within);
		child.on("error", (error) => end(new Error(`it could not be started: ${error.message}`)));
		child.on("exit", () => end(new Error("it stopped before it answered at initialize")));
		child.stdout!.on("data", (data: Buffer) => {
			buffer += data.toString();
			let cut: number;
			while ((cut = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, cut);
				buffer = buffer.slice(cut + 1);
				let said: Json;
				try {
					said = JSON.parse(line);
				} catch {
					continue;
				}
				if (said?.id !== 1) continue;
				const terminal = (said.result?.authMethods ?? []).find((one: Json) => one?.type === "terminal");
				if (!terminal) return end(new Error("it offers no terminal sign-in over ACP"));
				return end(null, Array.isArray(terminal.args) ? terminal.args.map(String) : []);
			}
		});
		const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true } }, clientInfo: { name: "ZimmoCanvas", version: "1" } } };
		child.stdin!.write(`${JSON.stringify(initialize)}\n`);
	});
}

/** What `list` says of an ACP agent: ready when it is installed, or ZimmoCanvas can install it on first use. */
export async function listedOf(agent: AcpAgent): Promise<Json> {
	const program = programOf(agent);
	const installable = !!agent.install || (!!agent.binary && hasBuild(agent.binary.platforms));
	const ready = !!program || installable;
	const why = ready ? `${agent.about}${program ? "" : " ZimmoCanvas installs it on first use."}` : `${agent.title} has no build for this system.`;
	return { runtime: agent.id, title: agent.title, ready, why, models: agent.models, can: staticCan(agent), auth: agent.auth };
}

/** One agent's runtime: a generic ACP client for the agent in its row. */
export function acpRuntime(agent: AcpAgent, wire: Wire): Runtime {
	let options: Json = {};
	let rules: Rules | null = null;
	let child: ChildProcess | null = null;
	let conn: Connection | null = null;
	let caps: Json = {};
	let said: Json = {};
	let session: string | null = null;
	/** Settles once a session is open; reset when the agent's process ends, so the next turn starts it again. */
	let opening: Promise<void> | null = null;
	let guideOwed = false;
	let loading = false;
	let stderrTail = "";
	let effortSaid = "";
	/** A turn; `sent` once its prompt has gone to the agent, so what a stopped prompt still says is not taken as its. */
	type Turn = { id: string; started: number; tracker: Tracker; stopped: boolean; done: boolean; sent: boolean; asks: Set<{ withdraw(): void }>; streaming: ReturnType<typeof setTimeout> | null };
	let current: Turn | null = null;
	/** Settles when the last prompt sent has been answered, however it ended. */
	let prompting: Promise<void> = Promise.resolve();
	const heard: Heard = {};
	/** The `can` last said in a `ready` line, so a change is said again and nothing twice. */
	let canSaid = "";
	/** The session each turn's prompt went to, by turn (the `mark`s, also the core's from earlier runs). */
	const marks = new Map<string, string>();

	/** Takes the core's marks for turns this runtime has not seen itself. */
	function takeMarks(given: Json) {
		for (const [turn, mark] of Object.entries(given && typeof given === "object" ? given : {})) if (!marks.has(turn) && typeof mark === "string") marks.set(turn, mark);
	}

	/** The newest turn whose prompt reached this session, by number, or 0 when none did. */
	function newestTurn(): number {
		let newest = 0;
		for (const [turn, mark] of marks) if (mark === session) newest = Math.max(newest, turnNumber(turn) ?? 0);
		return newest;
	}

	/** Says what the runtime can do, when it differs from what was said last. */
	function sayCan() {
		const can = conn ? canOf(agent, caps, said, heard) : staticCan(agent);
		const text = JSON.stringify(can);
		if (text === canSaid) return;
		canSaid = text;
		wire.say({ type: "ready", can });
	}

	/** The turn whose prompt the agent is working on, if any: what it says and asks belongs to that one. */
	const working = () => (current && !current.done && current.sent ? current : null);

	const out = (turn: Turn | null, lines: Out[]) => {
		for (const line of lines) {
			if ("event" in line) wire.say({ type: "event", turn: turn?.id ?? "", kind: line.event, data: line.data });
			else wire.say({ ...line.say, ...(line.say.type === "usage" || line.say.type === "compacted" ? { turn: turn?.id ?? "" } : {}) });
		}
	};

	/** Says the thinking level the session runs at, when it changed. */
	function sayEffort() {
		const level = String(configOf(said.configOptions, "thought_level")?.currentValue ?? "").toLowerCase();
		if (!level || level === effortSaid) return;
		effortSaid = level;
		wire.say({ type: "effort", level, model: currentModel(said) });
	}

	/** Says a turn's newest words as one `delta` soon, unless one is already on its way. */
	function stream(turn: Turn) {
		if (turn.streaming || turn.done || !turn.tracker.streamed) return;
		turn.streaming = setTimeout(() => {
			turn.streaming = null;
			if (!turn.done) out(turn, takeDelta(turn.tracker));
		}, DELTA_EVERY);
	}

	/** Ends a turn once: what is left of its words, its figures, then its `done`. */
	function finish(turn: Turn, extra: Json) {
		if (turn.done) return;
		turn.done = true;
		if (turn.streaming) clearTimeout(turn.streaming);
		turn.streaming = null;
		for (const asking of turn.asks) asking.withdraw();
		turn.asks.clear();
		out(turn, flushText(turn.tracker));
		const usage: Json = { tokens: Number(extra.tokens) || 0, ms: Date.now() - turn.started };
		if (extra.tokens) wire.say({ type: "usage", turn: turn.id, tokens: usage.tokens });
		wire.say({ type: "done", turn: turn.id, usage, ...(session ? { session } : {}), ...(extra.stopped ? { stopped: true } : {}), ...(extra.error && !extra.stopped ? { error: extra.error } : {}) });
		if (current === turn) current = null;
	}

	/** May the agent change this path without asking under `edit`: within the rules' writable folders, else inside the deck. */
	const writable = (path: string) => accessOf(rules ?? { deck: String(options.cwd ?? ""), temp: [], home: null, folders: [] }, path) === "write";

	/** What the agent asks of us while it works. */
	async function asked(method: string, params: Json): Promise<Json> {
		if (method === "session/request_permission") {
			const turn = working();
			if (!turn || turn.stopped) return { outcome: { outcome: "cancelled" } };
			const auto = autoAnswer(String(options.permission ?? "edit"), params, writable);
			if (auto) return { outcome: { outcome: "selected", optionId: auto } };
			const { question, choices, detail } = permissionAsk(params);
			const asking = wire.ask(turn.id, question, choices, detail);
			turn.asks.add(asking);
			const value = await asking.answer;
			turn.asks.delete(asking);
			return outcomeOf(params, turn.stopped ? null : value);
		}
		if (method === "elicitation/create") {
			const turn = working();
			if (!turn || turn.stopped) return { action: "cancel" };
			if (params?.mode !== "form") return { action: "decline" };
			const content: Json = {};
			for (const field of formQuestions(params)) {
				const asking = wire.ask(turn.id, field.question, field.choices);
				turn.asks.add(asking);
				const value = await asking.answer;
				turn.asks.delete(asking);
				if (value === null || turn.stopped) return { action: "cancel" };
				content[field.key] = formValue(field, value);
			}
			return { action: "accept", content };
		}
		if (method === "fs/read_text_file") {
			const path = String(params?.path ?? "");
			if (accessOf(rules, path) === "none") throw new RpcError(CODES.invalid, `${path} is outside the folders this agent may read`);
			try {
				return { content: linesOf(readFileSync(path, "utf8"), params.line, params.limit) };
			} catch (error) {
				throw new RpcError(CODES.notFound, String((error as Error).message));
			}
		}
		if (method === "fs/write_text_file") {
			const path = String(params?.path ?? "");
			if (accessOf(rules, path) !== "write") throw new RpcError(CODES.invalid, `${path} is outside the folders this agent may write`);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, String(params.content ?? ""));
			const turn = working();
			if (turn && !turn.tracker.changed.has(path)) {
				turn.tracker.changed.add(path);
				wire.say({ type: "event", turn: turn.id, kind: "file.changed", data: { path, tool: "write" } });
			}
			return null;
		}
		throw new RpcError(CODES.noMethod, `ZimmoCanvas does not answer ${method}`);
	}

	/** What the agent tells us: its session's updates. */
	function told(method: string, params: Json) {
		if (method !== "session/update" || (session && params?.sessionId && params.sessionId !== session)) return;
		const update = params?.update ?? {};
		const kind = String(update.sessionUpdate ?? "");
		// a loaded session replays its conversation: the core has it already
		if (loading && !["available_commands_update", "usage_update", "config_option_update", "current_mode_update"].includes(kind)) return;
		if (kind === "config_option_update") {
			said = { ...said, configOptions: update.configOptions };
			sayEffort();
		}
		// the agent changed its own mode (or the person did in its own UI): known, so a later permission change is applied
		if (kind === "current_mode_update" && typeof update.currentModeId === "string" && said.modes) said = { ...said, modes: { ...said.modes, currentModeId: update.currentModeId } };
		if (kind === "available_commands_update") {
			heard.commands = (Array.isArray(update.availableCommands) ? update.availableCommands : []).map((one: Json) => String(one?.name ?? "").replace(/^\//, ""));
			if (canSaid) sayCan();
		}
		if (kind === "usage_update" && !heard.cost && update.cost && String(update.cost.currency ?? "").toUpperCase() === "USD" && typeof update.cost.amount === "number") {
			heard.cost = true;
			if (canSaid) sayCan();
		}
		const turn = working();
		const lines = heardUpdate(update, turn?.tracker ?? newTracker());
		// events belong to a running turn; lines of the session's own (commands, usage, models) go any time
		out(turn, turn ? lines : lines.filter((line) => "say" in line));
		if (turn && kind === "agent_message_chunk") stream(turn);
	}

	/** Changes the session's settings, each by its config option or its older method. */
	async function apply(changes: Json) {
		if (!conn || !session) return;
		const link = conn;
		const setOption = async (configId: string, value: string) => {
			const answer = await link.request("session/set_config_option", { sessionId: session, configId, value });
			if (Array.isArray(answer?.configOptions)) said = { ...said, configOptions: answer.configOptions };
		};
		if (typeof changes.model === "string" && changes.model && changes.model !== "default" && changes.model !== currentModel(said)) {
			const option = configOf(said.configOptions, "model");
			if (option && optionValues(option).some((one) => one.value === changes.model)) await setOption(String(option.id), changes.model);
			else if (said.models) {
				await link.request("session/set_model", { sessionId: session, modelId: changes.model });
				said.models = { ...said.models, currentModelId: changes.model };
			}
		}
		if (typeof changes.effort === "string") {
			const option = configOf(said.configOptions, "thought_level");
			const value = pickEffort(changes.effort, said.configOptions);
			if (option && value && value !== option.currentValue) await setOption(String(option.id), value);
		}
		if (typeof changes.permission === "string") {
			const modes = modesOf(said);
			const named = agent.modes?.[changes.permission];
			const mode = named && modes.some((one) => one.id === named) ? named : modeFor(changes.permission, modes);
			const option = configOf(said.configOptions, "mode");
			if (mode && option && option.currentValue !== mode) await setOption(String(option.id), mode);
			else if (mode && !option && said.modes && said.modes.currentModeId !== mode) {
				await link.request("session/set_mode", { sessionId: session, modeId: mode });
				said.modes = { ...said.modes, currentModeId: mode };
			}
		}
		sayEffort();
	}

	/** Starts the agent's process and opens its session: resumed when there is one to go on from. */
	async function open(): Promise<void> {
		let program = programOf(agent);
		if (!program) {
			const turn = current;
			const event = (kind: string, data: Json) => turn && wire.say({ type: "event", turn: turn.id, kind, data });
			event("tool.call", { id: "install", name: "Install", title: `Installing ${agent.title}`, input: {} });
			try {
				program = await installAgent(agent, (line) => console.error(JSON.stringify(line)));
				event("tool.result", { use: "install", content: "installed", error: false });
			} catch (error) {
				event("tool.result", { use: "install", content: String((error as Error).message), error: true });
				throw new Error(`${agent.title} could not be installed: ${(error as Error).message}`);
			}
		}
		let { command, args } = program;
		if (rules) {
			// its own data folder is made here, so a first start does not need the folder above it to be writable
			for (const folder of agent.state) mkdirSync(folder, { recursive: true });
			const wrapped = confined(command, args, rules, { state: agent.state, read: [...agent.reads, dirname(command), dirname(BRIDGE.args[0]!), dirname(process.execPath)] });
			if (!wrapped) throw new Error(`The sandbox is on, and ${agent.title} cannot be confined on this server. ${acpConfines().why}`);
			({ command, args } = wrapped);
		}
		stderrTail = "";
		const spawned = spawn(command, args, { cwd: options.cwd ?? process.cwd(), env: process.env, stdio: ["pipe", "pipe", "pipe"], shell: command.endsWith(".cmd") });
		child = spawned;
		spawned.stdin?.on("error", () => undefined);
		spawned.stderr?.on("data", (data: Buffer) => {
			const text = data.toString();
			stderrTail = (stderrTail + text).slice(-2000);
			process.stderr.write(text);
		});
		const failedToStart = new Promise<never>((_, reject) => spawned.on("error", (error) => reject(new Error(`${agent.title} could not be started: ${error.message}`))));
		failedToStart.catch(() => undefined);
		const mine = connect(spawned.stdout!, spawned.stdin!, { request: asked, notify: told });
		conn = mine;
		void mine.closed.then(() => {
			if (conn !== mine) return;
			conn = null;
			opening = null;
			const turn = current;
			if (turn && !turn.done) finish(turn, turn.stopped ? { stopped: true } : { error: `${agent.title} stopped before the turn ended${stderrTail.trim() ? `: ${stderrTail.trim().split("\n").at(-1)}` : ""}` });
		});
		const ask = (method: string, params: Json) => Promise.race([mine.request(method, params), failedToStart]);
		const init = await ask("initialize", {
			protocolVersion: 1,
			clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false, elicitation: { form: {} } },
			clientInfo: { name: "zimmocanvas", title: "ZimmoCanvas", version: "0.1.0" },
		});
		caps = init?.agentCapabilities ?? {};
		// an API key account: the key is in the environment, and the agent is told to use it
		const methods = (init?.authMethods ?? []).map((one: Json) => String(one.id));
		if (agent.auth.key && process.env[agent.auth.key] && agent.keyMethod && methods.includes(agent.keyMethod)) await ask("authenticate", { methodId: agent.keyMethod });
		const params = sessionParams(options, caps, BRIDGE, acpGuide(options));
		let resumed = false;
		if (session) {
			const how = caps?.sessionCapabilities?.resume ? "session/resume" : caps?.loadSession ? "session/load" : null;
			if (how) {
				loading = how === "session/load";
				try {
					said = (await ask(how, { ...params, sessionId: session })) ?? {};
					resumed = true;
				} catch (error) {
					console.error(`The session ${session} could not be resumed, so a new one starts: ${(error as Error).message}`);
				} finally {
					loading = false;
				}
			}
		}
		if (!resumed) {
			try {
				said = (await ask("session/new", params)) ?? {};
			} catch (error) {
				if (error instanceof RpcError && error.code === CODES.authRequired) throw new Error(`${agent.title} is not signed in. ${agent.signIn}`);
				throw error;
			}
			session = String(said.sessionId);
			guideOwed = !takesGuide(caps);
		}
		wire.say({ type: "session", session });
		const models = modelsOf(said);
		if (models.length) wire.say({ type: "models", models });
		effortSaid = "";
		await apply({ model: options.model, effort: options.effort, permission: options.permission ?? "edit" }).catch((error) => console.error(`A setting could not be applied: ${error.message}`));
		sayEffort();
	}

	/** Opens the session once, and again after the agent's process ended. */
	function ensure(): Promise<void> {
		if (!opening) {
			opening = open().catch((error) => {
				opening = null;
				try {
					child?.kill();
				} catch {}
				throw error;
			});
		}
		return opening;
	}

	/** The prompt for a turn: the words with what they are about, and pictures when the agent takes them. */
	function promptOf(message: string, context: Json): Json[] {
		const about = [
			context?.subject ? `This is about ${context.subject}.` : "",
			Array.isArray(context?.selection) && context.selection.length ? `Selected on the canvas: ${context.selection.join(", ")}.` : "",
			Array.isArray(context?.attachments) && context.attachments.length ? `Attached: ${context.attachments.join(", ")}.` : "",
			context?.exposed ? `What it exposes now: ${JSON.stringify(context.exposed).slice(0, 4000)}` : "",
			context?.events ? `Ranges of new events, by agent: ${JSON.stringify(context.events)}` : "",
		].filter(Boolean);
		let words = about.length ? `${message}\n\n<context>\n${about.join("\n")}\n</context>` : message;
		if (guideOwed) {
			words = `<zimmocanvas>\n${acpGuide(options)}\n</zimmocanvas>\n\n${words}`;
			guideOwed = false;
		}
		const pictures = caps?.promptCapabilities?.image ? picturesOf(context?.attachments, options.cwd ?? process.cwd()) : [];
		return [{ type: "text", text: words }, ...pictures.map((one: Json) => ({ type: "image", mimeType: one.source.media_type, data: one.source.data }))];
	}

	async function run(turn: Turn, message: string, context: Json) {
		try {
			if (rules && !acpConfines().files) throw new Error(`The sandbox is on, and ${agent.title} cannot be confined on this server. ${acpConfines().why}`);
			await ensure();
			// a prompt stopped just before is let end first, so its last words and its `cancelled` are not this turn's
			let waited: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([prompting, new Promise<void>((resolve) => (waited = setTimeout(resolve, STOP_WAIT)))]);
			clearTimeout(waited);
			if (turn.stopped) return finish(turn, { stopped: true });
			if (!conn) throw new Error(`${agent.title} stopped before the turn began`);
			turn.sent = true;
			// where the turn starts: in this session, so a fork knows which turn is the newest after a restart
			marks.set(turn.id, String(session));
			wire.say({ type: "mark", turn: turn.id, message: String(session) });
			const asking = conn.request("session/prompt", { sessionId: session, prompt: promptOf(message, context) });
			prompting = asking.then(
				() => undefined,
				() => undefined,
			);
			const answer = await asking;
			const usage = answer?.usage ?? {};
			const tokens = Number(usage.totalTokens) || (Number(usage.inputTokens) || 0) + (Number(usage.outputTokens) || 0);
			const reason = String(answer?.stopReason ?? "end_turn");
			const error =
				reason === "refusal" ? `${agent.title} refused to go on with this turn` : reason === "max_tokens" ? `${agent.title} reached its most tokens for one answer` : reason === "max_turn_requests" ? `${agent.title} reached its most steps for one turn` : undefined;
			finish(turn, { tokens, stopped: turn.stopped || reason === "cancelled", error });
		} catch (error) {
			finish(turn, turn.stopped ? { stopped: true } : { error: String((error as Error)?.message ?? error) });
		}
	}

	return {
		async start(given) {
			options = given ?? {};
			rules = options.sandbox && typeof options.sandbox === "object" ? (options.sandbox as Rules) : null;
			session = typeof options.session === "string" && options.session ? options.session : null;
			takeMarks(options.marks);
			// an agent that is there is started at once, so `ready` says what it can really do; one that is not installs at its first turn
			if (programOf(agent) && !(rules && !acpConfines().files)) {
				try {
					await ensure();
				} catch (error) {
					console.error(String((error as Error)?.message ?? error));
				}
			}
			sayCan();
		},
		async turn(id, message, context) {
			if (current && !current.done) {
				wire.say({ type: "done", turn: id, usage: {}, error: "Another turn is still running" });
				return;
			}
			const turn: Turn = { id, started: Date.now(), tracker: newTracker(), stopped: false, done: false, sent: false, asks: new Set(), streaming: null };
			current = turn;
			// the turn runs on its own, so settings, stops and answers are taken while it does; an agent started
			// by it says what it really can once its session is open
			void run(turn, message, context).then(() => {
				if (conn) sayCan();
			});
		},
		async set(changes) {
			for (const key of ["model", "effort", "permission"]) if (key in changes) options[key] = changes[key];
			await apply(changes);
		},
		async fork(fromTurn, made, given) {
			takeMarks(given);
			if (current && !current.done) throw new Error("A turn is running: fork from it once it has ended");
			await ensure();
			if (!conn || !session) throw new Error(`${agent.title} has no conversation to fork`);
			if (!caps?.sessionCapabilities?.fork) throw new Error(`${agent.title} cannot fork its conversation`);
			// ACP copies the whole session: an older turn cannot be cut at, so it is refused rather than copied past
			const asked = turnNumber(fromTurn);
			const newest = newestTurn();
			if (asked === null || asked < newest) throw new Error(`${agent.title} forks its whole conversation, so only from its newest message (u${newest}), not ${fromTurn}`);
			const link = conn;
			const copy = await link.request("session/fork", { ...sessionParams(options, caps, BRIDGE, acpGuide(options)), sessionId: session });
			const id = typeof copy?.sessionId === "string" ? copy.sessionId : "";
			if (!id) throw new Error(`${agent.title} did not make a copy of the conversation`);
			// the copy is the new agent's, resumed in its own process: this one lets it go
			if (caps?.sessionCapabilities?.close) {
				let waited: ReturnType<typeof setTimeout> | undefined;
				await Promise.race([link.request("session/close", { sessionId: id }).catch(() => undefined), new Promise<void>((resolve) => (waited = setTimeout(resolve, CLOSE_WAIT)))]);
				clearTimeout(waited);
			}
			wire.say({ type: "forked", agent: made, session: id });
		},
		async stop() {
			const turn = current;
			if (!turn || turn.done) return;
			turn.stopped = true;
			for (const asking of turn.asks) asking.withdraw();
			turn.asks.clear();
			if (conn && session && turn.sent) conn.notify("session/cancel", { sessionId: session });
			// the turn ends here and now, so a new one may start at once; it waits for this prompt's answer (run)
			finish(turn, { stopped: true });
		},
		async close() {
			const ending = child;
			const link = conn;
			// a running turn still gets its one end, as stopped
			const turn = current;
			if (turn && !turn.done) {
				turn.stopped = true;
				if (link && session && turn.sent) link.notify("session/cancel", { sessionId: session });
				finish(turn, { stopped: true });
			}
			// the session is closed in the agent when it offers that, so it frees what it holds for it
			if (link && session && caps?.sessionCapabilities?.close) {
				let waited: ReturnType<typeof setTimeout> | undefined;
				await Promise.race([link.request("session/close", { sessionId: session }).catch(() => undefined), new Promise<void>((resolve) => (waited = setTimeout(resolve, CLOSE_WAIT)))]);
				clearTimeout(waited);
			}
			child = null;
			conn = null;
			opening = null;
			try {
				ending?.stdin?.end();
				ending?.kill("SIGTERM");
			} catch {}
			setTimeout(() => {
				try {
					if (ending && ending.exitCode === null) ending.kill("SIGKILL");
				} catch {}
			}, 2000).unref();
		},
	};
}

/** Every ACP agent as a runtime of its own. */
export const acpModules: RuntimeModule[] = AGENTS.map((agent) => ({
	id: agent.id,
	title: agent.title,
	...(agent.install ? { install: agent.install } : {}),
	// an agent that ships as a signed download (Antigravity) installs and updates through the same calls as an npm one
	...(agent.binary
		? {
				selfInstall: {
					installed: () => {
						const own = installedBinary(agent.id);
						return own ? { [agent.id]: own.version } : {};
					},
					install: async (say: (line: object) => void) => ({ [agent.id]: (await installBinary(agent.id, agent.binary!.registry, say)).version }),
				},
			}
		: {}),
	listed: () => listedOf(agent),
	make: (wire: Wire) => acpRuntime(agent, wire),
	// a Google sign-in into an account folder, for an agent whose CLI can do one with the browser elsewhere
	...(agent.logins?.length
		? {
				login: (method: string, folder: string) =>
					acpLogin(agent, method, folder, {
						program: () => loginProgram(agent),
						// the agent itself, as its ACP server, names its terminal sign-in's arguments
						terminalArgs: async () => {
							const program = await loginProgram(agent);
							return terminalAuthArgs(program.command, [...program.args, ...agent.args]);
						},
					}),
			}
		: {}),
}));
