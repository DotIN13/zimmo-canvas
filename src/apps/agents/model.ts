// What the Agents app knows about agents and runtimes without a page: which agent is the
// narrator, what a settings form holds, what of it differs from the agent as saved, and how one
// event of a conversation reads as a line.

import { DEFAULT } from "../../api/words.ts";
import type { Agent, AgentEvent, Answer } from "../../api/gen/api.ts";
import { payersOf } from "../../kit/agents/paying.ts";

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

/** What a runtime says of itself where one is chosen, when there is something to say: it cannot run, or its first message installs it (E.2). */
export function runtimeNote(runtime: Runtime | undefined): string {
	if (!runtime) return "Not installed";
	if (!runtime.ready) return "Unavailable";
	const install = (runtime as { install?: { managed?: boolean; installed?: boolean } }).install;
	return install?.managed && !install.installed ? "Installs on first use" : "";
}

/**
 * What agent.create is given for a new agent when only its runtime was chosen (3.10): it is named
 * after the runtime, with a number when that name is taken, and starts on the runtime's own model.
 * It is paid by the account the newest agent of that runtime uses; the first one by the server's
 * own login, or where the runtime has none, by the first account there is. It goes on without
 * asking for each step (Auto), which its page changes. The name is only for now: at its first
 * start the agent gives itself a name and a face (namesItself).
 */
export function freshAgent(runtime: Runtime, agents: Agent[]): { name: string; runtime: string; permission: Permission; namesItself: true; account?: string } {
	const title = runtime.title ?? runtime.runtime;
	const taken = new Set(agents.map((agent) => agent.name.toLowerCase()));
	let name = title;
	for (let count = 2; taken.has(name.toLowerCase()); count++) name = `${title} ${count}`;
	const alike = agents.filter((agent) => agent.runtime === runtime.runtime && !isNarrator(agent));
	const newest = alike.reduce<Agent | undefined>((last, agent) => (!last || (agent.created ?? 0) >= (last.created ?? 0) ? agent : last), undefined);
	const accounts = runtime.accounts ?? [];
	const first = runtime.runtime === "claude" || accounts.some((one) => one.kind === "machine") ? undefined : accounts[0]?.id;
	const account = newest ? kept(newest.account) : first;
	return { name, runtime: runtime.runtime, permission: "auto", namesItself: true, ...(account ? { account } : {}) };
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

/** The models and accounts a runtime offers, the default first under a name that says what it is. */
export function choicesFor(runtimes: Runtime[], runtime: string): { models: { id: string; title: string }[]; accounts: { id: string; title: string }[] } {
	const found = runtimes.find((one) => one.runtime === runtime);
	return {
		models: [{ id: "", title: DEFAULT }, ...(found?.models ?? []).filter((model) => kept(model.id)).map((model) => ({ id: model.id, title: model.title ?? model.id }))],
		accounts: payersOf(found).map(({ id, title }) => ({ id, title })),
	};
}

/** One event of a conversation as a line: who speaks, its words, and how it is shown. Events that say nothing to a person answer undefined. */
function eventLine(event: AgentEvent, name: string): { speaker: string; words: string; tone: "person" | "agent" | "tool" | "ask" } | undefined {
	const data = (event.data ?? {}) as { line?: unknown; text?: unknown; question?: unknown };
	const words = String(data.line ?? data.text ?? data.question ?? "").trim();
	if (event.kind === "usage" || event.kind === "status" || !words) return undefined;
	if (event.kind === "message") return event.author === "person" ? { speaker: "You", words, tone: "person" } : { speaker: name, words, tone: "agent" };
	if (event.kind === "ask") return { speaker: `${name} asks`, words, tone: "ask" };
	if (event.kind === "answer") return { speaker: "You answered", words, tone: "person" };
	if (event.kind === "file.changed") return { speaker: "Changed", words, tone: "tool" };
	return { speaker: event.kind === "tool.call" ? "Did" : "Got", words, tone: "tool" };
}

export { statusWord } from "../../kit/agents/ring.ts";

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
