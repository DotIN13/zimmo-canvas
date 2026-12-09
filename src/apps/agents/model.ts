// What the Agents app knows about agents, runtimes and accounts without a page: which agent is the
// narrator, what a settings form holds, what of it differs from the agent as saved, and how one
// event of a conversation reads as a line.

import type { Agent, AgentEvent, Answer } from "../../api/gen/api.ts";

export type Runtime = Answer<"runtime.list">[number];
export type Account = Answer<"account.list">[number];
export type Permission = "ask" | "edit" | "auto";

/** What a settings form holds. An empty model or account stands for the runtime's own default and this Mac's own login. */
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
}

/** The colours a face may take: the look's own, so a face sits well on any canvas. */
export const COLOURS = ["#2563eb", "#17a673", "#7c5cf5", "#e59a0c", "#e5484d", "#0ea5a8", "#d6409f", "#6b7280"];

export const PERMISSIONS: Record<Permission, { label: string; says: string }> = {
	ask: { label: "Ask", says: "It asks before it changes anything." },
	edit: { label: "Edit", says: "It changes the deck without asking, and asks before anything else." },
	auto: { label: "Auto", says: "It never asks." },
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
	};
}

/** A form for a new agent: the first runtime that can run now, and nothing else chosen. */
export function newDraft(runtimes: Runtime[], taken: number): Draft {
	const runtime = runtimes.find((one) => one.ready) ?? runtimes[0];
	return { name: "", color: COLOURS[taken % COLOURS.length]!, emoji: "", svg: "", runtime: runtime?.runtime ?? "claude", model: "", account: "", brief: "", permission: "ask" };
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
	return set;
}

/** What agent.create is given for a new agent's form. */
export function createArgs(draft: Draft): { name: string; runtime: string; model?: string; account?: string; brief?: string; face: Record<string, unknown>; permission: Permission } {
	return {
		name: draft.name.trim(),
		runtime: draft.runtime,
		...(draft.model ? { model: draft.model } : {}),
		...(draft.account ? { account: draft.account } : {}),
		...(draft.brief.trim() ? { brief: draft.brief.trim() } : {}),
		face: { color: draft.color, ...(draft.emoji ? { emoji: draft.emoji } : {}), ...(draft.svg ? { svg: draft.svg } : {}) },
		permission: draft.permission,
	};
}

/** The models and accounts a runtime offers, the default first under a name that says what it is. */
export function choicesFor(runtimes: Runtime[], runtime: string): { models: { id: string; title: string }[]; accounts: { id: string; title: string }[] } {
	const found = runtimes.find((one) => one.runtime === runtime);
	const own = found?.models?.find((model) => model.id === "default");
	return {
		models: [{ id: "", title: own?.title ?? "The runtime's own default" }, ...(found?.models ?? []).filter((model) => kept(model.id)).map((model) => ({ id: model.id, title: model.title ?? model.id }))],
		accounts: [{ id: "", title: "This Mac's own login" }, ...(found?.accounts ?? []).filter((account) => kept(account.id)).map((account) => ({ id: account.id, title: account.title ?? account.id }))],
	};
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

/** How an account pays, in words. */
export function accountKind(kind: string | undefined): string {
	return kind === "machine" ? "This Mac's own login" : kind === "api" ? "An API key" : kind === "folder" ? "Another Claude Code login" : (kind ?? "");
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
