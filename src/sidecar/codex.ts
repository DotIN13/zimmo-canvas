// The Codex runtime: OpenAI's Codex, driven for the core (spec E.2) through `codex app-server`,
// the JSON-RPC protocol Codex's own IDE extension and desktop app speak over stdio. One app-server
// per sidecar process, shared by every agent in it (the module is `shared`: the core runs the agents of
// one account under one set of sandbox rules in one process); one Codex thread per conversation, and
// each ZimmoCanvas turn is one Codex turn. Everything that differs between agents goes with the thread
// or the turn, never the process: the tools key, servers, sandbox profile, skills, working folder,
// model, thinking level and approval policy. Codex's notifications and requests are handed to the
// agent whose thread they name.
//
// Why the app-server and not @openai/codex-sdk: the SDK wraps `codex exec`, which cannot ask the
// person anything (no approvals), cannot steer, interrupt, fork or roll back a thread, and does not
// list models. The app-server does all of that, and streams every item as it happens.
//
// What it maps:
//   - Codex's items (agent messages, shell commands, file changes, MCP tool calls, web searches)
//     become E.2's events: message, tool.call, tool.result, file.changed.
//   - Codex's requests to its client (may this command run, may this file change, a question for
//     the person, an MCP server's prompt) become asks; a stop withdraws them and interrupts the turn.
//   - Codex's helper agents (sub-agents: the model's spawn_agent tool, on by default in 0.177 as the
//     `multi_agent` feature, used when the person asks for helpers or, at the "ultra" thinking level,
//     whenever the model sees fit) become E.2's helpers (`can.helpers`). Each runs in a thread of its
//     own whose parent is the agent's thread; it is announced by that thread starting and by the
//     parent's collabAgentToolCall and subAgentActivity items, its own items are its steps, tagged with
//     its id and the turn that started it, and its thread's turn ending (or the parent hearing it
//     ended) ends it, summed up by its last words. A helper may work on after the parent's turn ended.
//     Codex 0.177 continues the parent by itself only with the experimental `wake_on_agent_messages`
//     feature (off by default: a finished helper's result otherwise waits for the next turn); should
//     Codex start a turn on the agent's thread by itself, it is told as `begun` and run as any turn.
//   - Codex's own commands (`can.commands`): /compact (thread/compact/start), /review (review/start,
//     its findings the turn's closing message), and each skill the agent may use as /<skill>, which
//     Codex runs by name (a `skill` part of the turn's input). Codex also compacts by itself near the
//     end of its window; either way the page is told where, with the context before and after.
//   - Each turn's cost (`usage` with "cost"): the thread's running total in dollars, read with
//     account/usage/read when the turn ends; left out when Codex cannot say (a ChatGPT plan's credits).
//   - The model's to-do list (turn/plan/updated) as `todo` events, and its reply as it is written
//     (item/agentMessage/delta) as `delta` events, at most 20 a second.
//   - A model or thinking level changed during a turn reaches that turn too (turn/settings/update,
//     behind Codex's experimental `step_model_switching` feature, turned on in each thread's config);
//     a permission changed applies from the next turn, which is when Codex takes it.
//   - The deck's tools reach the model as an MCP server named "zimmo": the core's streamable-HTTP
//     endpoint, with the agent's own key as an Authorization header in its thread's config. Codex
//     opens one MCP connection a thread, so agents sharing an app-server never share a key; the key
//     is handed over the pipe and never written down (Codex keeps thread config out of its files).
//   - With the person's sandbox on (E.9), the folder rules become a Codex permission profile
//     (Seatbelt on macOS, Codex's own sandbox on Linux): reads of the home folder refused but the
//     listed folders, writes only in the deck, the write folders and the temporary ones, blocked
//     paths neither way. Nothing may ask to leave it: escalations are refused without asking.
//   - An API key account's key comes in OPENAI_API_KEY; Codex reads it through a model provider of
//     ZimmoCanvas's own (Codex itself reads no key from the environment), so nothing is written to
//     the person's Codex login. With no key, the server's own Codex login is used.
//   - A ChatGPT account (Plus, Pro, Business, Enterprise) is signed in from ZimmoCanvas with Codex's
//     device code (`codex login --device-auth`) into a folder of the account's own, which the core
//     hands every agent of that account as CODEX_HOME. Codex keeps the sign-in there, so the
//     person's own ~/.codex is never read or written for it.
//
// Codex is installed by ZimmoCanvas into a folder of its own (installs.ts), on first use.
//
//   ZIMMO_CODEX_BIN   another program to run in place of `codex` (the suite's stand-in; a .mjs is run by Node)

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join, resolve, sep } from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { assistantGuide } from "./claude.ts";
import { binOf, type Install } from "./installs.ts";
import type { Json, Runtime, Wire } from "./main.ts";
import type { RuntimeModule } from "./runtimes.ts";
import { sandboxOptions, type Confines, type Rules } from "./sandbox.ts";

/** What ZimmoCanvas installs to run Codex: the CLI, whose program has the app-server in it. */
export const INSTALL: Install = { npm: ["@openai/codex"], bin: "codex" };

/** The environment variable an API key account's key comes in (the core sets it, E.2). */
export const KEY = "OPENAI_API_KEY";

/** The name of the permission profile ZimmoCanvas's sandbox becomes; unlike any the person would name theirs. */
export const PROFILE = "zimmocanvas";

/** The model provider an API key goes through. */
const PROVIDER = "zimmocanvas_openai";

/** What this runtime can do beyond turns (E.8); the sandbox is added by what the server can confine. */
export const CAN = {
	steer: "next-step",
	// /compact, /review and the agent's skills (commandsOf)
	commands: true,
	// /compact on asking; Codex still compacts by itself near the end of its window, and the page is told either way
	compact: "manual",
	usage: ["tokens", "cost", "context", "limits"],
	rewind: true,
	fork: true,
	resume: true,
	models: "listed",
	effort: ["low", "medium", "high", "xhigh", "max"],
	images: true,
	// ZimmoCanvas's own skills, as an extra skill root; the person's own Codex skills only when allowed (skillsConfigOf)
	skills: ["own", "user"],
	mcp: true,
	// the running turn takes a new model or thinking level at its next step (turn/settings/update), and turn/start
	// carries them for the turns after; a permission Codex takes only at a turn's start, so it is not live
	live: ["model", "effort"],
	// sub-agents in threads of their own, followed past the turn that started them
	helpers: true,
	// the model's plan (turn/plan/updated) as the turn's to-do list
	todo: true,
	// the reply as it is written (item/agentMessage/delta)
	stream: true,
};

/** The shortest time between two `delta` events, so the page gets at most 20 a second. */
export const DELTA_GAP = 50;

/** The longest a turn's end waits for Codex to say what the thread has cost. */
const COST_WAIT = 3000;

/** Codex's experimental feature that lets a running turn change its model or thinking level, on in each thread. */
const LIVE_FEATURE = "step_model_switching";

/** The models offered before an account is asked; the session lists the real ones (model/list). */
const MODELS = [
	{ id: "default", title: "Default" },
	{ id: "gpt-6.3-astra", title: "GPT-6.3-Astra", effort: ["low", "medium", "high", "xhigh", "max"] },
	{ id: "gpt-6.2-sol", title: "GPT-6.2-Sol", effort: ["low", "medium", "high", "xhigh", "max"] },
];

/** Pictures Codex takes as pictures, by file ending, and the most one may weigh. */
const PICTURES = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const PICTURE_MOST = 5 * 1024 * 1024;

/** ZimmoCanvas's own skills, the same ones the Claude adapter loads. */
const SKILLS = fileURLToPath(new URL("../../plugin/skills", import.meta.url));

/**
 * Those skills turned off, as a thread's `skills.config`: the folder is a skill root of the whole
 * app-server, and a narrator or an assistant on it reads and routes through the deck's tools alone.
 * Used when Codex could not list its skills (skillsConfigOf).
 */
export function skillsOffOf(root: string = SKILLS): Json[] {
	try {
		return readdirSync(root, { withFileTypes: true })
			.filter((one) => one.isDirectory() && existsSync(join(root, one.name, "SKILL.md")))
			.map((one) => ({ path: join(root, one.name, "SKILL.md"), enabled: false }));
	} catch {
		return [];
	}
}

/** Whether a skill Codex listed is one of ZimmoCanvas's own: under its skill root, however the path is spelled. */
export function isOwnSkill(path: unknown, root: string = SKILLS): boolean {
	const text = String(path ?? "");
	if (!text) return false;
	const roots = new Set([resolve(root)]);
	try {
		roots.add(realpathSync(root));
	} catch {}
	let real = resolve(text);
	try {
		real = realpathSync(text);
	} catch {}
	return [...roots].some((one) => real.startsWith(one + sep) || resolve(text).startsWith(one + sep));
}

/**
 * The skills a thread turns off, as its `skills.config`, from what `skills/list` said. Codex lists
 * ZimmoCanvas's own root as scope "user", like the person's own skills (~/.codex/skills,
 * ~/.agents/skills), so ZimmoCanvas's are told apart by their folder. A narrator or an assistant gets
 * none at all. Any other agent keeps ZimmoCanvas's own, the working folder's (scope "repo") and the
 * administrator's; the person's own and Codex's bundled ones (scope "system") only when the person
 * allowed their own skills ("user" in `skills`).
 */
export function skillsConfigOf(options: Json, listed: Json[] | null, root: string = SKILLS): Json[] {
	const bare = isBare(options);
	// Codex did not list them: only ZimmoCanvas's own are known, by their folders
	if (!listed) return bare ? skillsOffOf(root) : [];
	const user = Array.isArray(options?.skills) && options.skills.includes("user");
	const off = listed.filter((skill) => {
		if (!skill || typeof skill.path !== "string") return false;
		if (bare) return true;
		if (isOwnSkill(skill.path, root)) return false;
		if (user) return false;
		// the person's own are off unless allowed; Codex's bundled ("system") skills are its own and stay, as OpenCode's built-in ones do
		return skill.scope === "user";
	});
	return [...new Set(off.map((skill) => String(skill.path)))].map((path) => ({ path, enabled: false }));
}

/** What the server can confine with Codex's sandbox (`can.sandbox`, E.8). */
export function confinesOf(platform: NodeJS.Platform = process.platform): Confines {
	// checked on macOS: a home file unreadable, a read folder unwritable, the deck and /tmp writable (Seatbelt)
	if (platform === "darwin") return { files: true, commands: "all" };
	if (platform === "linux") return { files: true, commands: "all", why: "Codex confines commands with its own Linux sandbox (Landlock and bubblewrap)." };
	return { files: false, commands: "none", why: "Codex's sandbox on Windows has not been checked against ZimmoCanvas's folder rules, so a sandboxed Codex agent is not started here." };
}

// ---------------------------------------------------------------------------------------------
// From ZimmoCanvas's options to Codex's

/** A narrator or a personal assistant reads and routes through the deck's tools alone (3.21). */
export const isBare = (options: Json): boolean => !!options?.role?.narrates || (!!options?.assistant && typeof options.assistant === "object");

/** The rules of the sandbox when it is on, else null. */
const rulesOf = (options: Json): Rules | null => (options?.sandbox && typeof options.sandbox === "object" ? (options.sandbox as Rules) : null);

/**
 * ZimmoCanvas's permission as Codex's approval policy. Without the sandbox: ask asks before any
 * command not known to be safe, edit runs freely inside the deck and asks to go further, auto never
 * asks. With it, nothing may ask to leave the sandbox: escalations are refused without asking, and
 * only an MCP server's own prompts still reach the person.
 */
export function approvalOf(permission: string | undefined, sandboxed: boolean, bare = false): Json {
	if (bare || permission === "auto") return "never";
	if (sandboxed) return { granular: { sandbox_approval: false, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false } };
	return permission === "ask" ? "untrusted" : "on-request";
}

/** Without ZimmoCanvas's sandbox, the sandbox Codex runs commands in: the deck writable, or nothing in the way for auto. */
export function sandboxModeOf(permission: string | undefined, bare = false): "read-only" | "workspace-write" | "danger-full-access" {
	if (bare) return "read-only";
	return permission === "auto" ? "danger-full-access" : "workspace-write";
}

/** The same as a turn's sandbox policy, for a permission changed between turns. */
export function sandboxPolicyOf(permission: string | undefined, bare = false): Json {
	const mode = sandboxModeOf(permission, bare);
	if (mode === "danger-full-access") return { type: "dangerFullAccess" };
	if (mode === "read-only") return { type: "readOnly", networkAccess: false };
	return { type: "workspaceWrite", writableRoots: [], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
}

/**
 * The sandbox's rules as a Codex permission profile: everything readable but the home folder, the
 * listed folders opened again inside it (read, or read and write), the deck and the temporary
 * folders writable, blocked paths denied. A more specific path wins, and deny wins at the same path,
 * so a blocked path inside an open folder stays shut. A bare agent (narrator, assistant) writes nowhere.
 */
export function profileOf(rules: Rules, bare = false): Json {
	const write = bare ? "read" : "write";
	const filesystem: Record<string, string> = { ":root": "read", ":minimal": "read" };
	if (rules.home) filesystem[rules.home] = "deny";
	filesystem[rules.deck] = write;
	filesystem[":tmpdir"] = write;
	filesystem[":slash_tmp"] = write;
	for (const path of rules.temp ?? []) filesystem[path] = write;
	for (const one of rules.folders ?? []) if (one.access !== "block") filesystem[one.path] = one.access === "write" ? write : "read";
	for (const one of rules.folders ?? []) if (one.access === "block") filesystem[one.path] = "deny";
	return { default_permissions: PROFILE, permissions: { [PROFILE]: { description: "ZimmoCanvas's sandbox", filesystem, network: { enabled: true } } } };
}

/** One of the person's MCP servers, in Claude Code's shape as the core sends it, in Codex's; null for a kind Codex cannot run. */
export function serverOf(server: Json): Json | null {
	if (!server || typeof server !== "object") return null;
	if (typeof server.command === "string") return { command: server.command, args: Array.isArray(server.args) ? server.args.map(String) : [], ...(server.env && typeof server.env === "object" ? { env: server.env } : {}) };
	if (typeof server.url === "string" && server.type !== "sse") return { url: server.url, ...(server.headers && typeof server.headers === "object" ? { http_headers: server.headers } : {}) };
	return null;
}

/**
 * The MCP servers a thread has: the deck's own ("zimmo"), the person's own when allowed, and every
 * server of their Codex set-up turned off, so nothing of it comes along unasked.
 */
export function serversOf(mcp: Json, servers: Json, personal: string[], bare = false): Record<string, Json> {
	const out: Record<string, Json> = {};
	for (const name of personal) out[name] = { enabled: false };
	if (!bare && servers && typeof servers === "object") {
		for (const [name, server] of Object.entries(servers)) {
			const codex = serverOf(server);
			if (codex && name !== "zimmo") out[name] = codex;
		}
	}
	// the deck's tools, with this agent's own key: the core checks every call against it, so Codex asks leave for none of them
	const key = typeof mcp?.key === "string" && mcp.key ? mcp.key : "";
	out.zimmo = { url: String(mcp?.url ?? ""), ...(key ? { http_headers: { Authorization: `Bearer ${key}` } } : {}), required: true, default_tools_approval_mode: "approve", startup_timeout_sec: 30 };
	return out;
}

/**
 * The config a thread starts or resumes with: its servers, the sandbox's profile, an API key's
 * provider, its skills. `skills` is what Codex's `skills/list` said, or null when it could not say.
 */
export function configOf(options: Json, personal: string[], env: Record<string, string | undefined>, skills: Json[] | null = null): Json {
	const bare = isBare(options);
	const rules = rulesOf(options);
	const skillsOff = skillsConfigOf(options, skills);
	return {
		mcp_servers: serversOf(options.mcp, rules ? null : options.servers, personal, bare),
		...(skillsOff.length ? { skills: { config: skillsOff } } : {}),
		// a model or thinking level changed during a turn reaches it (turn/settings/update refuses without this)
		features: { [LIVE_FEATURE]: true },
		...(rules ? profileOf(rules, bare) : sandboxModeOf(options.permission, bare) === "workspace-write" ? { sandbox_workspace_write: { network_access: true } } : {}),
		...(env[KEY] ? { model_provider: PROVIDER, model_providers: { [PROVIDER]: { name: "OpenAI", base_url: env.OPENAI_BASE_URL || "https://api.openai.com/v1", env_key: KEY, wire_api: "responses" } } } : {}),
	};
}

/** The parameters of thread/start (or thread/resume, with the thread's id). */
export function threadParamsOf(options: Json, personal: string[], env: Record<string, string | undefined>, skills: Json[] | null = null): Json {
	const bare = isBare(options);
	const rules = rulesOf(options);
	return {
		cwd: options.cwd,
		...(options.model && options.model !== "default" ? { model: options.model } : {}),
		approvalPolicy: approvalOf(options.permission, !!rules, bare),
		// the profile and the older sandbox modes do not mix: with the sandbox on, the profile alone
		...(rules ? {} : { sandbox: sandboxModeOf(options.permission, bare) }),
		developerInstructions: guideOf(options),
		config: configOf(options, personal, env, skills),
	};
}

/** What the agent is told about where it is, after Codex's own instructions. */
export function guideOf(options: Json): string {
	const rules = rulesOf(options);
	const words = options?.assistant && typeof options.assistant === "object" ? [assistantGuide(options)] : [
		`You are ${options?.name ?? "an agent"}, working inside ZimmoCanvas for one person. ${options?.brief ?? ""}`.trim(),
		"ZimmoCanvas is a deck: a folder of canvases, cards, apps and assets. A canvas is a desktop the person pans and zooms; cards are small HTML pieces placed on canvases; apps open as windows.",
		"The zimmo MCP tools are the deck. Things are named by URL: #canvas/<name>, #item/<canvas>/<id>, #card/<name>, #app/<name>, #asset/<project>/<path>, #agent/<id>. A value a card exposes is #card/<name>/state/<key>.",
		...(options?.role?.narrates
			? [
					"You are the narrator. Each turn names new events of other agents. Read them with agent_events (brief). Progress follows tasks, not agents: read the agent's task with progress_read, and write its report with progress_update. Keep a report's steps few, each with goal, method, expectation and result in one short plain sentence each; name each task with setTitle in at most six words, and setFinding once the work has found something. Give steps pictures with setPicture from progress_templates. When the work is over, setStatus done (or stuck, or dropped). Write nothing else and never ask.",
				]
			: [
					"A card's code is the files in cards/<name>/ of your working folder (index.html, css, js, jsx, json). Edit them with your own tools and the card refreshes; its state is kept. Everything that is not a card's own part goes in assets/<project>/.",
					"Answer on the canvas when the answer is something to look at: a card, a drawing, a note. Keep chat to a sentence or two naming what you made. To have the person look at something you made without asking anything, send one notify_send of kind info or review with where the exact item.",
					"Your skills say how to work here: zimmo:drawing (before drawing on a canvas), zimmo:card-authoring and zimmo:app-authoring (before making a card or an app), and the references zimmo:canvas-items, zimmo:bridge and zimmo:api. Load the one the job needs.",
				]),
	];
	if (rules) words.push(sandboxOptions(rules).guide);
	return words.join("\n\n");
}

/** The words of a turn with what it is about, as the Claude adapter gives them. */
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

/** A turn's input: its words, and the attached pictures in the deck's assets as local images. */
export function inputOf(message: string, context: Json, deck: string): Json[] {
	const input: Json[] = [{ type: "text", text: wordsOf(message, context), text_elements: [] }];
	for (const url of Array.isArray(context?.attachments) ? context.attachments : []) {
		if (typeof url !== "string" || !url.startsWith("#asset/")) continue;
		const path = resolve(deck, "assets", decodeURIComponent(url.slice("#asset/".length)));
		if (!path.startsWith(resolve(deck, "assets") + sep) || !PICTURES.has(extname(path).toLowerCase())) continue;
		try {
			if (statSync(path).size <= PICTURE_MOST) input.push({ type: "localImage", path });
		} catch {}
	}
	return input;
}

// ---------------------------------------------------------------------------------------------
// From Codex's items and figures to E.2's lines

const short = (text: unknown) => String(text ?? "").split("\n")[0]!.slice(0, 80);
const fileName = (path: unknown) => String(path ?? "").split(/[\\/]/).slice(-2).join("/");
const cut = (text: string) => (text.length > 4000 ? `${text.slice(0, 4000)}…` : text);

/** A command as the agent wrote it: Codex runs each through the login shell (`/bin/zsh -lc '…'`), which says nothing. */
export function commandOf(command: unknown): string {
	const text = String(command ?? "");
	const wrapped = /^\S*\/?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(text);
	return wrapped ? wrapped[2]!.replace(wrapped[1] === "'" ? /'\\''/g : /\\"/g, wrapped[1]!) : text;
}

/** What a tool call is called and its one-line title, for an item that is one; null for any other. MCP tools keep Claude Code's names (mcp__<server>__<tool>), which the page knows. */
export function callOf(item: Json): { id: string; name: string; title: string; input: Json } | null {
	switch (item?.type) {
		case "commandExecution":
			return { id: item.id, name: "Bash", title: `Running ${short(commandOf(item.command))}`, input: { command: commandOf(item.command), cwd: item.cwd } };
		case "fileChange": {
			const changes = (item.changes ?? []).map((one: Json) => ({ path: one.path, kind: one.kind?.type ?? "update" }));
			const adds = changes.length > 0 && changes.every((one: Json) => one.kind === "add");
			const title = changes.length === 1 ? `${adds ? "Writing" : "Editing"} ${fileName(changes[0].path)}` : `Editing ${changes.length} files`;
			return { id: item.id, name: adds ? "Write" : "Edit", title, input: { changes } };
		}
		case "mcpToolCall":
			return { id: item.id, name: `mcp__${item.server}__${item.tool}`, title: item.server === "zimmo" ? String(item.tool).replace(/_/g, " ") : `${item.server}: ${item.tool}`, input: item.arguments ?? {} };
		case "dynamicToolCall":
			return { id: item.id, name: String(item.tool), title: String(item.tool), input: item.arguments ?? {} };
		case "webSearch": {
			const query = String(item.query ?? item.action?.query ?? "");
			return { id: item.id, name: "WebSearch", title: `Searching the web for ${short(query)}`, input: { query } };
		}
		case "imageView":
			return { id: item.id, name: "Read", title: `Looking at ${fileName(item.path)}`, input: { file_path: item.path } };
		default:
			return null;
	}
}

/** What an MCP result says, as text. */
function mcpText(result: Json): string {
	return (result?.content ?? []).map((part: Json) => (part?.type === "text" ? String(part.text ?? "") : part?.type === "image" ? "[a picture]" : "")).filter(Boolean).join("\n");
}

/** A finished tool call's result; null for an item that is no tool call. */
export function resultOf(item: Json): { use: string; content: string; error: boolean } | null {
	switch (item?.type) {
		case "commandExecution":
			return { use: item.id, content: cut(String(item.aggregatedOutput ?? "")), error: item.status !== "completed" || (typeof item.exitCode === "number" && item.exitCode !== 0) };
		case "fileChange":
			return { use: item.id, content: item.status === "completed" ? (item.changes ?? []).map((one: Json) => `${one.kind?.type ?? "update"} ${one.path}`).join("\n") : String(item.status ?? ""), error: item.status !== "completed" };
		case "mcpToolCall":
			return { use: item.id, content: cut(item.error ? String(item.error.message ?? "") : mcpText(item.result)), error: !!item.error || item.status === "failed" };
		case "dynamicToolCall":
			return { use: item.id, content: cut((item.contentItems ?? []).map((one: Json) => one?.text ?? "").join("\n")), error: item.success === false };
		case "webSearch":
		case "imageView":
			return { use: item.id, content: "", error: false };
		default:
			return null;
	}
}

/** What an item says when it starts or ends: events as `{ kind, data }`, any other line as `{ line }`. */
export function linesOf(phase: "started" | "completed", item: Json, cwd: string): Json[] {
	if (phase === "started") {
		const call = callOf(item);
		return call ? [{ kind: "tool.call", data: call }] : [];
	}
	if (item?.type === "agentMessage") return String(item.text ?? "").trim() ? [{ kind: "message", data: { text: item.text } }] : [];
	if (item?.type === "contextCompaction") return [{ line: { type: "compacted", before: null, after: null } }];
	// a review's findings, as Codex wrote them up when it left review mode
	if (item?.type === "exitedReviewMode") return String(item.review ?? "").trim() ? [{ kind: "message", data: { text: item.review } }] : [];
	const result = resultOf(item);
	const lines: Json[] = result ? [{ kind: "tool.result", data: result }] : [];
	// what Codex's own edits wrote is told at once, so the change is kept under this agent's turn (B.5)
	if (item?.type === "fileChange" && item.status === "completed") {
		for (const one of item.changes ?? []) {
			for (const path of [one.path, one.kind?.move_path].filter(Boolean)) lines.push({ kind: "file.changed", data: { path: isAbsolute(path) ? path : join(cwd, path), tool: "Edit" } });
		}
	}
	return lines;
}

/** A helper's state, as E.2 says it. */
export type HelperState = "running" | "done" | "failed" | "stopped";

/** A helper's one-line summary: its first line that says something, within 200 characters. */
export function summaryOf(text: unknown): string {
	const line = String(text ?? "").split("\n").map((one) => one.trim()).find(Boolean) ?? "";
	return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** What a helper is called, from the thread Codex spawned for it: its nickname, its role, or the last part of its path. */
export function helperNameOf(thread: Json): string {
	const path = String(thread?.agentPath ?? "").split("/").filter(Boolean).at(-1) ?? "";
	return summaryOf(thread?.agentNickname || thread?.agentRole || path).slice(0, 80);
}

/** How a helper's thread's turn ended, as the helper's state; null for one still going. */
export function helperEndOf(status: unknown): Exclude<HelperState, "running"> | null {
	if (status === "completed") return "done";
	if (status === "failed") return "failed";
	if (status === "interrupted") return "stopped";
	return null;
}

/** A helper's state as the parent last heard it (a collabAgentToolCall's `agentsStates`); null when it cannot say. */
export function collabStateOf(status: unknown): HelperState | null {
	if (status === "pendingInit" || status === "running") return "running";
	if (status === "completed") return "done";
	if (status === "errored") return "failed";
	if (status === "interrupted" || status === "shutdown") return "stopped";
	return null;
}

/** Plan limits as Codex tells them, in E.8's words: used from 0 to 1, resets in epoch ms. */
export function limitsOf(snapshot: Json): Json[] {
	const out: Json[] = [];
	for (const window of [snapshot?.primary, snapshot?.secondary]) {
		if (!window || typeof window.usedPercent !== "number") continue;
		const minutes = window.windowDurationMins;
		const name = minutes === 300 ? "five_hour" : minutes === 10080 ? "seven_day" : typeof minutes === "number" ? `${minutes}_minutes` : "window";
		const used = Math.max(0, window.usedPercent) / 100;
		out.push({ window: name, used, resets: typeof window.resetsAt === "number" ? (window.resetsAt < 1e12 ? window.resetsAt * 1000 : window.resetsAt) : null, status: used >= 1 ? "rejected" : used >= 0.8 ? "warning" : "allowed" });
	}
	return out;
}

/** The models Codex's account can use, as E.2's `models` line lists them. */
export function modelsOf(data: Json): Json[] {
	return (Array.isArray(data) ? data : [])
		.filter((model: Json) => !model.hidden)
		.map((model: Json) => ({
			id: String(model.id ?? model.model),
			title: String(model.displayName ?? model.id),
			about: String(model.description ?? ""),
			effort: (model.supportedReasoningEfforts ?? []).map((one: Json) => String(one.reasoningEffort)).filter((level: string) => CAN.effort.includes(level)),
		}));
}

/**
 * What a thread has cost so far, in dollars, from account/usage/read: OpenAI's own figure when it
 * has one, else Codex's estimate; null when it says neither (a plan paid in credits, say).
 */
export function costOf(read: Json): number | null {
	const usage = read?.threadUsage;
	const micros = typeof usage?.nativeUsageUsdMicros === "number" ? usage.nativeUsageUsdMicros : typeof usage?.estimatedUsageUsdMicros === "number" ? usage.estimatedUsageUsdMicros : null;
	return micros === null || micros < 0 ? null : micros / 1_000_000;
}

/** A to-do item's state, as E.2 says it. */
type TodoState = "pending" | "active" | "done";

/** The model's plan (turn/plan/updated's steps) as E.2's to-do list. */
export function todoOf(plan: unknown): { text: string; state: TodoState }[] {
	const states: Record<string, TodoState> = { pending: "pending", inProgress: "active", completed: "done" };
	return (Array.isArray(plan) ? plan : [])
		.filter((one: Json) => one && String(one.step ?? "").trim())
		.map((one: Json) => ({ text: String(one.step).trim(), state: states[String(one.status)] ?? "pending" }));
}

/**
 * A plan Codex wrote out as an item (its plan mode's proposal, in Markdown) as a to-do list: its list
 * lines, a ticked box done; nothing when it has no list.
 */
export function todoOfText(text: unknown): { text: string; state: TodoState }[] {
	const items: { text: string; state: TodoState }[] = [];
	for (const line of String(text ?? "").split("\n")) {
		const found = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[( |x|X)\]\s+)?(.+?)\s*$/.exec(line);
		if (found) items.push({ text: found[2]!, state: found[1] && found[1] !== " " ? "done" : "pending" });
	}
	return items;
}

/** A skill the agent may run as a command: its name and the SKILL.md Codex loads it from. */
export interface SkillCommand {
	name: string;
	path: string;
	about: string;
}

/** The skills an agent may run by name: those Codex listed, less the ones its thread turns off (skillsConfigOf). */
export function skillCommandsOf(options: Json, listed: Json[] | null): SkillCommand[] {
	if (!listed) return [];
	const off = new Set(skillsConfigOf(options, listed).map((one) => String(one.path)));
	const seen = new Set<string>();
	const out: SkillCommand[] = [];
	for (const skill of listed) {
		const name = String(skill?.name ?? "").trim();
		if (!name || /\s/.test(name) || typeof skill.path !== "string" || skill.enabled === false || off.has(skill.path) || seen.has(name)) continue;
		// Codex's own commands keep their names
		if (name === "compact" || name === "review") continue;
		seen.add(name);
		out.push({ name, path: skill.path, about: summaryOf(skill.shortDescription || skill.interface?.shortDescription || skill.description).slice(0, 160) });
	}
	return out;
}

/** The commands line: Codex's own two, then the skills. */
export function commandsOf(skills: SkillCommand[]): Json[] {
	return [
		{ name: "compact", args: "", about: "Shorten the conversation, keeping a summary of it", from: "runtime" },
		{ name: "review", args: "[what to look at]", about: "Review the uncommitted changes, or what you name, and list the findings", from: "runtime" },
		...skills.map((one) => ({ name: one.name, args: "", about: one.about, from: "skill" })),
	];
}

/** A turn's words as one of Codex's commands, or null for words to send as they are. */
export type Slash = { kind: "compact" } | { kind: "review"; target: Json } | { kind: "skill"; skill: SkillCommand; rest: string };

export function slashOf(message: string, skills: SkillCommand[]): Slash | null {
	const found = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(String(message ?? "").trim());
	if (!found) return null;
	const name = found[1]!;
	const rest = (found[2] ?? "").trim();
	if (name === "compact") return { kind: "compact" };
	if (name === "review") return { kind: "review", target: rest ? { type: "custom", instructions: rest } : { type: "uncommittedChanges" } };
	const skill = skills.find((one) => one.name === name);
	return skill ? { kind: "skill", skill, rest } : null;
}

type Decision = "accept" | "acceptForSession" | "decline" | "cancel";

/** The plain decisions ZimmoCanvas offers, as the words on the ask's buttons. */
const CHOICES: [Decision, string][] = [
	["accept", "Allow"],
	["acceptForSession", "Always allow"],
	["decline", "Deny"],
];

/** The decisions Codex allows for an approval, of those ZimmoCanvas offers; all of them when it does not say. */
function offeredOf(available: unknown): Set<Decision> {
	if (!Array.isArray(available)) return new Set(["accept", "acceptForSession", "decline", "cancel"]);
	// an amendment to Codex's rules is an object, and would be written to the person's Codex files: never offered
	return new Set(available.filter((one): one is Decision => typeof one === "string" && ["accept", "acceptForSession", "decline", "cancel"].includes(one)));
}

/** An approval's choices, from the decisions Codex allows (`availableDecisions`): Deny stands for cancel when decline is not allowed. */
export function choicesOf(available?: unknown): string[] {
	const offered = offeredOf(available);
	const choices = CHOICES.filter(([decision]) => offered.has(decision)).map(([, words]) => words);
	if (!offered.has("decline") && offered.has("cancel")) choices.push("Deny");
	return choices.length ? choices : ["Deny"];
}

/** The person's answer to a permission ask, as Codex's decision, one Codex allows; a withdrawn ask (null) cancels. */
export function decisionOf(answer: unknown, available?: unknown): Decision {
	const offered = offeredOf(available);
	const said = answer === null || answer === undefined ? "" : String(answer).toLowerCase();
	const wanted: Decision = said === "allow" || said === "yes" ? "accept" : said === "always allow" ? "acceptForSession" : answer === null || answer === undefined ? "cancel" : "decline";
	if (offered.has(wanted)) return wanted;
	// a session-wide yes Codex does not allow is a yes for this once; any other yes it does not allow is a refusal
	if (wanted === "acceptForSession" && offered.has("accept")) return "accept";
	// a refusal goes as whichever refusal Codex allows
	if (wanted === "cancel") return offered.has("decline") ? "decline" : "cancel";
	return offered.has("decline") ? "decline" : "cancel";
}

/** The model a thread runs when the person picked Default, and the thinking level a model runs at when they picked none. */
export function defaultsOf(listed: Json[] | null, model: unknown, effort: unknown): { model: string | null; effort: string | null } {
	const models = Array.isArray(listed) ? listed : [];
	const chosen = typeof model === "string" && model && model !== "default" ? model : (models.find((one: Json) => one?.isDefault)?.id ?? null);
	const level = typeof effort === "string" && effort && effort !== "default" ? effort : (models.find((one: Json) => (one?.id ?? one?.model) === chosen)?.defaultReasoningEffort ?? null);
	return { model: chosen ? String(chosen) : null, effort: level ? String(level) : null };
}

/** Words for a turn that failed, a person can act on. */
export function failureOf(error: Json): string {
	const info = error?.codexErrorInfo;
	const status = info && typeof info === "object" ? (Object.values(info)[0] as Json)?.httpStatusCode : null;
	if (info === "unauthorized" || status === 401) return `OpenAI refused Codex: the API key or the Codex sign-in is not valid. ${short(error?.message)}`;
	if (info === "modelNotFound") return `Codex does not know that model for this account. ${short(error?.message)}`;
	return String(error?.message ?? "The turn failed");
}

// ---------------------------------------------------------------------------------------------
// The app-server: JSON-RPC over the child's stdio, one JSON object a line

interface Peer {
	call(method: string, params?: Json): Promise<Json>;
	notify(method: string, params?: Json): void;
	alive(): boolean;
	child: ChildProcess;
}

/** The program to run: the stand-in when asked, else the Codex ZimmoCanvas installed. */
function programOf(): { command: string; args: string[] } {
	const standIn = process.env.ZIMMO_CODEX_BIN;
	if (standIn) return /\.(m?js)$/.test(standIn) ? { command: process.execPath, args: [standIn, "app-server"] } : { command: standIn, args: ["app-server"] };
	const bin = binOf("codex", INSTALL);
	if (!bin) throw new Error("Codex is not installed yet. ZimmoCanvas installs it on first use; if that failed, run `node src/sidecar/main.ts install codex` in the ZimmoCanvas folder.");
	return { command: bin, args: ["app-server"] };
}

/** Starts an app-server and speaks to it: calls answered by id, its own requests and notifications handed on. */
function open(env: Record<string, string | undefined>, onRequest: (method: string, params: Json, id: Json) => Promise<Json>, onNotify: (method: string, params: Json) => void, onExit: (said: string) => void): Peer {
	const { command, args } = programOf();
	const child = spawn(command, args, { env: env as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "pipe"], shell: process.platform === "win32" && command.endsWith(".cmd") });
	let next = 0;
	let alive = true;
	let stderr = "";
	const waiting = new Map<number, { resolve(value: Json): void; reject(error: Error): void }>();
	const write = (message: Json) => {
		if (alive) child.stdin?.write(`${JSON.stringify(message)}\n`);
	};
	child.stderr?.on("data", (data: Buffer) => {
		stderr = (stderr + data.toString()).slice(-4000);
	});
	readline.createInterface({ input: child.stdout!, crlfDelay: Infinity }).on("line", (text) => {
		let message: Json;
		try {
			message = JSON.parse(text);
		} catch {
			return;
		}
		if (typeof message?.method === "string" && message.id !== undefined) {
			onRequest(message.method, message.params ?? {}, message.id).then(
				(result) => write({ id: message.id, result }),
				(error) => write({ id: message.id, error: { code: -32603, message: String(error?.message ?? error) } }),
			);
		} else if (typeof message?.method === "string") {
			onNotify(message.method, message.params ?? {});
		} else if (message?.id !== undefined) {
			const then = waiting.get(Number(message.id));
			waiting.delete(Number(message.id));
			if (message.error) then?.reject(new Error(String(message.error.message ?? "Codex refused the call")));
			else then?.resolve(message.result);
		}
	});
	const gone = (said: string) => {
		if (!alive) return;
		alive = false;
		for (const then of waiting.values()) then.reject(new Error(said));
		waiting.clear();
		onExit(said);
	};
	child.on("error", (error) => gone(`Codex could not be started: ${error.message}`));
	child.on("exit", (code, signal) => {
		const last = stderr.trim().split("\n").filter((line) => line && !/WebSocket/.test(line)).slice(-2).join(" ");
		gone(`Codex stopped (${signal ?? code})${last ? `: ${last}` : ""}`);
	});
	child.stdin?.on("error", () => undefined);
	return {
		child,
		alive: () => alive,
		notify: (method, params) => write({ method, ...(params === undefined ? {} : { params }) }),
		call: (method, params) =>
			new Promise((resolve, reject) => {
				if (!alive) return reject(new Error("Codex is not running"));
				const id = ++next;
				waiting.set(id, { resolve, reject });
				write({ id, method, params: params ?? {} });
			}),
	};
}

/** Ends an app-server: its input closed, which ends it by itself, and a signal in case it does not. */
function quit(peer: Peer) {
	try {
		peer.child.stdin?.end();
	} catch {}
	try {
		peer.child.kill();
	} catch {}
}

// ---------------------------------------------------------------------------------------------
// The app-server this process shares among its agents
//
// Started when the first agent needs it, ended when the last one closes (or the process ends), and
// started again by the next turn should it stop meanwhile, each agent then resuming its own thread.
// Codex names the thread in its notifications and requests, so each goes to the agent following that
// thread; a thread Codex spawned for a helper belongs to the agent whose thread spawned it.

/** What the shared app-server needs of each agent on it. */
interface Tenant {
	/** Whether a turn of its own is running. */
	busy(): boolean;
	request(method: string, params: Json, id: Json): Promise<Json>;
	notified(method: string, params: Json): void;
	/** The app-server stopped, with these words. */
	lost(said: string): void;
}

/** The agents of this process that have not closed. */
const tenants = new Set<Tenant>();
/** Which agent each thread Codex is running belongs to. */
const owners = new Map<string, Tenant>();
let live: Peer | null = null;
let starting: Promise<Peer> | null = null;
let exitHooked = false;

/** The agent a request naming no thread is for: the only one, or else the only one with a turn running. */
function loneTenant(): Tenant | null {
	if (tenants.size === 1) return [...tenants][0]!;
	const busy = [...tenants].filter((one) => one.busy());
	return busy.length === 1 ? busy[0]! : null;
}

function routeRequest(method: string, params: Json, id: Json): Promise<Json> {
	const threadId = params?.threadId;
	const tenant = threadId ? owners.get(String(threadId)) : loneTenant();
	// refused rather than guessed: an approval answered by the wrong person's agent would be worse than none
	if (!tenant) return Promise.reject(new Error(threadId ? `ZimmoCanvas follows no thread ${threadId}` : `ZimmoCanvas cannot tell which agent ${method} is for`));
	return tenant.request(method, params, id);
}

function routeNotify(method: string, params: Json) {
	if (method === "thread/started") {
		// a helper's thread is its parent's agent's, for the questions it asks
		const parent = params?.thread?.parentThreadId;
		const owner = parent ? owners.get(String(parent)) : undefined;
		if (owner && params.thread.id && !owners.has(String(params.thread.id))) {
			owners.set(String(params.thread.id), owner);
			// and its agent is told, to show the helper
			owner.notified(method, params);
		}
		return;
	}
	if (params?.threadId) return void owners.get(String(params.threadId))?.notified(method, params);
	// what names no thread (the account's plan limits, say) is every agent's: they share one account
	for (const one of [...tenants]) one.notified(method, params);
}

/** The shared app-server, started when there is none. */
function appServer(): Promise<Peer> {
	if (live?.alive()) return Promise.resolve(live);
	if (!starting) starting = boot().finally(() => (starting = null));
	return starting;
}

async function boot(): Promise<Peer> {
	const peer = open({ ...process.env }, routeRequest, routeNotify, (said) => {
		if (live !== peer) return;
		live = null;
		owners.clear();
		for (const one of [...tenants]) one.lost(said);
	});
	if (!exitHooked) {
		exitHooked = true;
		// however this process ends, its app-server does not stay behind
		process.once("exit", () => {
			if (live) quit(live);
		});
	}
	try {
		await peer.call("initialize", { clientInfo: { name: "zimmocanvas", title: "ZimmoCanvas", version: "0.1.0" }, capabilities: { experimentalApi: true } });
		peer.notify("initialized");
		// a root of the whole app-server; a narrator's or an assistant's thread turns these skills off (skillsOffOf)
		if (existsSync(SKILLS)) await peer.call("skills/extraRoots/set", { extraRoots: [SKILLS] }).catch(() => undefined);
	} catch (error) {
		quit(peer);
		throw error;
	}
	// every agent closed while it started
	if (!tenants.size) {
		quit(peer);
		throw new Error("Codex is no longer needed");
	}
	live = peer;
	return peer;
}

/** Ends the shared app-server now. */
function shutdown() {
	const peer = live;
	live = null;
	owners.clear();
	if (peer) quit(peer);
}

/** An agent closed: its threads are let go, and the app-server ends with the last agent. */
function leave(tenant: Tenant, interrupt: { threadId: string; turnId: string } | null) {
	tenants.delete(tenant);
	const mine = [...owners].filter(([, one]) => one === tenant).map(([id]) => id);
	for (const id of mine) owners.delete(id);
	if (!tenants.size) return shutdown();
	const peer = live;
	if (!peer) return;
	// the others go on: this agent's turn is stopped, and its threads no longer followed, so Codex can unload them
	if (interrupt) peer.call("turn/interrupt", interrupt).catch(() => undefined);
	for (const id of mine) peer.call("thread/unsubscribe", { threadId: id }).catch(() => undefined);
}

/** Ends the app-server and forgets every agent: the process is ending (RuntimeModule.closeAll). */
export function closeAll() {
	tenants.clear();
	shutdown();
}

/** How many agents and threads this process follows, and its app-server's process id, for the checks. */
export function sharedState(): { agents: number; threads: number; pid: number | null } {
	return { agents: tenants.size, threads: owners.size, pid: live?.alive() ? (live.child.pid ?? null) : null };
}

// ---------------------------------------------------------------------------------------------
// One agent's runtime

/** The longest a turn waits for Codex to finish one it outlived a stop with, before stopping it again, and again after. */
const IDLE_WAIT = 10_000;

/** The turn running now: ZimmoCanvas's id, Codex's once known, and what the turn has gathered. */
interface Running {
	turn: string;
	codex: string | null;
	/** Codex's turn id once known; refused when the turn ends before Codex named it (turn/start failed, say). */
	known: Promise<string>;
	know(id: string): void;
	/** Ends `known` for a turn Codex never named. */
	unknown(error: Error): void;
	started: number;
	/** The thread's token total before this turn, from its first usage figures; null until they come. */
	tokensBefore: number | null;
	tokens: number;
	context: Json;
	stopping: boolean;
	failed: string | null;
	limit: Json | null;
	finished: boolean;
	/** Whether turn/start was sent for it: a turn Codex starts before then is not this one. */
	sent: boolean;
	/**
	 * The turn Codex is running for it now, when that differs from `codex`: a review runs as an inner
	 * turn under the one review/start named, and only the inner one can be interrupted or steered.
	 */
	inner: string | null;
	/** What it is: words for the model, a /compact or a /review. */
	kind: "words" | "compact" | "review";
	/** A review's findings as told, so the same words said again as a message are not told twice. */
	review: string | null;
	/** Whether Codex told the plan as steps (turn/plan/updated): a plan item's text then adds nothing. */
	planned: boolean;
	/** The thread's cost so far, in dollars, once read at the turn's end. */
	cost: number | null;
	/** Whether its end is under way (the cost being read). */
	closing: boolean;
}

/** A helper agent Codex started for this agent: a thread of its own (E.2's helpers). */
interface Helper {
	/** Its thread's id, which is the helper's id on the wire. */
	id: string;
	title: string;
	/** How good the title is: 0 a stand-in, 1 its name, 2 the task it was given. */
	rank: number;
	/** ZimmoCanvas's turn that started it, which all its steps are told under. */
	turn: string;
	state: HelperState;
	/** Codex's turn running on its thread now, to interrupt it by. */
	codexTurn: string | null;
	/** Its last words, for its summary. */
	last: string;
	/** Why it failed, when it did. */
	error: string;
	/** Ends it as stopped should a stop not reach it in time. */
	timer: ReturnType<typeof setTimeout> | null;
}

/** How long a stopped helper is given to say it stopped before it is told as stopped here. */
const HELPER_STOP_WAIT = 4000;

export function codex(wire: Wire): Runtime {
	let options: Json = {};
	let peer: Peer | null = null;
	let thread: string | null = null;
	let closed = false;
	let running: Running | null = null;
	/** A start that failed, told as the first turn's error rather than as a runtime that never answers. */
	let startFailure: string | null = null;
	let contextMax: number | null = null;
	/** The models the account can use, as model/list said them; null until it has (or when it could not). */
	let listedModels: Json[] | null = null;
	/** The listing under way, which a turn waits for so it can name the default model and thinking level. */
	let listing: Promise<void> | null = null;
	/** Whether Codex is running a turn on this thread, as its own notifications say; a forced finish leaves it true. */
	let threadBusy = false;
	/** Codex's id of the last turn it started on this thread, to interrupt again should it outlive a stop. */
	let lastCodexTurn: string | null = null;
	/** Codex's ids of the turns that ended here, so what Codex still says of one is not taken for the next. */
	const pastTurns = new Set<string>();
	/** What is waiting for the thread to go idle. */
	const idleWaiters = new Set<() => void>();
	/** Codex's turn id for each of ZimmoCanvas's turns: where a rewind or a fork cuts; kept by the core between runs (marks). */
	const began = new Map<string, string>();
	/** Items started in this turn, by id: a file change's approval names its files from here. */
	const items = new Map<string, Json>();
	/** Asks waiting on the person, by the app-server's request id. */
	const asking = new Map<string, { withdraw(): void }>();
	/** What the thread was started with, for a copy of it to start with too. */
	let threadParams: Json = {};
	/** A turn Codex began on the thread by itself (a helper's result came back): told as `begun`. */
	let own: Running | null = null;
	/** How many turns Codex began by itself, for their ids. */
	let begunCount = 0;
	/** ZimmoCanvas's last turn, for a helper heard of between turns. */
	let lastTurn: string | null = null;
	/** The helpers Codex started for this agent, by their thread's id, kept after they end so a later turn of theirs is known. */
	const helpers = new Map<string, Helper>();
	/** A helper ended since Codex last began a turn: what a turn it begins by itself is likely for. */
	let helperEnded = false;
	/** Items helpers started, by id: a helper's file change approval names its files from here. */
	const helperItems = new Map<string, Json>();
	/** Words for the person about how the thread was opened (a resume that failed), told in the next turn. */
	let pendingNote: string | null = null;
	/** Codex's root id of the last turn it started on this thread (a review's differs from the turn it runs). */
	let lastCodexRoot: string | null = null;
	/** How full the window was at the last figures, for a compaction's "before". */
	let contextUsed: number | null = null;
	/** A compaction told by Codex whose "after" waits for the next figures. */
	let compacting: { turn: string; before: number | null } | null = null;
	/** The skills this agent may run as commands, as last listed. */
	let skillCommands: SkillCommand[] = [];
	/** Whether Codex refused to say what the thread costs (no account to ask): not asked again. */
	let costRefused = false;
	/** Reply words waiting to be told as one `delta`, the turn they are of, and when the last was told. */
	let deltaText = "";
	let deltaTurn = "";
	let deltaAt = 0;
	let deltaTimer: ReturnType<typeof setTimeout> | null = null;

	const say = (line: Json) => wire.say(line);
	const modelName = () => (options.model && options.model !== "default" ? String(options.model) : "default");

	/** The thread is idle again: whatever waits for it goes on. */
	function idle() {
		threadBusy = false;
		for (const then of [...idleWaiters]) then();
		idleWaiters.clear();
	}

	/** Waits until Codex has no turn running on the thread, at most `cap` ms; whether it went idle. */
	function untilIdle(cap: number): Promise<boolean> {
		if (!threadBusy) return Promise.resolve(true);
		return new Promise((resolve) => {
			const then = () => (clearTimeout(timer), resolve(true));
			const timer = setTimeout(() => (idleWaiters.delete(then), resolve(!threadBusy)), cap);
			idleWaiters.add(then);
		});
	}

	/** A new turn's state: ZimmoCanvas's id, and Codex's once it is known. */
	function newRun(turn: string): Running {
		let know: (id: string) => void = () => undefined;
		let unknown: (error: Error) => void = () => undefined;
		const known = new Promise<string>((resolve, reject) => ((know = resolve), (unknown = reject)));
		// a steer may never wait on it: a turn that ends unnamed refuses it, which no one else hears
		known.catch(() => undefined);
		const run: Running = {
			turn,
			codex: null,
			known,
			know: (one) => ((run.codex = one), know(one)),
			unknown,
			started: Date.now(),
			tokensBefore: null,
			tokens: 0,
			context: null,
			stopping: false,
			failed: null,
			limit: null,
			finished: false,
			sent: false,
			inner: null,
			kind: "words",
			review: null,
			planned: false,
			cost: null,
			closing: false,
		};
		return run;
	}

	/** Whether a run has not ended yet. */
	const alive = (run: Running | null): run is Running => !!run && !run.finished;

	/** The id Codex knows a run's live turn by, to interrupt, steer or change it. */
	const activeOf = (run: Running): string | null => run.inner ?? run.codex;

	/** The turn helpers are told under when nothing more exact is known: the one running, else the last. */
	function turnNow(): string {
		if (alive(own)) return own.turn;
		if (alive(running)) return running.turn;
		return lastTurn ?? "";
	}

	/** Tells the core a helper's state. */
	function sayHelper(helper: Helper, summary?: string) {
		say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state: helper.state, ...(summary ? { summary } : {}) } });
	}

	/**
	 * A helper is working: announced when it is new, told again when its title got better or when it
	 * works again after it ended (only when `revive`: a late word of its start must not undo its end).
	 */
	function helperRunning(id: string, how: { title?: string; rank?: number; turn?: string; revive?: boolean } = {}): Helper {
		const title = summaryOf(how.title).slice(0, 80);
		const rank = title ? (how.rank ?? 1) : 0;
		let helper = helpers.get(id);
		if (!helper) {
			helper = { id, title: title || "A helper", rank, turn: how.turn || turnNow(), state: "running", codexTurn: null, last: "", error: "", timer: null };
			helpers.set(id, helper);
			// its questions and its steps reach this agent even when Codex told nothing of its thread starting
			if (!owners.has(id)) owners.set(id, tenant);
			sayHelper(helper);
			return helper;
		}
		let changed = false;
		if (title && rank > helper.rank) {
			helper.title = title;
			helper.rank = rank;
			changed = true;
		}
		if (helper.state !== "running" && how.revive) {
			helper.state = "running";
			helper.last = "";
			helper.error = "";
			changed = true;
		}
		if (changed) sayHelper(helper);
		return helper;
	}

	/** A helper ended: told once, with a one-line summary from what it said last. */
	function helperEnd(id: string, state: Exclude<HelperState, "running">, said?: unknown) {
		const helper = helpers.get(id);
		if (!helper || helper.state !== "running") return;
		if (helper.timer) clearTimeout(helper.timer);
		helper.timer = null;
		helper.state = state;
		helper.codexTurn = null;
		helperEnded = true;
		const words = summaryOf(said) || summaryOf(state === "failed" ? helper.error : "") || summaryOf(helper.last);
		sayHelper(helper, words || (state === "done" ? "Finished" : state === "failed" ? "Failed" : "Stopped"));
	}

	/**
	 * Stops every helper still working: its thread's turn interrupted, and, when `tell`, told as stopped
	 * should Codex not say so in time.
	 */
	function stopHelpers(tell: boolean) {
		for (const helper of helpers.values()) {
			if (helper.state !== "running" || helper.timer) continue;
			if (tell) {
				helper.timer = setTimeout(() => helperEnd(helper.id, "stopped"), HELPER_STOP_WAIT);
				helper.timer.unref?.();
			}
			const mine = peer;
			if (!mine) continue;
			if (helper.codexTurn) {
				mine.call("turn/interrupt", { threadId: helper.id, turnId: helper.codexTurn }).catch(() => undefined);
				continue;
			}
			// its turn was never told: Codex is asked which of its thread's turns is still going
			mine
				.call("thread/read", { threadId: helper.id, includeTurns: true })
				.then((read) => {
					const going = (read?.thread?.turns ?? []).filter((one: Json) => one?.status === "inProgress").at(-1);
					if (going?.id && helper.state === "running") return mine.call("turn/interrupt", { threadId: helper.id, turnId: String(going.id) });
				})
				.catch(() => undefined);
		}
	}

	/** What a helper's own thread says: its turns, its items as its steps, its end. */
	function helperNotified(id: string, method: string, params: Json) {
		if (method === "thread/closed") return helperEnd(id, "stopped");
		if (method === "turn/started") {
			const helper = helperRunning(id, { revive: true });
			if (params.turn?.id) helper.codexTurn = String(params.turn.id);
			return;
		}
		if (method === "error" && !params.willRetry) {
			const helper = helpers.get(id);
			if (helper) helper.error = failureOf(params.error);
			return;
		}
		if (method === "turn/completed") {
			const turn = params.turn ?? {};
			const helper = helpers.get(id);
			// an earlier turn of its thread, ending after a later one began, does not end it
			if (helper?.codexTurn && turn.id && String(turn.id) !== helper.codexTurn) return;
			const state = helperEndOf(turn.status);
			if (state) helperEnd(id, state, state === "failed" ? failureOf(turn.error) : undefined);
			return;
		}
		if (method !== "item/started" && method !== "item/completed") return;
		const item = params.item ?? {};
		const helper = helperRunning(id);
		if (method === "item/started") helperItems.set(String(item.id), item);
		else helperItems.delete(String(item.id));
		if (method === "item/completed" && item.type === "agentMessage" && String(item.text ?? "").trim()) helper.last = String(item.text);
		// a helper's own helpers are told by their own threads; its compacting is its own conversation's
		if (item.type === "collabAgentToolCall" || item.type === "subAgentActivity") return parentItem(method, item, helper.turn);
		for (const one of linesOf(method === "item/started" ? "started" : "completed", item, options.cwd ?? process.cwd())) {
			if (!one.line) say({ type: "event", turn: helper.turn, kind: one.kind, data: one.data, helper: id });
		}
	}

	/**
	 * What a thread says of the helpers it started (its collabAgentToolCall and subAgentActivity items):
	 * which helper a spawn made and its task, and how each one the thread waited on or closed ended.
	 */
	function parentItem(method: string, item: Json, turn: string) {
		if (item.type === "subAgentActivity") {
			const id = String(item.agentThreadId ?? "");
			if (!id) return;
			if (item.kind === "interrupted") return helperEnd(id, "stopped");
			if (item.kind === "completed") return helperEnd(id, "done");
			helperRunning(id, { title: helperNameOf(item), rank: 1, turn, revive: item.kind === "interacted" });
			return;
		}
		const receivers: string[] = (Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []).map(String).filter(Boolean);
		if (item.tool === "spawnAgent") for (const id of receivers) helperRunning(id, { title: item.prompt, rank: 2, turn });
		if (method !== "item/completed") return;
		for (const [id, state] of Object.entries(item.agentsStates && typeof item.agentsStates === "object" ? item.agentsStates : {})) {
			const now = collabStateOf((state as Json)?.status);
			if (now === "running") helperRunning(id, { turn });
			else if (now) helperEnd(id, now, (state as Json)?.message);
		}
	}

	/** Tells a waiting note in the turn running now. */
	function sayNote() {
		const run = alive(own) ? own : running;
		if (!pendingNote || !run) return;
		say({ type: "event", turn: run.turn, kind: "status", data: { note: pendingNote } });
		pendingNote = null;
	}

	/** Codex began a turn on the thread by itself: told as `begun`, and run as any turn to its one done. */
	function beginOwn(codexTurn: string, inner?: string) {
		const run = newRun(`r-${Date.now().toString(36)}-${++begunCount}`);
		run.sent = true;
		run.know(codexTurn);
		if (inner && inner !== codexTurn) run.inner = inner;
		own = run;
		lastTurn = run.turn;
		began.set(run.turn, codexTurn);
		say({ type: "begun", turn: run.turn, why: helperEnded ? "A helper's result came back, and Codex went on with it" : "Codex went on by itself" });
		helperEnded = false;
		say({ type: "mark", turn: run.turn, message: codexTurn });
	}

	/** Reply words waiting are dropped: the closing message that holds them whole is told now. */
	function dropDelta() {
		if (deltaTimer) clearTimeout(deltaTimer);
		deltaTimer = null;
		deltaText = "";
	}

	/** Tells the reply words waiting as one `delta` event. */
	function flushDelta() {
		if (deltaTimer) clearTimeout(deltaTimer);
		deltaTimer = null;
		if (!deltaText) return;
		say({ type: "event", turn: deltaTurn, kind: "delta", data: { text: deltaText } });
		deltaText = "";
		deltaAt = Date.now();
	}

	/** New words of the reply: told at once when the last `delta` was long enough ago, else gathered for the next. */
	function streamDelta(run: Running, text: string) {
		if (!text) return;
		if (deltaText && deltaTurn !== run.turn) flushDelta();
		deltaTurn = run.turn;
		deltaText += text;
		const wait = DELTA_GAP - (Date.now() - deltaAt);
		if (wait <= 0) return flushDelta();
		if (!deltaTimer) {
			deltaTimer = setTimeout(flushDelta, wait);
			deltaTimer.unref?.();
		}
	}

	/** Codex shortened the conversation: told once the figures after it come, or at the turn's end without them. */
	function compacted(after: number | null) {
		if (!compacting) return;
		say({ type: "compacted", turn: compacting.turn, before: compacting.before, after });
		compacting = null;
	}

	/** What the thread has cost so far, in dollars; null when Codex cannot say, or not soon enough. */
	async function readCost(): Promise<number | null> {
		const mine = peer;
		if (!mine || !thread || costRefused) return null;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), COST_WAIT)));
		try {
			const read = mine.call("account/usage/read", { threadId: thread }).then(costOf, (error) => {
				// asked once a session: with no account to ask (a server signed in no way that bills), it never will say
				costRefused = true;
				console.error(`Codex does not say what this thread costs: ${(error as Error)?.message ?? error}`);
				return null;
			});
			return await Promise.race([read, late]);
		} finally {
			clearTimeout(timer);
		}
	}

	/** Codex ended a turn: what it cost is read, then the turn ends with its one done. */
	async function closeTurn(run: Running) {
		if (run.closing || run.finished) return;
		run.closing = true;
		dropDelta();
		const cost = await readCost();
		if (run.finished) return;
		if (cost !== null) {
			run.cost = cost;
			say({ type: "usage", turn: run.turn, tokens: run.tokens, cost, ...(run.context ? { context: run.context } : {}) });
		}
		finish(run);
	}

	/** Ends a turn with exactly one done. */
	function finish(run: Running) {
		if (run.finished) return;
		run.finished = true;
		dropDelta();
		// a compaction whose figures never came is told without them
		compacted(null);
		if (running === run) running = null;
		if (own === run) own = null;
		if (run.codex) pastTurns.add(run.codex);
		else run.unknown(new Error("The turn ended before Codex started it"));
		items.clear();
		// a plan limit is told as one, not as an error, so the core can offer another account (3.20)
		if (run.limit && !run.stopping) say({ type: "limit", ...run.limit });
		say({
			type: "done",
			turn: run.turn,
			usage: { tokens: run.tokens, ms: Date.now() - run.started, ...(run.cost !== null ? { cost: run.cost } : {}), ...(run.context ? { context: run.context } : {}) },
			session: thread,
			...(run.stopping ? { stopped: true } : {}),
			...(!run.stopping && run.failed && !run.limit ? { error: run.failed } : {}),
		});
	}

	/**
	 * Asks the person and waits; a stop, or Codex taking the request back, withdraws it (answered null).
	 * A helper's question is asked under the turn that started the helper, naming it (`helper`).
	 */
	async function ask(id: Json, question: string, choices: string[], detail?: Json, helper?: Helper | null): Promise<Json> {
		const turn = helper ? helper.turn : alive(own) ? own.turn : (running?.turn ?? "");
		const handle = wire.ask(turn, question, choices, detail, helper ? { helper: helper.id } : undefined);
		asking.set(String(id), handle);
		try {
			return await handle.answer;
		} finally {
			asking.delete(String(id));
		}
	}

	/** Codex's requests to its client: approvals and questions become asks. */
	async function request(method: string, params: Json, id: Json): Promise<Json> {
		// a request from a thread of a helper is that helper's: asked naming it, under the turn that started it
		const helper = params?.threadId && thread && String(params.threadId) !== thread ? helperRunning(String(params.threadId), { revive: true }) : null;
		if (method === "item/commandExecution/requestApproval") {
			const title = params.command ? `Running ${short(commandOf(params.command))}` : "Running a command";
			// only what Codex allows for this command is offered: it may leave out a session-wide yes
			const said = await ask(id, `Allow ${title}?`, choicesOf(params.availableDecisions), { tool: "Bash", input: { command: params.command ? commandOf(params.command) : null, cwd: params.cwd ?? null, ...(params.reason ? { reason: params.reason } : {}) } }, helper);
			return { decision: decisionOf(said, params.availableDecisions) };
		}
		if (method === "item/fileChange/requestApproval") {
			const changes = ((helper ? helperItems : items).get(String(params.itemId))?.changes ?? []).map((one: Json) => ({ path: one.path, kind: one.kind?.type ?? "update", diff: cut(String(one.diff ?? "")) }));
			const title = changes.length === 1 ? `Editing ${fileName(changes[0].path)}` : changes.length ? `Editing ${changes.length} files` : "a file change";
			// a file change's approval says no decisions of its own: Codex takes all of these for one
			const said = await ask(id, `Allow ${title}?`, choicesOf(), { tool: "Edit", input: { changes, ...(params.reason ? { reason: params.reason } : {}), ...(params.grantRoot ? { grantRoot: params.grantRoot } : {}) } }, helper);
			return { decision: decisionOf(said) };
		}
		if (method === "item/permissions/requestApproval") {
			// with the sandbox on, more access is never granted: the folder list is the person's, in Settings
			if (rulesOf(options)) return { permissions: {}, scope: "turn" };
			const said = await ask(id, `Allow Codex more access${params.reason ? `: ${short(params.reason)}` : ""}?`, choicesOf(), { tool: "Permissions", input: params.permissions ?? {} }, helper);
			const decision = decisionOf(said);
			if (decision === "decline" || decision === "cancel") return { permissions: {}, scope: "turn" };
			const asked = params.permissions ?? {};
			return { permissions: { ...(asked.network ? { network: asked.network } : {}), ...(asked.fileSystem ? { fileSystem: asked.fileSystem } : {}) }, scope: decision === "acceptForSession" ? "session" : "turn" };
		}
		if (method === "item/tool/requestUserInput") {
			const answers: Record<string, Json> = {};
			for (const one of params.questions ?? []) {
				const said = await ask(id, String(one.question ?? ""), (one.options ?? []).map((option: Json) => String(option.label ?? option)), { header: one.header ?? "" }, helper);
				answers[String(one.id)] = { answers: said === null || said === undefined ? [] : [String(said)] };
			}
			return { answers };
		}
		if (method === "mcpServer/elicitation/request") {
			// a form with fields to fill is declined: the person answers choices here, not forms
			const fields = Object.keys(params.requestedSchema?.properties ?? {});
			if (params.mode !== "url" && fields.length) return { action: "decline", content: null, _meta: null };
			const said = await ask(id, String(params.message ?? `${params.serverName} asks to go on`), ["Accept", "Decline"], { tool: `mcp__${params.serverName}`, input: params.mode === "url" ? { url: params.url } : {} }, helper);
			if (said === null || said === undefined) return { action: "cancel", content: null, _meta: null };
			const yes = String(said).toLowerCase() === "accept";
			return { action: yes ? "accept" : "decline", content: yes && params.mode !== "url" ? {} : null, _meta: null };
		}
		throw new Error(`ZimmoCanvas does not answer ${method}`);
	}

	/** Codex's notifications: the running turn's items and figures, and its helpers'. */
	function notified(method: string, params: Json) {
		if (method === "account/rateLimits/updated") {
			const now = alive(own) ? own : running;
			const limits = limitsOf(params.rateLimits);
			if (limits.length) say({ type: "usage", ...(now ? { turn: now.turn } : {}), limits });
			const out = limits.find((one) => one.status === "rejected");
			if (out && now) now.limit = { window: out.window, resets: out.resets };
			return;
		}
		// a request Codex took back, from this agent's thread or a helper's: the asks are keyed by request id alone
		if (method === "serverRequest/resolved") return asking.get(String(params.requestId))?.withdraw();
		// the skill files changed on disk: the commands are listed again
		if (method === "skills/changed") return void relistSkills();
		// a helper's thread started: its parent is this agent's thread, or one of its helpers'
		if (method === "thread/started") {
			const started = params.thread ?? {};
			if (!started.id || !started.parentThreadId || String(started.id) === thread) return;
			const parent = helpers.get(String(started.parentThreadId));
			helperRunning(String(started.id), { title: helperNameOf(started), rank: 1, ...(parent ? { turn: parent.turn } : {}) });
			return;
		}
		// any other thread this agent follows is a helper's (the app-server hands this agent only its own)
		if (params?.threadId && params.threadId !== thread) return helperNotified(String(params.threadId), method, params);
		// whether Codex is running a turn here, followed even for a turn ZimmoCanvas already ended (a stop it outlived)
		if (method === "thread/status/changed") {
			if (params.status?.type === "active") threadBusy = true;
			else idle();
			return;
		}
		// a review runs as an inner turn whose rootTurnId is the turn review/start named, and Codex tells its
		// items and its end under that root; for any other turn the two are the same
		const root = method === "turn/started" && params.turn?.id ? String(params.turn.rootTurnId || params.turn.id) : null;
		const turnOf = params?.turnId ?? (root ?? (method.startsWith("turn/") ? params?.turn?.id : undefined));
		// what the thread says of its helpers (their start, task and end) is never a step of its own, and may come
		// between turns: Codex tells a helper's end under the turn that started it, after that turn ended
		const about = params?.item?.type;
		if ((method === "item/started" || method === "item/completed") && (about === "collabAgentToolCall" || about === "subAgentActivity")) {
			return parentItem(method, params.item, (turnOf && [...began].find(([, codexTurn]) => codexTurn === String(turnOf))?.[0]) || turnNow());
		}
		// a turn Codex says it started is a turn it began by itself unless it is ZimmoCanvas's (sent, or one it outlived a stop with)
		if (root) {
			const ours = alive(running) && (running.codex === root || (!running.codex && running.sent));
			if (!ours && root !== lastCodexRoot && !pastTurns.has(root) && !(alive(own) && own.codex === root)) beginOwn(root, String(params.turn.id));
		}
		if (method === "turn/started") {
			threadBusy = true;
			if (params.turn?.id) lastCodexTurn = String(params.turn.id);
			if (root) lastCodexRoot = root;
		}
		if (method === "turn/completed" && (!params.turn?.id || !lastCodexTurn || params.turn.id === lastCodexTurn || params.turn.id === lastCodexRoot)) idle();
		// the turn it is about: one Codex began by itself, by its id, else ZimmoCanvas's own
		const run = alive(own) && (turnOf ? String(turnOf) === own.codex : !alive(running)) ? own : running;
		if (method === "thread/tokenUsage/updated") {
			const usage = params.tokenUsage ?? {};
			if (typeof usage.modelContextWindow === "number") contextMax = usage.modelContextWindow;
			const total = Number(usage.total?.totalTokens) || 0;
			const used = Number(usage.last?.totalTokens) || null;
			// the first figures after a compaction say how full the window is now
			if (compacting) compacted(used);
			contextUsed = used;
			// figures of this turn alone: any Codex sends for the thread before it (on a resume, say) are not its own
			if (run && !run.finished && (!params.turnId || params.turnId === run.codex)) {
				// the total before this turn is the first figures' total less what that one model call took: a resumed
				// thread (whose total starts again from nothing) and a rewound one (whose total went back) count right
				if (run.tokensBefore === null) run.tokensBefore = Math.max(0, total - (Number(usage.last?.totalTokens) || 0));
				run.tokens = Math.max(0, total - run.tokensBefore);
				run.context = { used: Number(usage.last?.totalTokens) || null, max: contextMax };
				say({ type: "usage", turn: run.turn, tokens: run.tokens, context: run.context });
			}
			return;
		}
		if (!run || run.finished) return;
		// a turn/completed names its turn inside it; one of an earlier turn (a stop Codex outlived) is not this one's
		if (turnOf && (run.codex ? turnOf !== run.codex : pastTurns.has(String(turnOf)))) return;
		if (method === "turn/started" && params.turn?.id) {
			if (!run.codex) run.know(root!);
			if (String(params.turn.id) !== run.codex) run.inner = String(params.turn.id);
		} else if (method === "item/agentMessage/delta") {
			// a review's reviewer writes its findings as a message of its own, told whole when it leaves review mode
			if (run.kind === "words") streamDelta(run, String(params.delta ?? ""));
		} else if (method === "turn/plan/updated") {
			run.planned = true;
			say({ type: "event", turn: run.turn, kind: "todo", data: { items: todoOf(params.plan) } });
		} else if (method === "item/started" || method === "item/completed") {
			const item = params.item ?? {};
			if (method === "item/started") items.set(String(item.id), item);
			// a message told whole makes the words still waiting needless, and a delta after it wrong
			if (method === "item/completed" && item.type === "agentMessage") dropDelta();
			if (method === "item/completed" && item.type === "plan" && !run.planned) {
				const todo = todoOfText(item.text);
				if (todo.length) say({ type: "event", turn: run.turn, kind: "todo", data: { items: todo } });
			}
			for (const one of linesOf(method === "item/started" ? "started" : "completed", item, options.cwd ?? process.cwd())) {
				if (one.line?.type === "compacted") {
					// told with the figures before it, and after it once Codex says them
					compacted(null);
					compacting = { turn: run.turn, before: contextUsed };
				} else if (one.line) say({ ...one.line, turn: run.turn });
				else if (one.kind === "message" && item.type === "exitedReviewMode") {
					run.review = String(one.data.text).trim();
					say({ type: "event", turn: run.turn, kind: one.kind, data: one.data });
				} else if (one.kind === "message" && run.review !== null && String(one.data.text).trim() === run.review) {
					// the review's findings said again as a message: told once
				} else say({ type: "event", turn: run.turn, kind: one.kind, data: one.data });
			}
		} else if (method === "error" && !params.willRetry) {
			run.failed = failureOf(params.error);
			if (params.error?.codexErrorInfo === "usageLimitExceeded" && !run.limit) run.limit = { window: "plan", resets: null };
		} else if (method === "turn/completed") {
			const turn = params.turn ?? {};
			if (turn.status === "failed" && !run.failed) run.failed = failureOf(turn.error);
			if (turn.status === "failed" && turn.error?.codexErrorInfo === "usageLimitExceeded" && !run.limit) run.limit = { window: "plan", resets: null };
			if (typeof turn.durationMs === "number") run.started = Date.now() - turn.durationMs;
			void closeTurn(run);
		}
	}

	/** The person's own Codex MCP servers, by name, to turn off for this thread. */
	async function personalServers(mine: Peer): Promise<string[]> {
		try {
			const read = await mine.call("config/read", { cwd: options.cwd });
			return Object.keys(read?.config?.mcp_servers ?? {});
		} catch {
			return [];
		}
	}

	/** This agent as the shared app-server sees it. */
	const tenant: Tenant = {
		busy: () => alive(running) || alive(own),
		request,
		notified,
		lost(said) {
			if (closed) return;
			peer = null;
			for (const handle of [...asking.values()]) handle.withdraw();
			for (const run of [running, own]) {
				if (!alive(run)) continue;
				run.failed = said;
				finish(run);
			}
			// the helpers ran in the same app-server
			for (const helper of helpers.values()) helperEnd(helper.id, "failed", said);
			helperItems.clear();
			// the app-server that ran the thread's turns is gone, and with it any turn still running
			idle();
		},
	};

	/** Joins the shared app-server, started when there is none, and starts the thread: resumed when there is one, else new. */
	async function begin() {
		if (closed) throw new Error("This agent has ended");
		// the account's own environment, the same for every agent of this process (the core groups them by account)
		const env: Record<string, string | undefined> = process.env;
		tenants.add(tenant);
		const mine = await appServer();
		if (closed) throw new Error("This agent has ended");
		peer = mine;
		const account = await mine.call("account/read", {}).catch(() => null);
		if (!env[KEY] && account && !account.account && account.requiresOpenaiAuth) {
			// an account's own folder (CODEX_HOME, set by the core) whose sign-in is gone, or no account at all
			throw new Error(env.CODEX_HOME ? "This Codex account is no longer signed in to ChatGPT. Sign in to it again in Settings, under Agents." : "Codex is not signed in on this server. Add an OpenAI API key account or sign in with ChatGPT in Settings, under Agents.");
		}
		const skills = await listSkills(mine);
		const params = threadParamsOf(options, await personalServers(mine), env, skills);
		threadParams = params;
		let started: Json = null;
		if (thread) {
			try {
				started = await mine.call("thread/resume", { threadId: thread, ...params, excludeTurns: true });
			} catch (error) {
				const why = summaryOf((error as Error)?.message ?? error);
				console.error(`The Codex thread ${thread} could not be resumed, so a new one starts: ${why}`);
				// the person is told, in the turn: the agent no longer remembers what was said before
				pendingNote = `Codex could not reopen the earlier conversation${why ? ` (${why})` : ""}, so this one starts fresh.`;
			}
		}
		if (!started) started = await mine.call("thread/start", params);
		// never run unconfined: the profile must be the one in force, not the person's own sandbox settings
		if (rulesOf(options) && started?.activePermissionProfile?.id !== PROFILE) {
			throw new Error("Codex would not take ZimmoCanvas's sandbox: its own config.toml sets a sandbox of its own (sandbox_mode). Remove that line, or turn the sandbox off in Settings, under Agents.");
		}
		thread = String(started.thread.id);
		owners.set(thread, tenant);
		say({ type: "session", session: thread });
		skillCommands = skillCommandsOf(options, skills);
		say({ type: "commands", commands: commandsOf(skillCommands) });
		// opened again under a turn (the app-server had stopped): its note goes in that turn now
		sayNote();
		listing = listModels(mine, String(started.model ?? ""), started.reasoningEffort ?? (typeof options.effort === "string" && options.effort !== "default" ? options.effort : null));
	}

	/** The skills Codex would load in the working folder, to turn off those the agent may not use; null when it cannot say. */
	async function listSkills(mine: Peer, forceReload = false): Promise<Json[] | null> {
		try {
			const listed = await mine.call("skills/list", { cwds: [options.cwd ?? process.cwd()], ...(forceReload ? { forceReload: true } : {}) });
			if (!Array.isArray(listed?.data)) return null;
			return listed.data.flatMap((entry: Json) => (Array.isArray(entry?.skills) ? entry.skills : []));
		} catch (error) {
			console.error(`Codex did not list its skills, so only ZimmoCanvas's own are known: ${(error as Error)?.message ?? error}`);
			return null;
		}
	}

	/** A relisting under way, so a burst of skill file changes lists them once. */
	let relisting: Promise<void> | null = null;

	/**
	 * The skill files changed: the commands are told again. A skill a thread started with turned off
	 * stays off until the thread opens again, so only one the agent may use becomes a command.
	 */
	function relistSkills() {
		const mine = peer;
		if (!mine || !thread || relisting) return;
		relisting = listSkills(mine, true)
			.then((skills) => {
				if (peer !== mine || closed || !skills) return;
				const offNow = new Set(((threadParams?.config?.skills?.config ?? []) as Json[]).map((one) => String(one.path)));
				const next = skillCommandsOf(options, skills).filter((one) => !offNow.has(one.path));
				if (JSON.stringify(next) === JSON.stringify(skillCommands)) return;
				skillCommands = next;
				say({ type: "commands", commands: commandsOf(skillCommands) });
			})
			.finally(() => (relisting = null));
	}

	/** Tells the core the models the account can use, and the thinking level the session runs at. */
	async function listModels(mine: Peer, model: string, effort: string | null) {
		try {
			const listed = await mine.call("model/list", { limit: 100 });
			if (peer === mine && Array.isArray(listed?.data)) listedModels = listed.data;
			const models = modelsOf(listed?.data);
			if (peer === mine && models.length) say({ type: "models", models: [{ id: "default", title: "Default" }, ...models] });
			const level = effort ?? (listed?.data ?? []).find((one: Json) => one.id === model)?.defaultReasoningEffort;
			if (peer === mine && level) say({ type: "effort", level: String(level), model: modelName() });
		} catch {}
	}

	/** The app-server, started again when it stopped since the last turn. */
	async function ensure() {
		if (!peer || !peer.alive()) await begin();
	}

	/**
	 * Each turn's overrides: the model, thinking level and approval policy as they are now. Codex keeps
	 * an override for the turns after, so Default is sent as what it stands for (the account's default
	 * model, the model's own thinking level), never left out, or an earlier turn's choice would stay.
	 */
	function turnParamsOf(): Json {
		const bare = isBare(options);
		const rules = rulesOf(options);
		const chosen = defaultsOf(listedModels, options.model, options.effort);
		return {
			...(chosen.model ? { model: chosen.model } : {}),
			...(chosen.effort ? { effort: chosen.effort } : {}),
			approvalPolicy: approvalOf(options.permission, !!rules, bare),
			...(rules ? {} : { sandboxPolicy: sandboxPolicyOf(options.permission, bare) }),
		};
	}

	/** Codex's turn id for one of ZimmoCanvas's, from this run or the marks the core kept. */
	function codexTurnOf(turn: string, marks: Json): string {
		for (const [one, id] of Object.entries(marks && typeof marks === "object" ? marks : {})) if (!began.has(one) && typeof id === "string") began.set(one, id);
		const id = began.get(turn);
		if (!id) throw new Error(`There is no turn ${turn} to go back to in this conversation`);
		return id;
	}

	return {
		async start(given) {
			options = given ?? {};
			thread = typeof options.session === "string" && options.session ? options.session : null;
			for (const [turn, id] of Object.entries(options.marks && typeof options.marks === "object" ? options.marks : {})) if (typeof id === "string") began.set(turn, id);
			try {
				// the sandbox needs Codex's own: where it cannot confine, the agent does not run (E.9)
				if (rulesOf(options) && confinesOf().commands === "none") throw new Error(confinesOf().why ?? "Codex cannot confine an agent on this server");
				await begin();
			} catch (error) {
				console.error(error);
				startFailure = String((error as Error)?.message ?? error);
				// the app-server stays for the others; it ends with the last agent
				peer = null;
			}
			say({ type: "ready", can: { ...CAN, sandbox: confinesOf() } });
		},
		async turn(id, message, context) {
			const run = newRun(id);
			running = run;
			lastTurn = id;
			try {
				if (startFailure) {
					const said = startFailure;
					startFailure = null;
					throw new Error(said);
				}
				await ensure();
				sayNote();
				// the models are listed before the first turn, so it can name the default model and thinking level
				await listing;
				// a turn Codex began by itself runs to its end first (the core queues behind it; this is a message that crossed it)
				while (alive(own) && !run.stopping && !closed && peer) await untilIdle(IDLE_WAIT);
				// a turn Codex ran on after a stop ended it here would collide with this one: it is waited for, then stopped again
				if (threadBusy && !(await untilIdle(IDLE_WAIT))) {
					if (lastCodexTurn) await peer?.call("turn/interrupt", { threadId: thread, turnId: lastCodexTurn }).catch(() => undefined);
					await untilIdle(IDLE_WAIT);
				}
				if (run.stopping || closed) throw new Error("Stopped before it started");
				const slash = slashOf(message, skillCommands);
				run.sent = true;
				let started: Json = null;
				if (slash?.kind === "compact") {
					// Codex compacts in a turn of its own, which it names when it starts; the turn is not marked, as nothing can go back to before it alone
					run.kind = "compact";
					await peer!.call("thread/compact/start", { threadId: thread });
				} else if (slash?.kind === "review") {
					run.kind = "review";
					started = await peer!.call("review/start", { threadId: thread, target: slash.target, delivery: "inline" });
				} else {
					const cwd = options.cwd ?? process.cwd();
					// a skill is run by name: its words as Codex's own composer writes them ($name), with the skill itself as a part
					const input = slash?.kind === "skill" ? [...inputOf(`$${slash.skill.name}${slash.rest ? ` ${slash.rest}` : ""}`, context, cwd), { type: "skill", name: slash.skill.name, path: slash.skill.path }] : inputOf(message, context, cwd);
					started = await peer!.call("turn/start", { threadId: thread, input, ...turnParamsOf() });
				}
				if (started?.turn?.id) {
					lastCodexRoot = String(started.turn.id);
					// a review's inner turn, when Codex already said it started, is the one to interrupt should it outlive a stop
					if (!run.inner) lastCodexTurn = lastCodexRoot;
					if (!run.codex) run.know(lastCodexRoot);
				}
				if (run.codex && run.kind !== "compact") {
					began.set(id, run.codex);
					say({ type: "mark", turn: id, message: run.codex });
				}
				// stopped before Codex had said which turn it was
				if (run.stopping && run.codex && !run.finished) await peer?.call("turn/interrupt", { threadId: thread, turnId: activeOf(run) }).catch(() => undefined);
			} catch (error) {
				if (!run.failed) run.failed = String((error as Error)?.message ?? error);
				finish(run);
			}
		},
		async steer(id, message, context) {
			const run = [running, own].find((one) => alive(one) && one.turn === id);
			if (!run || !peer) throw new Error("There is no turn running to add this to");
			const expected = await run.known;
			if (run.finished || !peer) throw new Error("There is no turn running to add this to");
			if (run.kind !== "words") throw new Error(run.kind === "compact" ? "Codex is shortening the conversation; send this when it is done" : "Codex is reviewing; send this when the review is done");
			await peer.call("turn/steer", { threadId: thread, input: inputOf(message, context, options.cwd ?? process.cwd()), expectedTurnId: run.inner ?? expected });
		},
		async set(changes) {
			// every turn after carries them (turn/start's overrides); a permission is taken there alone
			if ("model" in changes) options.model = changes.model;
			if ("effort" in changes) options.effort = changes.effort;
			if ("permission" in changes) options.permission = changes.permission;
			if (!("effort" in changes || "model" in changes)) return;
			const chosen = defaultsOf(listedModels, options.model, options.effort);
			// Default is told as the level it stands for, when the model's own is known
			if (chosen.effort) say({ type: "effort", level: chosen.effort, model: modelName() });
			// the turn running takes them at its next step; a compaction or a review has no steps to take them
			const run = [own, running].find((one) => alive(one) && one.kind === "words" && !!activeOf(one));
			if (!run || !peer || !thread) return;
			const live = { ...(chosen.model ? { model: chosen.model } : {}), ...(chosen.effort ? { effort: chosen.effort } : {}) };
			if (!Object.keys(live).length) return;
			const what = Object.keys(live).join(" and ");
			try {
				const answer = await peer.call("turn/settings/update", { threadId: thread, turnId: activeOf(run), ...live });
				if (answer?.status !== "applied") console.error(`Codex's turn had ended before it could take the new ${what}; the next turn takes it`);
			} catch (error) {
				// an older Codex, or the feature off: the next turn takes them, as it would anyway
				console.error(`Codex's running turn did not take the new ${what}, so the next turn does: ${(error as Error)?.message ?? error}`);
			}
		},
		async stop() {
			// the turn running (ZimmoCanvas's, or one Codex began by itself) and every helper still working
			const runs = [running, own].filter(alive);
			for (const handle of [...asking.values()]) handle.withdraw();
			stopHelpers(true);
			for (const run of runs) {
				run.stopping = true;
				// Codex ends an interrupted turn with turn/completed; should it not within 4 s, the turn ends here
				setTimeout(() => finish(run), 4000).unref?.();
			}
			await Promise.all(runs.map((run) => (activeOf(run) ? peer?.call("turn/interrupt", { threadId: thread, turnId: activeOf(run) }).catch(() => undefined) : undefined)));
		},
		async rewind(toTurn, marks) {
			if (alive(running) || alive(own)) throw new Error("A turn is running: stop it before going back");
			const before = codexTurnOf(toTurn, marks);
			await ensure();
			// the conversation alone goes back; what the turns did to the deck is the core's to undo (B.5)
			await peer!.call("thread/revert", { threadId: thread, beforeTurnId: before });
			say({ type: "session", session: thread });
		},
		async fork(fromTurn, agent, marks) {
			const last = codexTurnOf(fromTurn, marks);
			await ensure();
			// with the same servers, sandbox and provider as this one: a copy loads the thread's settings again
			const forked = await peer!.call("thread/fork", { ...threadParams, threadId: thread, lastTurnId: last, excludeTurns: true });
			const id = String(forked?.thread?.id ?? "");
			if (!id) throw new Error("Codex did not make a copy of the conversation");
			// the copy is the other agent's: this app-server stops following it
			await peer!.call("thread/unsubscribe", { threadId: id }).catch(() => undefined);
			say({ type: "forked", agent, session: id });
		},
		close() {
			if (closed) return;
			closed = true;
			for (const handle of [...asking.values()]) handle.withdraw();
			// its helpers end with it, unheard of: their threads are let go below
			stopHelpers(false);
			const run = alive(own) ? own : running;
			peer = null;
			const active = run && !run.finished ? activeOf(run) : null;
			leave(tenant, active && thread ? { threadId: thread, turnId: active } : null);
		},
	};
}

// ---------------------------------------------------------------------------------------------
// Signing in with ChatGPT: `codex login --device-auth` into the account's own folder

/** The sign-ins ZimmoCanvas can run for Codex. */
export const LOGINS = [{ method: "chatgpt", title: "ChatGPT subscription", sub: "Plus, Pro, Business or Enterprise, for Codex" }];

/** The variables that point Codex at an account's folder: Codex keeps its sign-in and its config.toml in CODEX_HOME. */
export const FOLDER_ENV = ["CODEX_HOME"];

/** How long a device code lasts (Codex says 15 minutes), with a little to spare. */
export const DEVICE_CODE_LIFE = 16 * 60_000;

/** A terminal line as its text: colours and links stripped. */
export function plainOf(text: string): string {
	return text.replace(/\u001B\][\s\S]*?(?:\u0007|\u001B\\)/g, "").replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/**
 * The page and the one-time code in what `codex login --device-auth` printed so far:
 *   1. Open this link in your browser and sign in to your account
 *      https://auth.openai.com/codex/device
 *   2. Enter this one-time code (expires in 15 minutes)
 *      08VS-IOSRH
 */
export function deviceCodeOf(output: string): { url: string; code: string } | null {
	const text = plainOf(output);
	const url = /https?:\/\/\S+/.exec(text)?.[0];
	if (!url) return null;
	// the code is on the line after "one-time code", or failing that the first word shaped like one
	const after = /one-time code[^\n]*\n\s*([A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+)/i.exec(text)?.[1] ?? /\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/.exec(text.slice(text.indexOf(url) + url.length))?.[1];
	return after ? { url, code: after } : null;
}

/** Who signed in, from the id token Codex wrote to the folder's auth.json: its claims only, never a token. */
export function identityOf(folder: string): { email?: string; plan?: string } {
	try {
		const auth = JSON.parse(readFileSync(join(folder, "auth.json"), "utf8")) as Json;
		const token = String(auth?.tokens?.id_token ?? "");
		const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Json;
		const plan = String(claims?.["https://api.openai.com/auth"]?.chatgpt_plan_type ?? "");
		return {
			...(typeof claims?.email === "string" && claims.email ? { email: claims.email } : {}),
			...(plan ? { plan: plan[0]!.toUpperCase() + plan.slice(1) } : {}),
		};
	} catch {
		return {};
	}
}

/** The Codex program to run with some arguments: the stand-in when asked, else the one ZimmoCanvas installed. */
function cliOf(args: string[]): { command: string; args: string[] } | null {
	const standIn = process.env.ZIMMO_CODEX_BIN;
	if (standIn) return /\.(m?js)$/.test(standIn) ? { command: process.execPath, args: [standIn, ...args] } : { command: standIn, args };
	const bin = binOf("codex", INSTALL);
	return bin ? { command: bin, args } : null;
}

/** Codex's environment for one account folder. */
const homeEnv = (folder: string): NodeJS.ProcessEnv => {
	const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: folder };
	// a key in the environment is another account's, not this sign-in's
	delete env[KEY];
	return env;
};

/** Whether Codex says the folder is signed in (`codex login status` ends 0). */
export function signedIn(folder: string): Promise<boolean> {
	const cli = cliOf(["login", "status"]);
	if (!cli) return Promise.resolve(false);
	return new Promise((resolve) => {
		const child = spawn(cli.command, cli.args, { env: homeEnv(folder), stdio: "ignore", shell: process.platform === "win32" && cli.command.endsWith(".cmd") });
		const timer = setTimeout(() => child.kill(), 20_000);
		child.on("exit", (code) => (clearTimeout(timer), resolve(code === 0)));
		child.on("error", () => (clearTimeout(timer), resolve(false)));
	});
}

/** Runs one ChatGPT sign-in into `folder` to its end, saying each step as a JSON line (RuntimeModule.login). */
export async function codexLogin(
	method: string,
	folder: string,
	say: (line: object) => void = (line) => process.stdout.write(`${JSON.stringify(line)}\n`),
	exit: () => void = () => setTimeout(() => process.exit(0), 50),
	life: number = DEVICE_CODE_LIFE,
): Promise<void> {
	let ended = false;
	let child: ChildProcess | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
	const finish = (line: object) => {
		if (ended) return;
		ended = true;
		clearTimeout(timer);
		input.close();
		stop(child);
		say(line);
		exit();
	};
	if (method !== "chatgpt") return finish({ type: "failed", message: `Codex has no sign-in called "${method}". Sign in with ChatGPT, or add an OpenAI API key.` });
	if (!folder) return finish({ type: "failed", message: "No folder was given for the account." });
	const cli = cliOf(["login", "--device-auth"]);
	if (!cli) return finish({ type: "failed", message: "Codex is not installed yet. Start a Codex agent once so ZimmoCanvas installs it, or run `node src/sidecar/main.ts install codex` in the ZimmoCanvas folder." });
	try {
		mkdirSync(folder, { recursive: true });
		// the sign-in goes in the folder's auth.json, never the system keychain, so the folder is the whole account
		const config = join(folder, "config.toml");
		if (!existsSync(config)) writeFileSync(config, 'cli_auth_credentials_store = "file"\n');
	} catch (error) {
		return finish({ type: "failed", message: `The account's folder could not be made: ${(error as Error).message}` });
	}
	// its own process group, so a cancel takes the native program along with the launcher
	const spawned = spawn(cli.command, cli.args, { env: homeEnv(folder), stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", shell: process.platform === "win32" && cli.command.endsWith(".cmd") });
	child = spawned;
	let output = "";
	let stderr = "";
	let linked = false;
	spawned.stdout?.on("data", (data: Buffer) => {
		output += data.toString();
		const found = !linked && deviceCodeOf(output);
		if (found) {
			linked = true;
			say({ type: "link", url: found.url, code: found.code, paste: false });
		}
	});
	spawned.stderr?.on("data", (data: Buffer) => (stderr = (stderr + data.toString()).slice(-4000)));
	spawned.on("error", (error) => finish({ type: "failed", message: `Codex could not be started: ${error.message}` }));
	spawned.on("exit", (code) => {
		child = null;
		if (ended) return;
		if (code !== 0) {
			// Codex says what went wrong on stderr; its stdout is the instructions, which would mislead here
			const said = plainOf(stderr).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1);
			return finish({ type: "failed", message: linked ? `The ChatGPT sign-in did not finish${said ? `: ${said}` : ""}. Try again, and enter the code within 15 minutes.` : `Codex's sign-in would not start${said ? `: ${said}` : ""}.` });
		}
		void signedIn(folder).then((yes) =>
			finish(yes ? { type: "done", method, ...identityOf(folder), kind: "subscription" } : { type: "failed", message: "Codex finished, but the account is not signed in. Try again." }),
		);
	});
	timer = setTimeout(() => finish({ type: "failed", message: linked ? "The code expired before it was entered. Try again, and enter the code within 15 minutes." : "Codex's sign-in would not start. Check the server can reach auth.openai.com." }), life);
	// a code that does not show soon means Codex is stuck before it reached OpenAI
	setTimeout(() => !linked && finish({ type: "failed", message: "Codex's sign-in would not start. Check the server can reach auth.openai.com." }), Math.min(30_000, life)).unref();
	// nothing comes back by hand with a device code; the core closing its end is a cancel
	input.on("close", () => finish({ type: "failed", message: "Cancelled" }));
}

/** Ends a sign-in's Codex, launcher and native program both. */
function stop(child: ChildProcess | null) {
	if (!child || child.exitCode !== null || child.pid === undefined) return;
	try {
		if (process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
		else child.kill();
	} catch {
		try {
			child.kill();
		} catch {}
	}
}

/** What `list` says of Codex: it can run wherever ZimmoCanvas can install it, which it does on first use. */
export async function codexListed(): Promise<Json> {
	return {
		runtime: "codex",
		title: "Codex",
		ready: true,
		models: MODELS,
		can: { ...CAN, sandbox: confinesOf() },
		auth: { key: KEY, keyTitle: "OpenAI API key", login: LOGINS, folderEnv: FOLDER_ENV },
	};
}

export const codexModule: RuntimeModule = { id: "codex", title: "Codex", install: INSTALL, listed: codexListed, make: codex, shared: true, closeAll, login: (method, folder) => codexLogin(method, folder) };
