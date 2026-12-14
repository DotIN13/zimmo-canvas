// The Pi runtime: Mario Zechner's pi coding agent (pi.dev), driven through its SDK for the core
// (spec E.2). One pi AgentSession per agent, kept in pi's own session files so a restart resumes
// it; each turn is one prompt. What the session says (its assistant messages and tool runs) becomes
// the events of E.2: message, tool.call, tool.result, file.changed, and exactly one done per turn.
//
// The package is @earendil-works/pi-coding-agent (it moved there from @mariozechner/ in 2026),
// installed by ZimmoCanvas into its own runtimes folder (installs.ts) and loaded from there.
//
// The deck's tools: pi is handed ZimmoCanvas's MCP endpoint (start.mcp) through a bridge of our own.
// At start the endpoint's tools are listed and each becomes a pi custom tool, declared to the model
// directly, whose run is a `tools/call` with the agent's key. Pi has MCP support of its own now,
// but it reads the person's ~/.pi/agent/mcp.json too and reaches most servers through its code mode;
// the bridge keeps the deck's tools plain, always declared, and nothing else.
//
// Permission: pi asks nothing by design, but its extension pipeline lets a `tool_call` handler block
// a call. ZimmoCanvas's three permissions become a gate there, as Claude Code's modes do: ask asks
// before every tool but pi's reading ones (read, grep, find, ls), edit asks before every tool but
// those and pi's file writers (edit, write), auto asks nothing. So a tool an extension of the
// person's own adds is asked for too, since nothing says what it does. The deck's own tools are never
// asked for: the core checks those itself.
//
// The person's own MCP servers (start.servers, null while sandboxed) come in through pi's own MCP
// extension, given those servers alone (never ~/.pi/agent/mcp.json), every tool declared to the
// model directly. Their calls run through pi's tool pipeline, so the permission gate asks for them.
//
// Sandbox (E.9): pi has none of its own, and every pi agent of an account shares one sidecar
// process, so the whole process cannot be put in the system's sandbox as an ACP agent is. Its tools
// are confined one by one instead: the bash tool is replaced by pi's own bash tool with a spawn hook
// that runs each command inside the system's sandbox (Seatbelt through sandbox-exec on macOS, with
// acp-sandbox.ts's profile; bubblewrap on Linux), and the gate refuses read, write, edit, grep, find
// and ls on a path outside the rules, and any other tool but the deck's. No extension of the person's
// own loads and no MCP server of theirs runs. Where commands cannot be confined (Windows, or Linux
// without bubblewrap) `can.sandbox` says so, and a sandboxed agent's turn stops rather than run them.
//
// Rewind and fork: a pi session is a tree of entries in one file. At each `done` the turn's mark is
// the entry of the words that began it; rewinding goes back to just before that entry in the same
// file (navigateTree, which pi keeps across a restart by a label on the dropped words), and a fork
// writes the conversation up to the turn's last entry into a new file (createBranchedSession, on a
// second view of the file, so this agent's own session stays where it is), which the new agent resumes.
//
// The / menu: pi's prompt templates, skills (/skill:name) and extension commands are listed as
// `commands`, with /compact. A turn whose words start with one runs it: prompt expands templates and
// skills and runs extension commands itself.
//
// Accounts: pi reads each provider's key from its usual variable (ANTHROPIC_API_KEY, OPENAI_API_KEY,
// …) and from its own sign-in, ~/.pi/agent/auth.json, so an agent on the server's own login uses
// whatever pi on this server is signed in to. An API-key account in ZimmoCanvas puts its key in
// PI_API_KEY, which this adapter hands pi for the one provider the key belongs to: the one its form
// names (sk-ant- is Anthropic's), else, for a key of no known form, the provider of the model the
// agent starts on. It is never handed to another provider: a model of another provider, chosen
// later, is paid for by pi's own sign-in or variables for that provider, or says it has no key.
//
// Context files: pi reads AGENTS.md (or CLAUDE.md) from its own folder and from the working folder
// up to the root. Those are the person's own set-up, so they come along only with the person's own
// skills ("user"); otherwise the agent reads the AGENTS.md of its working folder alone, the deck's.
//
// Compacting: pi compacts by itself when the window fills (its autoCompactionEnabled, on unless the
// person's settings turn it off), told as `compacted`; /compact as a turn's words compacts at once.
//
// One process, many agents (`node main.ts pi --shared`): pi has no server, but its SDK holds many
// sessions in one process, so the module is `shared` and the SDK is loaded once for all of them (most
// of an agent's memory is the loaded code). Everything else is each agent's own: its session and
// session file, its model runtime (with the key overlay, and providers its extensions may add), its
// settings, resources and extension runner, its bridge to the deck with its own key, its permission
// gate and its working folder, always passed to pi and never taken from the process. What pi keeps
// for the whole process, read from its code (1.10): caches of auth.json and models-store.json, read
// again whenever the file changes and written under a file lock, so agents share them safely; one
// queue of file writes by path, which keeps two agents from writing one file at once; the loaded
// code of the person's own extensions, by path (their module-level state is shared, the factory runs
// per agent). The SDK changes nothing of the process when used this way: the global fetch, proxy
// variables and stdout are changed only by pi's own CLI modes, and the API-provider registry is reset
// only by a session's reload: /reload is the interactive mode's alone (a turn's /reload is words to the
// model), and an extension command's ctx.reload does nothing, since no command actions are bound here.
//
//   ZIMMO_PI_SDK   another module to load in place of the SDK (the suite's stand-in)

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Json, Runtime, Wire } from "./main.ts";
import type { RuntimeModule } from "./runtimes.ts";
import type { Install } from "./installs.ts";
import type { Confines, Rules } from "./sandbox.ts";
import { folderOf, load } from "./installs.ts";
import { assistantGuide, picturesOf } from "./claude.ts";
import { seatbeltProfile } from "./acp-sandbox.ts";
import { sandboxOptions } from "./sandbox.ts";

/** What ZimmoCanvas installs for this runtime: the SDK, which carries the pi program too. */
export const PI_INSTALL: Install = { npm: ["@earendil-works/pi-coding-agent"] };

/** The environment variable an API-key account's key goes in; handed to the model's provider. */
export const KEY_VARIABLE = "PI_API_KEY";

/** The thinking levels E.8 names, all of which pi has (it also has off and minimal). */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** What this runtime can do beyond turns (E.8), and only what this adapter does. */
export const PI_CAN = {
	// a steering message enters after the current assistant step and its tool calls
	steer: "next-step",
	// its prompt templates, skills and extension commands, as a `commands` line
	commands: true,
	// pi compacts by itself, told as `compacted`; /compact as a turn's words still compacts at once.
	// `ready` says "manual" instead for a session whose settings turned compacting by itself off.
	compact: "auto",
	usage: ["tokens", "cost", "context"],
	rewind: true,
	fork: true,
	resume: true,
	models: "listed",
	effort: EFFORTS,
	images: true,
	skills: ["own", "user"],
	mcp: true,
	live: ["model", "effort", "permission"],
	context: false,
	// the reply's words as pi streams them, as `delta` events
	stream: true,
};

/** What this runtime can do on this server: PI_CAN with what its sandbox confines here. */
export function canOf(platform: NodeJS.Platform = process.platform, has: (program: string) => boolean = onPath): Json {
	return { ...PI_CAN, sandbox: piConfines(platform, has) };
}

/** What a sandboxed pi agent is confined to on a system (`can.sandbox`): its file tools by the gate everywhere,
 *  its commands only where the system's sandbox can be wrapped around each one. */
export function piConfines(platform: NodeJS.Platform = process.platform, has: (program: string) => boolean = onPath): Confines {
	if (platform === "darwin") return { files: true, commands: "all" };
	if (platform === "linux" && has("bwrap")) return { files: true, commands: "all" };
	return {
		files: true,
		commands: "none",
		why: platform === "linux"
			? "Pi's shell commands are confined with bubblewrap, which this server lacks (apt install bubblewrap). Until then a sandboxed pi agent's turn stops rather than run them unconfined."
			: "Pi's shell commands can be confined only on macOS and Linux, so on this server a sandboxed pi agent's turn stops rather than run them unconfined.",
	};
}

function onPath(program: string): boolean {
	try {
		execFileSync(process.platform === "win32" ? "where" : "which", [program], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

/** How often streamed words are passed on at most: 20 times a second. */
const DELTA_EVERY_MS = 50;

/** The label pi keeps on the words a rewind dropped, so the conversation resumes where it was rewound to. */
const REWOUND = "Rewound in ZimmoCanvas";

/** Pi's file tools: confined by the gate while sandboxed. */
const FILE_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);

/** The models offered before an account is asked; the account's own come in `models` at start. "default" is pi's own choice. */
const MODELS = [
	{ id: "default", title: "Default", about: "The model pi on this server picks: its default setting, else the first it can use" },
	{ id: "anthropic/claude-sonnet-5-5", title: "Claude Sonnet 5.5" },
	{ id: "anthropic/claude-haiku-5-5", title: "Claude Haiku 5.5" },
	{ id: "openai/gpt-5.5", title: "GPT-5.5" },
	{ id: "google/gemini-3.5-flash", title: "Gemini 3.5 Flash" },
];

/** Pi's built-in tools that only read: never asked for. */
const READERS = new Set(["read", "grep", "find", "ls"]);

/** Pi's built-in tools that write a file, all with a `path` argument. */
const WRITERS = new Set(["edit", "write"]);

/** The prefix the deck's tools carry, as pi names MCP tools and as Claude Code does. */
const PREFIX = "mcp__zimmo__";

/** ZimmoCanvas's own skills, the same the Claude agents are given. */
const SKILLS = fileURLToPath(new URL("../../plugin/skills", import.meta.url));

// ---------------------------------------------------------------------------------------------
// Mapping, in small pure functions

/** A model id as ZimmoCanvas names it ("anthropic/claude-haiku-5-5") split into pi's provider and id; null for pi's default. */
export function modelOf(id: unknown): { provider: string; id: string } | null {
	if (typeof id !== "string" || !id.trim() || id === "default") return null;
	const at = id.indexOf("/");
	return at > 0 ? { provider: id.slice(0, at), id: id.slice(at + 1) } : { provider: "", id };
}

/** The provider a key is for, from the shape providers give their keys; null for a key of no known shape. */
export function providerOfKey(key: string): string | null {
	if (key.startsWith("sk-ant-")) return "anthropic";
	if (key.startsWith("sk-or-")) return "openrouter";
	if (key.startsWith("AIza")) return "google";
	if (key.startsWith("xai-")) return "xai";
	if (key.startsWith("gsk_")) return "groq";
	if (key.startsWith("sk-")) return "openai";
	return null;
}

/** The one provider an account's key is handed to: its shape's, else the provider of the model the agent starts on. */
export function keyProviderOf(key: string, starting: string | undefined): string | null {
	return providerOfKey(key) ?? (starting || null);
}

/** ZimmoCanvas's thinking level as pi's: the same words; anything else leaves pi's own. */
export function levelOf(effort: unknown): string | undefined {
	return typeof effort === "string" && EFFORTS.includes(effort) ? effort : undefined;
}

/** Pi's thinking level as one E.8 names, or null when it is off (no chip to show). */
export function effortOf(level: unknown): string | null {
	if (level === "minimal") return "low";
	return typeof level === "string" && EFFORTS.includes(level) ? level : null;
}

/** The words of a turn, with what it is about and what is selected, as the Claude agents get them. */
export function wordsOf(message: string, context: Json): string {
	const about = [
		context?.subject ? `This is about ${context.subject}.` : "",
		Array.isArray(context?.selection) && context.selection.length ? `Selected on the canvas: ${context.selection.join(", ")}.` : "",
		Array.isArray(context?.attachments) && context.attachments.length ? `Attached: ${context.attachments.join(", ")}.` : "",
		context?.exposed ? `What it exposes now: ${JSON.stringify(context.exposed).slice(0, 4000)}` : "",
		context?.events ? `Ranges of new events, by agent: ${JSON.stringify(context.events)}` : "",
	].filter(Boolean);
	return about.length ? `${message}\n\n<context>\n${about.join("\n")}\n</context>` : message;
}

/** The pictures attached to a turn as pi's image parts (claude.ts reads them from the deck's assets). */
export function imagesOf(attachments: unknown, deck: string): { type: "image"; data: string; mimeType: string }[] {
	return picturesOf(attachments, deck).map((part) => ({ type: "image", data: String(part.source.data), mimeType: String(part.source.media_type) }));
}

/** One line that says what a tool call does, for the bubble and the conversation. */
export function titleOf(name: string, input: Json): string {
	const short = (text: unknown) => String(text ?? "").split("\n")[0]!.slice(0, 80);
	const file = (path: unknown) => String(path ?? "").split(/[\\/]/).slice(-2).join("/");
	if (name === "read") return `Reading ${file(input?.path)}`;
	if (name === "write") return `Writing ${file(input?.path)}`;
	if (name === "edit") return `Editing ${file(input?.path)}`;
	if (name === "bash" || name === "powershell") return `Running ${short(input?.command)}`;
	if (name === "grep" || name === "find") return `Searching for ${short(input?.pattern)}`;
	if (name === "ls") return `Listing ${file(input?.path ?? ".")}`;
	if (name.startsWith(PREFIX)) return name.slice(PREFIX.length).replace(/_/g, " ");
	return name;
}

/** Whether a tool needs the person's leave under a permission. The deck's tools (named in `deck`) and pi's reading
 *  ones never do; under edit pi's file writers do not either; under ask everything else does, under edit everything
 *  else too (bash, and any tool an extension adds, which may do anything); under auto nothing. */
export function needsLeave(permission: unknown, tool: string, deck: ReadonlySet<string> = new Set()): boolean {
	const mode = typeof permission === "string" ? permission : "edit";
	if (mode === "auto" || READERS.has(tool) || deck.has(tool)) return false;
	if (mode === "edit" && WRITERS.has(tool)) return false;
	return true;
}

/** The context files an agent without the person's own set-up reads: its working folder's AGENTS.md, the deck's. */
export function deckContextOf(cwd: string): { path: string; content: string }[] {
	const path = join(cwd, "AGENTS.md");
	try {
		return [{ path, content: readFileSync(path, "utf8").replace(/^\uFEFF/, "") }];
	} catch {
		return [];
	}
}

/** The text of a tool's result, as the conversation shows it: pictures named, long results cut. */
export function contentOf(result: Json): string {
	const parts = Array.isArray(result?.content) ? result.content : [];
	const text = parts.map((part: Json) => (part?.type === "text" ? String(part.text ?? "") : part?.type === "image" ? "[a picture]" : "")).filter(Boolean).join("\n");
	return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
}

/** The file a tool call wrote, as an absolute path, or null when it wrote none. */
export function changedOf(tool: string, input: Json, cwd: string): string | null {
	if (!WRITERS.has(tool) || typeof input?.path !== "string" || !input.path) return null;
	const path = input.path.startsWith("~/") ? join(process.env.HOME ?? "", input.path.slice(2)) : input.path;
	return isAbsolute(path) ? path : resolve(cwd, path);
}

/** The levels E.8 names that a model of pi's takes, from the levels pi says it supports. */
export function effortsOf(supported: unknown): string[] {
	return Array.isArray(supported) ? EFFORTS.filter((level) => supported.includes(level)) : [];
}

/** The models an account can use, as the `models` line says them. */
export function modelsOf(models: Json[], supported: (model: Json) => unknown = () => []): Json[] {
	return [
		{ id: "default", title: "Default" },
		...models.map((model) => ({
			id: `${model.provider}/${model.id}`,
			title: String(model.name ?? model.id),
			...(typeof model.contextWindow === "number" ? { window: model.contextWindow } : {}),
			effort: model.reasoning ? effortsOf(supported(model)) : [],
		})),
	];
}

/** The figures of a turn: the tokens it added, the session's running cost, and how full its window is. */
export function usageOf(before: Json, after: Json, window: Json): { tokens: number; cost: number | null; context: Json } {
	const total = (stats: Json) => Number(stats?.tokens?.total ?? 0) || 0;
	return {
		tokens: Math.max(0, total(after) - total(before)),
		cost: typeof after?.cost === "number" ? after.cost : null,
		context: window && typeof window.contextWindow === "number" ? { used: typeof window.tokens === "number" ? window.tokens : null, max: window.contextWindow } : null,
	};
}

/** Words a person can act on, for a turn that could not start in pi. */
export function failureOf(error: unknown): string {
	const said = String((error as Error)?.message ?? error);
	if (/no model|api key|no.*auth|credential|not authenticated|login/i.test(said)) {
		return `${said}. Add an API key for the model's provider in Accounts (it goes to pi as ${KEY_VARIABLE}), or sign pi in once on this server with its own /login.`;
	}
	return said;
}

// ---------------------------------------------------------------------------------------------
// The / menu, rewind and fork, the person's MCP servers

/** The / menu: /compact, then pi's prompt templates, skills and extension commands. ZimmoCanvas's own skills are
 *  "skill"; everything else is of the person's own set-up ("user"). Commands of ZimmoCanvas's own extensions
 *  (the MCP extension's /mcp, which needs pi's terminal) are left out. */
export function commandsOf(templates: Json[], skills: Json[], extension: Json[], ours: string = SKILLS): Json[] {
	const listed = [
		{ name: "compact", args: "[instructions]", about: "Shorten the conversation now", from: "runtime" },
		...extension
			.filter((command) => !String(command?.sourceInfo?.path ?? "").startsWith("<inline:zimmocanvas"))
			.map((command) => ({ name: String(command.invocationName ?? command.name ?? ""), args: "", about: String(command.description ?? ""), from: "user" })),
		...templates.map((template) => ({ name: String(template?.name ?? ""), args: String(template?.argumentHint ?? ""), about: String(template?.description ?? ""), from: "user" })),
		...skills.map((skill) => ({ name: `skill:${skill?.name ?? ""}`, args: "", about: String(skill?.description ?? ""), from: String(skill?.filePath ?? "").startsWith(ours) ? "skill" : "user" })),
	];
	const seen = new Set<string>();
	return listed.filter((command) => command.name && !command.name.endsWith(":") && !seen.has(command.name) && !!seen.add(command.name));
}

/** The command a turn's words start with ("/name args"), or null for words that are not a command. */
export function commandNameOf(message: string): string | null {
	const found = /^\/(\S+)/.exec(message.trim());
	return found ? found[1]! : null;
}

/** Whether an entry of pi's session is words a turn began with, which navigateTree takes back with everything after. */
function begins(entry: Json): boolean {
	return (entry?.type === "message" && entry.message?.role === "user") || entry?.type === "custom_message";
}

/** The mark of a turn: on the session's branch (root first), the first entry after the one the turn began on that
 *  holds words it began with; null when the turn added none (a /compact, or a prompt that never reached pi). */
export function startOf(branch: Json[], before: string | null): string | null {
	const at = before ? branch.findIndex((entry) => entry?.id === before) : -1;
	if (before && at < 0) return null;
	return branch.slice(at + 1).find(begins)?.id ?? null;
}

/** The last entry of a turn on the session's branch: the one before the next turn's mark, else the branch's end
 *  (labels left out, as a branched session drops them). Null when the turn is not on the branch. */
export function endOf(branch: Json[], start: string | undefined, marked: ReadonlySet<string>): string | null {
	const at = start ? branch.findIndex((entry) => entry?.id === start) : -1;
	if (at < 0) return null;
	let end: string | null = null;
	for (const entry of branch.slice(at)) {
		if (entry?.id !== start && marked.has(entry?.id)) break;
		if (entry?.type !== "label") end = entry.id;
	}
	return end;
}

/** The person's own MCP servers (as Claude Code or OpenCode write them) as pi's MCP extension takes them: each declared
 *  to the model directly, never saved anywhere. The deck's own server name is left to the bridge. */
export function mcpConfigOf(servers: unknown): { servers: Json[]; autoEnableCodemode: boolean; errors: string[] } {
	const entries: Json[] = [];
	const errors: string[] = [];
	for (const [name, one] of Object.entries(servers && typeof servers === "object" ? (servers as Record<string, Json>) : {})) {
		if (!one || typeof one !== "object" || name === "zimmo" || one.enabled === false) continue;
		let config: Json = null;
		if (one.type === "sse") errors.push(`${name}: pi reaches MCP servers over stdio or streamable HTTP, not SSE`);
		else if (typeof one.url === "string") {
			config = { url: one.url, ...(one.type === "http" || one.type === "streamable-http" ? { type: one.type } : {}), ...(one.headers && typeof one.headers === "object" ? { headers: one.headers } : {}) };
		} else if (typeof one.command === "string" || (Array.isArray(one.command) && one.command.length)) {
			const [command, ...rest] = Array.isArray(one.command) ? one.command.map(String) : [String(one.command), ...(Array.isArray(one.args) ? one.args.map(String) : [])];
			const env = one.env ?? one.environment;
			config = { command, ...(rest.length ? { args: rest } : {}), ...(env && typeof env === "object" ? { env } : {}), ...(typeof one.cwd === "string" ? { cwd: one.cwd } : {}) };
		} else errors.push(`${name}: neither a command nor an address to reach it by`);
		if (config) entries.push({ name, config: { ...config, exposure: "direct" }, source: "zimmocanvas", scope: "extension" });
	}
	return { servers: entries, autoEnableCodemode: false, errors };
}

// ---------------------------------------------------------------------------------------------
// The sandbox: the rules kept by pi's tools

/** Whether paths compare without letter case on a system, as its usual disks do. */
const folds = (platform: NodeJS.Platform) => platform === "darwin" || platform === "win32";

/** A path as pi's own tools resolve it: unicode spaces as spaces, a leading @ dropped, ~ and file:// URLs read,
 *  relative to the agent's folder. The gate must judge the very path the tool will open. */
export function toolPathOf(raw: string, cwd: string, home: string = homedir()): string {
	let path = raw.replace(/[  -   　]/g, " ");
	if (path.startsWith("@")) path = path.slice(1);
	if (path === "~") path = home;
	else if (path.startsWith("~/")) path = join(home, path.slice(2));
	if (/^file:\/\//.test(path)) path = fileURLToPath(path);
	return isAbsolute(path) ? resolve(path) : resolve(cwd, path);
}

/** Where a path's links lead: the real path of the deepest part of it that exists, with the rest after it. */
export function realOf(path: string): string {
	const whole = resolve(path);
	try {
		return realpathSync(whole);
	} catch {
		const parent = dirname(whole);
		return parent === whole ? whole : join(realOf(parent), basename(whole));
	}
}

/** Whether a path lies in a folder (or is it). */
function within(path: string, folder: string, platform: NodeJS.Platform): boolean {
	const fold = (one: string) => (folds(platform) ? one.normalize("NFC").toLowerCase() : one.normalize("NFC"));
	const [inner, outer] = [fold(path), fold(folder)];
	return inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
}

/** The folders a sandboxed agent may write in and read from: the rules', the temporary folders, and what else it reads (skills). */
function foldersOf(rules: Rules, extraReads: string[], systemTemp: string = tmpdir()): { writable: string[]; readable: string[]; blocked: string[] } {
	const writable = [rules.deck, ...rules.temp, ...(systemTemp ? [systemTemp] : []), ...rules.folders.filter((one) => one.access === "write").map((one) => one.path)];
	const readable = [...writable, ...rules.folders.filter((one) => one.access === "read").map((one) => one.path), ...extraReads];
	const blocked = rules.folders.filter((one) => one.access === "block").map((one) => one.path);
	const both = (list: string[]) => [...new Set(list.filter(Boolean).flatMap((one) => [resolve(one), realOf(one)]))];
	return { writable: both(writable), readable: both(readable), blocked: both(blocked) };
}

/** Why a sandboxed agent's call of one of pi's file tools may not run, or null when it keeps to the rules. A path is
 *  judged as written and where its links lead; a search (grep, find) is refused over a folder holding a blocked path,
 *  and with a pattern that climbs out of its folder. */
export function fileRefusal(tool: string, input: Json, cwd: string, rules: Rules, extraReads: string[] = [], platform: NodeJS.Platform = process.platform, systemTemp: string = tmpdir()): string | null {
	const raw = typeof input?.path === "string" && input.path ? input.path : tool === "read" || tool === "write" || tool === "edit" ? "" : ".";
	if (!raw) return null;
	const { writable, readable, blocked } = foldersOf(rules, extraReads, systemTemp);
	const literal = toolPathOf(raw, cwd);
	const forms = [literal, realOf(literal)];
	const shown = literal;
	if (forms.some((path) => blocked.some((folder) => within(path, folder, platform)))) return `${shown} is blocked by the sandbox the person set up.`;
	const searches = tool === "grep" || tool === "find";
	if (searches && forms.some((path) => blocked.some((folder) => within(folder, path, platform)))) return `${shown} holds a folder the sandbox blocks: search inside a folder that does not hold it.`;
	if (searches && [input?.pattern, input?.glob].some((one) => typeof one === "string" && (one.split(/[\\/]/).includes("..") || isAbsolute(one) || one.startsWith("~")))) {
		return "The sandbox keeps searches inside their folder: give the folder as the path and a pattern within it.";
	}
	const allowed = tool === "write" || tool === "edit" ? writable : readable;
	if (forms.every((path) => allowed.some((folder) => within(path, folder, platform)))) return null;
	return tool === "write" || tool === "edit"
		? `${shown} is outside the folders the sandbox lets this agent change. Ask the person to add its folder, read and write, in Settings > Agents.`
		: `${shown} is outside the folders the sandbox lets this agent read. Ask the person to add its folder in Settings > Agents.`;
}

/** A word for the shell, quoted so it is taken as it is. */
export function shellQuoted(word: string): string {
	return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Bubblewrap's arguments for the rules: everything read-only, the home folder empty but the listed folders, the
 *  writable folders writable, blocked paths empty, and the command run in the agent's folder. */
export function bwrapArgs(rules: Rules, cwd: string, exists: (path: string) => boolean = existsSync, isFolder: (path: string) => boolean = (path) => statSync(path).isDirectory()): string[] {
	const { writable, readable, blocked } = foldersOf(rules, []);
	const args = ["--die-with-parent", "--new-session", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
	if (rules.home) args.push("--tmpfs", rules.home);
	for (const path of readable.filter((one) => !writable.includes(one) && exists(one))) args.push("--ro-bind", path, path);
	for (const path of writable.filter(exists)) args.push("--bind", path, path);
	for (const path of blocked.filter(exists)) args.push(...(isFolder(path) ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]));
	args.push("--chdir", cwd);
	return args;
}

/** A shell command as one that runs it inside the system's sandbox for the rules; null where there is none to wrap. */
export function confinedCommand(command: string, cwd: string, rules: Rules, platform: NodeJS.Platform = process.platform): string | null {
	if (platform === "darwin") {
		const profile = seatbeltProfile(rules, { state: [], read: [] });
		return `exec /usr/bin/sandbox-exec -p ${shellQuoted(profile)} /bin/bash -c ${shellQuoted(command)}`;
	}
	if (platform === "linux") return `exec bwrap ${bwrapArgs(rules, cwd).map(shellQuoted).join(" ")} -- /bin/bash -c ${shellQuoted(command)}`;
	return null;
}

// ---------------------------------------------------------------------------------------------
// The deck's tools, bridged from the MCP endpoint

type Mcp = { url?: string; key?: string } | undefined;

/** One JSON-RPC request to the deck's MCP endpoint, with the agent's key. The endpoint answers plain JSON (mcp.rs); an event stream is read too. */
export async function mcpRequest(mcp: Mcp, method: string, params: Json, signal?: AbortSignal): Promise<Json> {
	if (!mcp?.url) throw new Error("No tools: the runtime was started without the deck's endpoint");
	const answer = await fetch(mcp.url, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${mcp.key ?? ""}` },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		signal,
	});
	const text = await answer.text();
	if (!answer.ok) throw new Error(`The deck's tools answered ${answer.status}: ${text.slice(0, 200)}`);
	const body = (answer.headers.get("content-type") ?? "").includes("text/event-stream")
		? text.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).filter(Boolean).at(-1) ?? "{}"
		: text;
	const said = JSON.parse(body) as Json;
	if (said?.error) throw new Error(String(said.error.message ?? "The deck's tools refused the call"));
	return said?.result ?? null;
}

/** An MCP tool's input schema in the shape model APIs take: an object with properties (TypeBox schemas are JSON Schema at run time). */
export function schemaOf(input: Json): Json {
	const schema = input && typeof input === "object" ? input : {};
	return { ...schema, type: schema.type ?? "object", ...(schema.properties === undefined ? { properties: {} } : {}) };
}

/** The deck's tools as pi custom tools: each declared to the model directly, and run as a `tools/call` with the agent's key. */
export function toolsOf(listed: Json[], mcp: Mcp): Json[] {
	return listed
		.filter((tool) => tool && typeof tool.name === "string")
		.map((tool) => ({
			name: `${PREFIX}${tool.name.replace(/[^A-Za-z0-9_]/g, "_")}`,
			label: `zimmo/${tool.name}`,
			description: String(tool.description ?? "").trim() || `ZimmoCanvas tool ${tool.name}`,
			promptSnippet: String(tool.description ?? tool.name).split("\n")[0]!.slice(0, 160),
			parameters: schemaOf(tool.inputSchema),
			async execute(_id: string, params: Json, signal: AbortSignal | undefined) {
				const result = await mcpRequest(mcp, "tools/call", { name: tool.name, arguments: params ?? {} }, signal);
				const content = (Array.isArray(result?.content) ? result.content : [])
					.map((part: Json) => (part?.type === "image" ? { type: "image", data: String(part.data ?? ""), mimeType: String(part.mimeType ?? "image/png") } : { type: "text", text: String(part?.text ?? "") }));
				// a tool error is told to the model as one, in the API's own words, so it can put it right
				return { content: content.length ? content : [{ type: "text", text: "Done." }], details: { tool: tool.name }, ...(result?.isError ? { isError: true } : {}) };
			},
		}));
}

/** The deck's tools and the endpoint's instructions, read once at start. */
export async function bridge(mcp: Mcp): Promise<{ tools: Json[]; instructions: string }> {
	if (!mcp?.url) return { tools: [], instructions: "" };
	const hello = await mcpRequest(mcp, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "zimmocanvas-pi", version: "1" } });
	const listed = await mcpRequest(mcp, "tools/list", {});
	return { tools: toolsOf(Array.isArray(listed?.tools) ? listed.tools : [], mcp), instructions: String(hello?.instructions ?? "") };
}

// ---------------------------------------------------------------------------------------------
// What the agent is told

/** What the agent is told about where it is, after pi's own instructions. */
export function guideOf(options: Json, instructions: string): string {
	if (options.assistant && typeof options.assistant === "object") return assistantGuide(options);
	const narrator = options.role?.narrates;
	return [
		`You are ${options.name ?? "an agent"}, working inside ZimmoCanvas for one person. ${options.brief ?? ""}`.trim(),
		"ZimmoCanvas is a deck: a folder of canvases, cards, apps and assets. A canvas is a desktop the person pans and zooms; cards are small HTML pieces placed on canvases; apps open as windows.",
		`The tools whose names start with ${PREFIX} are the deck. Things are named by URL: #canvas/<name>, #item/<canvas>/<id>, #card/<name>, #app/<name>, #asset/<project>/<path>, #agent/<id>.`,
		"A card's code is the files in cards/<name>/ of your working folder. Edit them with your own tools and the card refreshes; its state is kept. Everything that is not a card's own part goes in assets/<project>/.",
		narrator
			? "You are the narrator. Each turn names new events of other agents: read them with agent_events, read the agent's task with progress_read, and write its report with progress_update, in few short steps, each in plain words someone who knows nothing of the task understands. When the work is over, set its status. Write nothing else and never ask."
			: "Answer on the canvas when the answer is something to look at: a card, a drawing, a note. Keep chat to a sentence or two naming what you made. To have the person look at something you made, send one notify_send of kind info or review with where the exact item.",
		...(narrator ? [] : ["Your skills say how to work here: drawing (before drawing on a canvas), card-authoring and app-authoring (before making a card or an app), and the references canvas-items, bridge and api. Load the one the job needs."]),
		instructions,
	].filter(Boolean).join("\n\n");
}

// ---------------------------------------------------------------------------------------------
// The SDK

/** The entry an ES-module-only package names for `import`, from its manifest. */
export function entryOf(manifest: Json): string {
	const root = typeof manifest?.exports === "string" ? manifest.exports : manifest?.exports?.["."];
	const entry = typeof root === "string" ? root : root?.import ?? root?.default ?? manifest?.module ?? manifest?.main ?? "index.js";
	return String(typeof entry === "object" ? entry.default : entry);
}

/** Imports one of pi's packages from ZimmoCanvas's runtimes folder. Pi's packages export for `import` alone, which
 * `load` (resolving as `require` does) cannot find, so their manifest is read when it fails. */
async function importPi(name: string): Promise<Json> {
	try {
		return await load("pi", name);
	} catch {
		const folder = join(folderOf("pi"), "node_modules", name);
		const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
		return await import(pathToFileURL(join(folder, entryOf(manifest))).href);
	}
}

// Loaded once for every agent of the process: agents starting at the same time wait on one load.
let sdkLoading: Promise<Json | null> | undefined;
/** Pi's SDK, from ZimmoCanvas's own runtimes folder, or the stand-in the suite names; null when it is not there. */
function loadSdk(): Promise<Json | null> {
	sdkLoading ??= (async () => {
		try {
			return process.env.ZIMMO_PI_SDK ? await import(process.env.ZIMMO_PI_SDK) : await importPi(PI_INSTALL.npm[0]!);
		} catch (error) {
			console.error(`Pi's SDK could not be loaded: ${(error as Error)?.message ?? error}`);
			return null;
		}
	})();
	return sdkLoading;
}

let supportedLoading: Promise<(model: Json) => unknown> | undefined;
/** The levels pi supports for a model, from pi-ai beside the SDK; none when it cannot be read. Read once for every agent. */
function supportedOf(): Promise<(model: Json) => unknown> {
	supportedLoading ??= (async () => {
		try {
			const ai = (process.env.ZIMMO_PI_SDK ? await import(process.env.ZIMMO_PI_SDK) : await importPi("@earendil-works/pi-ai")) as Json;
			if (typeof ai.getSupportedThinkingLevels === "function") return (model: Json) => ai.getSupportedThinkingLevels(model);
		} catch {}
		return () => [];
	})();
	return supportedLoading;
}

/** Ends a session the way pi's own runtime does when it quits: the run aborted, extensions told, the session let go,
 *  and a sign-in token being refreshed written before the end. Never throws: one agent's ending is its own. */
async function shutdown(session: Json, models: Json): Promise<void> {
	if (session) {
		try {
			await session.abort?.();
		} catch {}
		try {
			const runner = session.extensionRunner;
			if (runner?.hasHandlers?.("session_shutdown")) await runner.emit({ type: "session_shutdown", reason: "quit" });
		} catch (error) {
			console.error(`An extension failed as its session ended: ${(error as Error)?.message ?? error}`);
		}
		try {
			session.dispose?.();
		} catch {}
	}
	try {
		await models?.settleCredentialWrites?.();
	} catch {}
}

/** The agents of this process still running, so `closeAll` can end them. */
const live = new Set<Runtime>();

/** What `list` says of this runtime: it runs whenever it is installed or can be, since the core installs it on first use. */
export async function piListed(): Promise<Json> {
	return {
		runtime: "pi",
		title: "Pi",
		ready: true,
		why: "Pi, the minimal coding agent, on any model provider: its own sign-in on this server, a provider key in the environment, or an API key added here.",
		models: MODELS,
		can: canOf(),
		auth: { key: KEY_VARIABLE, keyTitle: "Any provider API key" },
	};
}

// ---------------------------------------------------------------------------------------------
// One agent's runtime

/** The state of the turn running now. */
interface Turn {
	id: string;
	started: number;
	before: Json;
	ended: boolean;
	error?: string;
	/** The entry the session's branch ended on as the turn began, to find the turn's mark at its end. */
	leafBefore: string | null;
	/** Whether the turn said words of its own, so a command that says none still closes with a message. */
	spoke: boolean;
	/** The extension command the turn runs, if it is one. */
	command?: string;
}

export function pi(wire: Wire): Runtime {
	let options: Json = {};
	/** The agent's working folder, absolute: pi is always handed it, so nothing hangs on the process's own. */
	let cwd = process.cwd();
	/** Set once the agent is ended: nothing more is said for it, and a start still running lets go of what it made. */
	let closed = false;
	let session: Json = null;
	let models: Json = null;
	/** Pi's SDK, once loaded: for a second view of the session file when forking. */
	let sdk: Json = null;
	/** The sandbox's rules for this agent, or null when it is off. */
	let rules: Rules | null = null;
	/** What else a sandboxed agent may read: ZimmoCanvas's skills, and the person's own when they come along. */
	let extraReads: string[] = [];
	/** Where each turn began in pi's session: the entry of its words, by turn (`mark`, kept by the core too). */
	const marks = new Map<string, string>();
	/** The extension commands and prompt templates of the / menu, by name, to send their words as they are. */
	let verbatim = new Set<string>();
	/** Streamed words not yet passed on, and when they last were. */
	let pending = "";
	let pendingTurn = "";
	let lastDelta = 0;
	let deltaTimer: ReturnType<typeof setTimeout> | null = null;
	let current: Turn | null = null;
	let stopping = false;
	let refusal = "";
	let unsubscribe: () => void = () => undefined;
	/** The names of the deck's own tools, bridged from its endpoint: never asked for, since the core checks them. */
	let deckTools = new Set<string>();
	/** The agent's settings view, for the default model pi's settings name. */
	let settings: Json = null;
	/** Set by a `compacted` said for the turn running now, so a manual compaction is told once. */
	let compactedSaid = "";
	/** Tools the person said "Always allow" to, for this process. */
	const allowed = new Set<string>();
	const open = new Set<{ withdraw(): void }>();
	/** Tool inputs by call, so a result can say which file it wrote. */
	const inputs = new Map<string, Json>();
	let effortSaid = "";

	/** Says a line for this agent, until it is ended. */
	const say = (line: Json) => {
		if (!closed) wire.say(line);
	};
	const event = (turn: string, kind: string, data: Json) => say({ type: "event", turn, kind, data });

	/** Tells the core the thinking level the session runs at, when it changes. */
	function sayEffort() {
		const level = effortOf(session?.thinkingLevel);
		if (!level || level === effortSaid) return;
		effortSaid = level;
		say({ type: "effort", level, model: session?.model ? `${session.model.provider}/${session.model.id}` : "default" });
	}

	/** Why a sandboxed agent's tool call may not run, or null. The deck's tools are checked by the core, bash runs inside
	 *  the system's sandbox, pi's file tools keep to the rules; any other tool is refused, since nothing confines it. */
	function sandboxRefusal(tool: string, input: Json): string | null {
		if (!rules || deckTools.has(tool) || tool === "bash") return null;
		if (FILE_TOOLS.has(tool)) return fileRefusal(tool, input, cwd, rules, extraReads);
		return `${tool} is not confined by the sandbox, so it does not run while the sandbox is on.`;
	}

	/** The gate in pi's tool pipeline: the sandbox's rules first, then a tool that needs leave under the agent's permission is asked for. */
	async function mayUse(call: Json): Promise<Json> {
		const tool = String(call?.toolName ?? "");
		const refused = sandboxRefusal(tool, call?.input);
		if (refused) return { block: true, reason: refused };
		if (!needsLeave(options.permission, tool, deckTools) || allowed.has(tool)) return undefined;
		if (closed) return { block: true, reason: "The agent was ended." };
		const asking = wire.ask(current?.id ?? "", `Allow ${titleOf(tool, call.input)}?`, ["Allow", "Always allow", "Deny"], { tool, input: call.input ?? {} });
		open.add(asking);
		const said = String((await asking.answer) ?? "Deny");
		open.delete(asking);
		if (said === "Always allow") allowed.add(tool);
		if (said === "Deny") return { block: true, reason: stopping ? "The person stopped the turn." : "The person said no to this." };
		return undefined;
	}

	/** Passes on the streamed words waiting, as one `delta`. */
	function flushDeltas() {
		if (deltaTimer) clearTimeout(deltaTimer);
		deltaTimer = null;
		if (pending && pendingTurn) event(pendingTurn, "delta", { text: pending });
		pending = "";
		lastDelta = Date.now();
	}

	/** Gathers streamed words, passed on at most 20 times a second. */
	function stream(turn: string, text: string) {
		if (pendingTurn !== turn) flushDeltas();
		pendingTurn = turn;
		pending += text;
		const wait = lastDelta + DELTA_EVERY_MS - Date.now();
		if (wait <= 0) flushDeltas();
		else deltaTimer ??= setTimeout(flushDeltas, wait);
	}

	/** Passes on what the session says, for the turn running now. */
	function heard(e: Json) {
		const turn = current;
		if (!turn || turn.ended) {
			if (e?.type === "thinking_level_changed") sayEffort();
			return;
		}
		// calls a tool made from inside another (pi's code mode) are part of that one
		if (e?.parentToolCallId) return;
		if (e.type === "message_update" && e.assistantMessageEvent?.type === "text_delta" && typeof e.assistantMessageEvent.delta === "string") {
			stream(turn.id, e.assistantMessageEvent.delta);
		} else if (e.type === "message_end" && e.message?.role === "assistant") {
			// the words streamed so far go first, then the whole message holds them all
			flushDeltas();
			const text = (e.message.content ?? []).filter((part: Json) => part?.type === "text").map((part: Json) => String(part.text ?? "")).join("").trim();
			if (text) {
				turn.spoke = true;
				event(turn.id, "message", { text });
			}
			if (e.message.stopReason === "error" && !stopping) turn.error = String(e.message.errorMessage ?? "The model's provider answered with an error");
		} else if (e.type === "tool_execution_start") {
			inputs.set(String(e.toolCallId), e.args ?? {});
			event(turn.id, "tool.call", { id: String(e.toolCallId), name: String(e.toolName), title: titleOf(String(e.toolName), e.args), input: e.args ?? {} });
		} else if (e.type === "tool_execution_end") {
			const input = inputs.get(String(e.toolCallId)) ?? e.args ?? {};
			inputs.delete(String(e.toolCallId));
			event(turn.id, "tool.result", { use: String(e.toolCallId), content: contentOf(e.result), error: !!e.isError });
			// what a tool wrote is told at once, so the change is kept under this agent's turn (B.5)
			const path = e.isError ? null : changedOf(String(e.toolName), input, cwd);
			if (path) event(turn.id, "file.changed", { path, tool: String(e.toolName) });
		} else if (e.type === "compaction_end" && e.result) {
			// pi says this for a compaction of its own and for /compact alike
			compactedSaid = turn.id;
			say({ type: "compacted", turn: turn.id, before: e.result.tokensBefore ?? null, after: e.result.estimatedTokensAfter ?? null });
		} else if (e.type === "auto_retry_start") {
			event(turn.id, "status", { retrying: e.attempt, of: e.maxAttempts, because: String(e.errorMessage ?? "") });
		} else if (e.type === "thinking_level_changed") {
			sayEffort();
		}
	}

	/** Ends a turn once: its figures, then its one `done`. */
	function finish(turn: Turn) {
		if (turn.ended) return;
		turn.ended = true;
		flushDeltas();
		if (turn.command && !turn.spoke && !turn.error && !stopping) event(turn.id, "message", { text: `Ran /${turn.command}.` });
		sayMark(turn);
		let stats: Json = null;
		let window: Json = null;
		try {
			stats = session?.getSessionStats?.();
			window = session?.getContextUsage?.() ?? stats?.contextUsage ?? null;
		} catch {}
		const usage = usageOf(turn.before, stats, window);
		if (session) say({ type: "usage", turn: turn.id, ...usage });
		say({
			type: "done",
			turn: turn.id,
			session: session?.sessionFile ?? null,
			...(stopping ? { stopped: true } : turn.error ? { error: turn.error } : {}),
			usage: { ...usage, ms: Date.now() - turn.started },
		});
		if (current === turn) current = null;
	}

	/** Says where a turn began in pi's session, once it ended, so the core can rewind or fork from it. */
	function sayMark(turn: Turn) {
		try {
			const start = session ? startOf(session.sessionManager?.getBranch?.() ?? [], turn.leafBefore) : null;
			if (!start) return;
			marks.set(turn.id, start);
			say({ type: "mark", turn: turn.id, message: start });
		} catch (error) {
			console.error(`The turn's place in pi's session could not be read: ${(error as Error)?.message ?? error}`);
		}
	}

	/** Takes the marks the core kept, for turns this process did not run (before a restart). */
	function absorb(given: Json) {
		for (const [turn, message] of Object.entries(given && typeof given === "object" ? given : {})) if (typeof message === "string" && message) marks.set(turn, message);
	}

	/** The / menu as pi has it for this agent now. */
	function sayCommands() {
		try {
			const templates = [...(session.promptTemplates ?? [])];
			const skills = session.resourceLoader?.getSkills?.()?.skills ?? [];
			const extension = session.extensionRunner?.getRegisteredCommands?.() ?? [];
			const commands = commandsOf(templates, skills, extension);
			verbatim = new Set(commands.filter((one) => one.from === "user" && !one.name.startsWith("skill:")).map((one) => one.name));
			say({ type: "commands", commands });
		} catch (error) {
			console.error(`Pi's commands could not be listed: ${(error as Error)?.message ?? error}`);
		}
	}

	/** Runs one turn in the session, without holding up the lines after it. */
	async function run(turn: Turn, message: string, context: Json) {
		try {
			const command = /^\/compact\b\s*(.*)$/s.exec(message.trim());
			if (command) {
				const result = await session.compact(command[1] || undefined);
				// pi tells it as compaction_end, heard above; said here only if it did not
				if (compactedSaid !== turn.id) say({ type: "compacted", turn: turn.id, before: result?.tokensBefore ?? null, after: result?.estimatedTokensAfter ?? null });
				event(turn.id, "message", { text: "The conversation was compacted." });
			} else {
				const images = imagesOf(context?.attachments, cwd);
				// an extension command or a prompt template takes its words as they are, since what follows its name is
				// its arguments; a skill's arguments follow its text, so the canvas context goes with them
				const name = commandNameOf(message);
				const plain = !!name && verbatim.has(name);
				if (name && plain && (session.extensionRunner?.getCommand?.(name) ?? null)) turn.command = name;
				await session.prompt(plain ? message.trim() : wordsOf(message, context), { expandPromptTemplates: true, ...(images.length ? { images } : {}) });
			}
		} catch (error) {
			if (!stopping) turn.error = failureOf(error);
		}
		finish(turn);
	}

	/** The model the agent asked for, from pi's catalog; undefined leaves pi's own choice. */
	function modelFor(id: unknown): Json {
		const named = modelOf(id);
		if (!named) return undefined;
		const found = named.provider ? models.getModel(named.provider, named.id) : (models.getModels?.() ?? []).find((model: Json) => model.id === named.id);
		if (!found) throw new Error(`Pi does not know the model ${String(id)}. Pick one from the list, named provider/model.`);
		return found;
	}

	/** Opens the conversation to resume: a session file, or a session id pi can find for this deck. */
	function sessionFor(loaded: Json, resume: unknown): Json {
		if (typeof resume === "string" && resume) {
			// a session file named relative to the agent's folder, not the process's
			const file = resolve(cwd, resume);
			if (existsSync(file)) return loaded.SessionManager.open(file);
			const found = loaded.SessionManager.findById?.(cwd, resume);
			if (found) return loaded.SessionManager.open(found);
			console.error(`The pi session ${resume} was not found; a new conversation starts`);
		}
		return loaded.SessionManager.create(cwd);
	}

	/** The model pi's settings name as the default, from the catalog; undefined when they name none it knows. */
	function settingsDefault(): Json {
		const provider = settings?.getDefaultProvider?.();
		const id = settings?.getDefaultModel?.();
		return provider && id ? models?.getModel(provider, id) : undefined;
	}

	/** An API-key account's key, handed once at start to this agent's own model runtime, for the one provider it
	 *  belongs to (keyProviderOf); the overlay is the agent's alone. Other providers use pi's own sign-in. */
	async function keyFor(starting: string | undefined) {
		const key = process.env[KEY_VARIABLE];
		const provider = key ? keyProviderOf(key, starting) : null;
		if (key && provider && models) await models.setRuntimeApiKey(provider, key);
	}

	/** Pi's own bash tool, made to run each command inside the system's sandbox for the agent's rules, always with bash
	 *  (the settings' shell may be one the wrapping is not written for). A pi that cannot make one fails the start. */
	function confinedShell(loaded: Json, settingsManager: Json): Json[] {
		if (typeof loaded.createBashToolDefinition !== "function") throw new Error("This pi cannot confine its shell commands. Update pi from Settings > Agents.");
		const prefix = settingsManager?.getShellCommandPrefix?.();
		return [loaded.createBashToolDefinition(cwd, {
			shellPath: "/bin/bash",
			...(prefix ? { commandPrefix: prefix } : {}),
			spawnHook: (context: Json) => {
				const command = rules ? confinedCommand(String(context.command), String(context.cwd ?? cwd), rules) : null;
				// never run unconfined: a command that cannot be wrapped fails
				return { ...context, command: command ?? "echo 'The sandbox cannot confine commands on this server.' >&2; exit 126" };
			},
		})];
	}

	const runtime: Runtime = {
		async start(given) {
			options = given ?? {};
			cwd = resolve(String(options.cwd ?? process.cwd()));
			live.add(runtime);
			absorb(options.marks);
			const can = canOf();
			rules = options.sandbox && typeof options.sandbox === "object" ? (options.sandbox as Rules) : null;
			// a sandboxed agent whose commands this server cannot confine runs no turn (E.9): it fails closed
			if (rules && can.sandbox.commands === "none") {
				refusal = can.sandbox.why ?? "Pi's shell commands cannot be confined on this server.";
				return say({ type: "ready", can });
			}
			const loaded = await loadSdk();
			if (!loaded) {
				refusal = "Pi is not installed, and could not be loaded from ZimmoCanvas's runtimes folder. Install it again from Settings > Agents.";
				return say({ type: "ready", can });
			}
			sdk = loaded;
			const narrator = !!options.role?.narrates;
			const assistant = !!options.assistant && typeof options.assistant === "object";
			const bare = narrator || assistant;
			const own = Array.isArray(options.skills) && options.skills.includes("user") && !bare;
			let made: Json = null;
			try {
				// the agent's own model runtime: its key overlay and any provider its extensions register stay its own
				models = await loaded.ModelRuntime.create();
				const model = modelFor(options.model);
				const agentDir = loaded.getAgentDir();
				// one settings view for the agent, read by its resources and its session alike (pi writes settings only when told to persist)
				const settingsManager = loaded.SettingsManager?.create?.(cwd, agentDir);
				settings = settingsManager ?? null;
				await keyFor(model?.provider ?? settings?.getDefaultProvider?.());
				let deck: { tools: Json[]; instructions: string } = { tools: [], instructions: "" };
				try {
					deck = await bridge(options.mcp);
				} catch (error) {
					console.error(`The deck's tools could not be listed: ${(error as Error)?.message ?? error}`);
				}
				deckTools = new Set(deck.tools.map((tool) => String(tool.name)));
				const guide = [guideOf(options, deck.instructions), ...(rules ? [sandboxOptions(rules).guide] : [])].join("\n\n");
				// the person's own MCP servers, for an agent that may use them; none while sandboxed (the core sends none then too)
				const servers = !bare && !rules ? mcpConfigOf(options.servers) : null;
				for (const problem of servers?.errors ?? []) console.error(`An MCP server of the person's own was left out: ${problem}`);
				if (servers?.servers.length && typeof loaded.createMcpExtension !== "function") throw new Error("This pi has no MCP extension, so the person's own MCP servers cannot run in it. Update pi from Settings > Agents.");
				const mcp = servers?.servers.length
					? [{
						name: "zimmocanvas-mcp",
						hidden: true,
						factory: loaded.createMcpExtension({
							loadConfig: () => servers,
							// nothing is written to the person's mcp.json, and no browser is opened on the server
							updateConfig: () => undefined,
							openUrl: (url: string) => console.error(`An MCP server of the person's own asks for a sign-in at ${url}; sign in with pi's /mcp on the server.`),
						}),
					}]
					: [];
				// a sandboxed agent's shell: pi's own bash tool, each command run inside the system's sandbox
				const shell = rules && !bare ? confinedShell(loaded, settingsManager) : [];
				const resources = new loaded.DefaultResourceLoader({
					cwd,
					agentDir,
					...(settingsManager ? { settingsManager } : {}),
					// the permission gate (and the sandbox's), in pi's own tool pipeline, and the person's MCP servers
					extensionFactories: [{ name: "zimmocanvas", hidden: true, factory: (api: Json) => api.on("tool_call", (call: Json) => mayUse(call)) }, ...mcp],
					// nothing of the person's own pi set-up comes along, unless they allowed their own skills; no extension of
					// theirs while sandboxed, since nothing would confine what it does
					noExtensions: !own || !!rules,
					noSkills: !own,
					noPromptTemplates: !own,
					// the person's AGENTS.md files likewise; without them the deck's own is still read
					noContextFiles: !own,
					...(own ? {} : { agentsFilesOverride: () => ({ agentsFiles: deckContextOf(cwd) }) }),
					additionalSkillPaths: bare ? [] : [SKILLS],
					appendSystemPromptOverride: (base: string[]) => [...(own ? base : []), guide],
				});
				await resources.reload();
				// a sandboxed agent reads its skills' files: ZimmoCanvas's, and the person's own when they come along
				extraReads = [SKILLS, ...((resources.getSkills?.()?.skills ?? []) as Json[]).map((skill) => String(skill?.baseDir ?? "")).filter(Boolean)];
				made = await loaded.createAgentSession({
					cwd,
					agentDir,
					modelRuntime: models,
					...(settingsManager ? { settingsManager } : {}),
					...(model ? { model } : {}),
					...(levelOf(options.effort) ? { thinkingLevel: levelOf(options.effort) } : {}),
					resourceLoader: resources,
					sessionManager: sessionFor(loaded, options.session),
					// a tool given here takes the place of pi's own of that name: the confined bash
					customTools: [...deck.tools, ...shell],
					// the narrator and an assistant have the deck's tools and none of pi's: no files, no shell
					...(bare ? { noTools: "builtin" } : {}),
				});
				// ended while it started: what was made is let go, and nothing is said
				if (closed) return void shutdown(made.session, models);
				session = made.session;
				if (made.modelFallbackMessage) console.error(made.modelFallbackMessage);
				await session.bindExtensions?.({});
				unsubscribe = session.subscribe(heard);
			} catch (error) {
				if (made?.session && made.session !== session) void shutdown(made.session, null);
				// a start that fails says why at the first turn, in words a person can act on
				refusal = failureOf(error);
				console.error(error);
				return say({ type: "ready", can });
			}
			if (closed) return;
			if (session.sessionFile) say({ type: "session", session: session.sessionFile });
			say({ type: "ready", can: session.autoCompactionEnabled === false ? { ...can, compact: "manual" } : can });
			sayEffort();
			sayCommands();
			try {
				const supported = await supportedOf();
				say({ type: "models", models: modelsOf([...(await models.getAvailable())], supported) });
			} catch {}
		},
		async turn(id, message, context) {
			const turn: Turn = { id, started: Date.now(), before: null, ended: false, leafBefore: null, spoke: false };
			stopping = false;
			if (refusal || !session) {
				turn.error = refusal || "Pi did not start";
				return finish(turn);
			}
			try {
				turn.before = session.getSessionStats?.();
				turn.leafBefore = session.sessionManager?.getLeafId?.() ?? null;
			} catch {}
			current = turn;
			void run(turn, message, context);
		},
		async steer(id, message, context) {
			// taken by the running turn after its current step
			if (!current || current.id !== id || current.ended) throw new Error("There is no turn running to add this to");
			const images = imagesOf(context?.attachments, cwd);
			await session.steer(wordsOf(message, context), images.length ? images : undefined);
		},
		async set(changes) {
			if ("model" in changes) {
				// "default" is the model pi's settings name; with none named, the session stays as it is and says so
				const model = modelFor(changes.model) ?? (session ? settingsDefault() : undefined);
				if (session && !model) {
					const now = session.model ? `${session.model.provider}/${session.model.id}` : "the model it has";
					throw new Error(`Pi's settings name no default model, so the agent stays on ${now}. Pick a model from the list.`);
				}
				options.model = changes.model;
				// the account's key stays with its own provider: another provider's model uses pi's own sign-in for it
				if (model && session) await session.setModel(model);
				effortSaid = "";
				sayEffort();
			}
			if ("effort" in changes) {
				options.effort = changes.effort;
				const level = levelOf(changes.effort);
				if (level && session) session.setThinkingLevel(level);
				sayEffort();
			}
			// the gate reads the permission at each call
			if ("permission" in changes) options.permission = changes.permission;
		},
		async rewind(toTurn, given) {
			absorb(given);
			const target = marks.get(toTurn);
			if (!session) throw new Error(refusal || "Pi did not start");
			if (!target) throw new Error(`There is no turn ${toTurn} to go back to in this conversation`);
			if (current && !current.ended) throw new Error("The agent is in the middle of a turn: stop it first, then rewind");
			// back to just before the turn's words, in the same file; the label keeps it there across a restart
			const went = await session.navigateTree(target, { label: REWOUND });
			if (went?.cancelled) throw new Error("Pi did not go back: an extension of the person's own stopped it");
		},
		async fork(fromTurn, agent, given) {
			absorb(given);
			if (!session) throw new Error(refusal || "Pi did not start");
			const end = endOf(session.sessionManager.getBranch(), marks.get(fromTurn), new Set(marks.values()));
			if (!end) throw new Error(`Turn ${fromTurn} is not in this conversation as it stands, so there is nothing to fork from`);
			const file = session.sessionFile;
			if (!file || !existsSync(file)) throw new Error("This conversation has no file yet to fork from");
			// the copy is written from a second view of the file, since createBranchedSession moves the view it is
			// called on to the new file: this agent's own session stays where it is
			const copy = sdk.SessionManager.open(file).createBranchedSession(end);
			if (typeof copy !== "string" || !copy) throw new Error("Pi did not write the fork's conversation");
			say({ type: "forked", agent, session: copy });
		},
		async stop() {
			const turn = current;
			if (!turn || turn.ended) return;
			stopping = true;
			for (const asking of open) asking.withdraw();
			open.clear();
			try {
				session?.clearQueue?.();
				// a /compact running is cancelled too: abort alone does not reach it
				session?.abortCompaction?.();
				await session?.abort();
			} catch {}
			finish(turn);
		},
		close() {
			// this agent alone: the others of the process, and the SDK they share, go on
			if (closed) return;
			for (const asking of open) asking.withdraw();
			open.clear();
			if (deltaTimer) clearTimeout(deltaTimer);
			closed = true;
			live.delete(runtime);
			unsubscribe();
			const ending = session;
			session = null;
			void shutdown(ending, models);
		},
	};
	return runtime;
}

export const piModule: RuntimeModule = {
	id: "pi",
	title: "Pi",
	install: PI_INSTALL,
	listed: piListed,
	make: pi,
	// many agents of one account in one process, sharing the loaded SDK (see the top of this file)
	shared: true,
	closeAll() {
		for (const one of [...live]) one.close();
	},
};
