// What the Agents app knows about agents, runtimes and accounts without a page: which agent is the
// narrator, what a settings form holds, what of it differs from the agent as saved, and how one
// event of a conversation reads as a line.

import { DEFAULT } from "../../api/words.ts";
import type { Agent, AgentEvent, Answer } from "../../api/gen/api.ts";

export type Runtime = Answer<"runtime.list">[number];
export type Account = Answer<"account.list">[number];
export type Permission = "ask" | "edit" | "auto";
/** How a personal assistant sends work (3.21): only after the person's yes, by itself when sure, or always by itself. */
export type Sends = "ask" | "sure" | "always";

/** What a settings form holds. An empty model or account stands for the runtime's own default and the server's own Claude login. */
export interface Draft {
	name: string;
	color: string;
	emoji: string;
	/** A drawn face or a picture, as SVG text; empty for none. */
	svg: string;
	runtime: string;
	model: string;
	account: string;
	brief: string;
	permission: Permission;
	/** Its thinking level; empty for the model's own (3.22). */
	effort: string;
	/** May it load the person's own skills and commands, beside ZimmoCanvas's. */
	ownSkills: boolean;
	/** MCP servers of the person's own, as JSON text; empty for none. */
	servers: string;
	/** Is it a personal assistant (3.21): it hands the person's work to the other agents. */
	assistant: boolean;
	/** For an assistant: how it sends work. */
	sends: Sends;
	/** For an assistant: does it answer workers' questions for the person. */
	answers: boolean;
	/** With the agents' sandbox on: the listed folders it may use, by path; null for all of them (3.23). */
	folders: string[] | null;
}

/** A folder of the person's list, as the agent's settings offer it (3.23). */
export interface ListedFolder {
	path: string;
	access: "read" | "write" | "block";
}

/** The folders an agent may use, once one is switched: null again when every listed folder is on. */
export function foldersAfter(listed: ListedFolder[], now: string[] | null, path: string, on: boolean): string[] | null {
	const open = listed.filter((one) => one.access !== "block").map((one) => one.path);
	const kept = new Set(now ?? open);
	if (on) kept.add(path);
	else kept.delete(path);
	const next = open.filter((one) => kept.has(one));
	return next.length === open.length ? null : next;
}

/** The model a new assistant starts on, at the level that model runs at by default (3.21). */
export const ASSISTANT_MODEL = { model: "claude-opus-5-5", effort: "medium" };

export const SENDS: Record<Sends, { label: string }> = {
	ask: { label: "Ask first" },
	sure: { label: "When confident" },
	always: { label: "Always" },
};

/** Is an agent a personal assistant. */
export const isAssistant = (agent: Pick<Agent, "assistant">): boolean => typeof agent.assistant === "object" && agent.assistant !== null;

/** MCP servers as typed: the object to save, null for none, or what is wrong with them. */
export function serversOf(typed: string): { servers: Record<string, unknown> | null } | { error: string } {
	if (!typed.trim()) return { servers: null };
	let parsed: unknown;
	try {
		parsed = JSON.parse(typed);
	} catch {
		return { error: "Not JSON: servers are an object, each by its name" };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { error: "Servers are an object, each by its name" };
	for (const [name, server] of Object.entries(parsed)) {
		if (name === "zimmo") return { error: "zimmo is ZimmoCanvas's own server" };
		if (!server || typeof server !== "object" || Array.isArray(server)) return { error: `${name} is not a server: each is an object, as Claude Code takes them` };
	}
	return { servers: parsed as Record<string, unknown> };
}

/** The colours a face may take: the look's own, so a face sits well on any canvas. */
export const COLOURS = ["#2563eb", "#17a673", "#7c5cf5", "#e59a0c", "#e5484d", "#0ea5a8", "#d6409f", "#6b7280"];

export const PERMISSIONS: Record<Permission, { label: string }> = {
	ask: { label: "Ask" },
	edit: { label: "Edit" },
	auto: { label: "Auto" },
};

/** The narrator is one agent with a role of its own: listed apart, never deleted. */
export const isNarrator = (agent: Pick<Agent, "role">): boolean => typeof agent.role === "object" && agent.role !== null && "narrates" in agent.role;

export function apart(agents: Agent[]): { agents: Agent[]; narrator: Agent | undefined } {
	return { agents: agents.filter((agent) => !isNarrator(agent)), narrator: agents.find(isNarrator) };
}

/** The id a model or an account is saved under: none for the default. */
const kept = (id: string | null | undefined): string => (!id || id === "default" || id === "machine" ? "" : id);

export function draftOf(agent: Agent): Draft {
	return {
		name: agent.name,
		color: agent.face?.color ?? COLOURS[0]!,
		emoji: agent.face?.emoji ?? "",
		svg: agent.face?.svg ?? "",
		runtime: agent.runtime,
		model: kept(agent.model),
		account: kept(agent.account),
		brief: agent.brief ?? "",
		permission: agent.permission ?? "ask",
		effort: agent.effort ?? "",
		ownSkills: Array.isArray(agent.skills) && agent.skills.includes("user"),
		servers: agent.mcp && Object.keys(agent.mcp).length ? JSON.stringify(agent.mcp, null, 2) : "",
		...assistantOf(agent),
		folders: Array.isArray(agent.folders) ? agent.folders : null,
	};
}

/** An agent's assistant settings as the form holds them. */
function assistantOf(agent: Pick<Agent, "assistant">): Pick<Draft, "assistant" | "sends" | "answers"> {
	const settings = isAssistant(agent) ? (agent.assistant as { send?: string; answers?: boolean }) : null;
	const sends = settings?.send === "ask" || settings?.send === "always" ? settings.send : "sure";
	return { assistant: !!settings, sends, answers: settings?.answers !== false };
}

/** A form for a new agent: the first runtime that can run now, and nothing else chosen. */
export function newDraft(runtimes: Runtime[], taken: number): Draft {
	const runtime = runtimes.find((one) => one.ready) ?? runtimes[0];
	return { name: "", color: COLOURS[taken % COLOURS.length]!, emoji: "", svg: "", runtime: runtime?.runtime ?? "claude", model: "", account: "", brief: "", permission: "ask", effort: "", ownSkills: false, servers: "", assistant: false, sends: "sure", answers: true, folders: null };
}

/** What agent.update must set to make the agent as the form says: only what differs, and nothing when nothing does. */
export function changes(agent: Agent, draft: Draft): Record<string, unknown> {
	const was = draftOf(agent);
	const set: Record<string, unknown> = {};
	if (draft.name.trim() && draft.name.trim() !== was.name) set.name = draft.name.trim();
	if (draft.color !== was.color || draft.emoji !== was.emoji || draft.svg !== was.svg) set.face = { color: draft.color, emoji: draft.emoji || null, svg: draft.svg || null };
	if (draft.model !== was.model) set.model = draft.model || null;
	if (draft.account !== was.account) set.account = draft.account || null;
	if (draft.brief !== was.brief) set.brief = draft.brief;
	if (draft.permission !== was.permission) set.permission = draft.permission;
	if (draft.effort !== was.effort) set.effort = draft.effort || null;
	if (draft.ownSkills !== was.ownSkills) set.skills = draft.ownSkills ? ["own", "user"] : ["own"];
	if (draft.servers.trim() !== was.servers.trim()) {
		const typed = serversOf(draft.servers);
		// what does not read as servers is not saved; the form says what is wrong
		if ("servers" in typed) set.mcp = typed.servers;
	}
	if (JSON.stringify(draft.folders) !== JSON.stringify(was.folders)) set.folders = draft.folders;
	if (draft.assistant !== was.assistant || (draft.assistant && (draft.sends !== was.sends || draft.answers !== was.answers))) {
		set.assistant = draft.assistant ? { send: draft.sends, answers: draft.answers } : null;
		// an assistant needs no permission; the core sets it, so the form does not send one beside it
		delete set.permission;
	}
	return set;
}

/** What agent.create is given for a new agent's form. */
export function createArgs(draft: Draft): { name: string; runtime: string; model?: string; account?: string; brief?: string; face: Record<string, unknown>; permission: Permission; effort?: string; skills?: ("own" | "user")[]; mcp?: Record<string, unknown>; assistant?: { send: Sends; answers: boolean }; folders?: string[] } {
	const typed = serversOf(draft.servers);
	return {
		...(draft.folders ? { folders: draft.folders } : {}),
		...(draft.assistant ? { assistant: { send: draft.sends, answers: draft.answers } } : {}),
		...(draft.effort ? { effort: draft.effort } : {}),
		...(draft.ownSkills ? { skills: ["own", "user"] as ("own" | "user")[] } : {}),
		...("servers" in typed && typed.servers ? { mcp: typed.servers } : {}),
		name: draft.name.trim(),
		runtime: draft.runtime,
		...(draft.model ? { model: draft.model } : {}),
		...(draft.account ? { account: draft.account } : {}),
		...(draft.brief.trim() ? { brief: draft.brief.trim() } : {}),
		face: { color: draft.color, ...(draft.emoji ? { emoji: draft.emoji } : {}), ...(draft.svg ? { svg: draft.svg } : {}) },
		permission: draft.permission,
	};
}

/** The models and accounts a runtime offers, the default first under a name that says what it is:
 * the runtime's own login on the server, which an agent uses by choosing no account. */
export function choicesFor(runtimes: Runtime[], runtime: string): { models: { id: string; title: string }[]; accounts: { id: string; title: string }[] } {
	const found = runtimes.find((one) => one.runtime === runtime);
	return {
		models: [{ id: "", title: DEFAULT }, ...(found?.models ?? []).filter((model) => kept(model.id)).map((model) => ({ id: model.id, title: model.title ?? model.id }))],
		accounts: [
			// the server's own login, named by who signed in to it from here (Antigravity's), when known
			{ id: "", title: serverLogin(found) },
			...(found?.accounts ?? []).filter((account) => kept(account.id) && account.kind !== "machine").map((account) => ({ id: account.id, title: account.title ?? account.id })),
		],
	};
}

function serverLogin(found: Runtime | undefined): string {
	const general = `Server's ${found?.title ?? "Claude"} login`;
	const kept = (found?.accounts ?? []).find((account) => account.kind === "machine" && account.title && account.title !== general);
	return kept?.title ?? general;
}

/** The accounts by runtime, in the order the runtimes are listed, each group under its runtime's
 * name: a Codex sign-in is never shown among Claude's. A runtime with no account is left out. */
export function accountGroups<A extends { runtime?: string }>(accounts: A[], runtimes: { runtime: string; title?: string }[]): { runtime: string; title: string; accounts: A[] }[] {
	const order = [...runtimes.map((one) => one.runtime), ...accounts.map((one) => one.runtime ?? "claude")];
	const ids = order.filter((id, at) => order.indexOf(id) === at);
	return ids
		.map((id) => ({ runtime: id, title: runtimes.find((one) => one.runtime === id)?.title ?? id, accounts: accounts.filter((one) => (one.runtime ?? "claude") === id) }))
		.filter((group) => group.accounts.length > 0);
}

/** One event of a conversation as a line: who speaks, its words, and how it is shown. Events that say nothing to a person answer undefined. */
export function eventLine(event: AgentEvent, name: string): { speaker: string; words: string; tone: "person" | "agent" | "tool" | "ask" } | undefined {
	const data = (event.data ?? {}) as { line?: unknown; text?: unknown; question?: unknown };
	const words = String(data.line ?? data.text ?? data.question ?? "").trim();
	if (event.kind === "usage" || event.kind === "status" || !words) return undefined;
	if (event.kind === "message") return event.author === "person" ? { speaker: "You", words, tone: "person" } : { speaker: name, words, tone: "agent" };
	if (event.kind === "ask") return { speaker: `${name} asks`, words, tone: "ask" };
	if (event.kind === "answer") return { speaker: "You answered", words, tone: "person" };
	if (event.kind === "file.changed") return { speaker: "Changed", words, tone: "tool" };
	return { speaker: event.kind === "tool.call" ? "Did" : "Got", words, tone: "tool" };
}

/** How an account pays, in words: a Claude plan by its name, a Console account, a key or a login folder. */
export function accountWords(account: { kind?: string; method?: string; runtime?: string }, runtime?: { auth?: { keyTitle?: string; login?: { method: string; title: string; api?: boolean }[] } }): string {
	if (account.kind === "login" && (account.runtime ?? "claude") === "claude") return account.method === "api" ? "Anthropic Console" : "Claude subscription";
	if (account.kind === "login") {
		// another runtime's sign-in says its own way ("ChatGPT subscription"), never Claude's
		const ways = runtime?.auth?.login ?? [];
		return (ways.find((one) => one.method === account.method) ?? ways.find((one) => !one.api))?.title ?? "Signed in";
	}
	if (account.kind === "api") return runtime?.auth?.keyTitle ?? "API key";
	return account.kind === "machine" ? "Signed in on the server" : account.kind === "folder" ? "Claude login" : (account.kind ?? "");
}

/** How an account pays, in one word for its tag, as Decks shows it: "API" for a key or a Console
 * sign-in, else its plan ("Max", "Plus", "Pro"), else "Subscription" for a sign-in whose plan is not known. */
export function accountTag(account: { kind?: string; method?: string; plan?: string }): string | undefined {
	if (account.kind === "api" || (account.kind === "login" && account.method === "api")) return "API";
	if (account.plan) return account.plan.charAt(0).toUpperCase() + account.plan.slice(1);
	if (account.kind === "login") return "Subscription";
	return undefined;
}

/** What an agent is doing, in a word. */
export function statusWord(status: Agent["status"]): string {
	return { idle: "Idle", working: "Working", asking: "Asks a question", stopped: "Stopped", failed: "Failed" }[status] ?? status;
}

/** One conversation with an agent: what the person asked, when, and the lines that followed. */
export interface Conversation {
	turn: string;
	title: string;
	time: number;
	lines: { time: number; speaker: string; words: string; tone: "person" | "agent" | "tool" | "ask" }[];
}

/** An agent's events as its conversations, newest first: each turn is one, named by what the person said to start it. */
export function conversations(events: AgentEvent[], name: string): Conversation[] {
	const turns = new Map<string, Conversation>();
	for (const event of events) {
		const line = eventLine(event, name);
		if (!line) continue;
		let turn = turns.get(event.turn);
		if (!turn) turns.set(event.turn, (turn = { turn: event.turn, title: "", time: event.time, lines: [] }));
		if (!turn.title && line.tone === "person") turn.title = line.words.split("\n")[0]!;
		turn.lines.push({ time: event.time, ...line });
	}
	return [...turns.values()].map((turn) => ({ ...turn, title: turn.title || turn.lines[0]?.words.split("\n")[0] || "A turn" })).reverse();
}

/** What an agent is doing, as its page says it under its name. */
export function workLine(agent: Pick<Agent, "status" | "line">, task: string | undefined): string {
	const doing = agent.line || task;
	if (agent.status === "working") return doing ? `At work: ${lowerStart(doing)}` : "At work";
	if (agent.status === "asking") return "Waits for your answer";
	if (agent.status === "failed") return agent.line ? `Failed: ${lowerStart(agent.line)}` : "Its last turn failed";
	if (agent.status === "stopped") return "Stopped";
	return "Idle";
}
const lowerStart = (words: string): string => words.charAt(0).toLowerCase() + words.slice(1);
