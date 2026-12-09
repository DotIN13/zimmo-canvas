// The Claude runtime: the Claude Agent SDK, driven for the core (spec E.2, "First adapters:
// Claude (Agent SDK)"). One SDK session per agent; each turn is one message pushed into it. What
// the session says becomes the events of spec E.1: message, tool.call, tool.result, file.changed.
// The questions the SDK asks its host (may this tool run, and the agent's own questions for the
// person) become asks the core shows the person.
//
// The agent reaches ZimmoCanvas through the core's MCP endpoint, with the key it was started
// with; nothing of the person's own Claude Code set-up comes along.
//
//   ZIMMO_SIDECAR_SDK   another module to load in place of the SDK (the suite's stand-in)

import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Runtime, Wire } from "./main.ts";

type Json = any;

/** ZimmoCanvas's three permissions, in Claude Code's words. */
const MODES: Record<string, string> = { ask: "default", edit: "acceptEdits", auto: "bypassPermissions" };

/** The tools that write a file, and the field of their input that names it. */
const WRITERS: Record<string, string> = { Write: "file_path", Edit: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };

/** The models offered when none is asked of the SDK; "default" is Claude Code's own choice. */
const MODELS = [
	{ id: "default", title: "Claude's own default" },
	{ id: "claude-fable-5-1", title: "Fable 5.1" },
	{ id: "claude-opus-5-5", title: "Opus 5.5" },
	{ id: "claude-sonnet-5-5", title: "Sonnet 5.5" },
	{ id: "claude-haiku-5-5", title: "Haiku 5.5" },
];

let sdk: Json | null | undefined;
async function load(): Promise<Json | null> {
	if (sdk !== undefined) return sdk;
	try {
		sdk = await import(process.env.ZIMMO_SIDECAR_SDK ?? "@anthropic-ai/claude-agent-sdk");
	} catch {
		sdk = null;
	}
	return sdk;
}

/** What `list` says of this runtime. */
export async function claudeListed(): Promise<Json> {
	const ready = !!(await load());
	return { runtime: "claude", title: "Claude", ready, ...(ready ? {} : { why: "The Claude Agent SDK is not installed. Run npm install in the ZimmoCanvas folder." }), models: MODELS };
}

/** What the agent is told about where it is, after Claude Code's own instructions. */
function guide(options: Json): string {
	const narrator = options.role?.narrates;
	return [
		`You are ${options.name ?? "an agent"}, working inside ZimmoCanvas for one person. ${options.brief ?? ""}`.trim(),
		"ZimmoCanvas is a deck: a folder of canvases, cards, apps and assets. A canvas is a desktop the person pans and zooms; cards are small HTML pieces placed on canvases; apps open as windows.",
		"The zimmo tools are the deck. Things are named by URL: #canvas/<name>, #item/<canvas>/<id>, #card/<name>, #app/<name>, #asset/<project>/<path>, #agent/<id>. A value a card exposes is #card/<name>/state/<key>.",
		"A card's code is the files in cards/<name>/ of your working folder (index.html, css, js, jsx, json). Edit them with your own tools and the card refreshes; its state is kept. Everything that is not a card's own part goes in assets/<project>/.",
		narrator
			? "You are the narrator. Each turn names new events of other agents. Read them with agent_events (brief), read the story with progress_read, and write it with progress_update: a task, steps with goal, method, expectation and result, what was made, the open question. Write nothing else and never ask."
			: "Answer on the canvas when the answer is something to look at: a card, a drawing, a note. Keep chat to a sentence or two naming what you made.",
		...(narrator ? [] : ["Your skills say how to work here: drawing (before drawing on a canvas), card-authoring and app-authoring (before making a card or an app), and the references canvas-items, bridge and api. Load the one the job needs."]),
	].join("\n\n");
}

/** ZimmoCanvas's own skills, all in one place: drawing, cards, apps, and the references they use. */
const PLUGIN = fileURLToPath(new URL("../../plugin", import.meta.url));
/** Every skill in the plugin and no other: Claude Code's own bundled skills (code review, design and the like) are left out. */
const SKILLS = readdirSync(join(PLUGIN, "skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => `zimmo:${entry.name}`);

/** One line that says what a tool call does, for the bubble and the conversation. */
function titleOf(name: string, input: Json): string {
	const short = (text: unknown) => String(text ?? "").split("\n")[0]!.slice(0, 80);
	const file = (path: unknown) => String(path ?? "").split("/").slice(-2).join("/");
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

export function claude(wire: Wire): Runtime {
	let options: Json = {};
	let query: Json = null;
	let session: string | null = null;
	let turn = "";
	let stopping = false;
	let closed = false;
	let started = 0;
	const feed: Json[] = [];
	let wake: (() => void) | null = null;
	/** The message that began each turn, by turn: where a rewind or a fork cuts. */
	const began = new Map<string, string>();
	const open = new Set<{ withdraw(): void }>();

	const event = (kind: string, data: Json) => wire.say({ type: "event", turn, kind, data });

	async function* input() {
		while (!closed) {
			while (feed.length) yield feed.shift();
			await new Promise<void>((resolve) => (wake = resolve));
		}
	}

	/** `canUseTool`: the agent's own questions go to the person as they are; a tool that needs leave is asked for. */
	async function mayUse(name: string, toolInput: Json, extra: Json): Promise<Json> {
		if (name === "AskUserQuestion") {
			const answers: Record<string, string> = {};
			for (const one of toolInput?.questions ?? []) {
				const asking = wire.ask(turn, String(one.question ?? ""), (one.options ?? []).map((option: Json) => String(option.label ?? option)), { header: one.header });
				open.add(asking);
				extra?.signal?.addEventListener("abort", () => asking.withdraw(), { once: true });
				answers[String(one.question ?? "")] = String((await asking.answer) ?? "");
				open.delete(asking);
			}
			return { behavior: "allow", updatedInput: { ...toolInput, answers } };
		}
		const asking = wire.ask(turn, `Allow ${titleOf(name, toolInput)}?`, ["Allow", "Always allow", "Deny"], { tool: name, input: toolInput });
		open.add(asking);
		extra?.signal?.addEventListener("abort", () => asking.withdraw(), { once: true });
		const said = String((await asking.answer) ?? "Deny");
		open.delete(asking);
		if (said === "Deny") return { behavior: "deny", message: "The person said no to this." };
		return { behavior: "allow", updatedInput: toolInput, ...(said === "Always allow" && extra?.suggestions?.length ? { updatedPermissions: extra.suggestions } : {}) };
	}

	async function begin(resume: string | null) {
		const loaded = await load();
		if (!loaded) throw new Error("The Claude Agent SDK is not installed. Run npm install in the ZimmoCanvas folder.");
		const narrator = !!options.role?.narrates;
		query = loaded.query({
			prompt: input(),
			options: {
				cwd: options.cwd,
				...(options.model && options.model !== "default" ? { model: options.model } : {}),
				...(resume ? { resume } : {}),
				permissionMode: MODES[options.permission ?? "edit"] ?? "acceptEdits",
				...(options.permission === "auto" ? { allowDangerouslySkipPermissions: true } : {}),
				systemPrompt: { type: "preset", preset: "claude_code", append: guide(options) },
				// nothing of the person's own Claude Code set-up comes along
				settingSources: [],
				// ZimmoCanvas's own skills (plugin/skills), loaded when a job needs one; the narrator only writes stories
				...(narrator ? {} : { plugins: [{ type: "local", path: PLUGIN }], skills: SKILLS }),
				settings: { autoCompactWindow: 1_000_000 },
				strictMcpConfig: true,
				mcpServers: { zimmo: { type: "http", url: options.mcp?.url, headers: { Authorization: `Bearer ${options.mcp?.key ?? ""}` }, alwaysLoad: true } },
				// the narrator only reads events and writes stories: it has the deck's tools and none of its own
				...(narrator ? { tools: [] } : {}),
				extraArgs: { "replay-user-messages": null },
				// with auto permission nothing is asked, and the SDK would not call this
				...(options.permission === "auto" ? {} : { canUseTool: mayUse }),
				hooks: {
					// what a tool wrote is told to the core at once, so the change is kept under this agent's turn (B.5)
					PostToolUse: [{ hooks: [async (hook: Json) => { const field = WRITERS[hook.tool_name]; if (field && hook.tool_input?.[field]) event("file.changed", { path: String(hook.tool_input[field]), tool: hook.tool_name }); return {}; }] }],
				},
				stderr: (data: unknown) => console.error(String(data)),
			},
		});
		void hear(query);
	}

	/** Passes on what the session says until it ends. */
	async function hear(mine: Json) {
		try {
			for await (const message of mine) {
				if (query !== mine || closed) return;
				await heard(message);
			}
		} catch (error: Json) {
			if (query === mine && !closed && turn) wire.say({ type: "done", turn, usage: {}, error: String(error?.message ?? error) });
		}
	}

	async function heard(m: Json) {
		if (m.type === "system" && m.subtype === "init") {
			session = m.session_id;
			wire.say({ type: "session", session });
		} else if (m.type === "assistant" && !m.parent_tool_use_id) {
			for (const block of m.message?.content ?? []) {
				if (block.type === "text" && block.text.trim()) event("message", { text: block.text });
				else if (block.type === "tool_use" && block.name !== "AskUserQuestion") event("tool.call", { id: block.id, name: block.name, title: titleOf(block.name, block.input), input: block.input ?? {} });
			}
			if (m.error) event("status", { turn, failed: String(m.error) });
		} else if (m.type === "user" && !m.isReplay && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
			for (const block of m.message.content) {
				if (block.type !== "tool_result") continue;
				const content = typeof block.content === "string" ? block.content : (block.content ?? []).map((part: Json) => (part.type === "text" ? part.text : part.type === "image" ? "[a picture]" : "")).join("\n");
				event("tool.result", { use: block.tool_use_id, content: content.length > 4000 ? `${content.slice(0, 4000)}…` : content, error: !!block.is_error });
			}
		} else if (m.type === "result") {
			let context: Json = null;
			try {
				const usage = await query.getContextUsage();
				context = { used: usage.totalTokens ?? null, max: usage.maxTokens ?? null };
			} catch {}
			const failed = m.is_error && !stopping ? String(m.result ?? m.subtype ?? "The turn failed") : undefined;
			wire.say({
				type: "done",
				turn,
				session,
				...(stopping ? { stopped: true } : {}),
				...(failed ? { error: failed } : {}),
				usage: { tokens: (m.usage?.input_tokens ?? 0) + (m.usage?.output_tokens ?? 0), ms: typeof m.duration_ms === "number" ? m.duration_ms : Date.now() - started, cost: typeof m.total_cost_usd === "number" ? m.total_cost_usd : null, context },
			});
			stopping = false;
			turn = "";
		}
	}

	/** Ends the session and starts it again from a copy of it cut after one turn. */
	async function cutAt(at: string, including: boolean) {
		const loaded = await load();
		const cut = began.get(at);
		if (!loaded?.forkSession || !session || !cut) throw new Error(`There is no turn ${at} to go back to in this session`);
		const turns = [...began.keys()];
		const upTo = including ? began.get(turns[turns.indexOf(at) + 1] ?? "") : cut;
		const forked = await loaded.forkSession(session, { dir: options.cwd, ...(upTo ? { upToMessageId: upTo } : {}) });
		try {
			query?.close();
		} catch {}
		feed.length = 0;
		session = forked.sessionId;
		wire.say({ type: "session", session });
		await begin(session);
	}

	return {
		async start(given) {
			options = given;
			session = typeof given.session === "string" ? given.session : null;
			await begin(session);
		},
		async turn(id, message, context) {
			turn = id;
			stopping = false;
			started = Date.now();
			const uuid = randomUUID();
			began.set(id, uuid);
			const about = [
				context?.subject ? `This is about ${context.subject}.` : "",
				Array.isArray(context?.selection) && context.selection.length ? `Selected on the canvas: ${context.selection.join(", ")}.` : "",
				Array.isArray(context?.attachments) && context.attachments.length ? `Attached: ${context.attachments.join(", ")}.` : "",
				context?.exposed ? `What it exposes now: ${JSON.stringify(context.exposed).slice(0, 4000)}` : "",
				context?.events ? `Ranges of new events, by agent: ${JSON.stringify(context.events)}` : "",
			].filter(Boolean);
			feed.push({ type: "user", message: { role: "user", content: about.length ? `${message}\n\n<context>\n${about.join("\n")}\n</context>` : message }, parent_tool_use_id: null, session_id: session ?? "", uuid });
			wake?.();
		},
		async stop() {
			if (!turn) return;
			stopping = true;
			feed.length = 0;
			for (const asking of open) asking.withdraw();
			open.clear();
			try {
				await query?.interrupt();
			} catch {}
		},
		rewind: (toTurn) => cutAt(toTurn, true),
		fork: (fromTurn) => cutAt(fromTurn, true),
		close() {
			closed = true;
			wake?.();
			try {
				query?.close();
			} catch {}
		},
	};
}
