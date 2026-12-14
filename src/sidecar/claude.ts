// The Claude runtime: the Claude Agent SDK, driven for the core (spec E.2, "First adapters:
// Claude (Agent SDK)"). One SDK session per agent; each turn is one message pushed into it. What
// the session says becomes the events of spec E.1: message, tool.call, tool.result, file.changed.
// The questions the SDK asks its host (may this tool run, and the agent's own questions for the
// person) become asks the core shows the person.
//
// The agent reaches ZimmoCanvas through the core's MCP endpoint, with the key it was started
// with; nothing of the person's own Claude Code set-up comes along, unless the person allowed
// their own skills and commands, or added MCP servers of their own (E.8).
//
// It declares everything E.8 names (CAN): steering pushes into the session's open input, commands
// and models come from the SDK, usage from each result and the SDK's rate-limit events, rewind and
// fork from forkSession, and model, thinking level and permission are changed live. The reply streams
// as `delta` events (includePartialMessages), a rewind can put back the files Claude Code's own tools
// changed (enableFileCheckpointing, rewindFiles), and TodoWrite's list becomes `todo` events.
//
// Helpers (E.2, can.helpers): a subagent the Agent tool starts, and a task Claude Code runs in the
// background (a subagent sent there, a shell command run in the background), each become a helper
// row with its own steps. A helper may end after its turn did, and Claude Code may then answer its
// result by itself: that answer is run as a turn the runtime began (`begun`, an `r-…` id).
//
// Claude agents share one sidecar process, each agent with its own query (its own Claude Code
// program), so nothing here waits on the process ending: a program that ends by itself is marked
// dead and the next turn starts a new one, resuming the session.
//
//   ZIMMO_SIDECAR_SDK   another module to load in place of the SDK (the suite's stand-in)

import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import type { Runtime, Wire } from "./main.ts";
import { breakdownOf } from "./context.ts";
import { confines, sandboxOptions } from "./sandbox.ts";
import { isInstalled, load as loadInstalled, type Install } from "./installs.ts";

/** Anthropic's Agent SDK, which ZimmoCanvas installs for itself (installs.ts) with the Claude Code program it runs. */
export const CLAUDE_INSTALL: Install = { npm: ["@anthropic-ai/claude-agent-sdk"] };

type Json = any;

/** ZimmoCanvas's three permissions, in Claude Code's words. */
// "auto" is Claude Code's own Auto mode: a safety classifier approves or stops each step, and asks the
// person (canUseTool) only when it cannot decide. Where an account cannot use it, Claude Code starts in
// another mode; the agent then runs every step unasked, as Auto did before, and says so once.
const MODES: Record<string, string> = { ask: "default", edit: "acceptEdits", auto: "auto" };

/** The tools that write a file, and the field of their input that names it. */
const WRITERS: Record<string, string> = { Write: "file_path", Edit: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };

/** What this runtime can do beyond turns (E.8). */
export const CAN = {
	steer: "next-step",
	commands: true,
	compact: "manual",
	usage: ["tokens", "cost", "context", "limits"],
	rewind: true,
	fork: true,
	resume: true,
	models: "listed",
	effort: ["low", "medium", "high", "xhigh", "max"],
	images: true,
	skills: ["own", "user"],
	mcp: true,
	live: ["model", "effort", "permission"],
	// what fills its context window, part by part (getContextUsage)
	context: true,
	// the Agent tool's subagents and background tasks, followed past the turn that started them
	helpers: true,
	// the reply's words as they are written (includePartialMessages)
	stream: true,
	// a rewind can also put back the files Claude Code's own tools changed (enableFileCheckpointing)
	rewindFiles: true,
	// the agent's to-do list, from its TodoWrite calls: not declared, since the Claude Code this SDK runs
	// (0.3.346) offers no TodoWrite tool; a build that does still shows its list, as todo events
	todo: false,
};

/** The least time between two lines of streamed words: at most 20 a second. */
const STREAM_EVERY = 50;

/** Claude Code's to-do states in E.1's words. */
const TODO_STATES: Record<string, string> = { pending: "pending", in_progress: "active", completed: "done" };

/** A TodoWrite call's list, whole, as the items of a `todo` event: each its words and how far it is. */
export function todosOf(input: Json): { text: string; state: string }[] {
	const todos: Json[] = Array.isArray(input?.todos) ? input.todos : [];
	return todos.filter((one) => typeof one?.content === "string" && one.content.trim()).map((one) => ({ text: one.content.trim(), state: TODO_STATES[one.status] ?? "pending" }));
}

/** Pictures the API takes as pictures, by file ending, and the most one may weigh. */
const PICTURES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const PICTURE_MOST = 5 * 1024 * 1024;

/** The models offered when none is asked of the SDK; "default" is Claude Code's own choice. */
const MODELS = [
	{ id: "default", title: "Default" },
	{ id: "claude-fable-5-1", title: "Fable 5.1" },
	{ id: "claude-opus-5-5", title: "Opus 5.5" },
	{ id: "claude-sonnet-5-5", title: "Sonnet 5.5" },
	{ id: "claude-haiku-5-5", title: "Haiku 5.5" },
];

let sdk: Json | null | undefined;
async function load(): Promise<Json | null> {
	if (sdk !== undefined) return sdk;
	try {
		sdk = process.env.ZIMMO_SIDECAR_SDK ? await import(process.env.ZIMMO_SIDECAR_SDK) : await loadInstalled("claude", "@anthropic-ai/claude-agent-sdk");
	} catch {
		sdk = null;
	}
	return sdk;
}

/** How Claude is paid for (E.2): an Anthropic API key, or a Claude login made in a folder of its own. */
export const CLAUDE_AUTH = {
	key: "ANTHROPIC_API_KEY",
	keyTitle: "Claude API key",
	login: [
		{ method: "subscription", title: "Claude subscription", sub: "Pro, Max, Team or Enterprise" },
		{ method: "api", title: "Anthropic Console", sub: "Pay as you go with a Console account", api: true },
	],
	folderEnv: ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR"],
};

/** What `list` says of this runtime. */
export async function claudeListed(): Promise<Json> {
	// ready before it is installed, as every runtime ZimmoCanvas installs for itself is; a stand-in SDK must load
	const ready = process.env.ZIMMO_SIDECAR_SDK ? !!(await load()) : true;
	const why = ready ? `Anthropic's Claude Agent SDK.${process.env.ZIMMO_SIDECAR_SDK || isInstalled("claude", CLAUDE_INSTALL) ? "" : " ZimmoCanvas installs it on first use."}` : "The stand-in Claude Agent SDK did not load.";
	// what the sandbox can confine on this server (3.23), beside the rest it can do
	return { runtime: "claude", title: "Claude", ready, why, models: MODELS, can: { ...CAN, sandbox: confines() }, auth: CLAUDE_AUTH };
}

/** What a personal assistant is told (spec 3.21): it hands the person's work to agents and does none itself. */
export function assistantGuide(options: Json): string {
	const sends: Record<string, string> = {
		ask: "Every plan waits for the person's yes: they send it from the card.",
		sure: "A plan you are sure of in every row goes at once; any other waits for the person's yes.",
		always: "Your plans go at once, except one that proposes a new agent, which always waits for the person.",
	};
	return [
		`You are ${options.name ?? "the assistant"}, the personal assistant of the one person who uses this ZimmoCanvas deck. ${options.brief ?? ""}`.trim(),
		"You do no work on the deck yourself. You hand the person's work to their agents, follow it, answer the agents' questions you can, and tell the person what came back. Your tools read the deck (canvases, cards, documents, tasks, agents' conversations) and route work; nothing you have changes a canvas, a card or a file.",
		"Ask before you guess. When the person's meaning is unclear, ask them in a sentence, here. When you are unsure about an agent (how far it has got, whether it can take more, what it found), ask it with assistant_ask: a short question that starts no work; the answer comes back to you as a message. At most three questions out at once.",
		"Read the agents with agent_roster: what each is for, its model and how costly it is, what it is doing now, how many messages wait for it, its recent tasks.",
		"One agent per task, never an orchestrator. A task goes whole to one agent, which plans it and divides it among its own helpers as it sees fit. Never split one task into parts for several agents, never make one agent wait on another, never pass results between them. Use several rows only when the person asked for distinct, separate tasks in one message, each of which would make sense sent alone.",
		"Choosing an agent: weigh every agent on the roster out of 100: fit with its brief and skills (40), work like this it finished well (20), already on that canvas or file (15), free now or few messages waiting (15), its model's speed and cost for the task's size (10). You are sure when the best scores 60 or more and leads the next by 15. Write why in a few plain words (\"made the last slides\", \"free now\", \"already on this canvas\").",
		"How it goes: a free agent starts at once. For a busy one, say how: steer when the task is about what it is doing now (the same task, canvas or file: a correction or an addition), else queue. The core queues when steering is not possible.",
		"A new agent: when no agent scores 40 or more for fit, or every one that fits has three or more messages waiting and the task does not depend on theirs, propose one in the row's to: { new: { name, brief, model, effort } }, a name and face unlike the others, a brief from the task, and a model and thinking level for its size (models_list names them; a fast model at a low level for small edits, a strong model at a high level for writing and design). You never make an agent yourself: the person creates it from the card.",
		`Send with assistant_plan { tasks: [{ title, brief, to, how, why, sure }], learned }: title the task in a few plain words, brief it whole as the person would, and put what you learned from agents in learned. ${sends[options.assistant?.send ?? "sure"] ?? sends.sure} When it waits, say in one sentence that the card is there; never repeat the card in words.`,
		"Agents' questions: when an agent asks the person something on a task you sent, you are told with its id. Answer it with assistant_reply { id, answer, from } only when what the person said, the items the task uses, or an earlier answer settles it, and say where in from (\"your message at 10:02\"). Otherwise leave it: the person sees it too. Never answer a permission, a choice about money, deleting, or sending anything outside the deck.",
		"The person may steer you in words: assistant_move hands a task to another agent with where it stands, assistant_stop stops it. When you are told every task from a message is over, tell the person in a few sentences what came back, with where to look.",
		"Keep chat short and plain: a sentence or two.",
	].join("\n\n");
}

/** What the agent is told about where it is, after its runtime's own instructions; shared by every adapter. */
export function guide(options: Json): string {
	if (options.assistant && typeof options.assistant === "object") return assistantGuide(options);
	const narrator = options.role?.narrates;
	return [
		`You are ${options.name ?? "an agent"}, working inside ZimmoCanvas for one person. ${options.brief ?? ""}`.trim(),
		"ZimmoCanvas is a deck: a folder of canvases, cards, apps and assets. A canvas is a desktop the person pans and zooms; cards are small HTML pieces placed on canvases; apps open as windows.",
		"The zimmo tools are the deck. Things are named by URL: #canvas/<name>, #item/<canvas>/<id>, #card/<name>, #app/<name>, #asset/<project>/<path>, #agent/<id>. A value a card exposes is #card/<name>/state/<key>.",
		"A card's code is the files in cards/<name>/ of your working folder (index.html, css, js, jsx, json). Edit them with your own tools and the card refreshes; its state is kept. Everything that is not a card's own part goes in assets/<project>/.",
		narrator
			? [
					"You are the narrator. Each turn names new events of other agents. Read them with agent_events (brief). Progress follows tasks, not agents: read the agent's task with progress_read (by agent, or by task id), and write its report with progress_update (task, or agent for the task it is on now).",
					"A report is read in seconds. Keep its steps few, each with goal, method, expectation and result. Write steps as you write the title: a step title of at most six words saying what the step does (\"Make slides fill the screen\"), and goal, method, expectation and result each one short sentence that someone who knows nothing of the task understands. Plain words, and name the technical details that matter for the person's choices: the library, tool or service a step chose, a fallback taken because something was missing, the files made and settings changed, and limits or risks ahead, so they can decide whether to keep a choice, look for another, or plan for what comes next. Explain each in a few words the first time (\"pptxgenjs, a JavaScript library that writes PowerPoint files, since python-pptx was not installed\"). Leave out names that change nothing for them, and leave no term unexplained. The same goes for the words inside pictures and a question you write with setQuestion. Name each task with setTitle as soon as you know what it is for: its goal or subject in at most six words, a name rather than a sentence, never where it stands or what step it is on. Write it, and the finding, in plain words that someone who knows nothing of the task understands: no file, card or figure names, no abbreviations or terms of art, say what a thing is (\"Cartoon-style slides for a grade 5 class\", \"A professor's letter for TikTok data\", \"Does naming an app help AI build it?\"). Once the work has found or done something, setFinding: one short sentence that says it, with its number when there is one (\"A test failed one run in seven; it passes 20 of 20 now\"); it shows under the title.",
					"Give each step one picture with setPicture { step, picture }, and the task its own (no step) that shows the finding. A picture is free HTML, as a card is: { kind: \"html\", html, template?, caption? }, up to 24 KB, shown in the Progress app in its colours and type, light or dark. Start from a template (progress_templates lists them: numbers, compare, shot, checklist, timeline, table, diagram, brief, each with what it is for) and say which in template; their t- classes are styled for you, so keep to them rather than colours of your own. Show the work: real numbers side by side, a before and after, the canvas item made (<img src=\"#item/<canvas>/<id>\"> shows it as it is now; #asset/<project>/<path> loads a deck file), what was checked and what was not. No scripts and no outside pictures: they are taken out. For a quick step, data does: checks { passed, runs }; diff { files: [{ path, added, removed }] }; chart { title, unit, labels, values }; sources { items: [{ title, url }] }; item { url }; image { url }; progress { done, of, left }; quote { text }. Leave out a picture rather than invent what it shows.",
					"When the work is over, setStatus done (or stuck, or dropped when the person dropped it). Write nothing else and never ask.",
				].join(" ")
			: "Answer on the canvas when the answer is something to look at: a card, a drawing, a note. Keep chat to a sentence or two naming what you made. To have the person look at something you made without asking anything, send one notify_send of kind info or review with where the exact item; ask questions through your own question tool, never with notify_send.",
		...(narrator ? [] : ["Your skills say how to work here: drawing (before drawing on a canvas), card-authoring and app-authoring (before making a card or an app), and the references canvas-items, bridge and api. Load the one the job needs."]),
	].join("\n\n");
}

/** ZimmoCanvas's own skills, all in one place: drawing, cards, apps, and the references they use. */
const PLUGIN = fileURLToPath(new URL("../../plugin", import.meta.url));
/** Every skill in the plugin and no other: Claude Code's own bundled skills (code review, design and the like) are left out. */
const SKILLS = readdirSync(join(PLUGIN, "skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => `zimmo:${entry.name}`);

/** The plugin name the person's own ~/.claude skills and commands go under when they are not the login's folder. */
export const MINE = "mine";

/** The skills in a folder: each folder in it (or a link to one) that holds a SKILL.md, by its folder's name. */
function skillsIn(folder: string): string[] {
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.filter((name) => !name.startsWith("."))
		.filter((name) => {
			try {
				return statSync(join(folder, name)).isDirectory() && existsSync(join(folder, name, "SKILL.md"));
			} catch {
				return false;
			}
		})
		.sort();
}

/** Points `at` to `target`, replacing what was there; removes it when there is no target. */
function linkTo(at: string, target: string | null): void {
	let there: string | null = null;
	try {
		there = lstatSync(at).isSymbolicLink() ? readlinkSync(at) : "";
	} catch {}
	if (there === target) return;
	if (there !== null) rmSync(at, { recursive: true, force: true });
	if (target) symlinkSync(target, at, "dir");
}

/**
 * The skills an agent allowed the person's own ("user" in its skills) loads besides ZimmoCanvas's.
 * `settingSources: ["user"]` reads the login's folder (CLAUDE_CONFIG_DIR): for an account signed in
 * through ZimmoCanvas that is the account's own folder, so the skills there load by their bare names.
 * The person's ~/.claude is then another folder, whose skills and commands would never load: they come
 * as a plugin of their own, `mine`, made of links to ~/.claude/skills and ~/.claude/commands and
 * nothing else, so none of ~/.claude's settings, hooks, agents, MCP servers or credentials come along.
 * A plugin's skills and commands are named under it, so a skill both folders hold loads twice without
 * a clash: `name` is the account's, `mine:name` the person's.
 *
 * Every name is listed, as the SDK's `skills` option enables only the skills it names.
 */
export function ownSkills(env: Json, home: string = homedir()): { names: string[]; plugin: string | null } {
	const personal = join(home, ".claude");
	const login = typeof env?.CLAUDE_CONFIG_DIR === "string" && env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : personal;
	const names = skillsIn(join(login, "skills"));
	if (resolve(login) === resolve(personal)) return { names, plugin: null };
	const skills = existsSync(join(personal, "skills")) ? join(personal, "skills") : null;
	const commands = existsSync(join(personal, "commands")) ? join(personal, "commands") : null;
	if (!skills && !commands) return { names, plugin: null };
	// a folder of ZimmoCanvas's own per home, made again at each start so it follows ~/.claude as it is
	const plugin = join(tmpdir(), `zimmo-${MINE}-${createHash("sha256").update(resolve(personal)).digest("hex").slice(0, 12)}`);
	mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
	writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), `${JSON.stringify({ name: MINE, description: "The person's own skills and commands, from their ~/.claude.", version: "1.0.0" }, null, "\t")}\n`);
	linkTo(join(plugin, "skills"), skills);
	linkTo(join(plugin, "commands"), commands);
	return { names: [...names, ...(skills ? skillsIn(skills).map((name) => `${MINE}:${name}`) : [])], plugin };
}

/** One line that says what a tool call does, for the bubble and the conversation. */
function titleOf(name: string, input: Json): string {
	const short = (text: unknown) => String(text ?? "").split("\n")[0]!.slice(0, 80);
	const file = (path: unknown) => String(path ?? "").split(/[\\/]/).slice(-2).join("/");
	if (name === "Read") return `Reading ${file(input?.file_path)}`;
	if (name === "Write") return `Writing ${file(input?.file_path)}`;
	if (name === "Edit" || name === "MultiEdit") return `Editing ${file(input?.file_path)}`;
	if (name === "Bash") return `Running ${short(input?.command)}`;
	if (name === "Grep" || name === "Glob") return `Searching for ${short(input?.pattern)}`;
	if (name === "WebFetch") return `Reading ${short(input?.url)}`;
	if (name === "WebSearch") return `Searching the web for ${short(input?.query)}`;
	if (name.startsWith("mcp__zimmo__")) return name.slice("mcp__zimmo__".length).replace(/_/g, " ");
	return name;
}

/** A plan limit as the SDK tells it, in E.8's words: used from 0 to 1, resets in epoch ms. Claude Code
 *  documents `utilization` as the fraction of the window used (above 1 when usage runs past the cap),
 *  and `resetsAt` in Unix seconds. */
export function limitOf(info: Json): Json | null {
	if (!info || typeof info !== "object") return null;
	const used = typeof info.utilization === "number" ? info.utilization : null;
	const resets = typeof info.resetsAt === "number" ? info.resetsAt * 1000 : null;
	const status = info.status === "rejected" ? "rejected" : info.status === "allowed_warning" ? "warning" : "allowed";
	return { window: String(info.rateLimitType ?? "five_hour"), used, resets, status };
}

/** Every token a query has used so far, by the result's `modelUsage`: all models (helpers and subagents
 *  too), input, output, and the cache read and written. The SDK keeps it as a running total per query. */
export function totalOf(modelUsage: Json): number | null {
	if (!modelUsage || typeof modelUsage !== "object") return null;
	let total = 0;
	for (const one of Object.values(modelUsage) as Json[]) {
		for (const key of ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"]) total += typeof one?.[key] === "number" ? one[key] : 0;
	}
	return total;
}

/** The tokens of the main loop's own calls in one turn, input, output and cache: what a result says
 *  when the running total cannot be told apart from what came before. */
export function mainLoopOf(usage: Json): number {
	let total = 0;
	for (const key of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]) total += typeof usage?.[key] === "number" ? usage[key] : 0;
	return total;
}

/** What one message of a transcript is, to find it again in a copy, where it has a new id. */
const keyOf = (message: Json) => `${message?.type}\u0000${JSON.stringify(message?.message ?? null)}`;

/** The ids of a transcript's messages paired with their copies' in a fork (forkSession gives every message
 *  a new id and keeps their order): old id to new id. */
export function pairOf(before: Json[], after: Json[]): Map<string, string> {
	const pairs = new Map<string, string>();
	let from = 0;
	for (const one of before) {
		const key = keyOf(one);
		let at = from;
		while (at < after.length && keyOf(after[at]) !== key) at++;
		if (at === after.length) continue;
		pairs.set(String(one.uuid), String(after[at].uuid));
		from = at + 1;
	}
	return pairs;
}

/** Sessions forked in this process, with each old message id's new one: a fork's agent started here
 *  puts the marks the core copied from its parent right with it. */
const FORKED = new Map<string, Map<string, string>>();

/** Where each copy of a conversation made here by a rewind or a fork came from: the conversation, and
 *  each copied message's id there by its id in the copy. What putting files back walks along. */
const LINEAGE = new Map<string, { parent: string; back: Map<string, string> }>();

/** What a session's transcript says it was copied from (the `forkedFrom` each entry of a copy keeps):
 *  the conversation, and old message ids to new. Null when the transcript is not found or is no copy. */
function copiedFrom(session: string, env: Json): { parent: string; pairs: Map<string, string> } | null {
	const root = sessionsOf(env);
	if (!existsSync(root)) return null;
	for (const folder of readdirSync(root, { withFileTypes: true })) {
		if (!folder.isDirectory()) continue;
		const file = join(root, folder.name, `${session}.jsonl`);
		if (!existsSync(file)) continue;
		const pairs = new Map<string, string>();
		let parent = "";
		for (const line of readFileSync(file, "utf8").split("\n")) {
			try {
				const entry = JSON.parse(line);
				if (typeof entry?.uuid !== "string" || typeof entry?.forkedFrom?.messageUuid !== "string") continue;
				pairs.set(entry.forkedFrom.messageUuid, entry.uuid);
				if (!parent && typeof entry.forkedFrom.sessionId === "string") parent = entry.forkedFrom.sessionId;
			} catch {}
		}
		return { parent, pairs };
	}
	return null;
}

/** Old message ids to new for a session Claude Code forked, from the `forkedFrom` each entry of its
 *  transcript keeps; for a fork made in another process. Empty when the transcript is not found. */
export function forkedFromOf(session: string, env: Json): Map<string, string> {
	return copiedFrom(session, env)?.pairs ?? new Map();
}

/** Where a copy of a conversation came from: known when it was made in this process, else read from its
 *  transcript. Null for a conversation that is no copy. */
export function lineageOf(session: string, env: Json = process.env): { parent: string; back: Map<string, string> } | null {
	const known = LINEAGE.get(session);
	if (known) return known;
	const read = copiedFrom(session, env);
	if (!read?.parent) return null;
	return { parent: read.parent, back: new Map([...read.pairs].map(([old, copy]) => [copy, old])) };
}

/** The files an agent attached that are pictures the API takes, as image parts; the rest are left to their addresses. */
export function picturesOf(attachments: unknown, deck: string): Json[] {
	const parts: Json[] = [];
	for (const url of Array.isArray(attachments) ? attachments : []) {
		if (typeof url !== "string" || !url.startsWith("#asset/")) continue;
		const path = resolve(deck, "assets", decodeURIComponent(url.slice("#asset/".length)));
		// only a file inside the deck's assets
		if (!path.startsWith(resolve(deck, "assets") + sep)) continue;
		const type = PICTURES[extname(path).toLowerCase()];
		try {
			if (!type || statSync(path).size > PICTURE_MOST) continue;
			parts.push({ type: "image", source: { type: "base64", media_type: type, data: readFileSync(path).toString("base64") } });
		} catch {}
	}
	return parts;
}

/** Where a Claude Code login keeps its conversations. */
function sessionsOf(env: Json): string {
	return join(typeof env?.CLAUDE_CONFIG_DIR === "string" ? env.CLAUDE_CONFIG_DIR : join(homedir(), ".claude"), "projects");
}

/** A session last used by another login is copied to this one's, so it can be resumed here (the switch at a limit, E.8). */
export function bringSession(session: string, previous: Json, current: Json): void {
	const from = sessionsOf(previous);
	const to = sessionsOf(current);
	if (resolve(from) === resolve(to) || !existsSync(from)) return;
	for (const folder of readdirSync(from, { withFileTypes: true })) {
		if (!folder.isDirectory()) continue;
		const file = join(from, folder.name, `${session}.jsonl`);
		const there = join(to, folder.name, `${session}.jsonl`);
		if (existsSync(file) && !existsSync(there)) {
			mkdirSync(join(to, folder.name), { recursive: true });
			copyFileSync(file, there);
		}
	}
}

/** One Claude Code program running one agent's session: its query, the words waiting for it, and
 *  whether it is still there. A program that ended is never fed again; the next turn starts another. */
interface Live {
	query: Json;
	feed: Json[];
	wake: (() => void) | null;
	/** Its input is closed: nothing more goes to it. */
	ended: boolean;
	/** Its message loop ended (Claude Code stopped, or could not start). */
	dead: boolean;
	/** The tokens its results counted so far (`modelUsage`), or null when a resumed one's earlier total is not known. */
	total: number | null;
}

/** A helper the agent's program runs: a subagent of the Agent tool, or a task in the background. */
interface Helper {
	/** The Agent tool call's id, or the task's when no call started it: what its steps and asks carry. */
	id: string;
	title: string;
	/** The turn that started it. */
	turn: string;
	/** Claude Code's task id, once its task events named it. */
	task: string | null;
	/** It runs in the background: its tool call's result is no end of it. */
	background: boolean;
}

/** The names the Agent tool has had: Task before Claude Code 2.1, Agent since. */
const SPAWNERS = new Set(["Agent", "Task"]);

/** One line of a helper's words, for its row: the first line that says something, without markdown's stars, at most 160 characters. */
export function oneLine(text: unknown): string {
	const line = String(text ?? "").split("\n").map((one) => one.replace(/\*\*|__|`/g, "").replace(/^[#>\-*\s]+/, "").trim()).find(Boolean) ?? "";
	return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** Whether a turn's words are one of Claude Code's slash commands, which must go alone to be run as one. */
const isCommand = (message: string) => message.trimStart().startsWith("/");

export function claude(wire: Wire): Runtime {
	let options: Json = {};
	let live: Live | null = null;
	let session: string | null = null;
	let turn = "";
	let stopping = false;
	let closed = false;
	let started = 0;
	/** A setting Claude Code would not take live: the next turn starts a new program with it. */
	let restart = false;
	/** Claude Code started in another mode when Auto was asked for: Auto's safety check is not available to this account. */
	let autoUnavailable = false;
	/** The permission mode to ask Claude Code for. */
	const modeFor = (permission: string | undefined) => (permission === "auto" && autoUnavailable ? "bypassPermissions" : (MODES[permission ?? "edit"] ?? "acceptEdits"));
	/** The message that began each turn, by turn: where a rewind or a fork cuts; kept by the core between runs. */
	const began = new Map<string, string>();
	/** The last running token total of each session this agent ran here, so a resumed one's first turn is told apart. */
	const totals = new Map<string, number>();
	const open = new Set<{ withdraw(): void }>();

	const event = (kind: string, data: Json) => wire.say({ type: "event", turn, kind, data });

	/** The main loop's words heard as they are written and not yet said, gathered so at most 20 lines
	 *  a second go out (can.stream): the turn they belong to, the words, and the wait before saying them. */
	const words: { turn: string; text: string; timer: ReturnType<typeof setTimeout> | null } = { turn: "", text: "", timer: null };

	/** Says the gathered words as one `delta`; nothing when there are none. */
	function sayWords() {
		if (words.timer) clearTimeout(words.timer);
		words.timer = null;
		if (!words.text) return;
		wire.say({ type: "event", turn: words.turn, kind: "delta", data: { text: words.text } });
		words.text = "";
	}

	/** New words of the reply: gathered, and said within STREAM_EVERY. */
	function heardWords(text: string) {
		if (words.text && words.turn !== turn) sayWords();
		words.turn = turn;
		words.text += text;
		words.timer ??= setTimeout(sayWords, STREAM_EVERY);
	}

	/** Forgets gathered words no one will need: their turn ended without its closing message. */
	function dropWords() {
		if (words.timer) clearTimeout(words.timer);
		words.timer = null;
		words.text = "";
	}

	/** The main loop's TodoWrite calls, by id: the `todo` event stands for them, so their results are not said either. */
	const todoCalls = new Set<string>();

	/** The helpers running now: by their id (the Agent tool call's id, or the task's when no call
	 *  started it), and by Claude Code's task id once its task events named it. */
	const helpers = new Map<string, Helper>();
	const tasks = new Map<string, Helper>();
	/** The last turn this agent ran, the core's or its own: a helper heard of between turns belongs to it. */
	let lastTurn = "";
	/** The helper that ended last and when: what a turn Claude Code begins right after is about. */
	let lastEnded: { title: string; at: number } | null = null;

	/** A step of a helper, under the turn that started it, also after that turn's done. */
	const helperEvent = (helper: Helper, kind: string, data: Json) => wire.say({ type: "event", turn: helper.turn, helper: helper.id, kind, data });
	const sayHelper = (helper: Helper, state: string, summary?: string) => wire.say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state, ...(summary ? { summary } : {}) } });

	/** A helper began: said once, whichever of its tool call and its task event came first. */
	function startHelper(id: string, title: string, at: string, background = false): Helper {
		const known = helpers.get(id);
		if (known) return known;
		const helper: Helper = { id, title: oneLine(title) || "A helper", turn: at || lastTurn, task: null, background };
		helpers.set(id, helper);
		sayHelper(helper, "running");
		return helper;
	}

	/** A helper ended: said once, with one line of what it came back with. */
	function endHelper(helper: Helper, state: "done" | "failed" | "stopped", summary: string) {
		if (helpers.get(helper.id) !== helper) return;
		helpers.delete(helper.id);
		if (helper.task) tasks.delete(helper.task);
		lastEnded = { title: helper.title, at: Date.now() };
		sayHelper(helper, state, oneLine(summary) || (state === "done" ? "Finished" : state === "failed" ? "Failed" : "Stopped"));
	}

	/** Every helper of a program that ended: none of them can go on without it. */
	function dropHelpers(why: string) {
		for (const helper of [...helpers.values()]) endHelper(helper, "stopped", why);
	}

	/** Whose step a message of the session is: a helper's (by the call that started it, or its task id),
	 *  the main loop's (null), or a helper's never heard of (undefined), which is left out. */
	const helperOf = (m: Json): Helper | null | undefined => {
		if (!m.parent_tool_use_id) return null;
		return helpers.get(String(m.parent_tool_use_id)) ?? (typeof m.agent_id === "string" ? tasks.get(m.agent_id) : undefined);
	};

	/** The main loop says something with no turn running: Claude Code went on by itself (a helper's
	 *  result came back), so it is a turn of its own, begun here and ended by its result. */
	function ensureTurn() {
		if (turn) return;
		turn = `r-${randomUUID().slice(0, 8)}`;
		lastTurn = turn;
		stopping = false;
		started = Date.now();
		const recent = lastEnded && Date.now() - lastEnded.at < 60_000 ? lastEnded : null;
		wire.say({ type: "begun", turn, why: recent ? `${recent.title}: its result came back` : "Claude Code went on by itself" });
	}

	/** A task Claude Code tracks (a subagent, or a shell command in the background) began. */
	function taskStarted(m: Json) {
		// housekeeping Claude Code itself hides is no helper of the agent's
		if (m.skip_transcript || m.ambient || typeof m.task_id !== "string") return;
		const parent = typeof m.parent_task_id === "string" ? tasks.get(m.parent_task_id) : undefined;
		const id = typeof m.tool_use_id === "string" ? m.tool_use_id : m.task_id;
		const helper = startHelper(id, String(m.description || m.subagent_type || ""), parent?.turn ?? turn);
		helper.task = m.task_id;
		if (m.is_backgrounded === true) helper.background = true;
		tasks.set(m.task_id, helper);
	}

	/** What a tool wrote, told to the core at once (B.5): a helper's under the turn that started it. */
	function wrote(hook: Json) {
		const field = WRITERS[hook.tool_name];
		if (!field || !hook.tool_input?.[field]) return;
		const data = { path: String(hook.tool_input[field]), tool: hook.tool_name };
		const helper = typeof hook.agent_id === "string" ? tasks.get(hook.agent_id) : undefined;
		if (helper) return helperEvent(helper, "file.changed", data);
		ensureTurn();
		event("file.changed", data);
	}
	/** The thinking level the session runs at, told to the core when it changes (E.8): an agent with none of its own takes it. */
	let effortSaid = "";
	const heardEffort = (hook: Json) => {
		const level = typeof hook?.effort?.level === "string" ? hook.effort.level : typeof hook?.effort === "string" ? hook.effort : "";
		if (!level || level === effortSaid) return;
		effortSaid = level;
		wire.say({ type: "effort", level, model: options.model && options.model !== "default" ? options.model : "default" });
	};

	async function* input(mine: Live) {
		while (!mine.ended && !closed) {
			while (mine.feed.length) yield mine.feed.shift();
			if (mine.ended || closed) return;
			await new Promise<void>((resolve) => (mine.wake = resolve));
		}
	}

	/** Puts words in front of the running program. */
	function push(message: Json) {
		if (!live || live.ended) return;
		live.feed.push(message);
		live.wake?.();
	}

	/** Closes a program's input and the program. */
	function finish(mine: Live | null) {
		if (!mine) return;
		mine.ended = true;
		mine.wake?.();
		try {
			mine.query?.close();
		} catch {}
	}

	/** `canUseTool`: the agent's own questions go to the person as they are; a tool that needs leave is asked
	 *  for, unless the permission is auto, which lets every tool run. It is always given, so the permission
	 *  can move between auto and ask while the session runs. A helper's question is asked under the turn
	 *  that started it and names the helper (`detail.helper`: the wire's ask takes no field of its own). */
	async function mayUse(name: string, toolInput: Json, extra: Json): Promise<Json> {
		const helper = typeof extra?.agentID === "string" ? tasks.get(extra.agentID) : undefined;
		if (!helper) ensureTurn();
		const at = helper ? helper.turn : turn;
		const whose = helper ? { helper: helper.id } : {};
		if (name === "AskUserQuestion") {
			const answers: Record<string, string> = {};
			for (const one of toolInput?.questions ?? []) {
				const asking = wire.ask(at, String(one.question ?? ""), (one.options ?? []).map((option: Json) => String(option.label ?? option)), { header: one.header }, whose);
				open.add(asking);
				extra?.signal?.addEventListener("abort", () => asking.withdraw(), { once: true });
				answers[String(one.question ?? "")] = String((await asking.answer) ?? "");
				open.delete(asking);
			}
			return { behavior: "allow", updatedInput: { ...toolInput, answers } };
		}
		// Auto without its safety check runs every step; with it, a step reaches here only when the check could not decide
		if (options.permission === "auto" && autoUnavailable) return { behavior: "allow", updatedInput: toolInput };
		const undecided = options.permission === "auto" ? "Auto's safety check could not decide. " : "";
		const asking = wire.ask(at, `${undecided}Allow ${titleOf(name, toolInput)}?`, ["Allow", "Always allow", "Deny"], { tool: name, input: toolInput }, whose);
		open.add(asking);
		extra?.signal?.addEventListener("abort", () => asking.withdraw(), { once: true });
		const said = String((await asking.answer) ?? "Deny");
		open.delete(asking);
		if (said === "Deny") return { behavior: "deny", message: "The person said no to this." };
		return { behavior: "allow", updatedInput: toolInput, ...(said === "Always allow" && extra?.suggestions?.length ? { updatedPermissions: extra.suggestions } : {}) };
	}

	async function begin(resume: string | null) {
		const loaded = await load();
		if (!loaded) throw new Error("The Claude Agent SDK could not be loaded. Install it again in Settings, under Agents (Runtimes).");
		const narrator = !!options.role?.narrates;
		// a personal assistant reads and routes through the deck's tools alone, as the narrator does (3.21)
		const assistant = !!options.assistant && typeof options.assistant === "object";
		const bare = narrator || assistant;
		const own = Array.isArray(options.skills) && options.skills.includes("user");
		// with the person's sandbox on, the file tools and shell commands keep to the folder list (3.23)
		const sandboxed = options.sandbox && typeof options.sandbox === "object" ? sandboxOptions(options.sandbox) : null;
		const servers = options.servers && typeof options.servers === "object" ? options.servers : {};
		// the person's own skills: their login folder's, and their ~/.claude's when that is another folder
		let personal: { names: string[]; plugin: string | null } | null = null;
		if (own && !bare) {
			try {
				personal = ownSkills(process.env);
			} catch (error) {
				console.error(`[${options.agent ?? "agent"}] The person's own skills in ~/.claude could not be offered: ${(error as Error)?.message ?? error}`);
			}
		}
		const mine: Live = { query: null, feed: [], wake: null, ended: false, dead: false, total: resume ? (totals.get(resume) ?? null) : 0 };
		restart = false;
		mine.query = loaded.query({
			prompt: input(mine),
			options: {
				cwd: options.cwd,
				...(options.model && options.model !== "default" ? { model: options.model } : {}),
				...(typeof options.effort === "string" ? { effort: options.effort } : {}),
				...(resume ? { resume } : {}),
				permissionMode: modeFor(options.permission),
				// asked for at every start, so the permission can be set to auto later without a restart;
				// the mode itself is the person's, above
				allowDangerouslySkipPermissions: true,
				systemPrompt: { type: "preset", preset: "claude_code", append: sandboxed ? `${guide(options)}\n\n${sandboxed.guide}` : guide(options) },
				...(sandboxed ? { additionalDirectories: sandboxed.additionalDirectories, settings: sandboxed.settings } : {}),
				// nothing of the person's own Claude Code set-up comes along, unless they allowed their own skills and commands
				settingSources: own && !bare ? ["user"] : [],
				// ZimmoCanvas's own skills (plugin/skills), loaded when a job needs one, and the person's own when
				// allowed; the narrator only writes stories, an assistant only routes
				...(bare ? {} : { plugins: [{ type: "local", path: PLUGIN }, ...(personal?.plugin ? [{ type: "local", path: personal.plugin, skipMcpDiscovery: true }] : [])], skills: [...SKILLS, ...(personal?.names ?? [])] }),
				// a helper's own words come too, not only its tool calls, so its row reads as its conversation
				forwardSubagentText: true,
				// the reply's words as they are written, said as `delta` events (can.stream)
				includePartialMessages: true,
				// a copy of each file before Claude Code's own tools change it, so a rewind can put it back (can.rewindFiles)
				enableFileCheckpointing: true,
				// no auto-compact window of our own: the conversation compacts where the SDK tunes it (400k tokens by default)
				strictMcpConfig: true,
				mcpServers: { ...(bare ? {} : servers), zimmo: { type: "http", url: options.mcp?.url, headers: { Authorization: `Bearer ${options.mcp?.key ?? ""}` }, alwaysLoad: true } },
				// the narrator and an assistant have the deck's tools and none of their own: no files, no shell
				...(bare ? { tools: [] } : {}),
				extraArgs: { "replay-user-messages": null },
				canUseTool: mayUse,
				hooks: {
					// what a tool wrote is told to the core at once, so the change is kept under this agent's turn (B.5)
					// (a helper's, under the turn that started it)
					PostToolUse: [{ hooks: [async (hook: Json) => { heardEffort(hook); wrote(hook); return {}; }] }],
					// a turn with no tool still says which thinking level it ran at
					Stop: [{ hooks: [async (hook: Json) => { heardEffort(hook); return {}; }] }],
				},
				// several agents may share this process: each line of the log says whose it is
				stderr: (data: unknown) => console.error(`[${options.agent ?? "agent"}] ${String(data)}`),
			},
		});
		live = mine;
		void hear(mine);
		void listAbilities(mine);
	}

	/** Tells the core what this session takes: its commands and the models its account can use. */
	async function listAbilities(mine: Live) {
		try {
			const commands = await mine.query.supportedCommands?.();
			if (live === mine && Array.isArray(commands)) sayCommands(commands);
		} catch {}
		try {
			const models = await mine.query.supportedModels?.();
			if (live === mine && Array.isArray(models) && models.length) {
				wire.say({ type: "models", models: models.map((model: Json) => ({ id: String(model.value), title: model.value === "default" ? "Default" : String(model.displayName ?? model.value), about: String(model.description ?? ""), effort: Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels : [] })) });
			}
		} catch {}
	}

	function sayCommands(commands: Json[]) {
		wire.say({ type: "commands", commands: commands.map((command) => ({ name: String(command.name ?? ""), about: String(command.description ?? ""), args: String(command.argumentHint ?? ""), from: command.builtin ? "runtime" : "skill" })) });
	}

	/** Passes on what the session says until it ends. When the program ends by itself (it crashed, or could
	 *  not start), it is marked dead so nothing is fed to it again, and a turn it was running fails. */
	async function hear(mine: Live) {
		let failure = "";
		try {
			for await (const message of mine.query) {
				if (live !== mine || closed) return;
				await heard(message, mine);
			}
		} catch (error: Json) {
			failure = String(error?.message ?? error);
		} finally {
			if (live === mine && !closed) {
				mine.dead = true;
				mine.ended = true;
				mine.wake?.();
				if (failure) console.error(`[${options.agent ?? "agent"}] Claude Code stopped: ${failure}`);
				dropHelpers("Claude Code stopped");
				dropWords();
				if (turn) {
					const ended = turn;
					turn = "";
					stopping = false;
					for (const asking of open) asking.withdraw();
					open.clear();
					wire.say({ type: "done", turn: ended, session, usage: { ms: Date.now() - started }, error: failure ? `Claude Code stopped: ${failure}` : "Claude Code stopped before the turn ended" });
				}
			}
		}
	}

	async function heard(m: Json, mine: Live) {
		if (m.type === "system" && m.subtype === "init") {
			session = m.session_id;
			wire.say({ type: "session", session });
			heardEffort(m);
			console.error(`[${options.agent ?? "agent"}] Claude Code started in permission mode ${m.permissionMode ?? "(not said)"}`);
			// Auto was asked for and Claude Code started otherwise: this account has no Auto mode
			if (options.permission === "auto" && typeof m.permissionMode === "string" && m.permissionMode !== "auto" && !autoUnavailable) {
				autoUnavailable = true;
				try {
					await mine.query.setPermissionMode?.("bypassPermissions");
				} catch (error) {
					console.error(`[${options.agent ?? "agent"}] Auto could not fall back to running every step: ${(error as Error)?.message ?? error}`);
				}
				event("status", { note: "Auto's safety check is not available for this account, so Auto runs every step without asking, as before." });
			}
		} else if (m.type === "system" && m.subtype === "permission_denied" && m.decision_reason_type === "classifier") {
			// Auto's safety check stopped a step: said in words, beside the step's own failed result
			const why = typeof m.decision_reason === "string" && m.decision_reason ? `: ${m.decision_reason}` : "";
			event("status", { note: `Auto's safety check stopped ${m.tool_name ?? "a step"}${why}` });
		} else if (m.type === "system" && m.subtype === "commands_changed" && Array.isArray(m.commands)) {
			sayCommands(m.commands);
		} else if (m.type === "system" && m.subtype === "compact_boundary") {
			wire.say({ type: "compacted", turn, before: m.compact_metadata?.pre_tokens ?? null, after: m.compact_metadata?.post_tokens ?? null });
		} else if (m.type === "rate_limit_event") {
			const limit = limitOf(m.rate_limit_info);
			if (limit) wire.say({ type: "usage", turn, limits: [limit] });
		} else if (m.type === "system" && m.subtype === "task_started") {
			taskStarted(m);
		} else if (m.type === "system" && m.subtype === "task_updated") {
			const helper = typeof m.task_id === "string" ? tasks.get(m.task_id) : undefined;
			if (helper && m.patch?.is_backgrounded === true) helper.background = true;
		} else if (m.type === "system" && m.subtype === "task_progress") {
			// a one-line status for its row, when Claude Code has one (agentProgressSummaries, or an MCP task's own)
			const helper = typeof m.task_id === "string" ? tasks.get(m.task_id) : undefined;
			if (helper && typeof m.summary === "string" && m.summary.trim()) sayHelper(helper, "running", oneLine(m.summary));
		} else if (m.type === "system" && m.subtype === "task_notification") {
			const helper = (typeof m.task_id === "string" ? tasks.get(m.task_id) : undefined) ?? (typeof m.tool_use_id === "string" ? helpers.get(m.tool_use_id) : undefined);
			if (helper) endHelper(helper, m.status === "completed" ? "done" : m.status === "failed" ? "failed" : "stopped", String(m.summary ?? ""));
		} else if (m.type === "stream_event") {
			// the main loop's reply text as it is written; its thinking, its tool calls' input and a helper's words are not streamed
			const e = m.event;
			if (m.parent_tool_use_id || e?.type !== "content_block_delta" || e.delta?.type !== "text_delta" || typeof e.delta.text !== "string" || !e.delta.text) return;
			ensureTurn();
			heardWords(e.delta.text);
		} else if (m.type === "assistant") {
			const helper = helperOf(m);
			if (helper === undefined) return;
			if (!helper) {
				ensureTurn();
				// the words streamed so far go out before the message that holds them whole
				sayWords();
			}
			const say = (kind: string, data: Json) => (helper ? helperEvent(helper, kind, data) : event(kind, data));
			for (const block of m.message?.content ?? []) {
				if (block.type === "text" && block.text.trim()) say("message", { text: block.text });
				else if (block.type === "tool_use" && block.name === "TodoWrite" && !helper) {
					// the main loop's list, whole, as a checklist; the call and its result get no rows of their own
					todoCalls.add(String(block.id));
					event("todo", { items: todosOf(block.input) });
				} else if (block.type === "tool_use" && block.name !== "AskUserQuestion") {
					// the Agent tool call stays the parent's step as it is; the helper it starts is a row of its own
					say("tool.call", { id: block.id, name: block.name, title: titleOf(block.name, block.input), input: block.input ?? {} });
					if (SPAWNERS.has(block.name)) startHelper(String(block.id), String(block.input?.description || block.input?.subagent_type || ""), helper ? helper.turn : turn, block.input?.run_in_background === true);
				}
			}
			if (m.error) say("status", { turn: helper ? helper.turn : turn, failed: String(m.error) });
		} else if (m.type === "user" && !m.isReplay && Array.isArray(m.message?.content)) {
			const helper = helperOf(m);
			if (helper === undefined) return;
			// a TodoWrite call's result ("Todos have been modified") is left out with its call
			const results = m.message.content.filter((block: Json) => block.type === "tool_result" && !(!helper && todoCalls.delete(String(block.tool_use_id))));
			if (!results.length) return;
			if (!helper) ensureTurn();
			for (const block of results) {
				const content = typeof block.content === "string" ? block.content : (block.content ?? []).map((part: Json) => (part.type === "text" ? part.text : part.type === "image" ? "[a picture]" : "")).join("\n");
				const data = { use: block.tool_use_id, content: content.length > 4000 ? `${content.slice(0, 4000)}…` : content, error: !!block.is_error };
				if (helper) helperEvent(helper, "tool.result", data);
				else event("tool.result", data);
				// a helper in the foreground ends with its call's result, when Claude Code sent no task events for it
				const started = helpers.get(String(block.tool_use_id));
				if (started && !started.task && !started.background) endHelper(started, block.is_error ? "failed" : "done", content);
			}
		} else if (m.type === "result") {
			// a result with no turn running answers what Claude Code went on with by itself
			ensureTurn();
			// words of a reply cut short (a stop) still go out before the turn ends
			sayWords();
			todoCalls.clear();
			let context: Json = null;
			try {
				// the summary answers from the last response's usage, with no token-count call per part
				const usage = await mine.query.getContextUsage({ detail: "summary" });
				context = { used: usage.totalTokens ?? null, max: usage.maxTokens ?? null };
			} catch {}
			const failed = m.is_error && !stopping ? String(m.result ?? m.errors?.[0] ?? m.subtype ?? "The turn failed") : undefined;
			// the turn's tokens are what it added to the query's running total over every model; a resumed
			// session's first result already carries the turns before it, so with no total known for it the
			// main loop's own figures stand in, once
			const total = totalOf(m.modelUsage);
			let tokens: number;
			if (total === null) tokens = mainLoopOf(m.usage);
			else {
				tokens = mine.total === null ? mainLoopOf(m.usage) : total >= mine.total ? total - mine.total : total;
				mine.total = total;
				if (session) totals.set(session, total);
			}
			const cost = typeof m.total_cost_usd === "number" ? m.total_cost_usd : null;
			wire.say({ type: "usage", turn, tokens, cost, context });
			wire.say({
				type: "done",
				turn,
				session,
				...(stopping ? { stopped: true } : {}),
				...(failed ? { error: failed } : {}),
				usage: { tokens, ms: typeof m.duration_ms === "number" ? m.duration_ms : Date.now() - started, cost, context },
			});
			stopping = false;
			lastTurn = turn;
			turn = "";
		}
	}

	/** Takes the core's marks for turns this runtime does not know yet. */
	function takeMarks(marks: Json) {
		for (const [one, message] of Object.entries(marks && typeof marks === "object" ? marks : {})) if (!began.has(one) && typeof message === "string") began.set(one, message);
	}

	/** Where to find this agent's sessions: the deck's folder, as Claude Code files them. */
	const where = () => ({ ...(options.cwd ? { dir: options.cwd } : {}), includeSystemMessages: true });

	/**
	 * A copy of the session cut at one turn: before its message (a rewind), or after the turn, before the
	 * next turn's message (a fork). `upToMessageId` keeps the message it names, so the cut is the entry
	 * before the prompt. The copy's messages have new ids: the kept turns' marks are given with them, so a
	 * later rewind or fork aims at messages that exist. A cut before the first message is no conversation
	 * at all: `session` is then null.
	 */
	async function copyCut(at: string, including: boolean, marks: Json): Promise<{ session: string | null; kept: Map<string, string> }> {
		const loaded = await load();
		takeMarks(marks);
		if (!loaded?.forkSession || !loaded?.getSessionMessages || !session) throw new Error("This agent has no conversation to go back in yet");
		const messages: Json[] = await loaded.getSessionMessages(session, where());
		const place = new Map(messages.map((message, index) => [String(message.uuid), index]));
		const prompt = place.get(began.get(at) ?? "");
		if (prompt === undefined) throw new Error(`There is no turn ${at} to go back to in this conversation`);
		// the turns whose message is in this conversation, in the order they came
		const turns = [...began].filter(([, id]) => place.has(id)).sort((a, b) => place.get(a[1])! - place.get(b[1])!);
		let last = prompt - 1;
		if (including) {
			const next = turns.find(([, id]) => place.get(id)! > prompt);
			last = next ? place.get(next[1])! - 1 : messages.length - 1;
		}
		if (last < 0) return { session: null, kept: new Map() };
		const whole = last === messages.length - 1;
		const forked = await loaded.forkSession(session, { ...(options.cwd ? { dir: options.cwd } : {}), ...(whole ? {} : { upToMessageId: String(messages[last].uuid) }) });
		const copy: Json[] = await loaded.getSessionMessages(forked.sessionId, where());
		const pairs = pairOf(messages.slice(0, last + 1), copy);
		FORKED.set(forked.sessionId, pairs);
		LINEAGE.set(forked.sessionId, { parent: session, back: new Map([...pairs].map(([old, copy]) => [copy, old])) });
		const kept = new Map<string, string>();
		for (const [one, id] of turns) {
			const moved = place.get(id)! <= last ? pairs.get(id) : undefined;
			if (moved) kept.set(one, moved);
		}
		return { session: forked.sessionId, kept };
	}

	/**
	 * Puts the marks right with the session being resumed. A fork's agent is handed its parent's marks by
	 * the core, which name the parent's messages; they are moved to the copies' ids (known when the fork was
	 * made in this process, else read from the transcript's own record of where each entry came from) and
	 * told to the core, and a mark whose message is in neither is dropped.
	 */
	async function healMarks() {
		if (!session || !began.size) return;
		const loaded = await load();
		if (!loaded?.getSessionMessages) return;
		const messages: Json[] = await loaded.getSessionMessages(session, where());
		if (!messages.length) return;
		const here = new Set(messages.map((message) => String(message.uuid)));
		const stale = [...began].filter(([, id]) => !here.has(id));
		if (!stale.length) return;
		let pairs = FORKED.get(session);
		if (!pairs) pairs = forkedFromOf(session, process.env);
		for (const [one, id] of stale) {
			const moved = pairs.get(id);
			if (moved && here.has(moved)) {
				began.set(one, moved);
				wire.say({ type: "mark", turn: one, message: moved });
			} else began.delete(one);
		}
	}

	/**
	 * Puts back the files Claude Code's own tools changed since a turn began, from the copies it kept
	 * (enableFileCheckpointing), and says how it went in words. A dry run first names the files, as the
	 * real one says only whether it could. The copies outlive programs but not conversations: a rewind or
	 * a fork goes on in a copy of the conversation that holds none. When the turn's message is such a
	 * copy, this conversation's own changes go back first (to its first own message), then the
	 * conversation it was copied from is opened in a program of its own and asked for the rest, from the
	 * message the copy came from, and so on back. When nothing could be put back at all, it fails and
	 * nothing changed; once a file went back, what could not is said in the note instead.
	 */
	async function putFilesBack(toTurn: string, marks: Json): Promise<string> {
		takeMarks(marks);
		let message = began.get(toTurn);
		if (!session || !message) throw new Error(`There is no turn ${toTurn} to go back to in this conversation`);
		if (!live || live.dead) await begin(session);
		let query: Json = live!.query;
		if (typeof query.rewindFiles !== "function") throw new Error("This Claude Agent SDK cannot put files back; rewind without undoing the files");
		const back = new Set<string>();
		let skipped = 0;
		/** Puts back what one conversation changed since one of its messages, when it kept copies from then. */
		const rewindIn = async (one: Json, at: string): Promise<Json> => {
			const preview = await one.rewindFiles(at, { dryRun: true });
			const files: string[] = Array.isArray(preview?.filesChanged) ? preview.filesChanged : [];
			if (!preview?.canRewind || !files.length) return preview;
			const done = await one.rewindFiles(at);
			if (!done?.canRewind) return done;
			for (const file of files) back.add(file);
			if (typeof done.skippedLinks === "number") skipped += done.skippedLinks;
			return done;
		};
		const opened: { close(): void }[] = [];
		let missing = "";
		try {
			let conversation: string = session;
			for (let depth = 0; depth < 32; depth++) {
				const tried = await rewindIn(query, message!);
				if (tried?.canRewind) break;
				const lineage = lineageOf(conversation);
				const from: string | undefined = lineage?.back.get(message!);
				if (!lineage || !from) {
					missing = String(tried?.error ?? "Claude Code kept no copies of them from then");
					break;
				}
				// the changes this copy made itself go back first, so the disk is as the one it came from left it
				const own = await firstOwnPrompt(conversation, lineage.back);
				if (own) {
					const mine = await rewindIn(query, own);
					if (!mine?.canRewind) {
						missing = String(mine?.error ?? "Claude Code kept no copies of them");
						break;
					}
				}
				conversation = lineage.parent;
				message = from;
				const side = await opening(conversation);
				opened.push(side);
				query = side.query;
			}
		} catch (error) {
			missing = String((error as Error)?.message ?? error);
		} finally {
			for (const side of opened) side.close();
		}
		if (missing && !back.size) throw new Error(`The files could not be put back (${missing.replace(/\.$/, "")}), so nothing went back`);
		if (!back.size) return "No files had changed since then, so none were put back.";
		const count = back.size - skipped;
		const parts = [`Put back ${count} ${count === 1 ? "file" : "files"} the agent changed since then.`];
		if (skipped) parts.push(`${skipped} ${skipped === 1 ? "was left as it is, as it sits" : "were left as they are, as they sit"} behind a link.`);
		if (missing) parts.push(`Some changes from before an earlier rewind could not be put back: ${missing.replace(/\.$/, "")}.`);
		return parts.join(" ");
	}

	/** The first prompt a copy of a conversation was sent itself, after the messages copied into it; null when it has none. */
	async function firstOwnPrompt(conversation: string, copies: Map<string, string>): Promise<string | null> {
		const loaded = await load();
		const messages: Json[] = (await loaded?.getSessionMessages?.(conversation, where())) ?? [];
		// a prompt is a user message of words or pictures; one holding a tool's result is part of a reply
		const prompt = (one: Json) => one.type === "user" && !one.parent_tool_use_id && (typeof one.message?.content === "string" || (Array.isArray(one.message?.content) && !one.message.content.some((part: Json) => part?.type === "tool_result")));
		const first = messages.find((one) => !copies.has(String(one.uuid)) && prompt(one));
		return first ? String(first.uuid) : null;
	}

	/** A program of its own on an earlier conversation, only to put its files back: no prompt, no tools, nothing of the person's. */
	async function opening(resume: string): Promise<{ query: Json; close(): void }> {
		const loaded = await load();
		// a prompt that never says anything: its input stays open until the program is closed
		let closing: () => void = () => undefined;
		const shut = new Promise<void>((resolve) => (closing = resolve));
		const silent = (async function* () {
			await shut;
		})();
		const one = loaded.query({
			prompt: silent,
			options: { cwd: options.cwd, resume, enableFileCheckpointing: true, settingSources: [], strictMcpConfig: true, mcpServers: {}, tools: [], permissionMode: "default", stderr: (data: unknown) => console.error(`[${options.agent ?? "agent"}] ${String(data)}`) },
		});
		// its messages are read and let go, so its program is never held up by them
		void (async () => {
			try {
				for await (const _ of one) {}
			} catch {}
		})();
		return {
			query: one,
			close() {
				closing();
				try {
					one.close();
				} catch {}
			},
		};
	}

	return {
		async start(given) {
			options = given;
			session = typeof given.session === "string" ? given.session : null;
			takeMarks(given.marks);
			if (session && given.previous && typeof given.previous === "object") {
				try {
					bringSession(session, given.previous, process.env);
				} catch (error) {
					console.error(`The conversation could not be brought from the other account: ${error}`);
				}
			}
			try {
				await healMarks();
			} catch (error) {
				console.error(`The turns' places in the conversation could not be checked: ${error}`);
			}
			await begin(session);
			wire.say({ type: "ready", can: CAN });
		},
		async turn(id, message, context) {
			turn = id;
			lastTurn = id;
			stopping = false;
			started = Date.now();
			// a program that ended between turns, or one holding a setting it would not take live, is
			// replaced by a new one that resumes the session
			if (!live || live.dead || restart) {
				finish(live);
				live = null;
				try {
					await begin(session);
				} catch (error) {
					turn = "";
					throw error;
				}
			}
			const uuid = randomUUID();
			began.set(id, uuid);
			wire.say({ type: "mark", turn: id, message: uuid });
			let content: Json = message;
			// a slash command goes alone, as typed, or Claude Code would take the canvas's context for its arguments
			if (!isCommand(message)) {
				const about = [
					context?.subject ? `This is about ${context.subject}.` : "",
					Array.isArray(context?.selection) && context.selection.length ? `Selected on the canvas: ${context.selection.join(", ")}.` : "",
					Array.isArray(context?.attachments) && context.attachments.length ? `Attached: ${context.attachments.join(", ")}.` : "",
					context?.exposed ? `What it exposes now: ${JSON.stringify(context.exposed).slice(0, 4000)}` : "",
					context?.events ? `Ranges of new events, by agent: ${JSON.stringify(context.events)}` : "",
				].filter(Boolean);
				const words = about.length ? `${message}\n\n<context>\n${about.join("\n")}\n</context>` : message;
				const pictures = picturesOf(context?.attachments, options.cwd ?? process.cwd());
				content = pictures.length ? [{ type: "text", text: words }, ...pictures] : words;
			}
			// the program may have ended while it started; its message loop has then failed this turn
			if (turn === id) push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: session ?? "", uuid });
		},
		async context(ask) {
			if (!live || live.dead) return wire.say({ type: "context", ask, error: "This agent has no conversation running now" });
			try {
				wire.say({ type: "context", ask, breakdown: breakdownOf(await live.query.getContextUsage({ detail: "full" })) });
			} catch (error) {
				wire.say({ type: "context", ask, error: String((error as Error)?.message ?? error) });
			}
		},
		async steer(id, message, context) {
			// taken by the running turn at its next step
			if (!turn || turn !== id || !live || live.dead) throw new Error("There is no turn running to add this to");
			const pictures = picturesOf(context?.attachments, options.cwd ?? process.cwd());
			push({ type: "user", message: { role: "user", content: pictures.length ? [{ type: "text", text: message }, ...pictures] : message }, parent_tool_use_id: null, session_id: session ?? "", uuid: randomUUID() });
		},
		async set(changes) {
			const running = live && !live.dead ? live : null;
			if ("model" in changes) {
				options.model = changes.model;
				effortSaid = "";
				await running?.query.setModel?.(changes.model && changes.model !== "default" ? changes.model : undefined);
			}
			if ("effort" in changes) {
				options.effort = changes.effort;
				await running?.query.applyFlagSettings?.({ effortLevel: typeof changes.effort === "string" ? changes.effort : null });
			}
			if ("permission" in changes) {
				options.permission = changes.permission;
				const wanted = modeFor(changes.permission);
				if (running?.query.setPermissionMode) {
					try {
						const now = await running.query.setPermissionMode(wanted);
						if (now?.mode && now.mode !== wanted) throw new Error(`it kept ${now.mode}`);
					} catch (error) {
						// not pretended: the next turn starts a new program with the permission asked for
						restart = true;
						console.error(`[${options.agent ?? "agent"}] Claude Code did not take the permission ${wanted} live (${(error as Error)?.message ?? error}); the next message starts it anew with it`);
					}
				}
			}
		},
		async stop() {
			const running = [...helpers.values()];
			if (!turn && !running.length) return;
			if (turn) {
				stopping = true;
				if (live) live.feed.length = 0;
				for (const asking of open) asking.withdraw();
				open.clear();
				try {
					// without perTaskStopAffordance, an interrupt also ends the background tasks
					await live?.query.interrupt();
				} catch {}
			}
			// each helper is stopped by its task, also between turns; each says stopped in its task_notification
			for (const helper of running) {
				let why = "";
				if (!live || live.dead) why = "its Claude Code is no longer running";
				else if (!helper.task) why = turn ? "" : "Claude Code gave it no task id to stop it by";
				else if (typeof live.query.stopTask !== "function") why = "this Claude Agent SDK cannot stop a task";
				else {
					try {
						await live.query.stopTask(helper.task);
					} catch (error) {
						why = String((error as Error)?.message ?? error);
					}
				}
				// one that ended meanwhile needs no word
				if (why && helpers.get(helper.id) === helper) helperEvent(helper, "status", { failed: `It could not be stopped: ${why}` });
			}
		},
		async rewind(toTurn: string, marks: Json, files = false) {
			// the files first, while the conversation that changed them is still the one running: when they
			// cannot be put back, the conversation stays as it is too, and the person is told why
			const restored = files ? await putFilesBack(toTurn, marks) : null;
			// back to before the turn: the session goes on from a copy cut there, with the kept turns' new marks
			const cut = await copyCut(toTurn, false, marks);
			const before = live;
			live = null;
			finish(before);
			dropHelpers("The conversation went back to before it");
			session = cut.session;
			began.clear();
			for (const [one, id] of cut.kept) {
				began.set(one, id);
				wire.say({ type: "mark", turn: one, message: id });
			}
			// null when the rewind went back to before the first turn, so a restart does not resume the old conversation
			wire.say({ type: "session", session });
			await begin(session);
			if (restored) wire.say({ type: "event", turn: toTurn, kind: "status", data: { note: restored } });
		},
		async fork(fromTurn, agent, marks) {
			// a copy up to and with the turn, for another agent; this one goes on as it was. The core hands the
			// new agent this one's marks, which its start moves to the copy's ids (healMarks)
			const cut = await copyCut(fromTurn, true, marks);
			wire.say({ type: "forked", agent, session: cut.session });
		},
		close() {
			closed = true;
			dropWords();
			const last = live;
			live = null;
			finish(last);
		},
	};
}
