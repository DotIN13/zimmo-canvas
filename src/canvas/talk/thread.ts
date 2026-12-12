// The thread with one agent as rows, and its status: what is happening now, in one line (spec 3.5).
// The composer reads the status in two places: folded, in place of its placeholder while the agent
// works; open, as the line on its top edge. The whole thread (Conversation.tsx) draws the rows.
// Nothing here touches the page, so the rules can be checked on their own.

import { ArrowUpRight, CircleHelp, FileText, PanelTop, PenLine, Search, SlidersHorizontal, SquareTerminal, Wrench } from "lucide";
import type { IconNode } from "lucide";
import { madeBy, type Said } from "./made.ts";

export interface Did {
	seq: number;
	title: string;
	name: string;
	input: unknown;
	result?: string;
	failed?: boolean;
}

/** One thing the thread shows, made from one event or a run of them. */
export type Row =
	| { kind: "mine" | "said" | "failed"; seq: number; text: string }
	| { kind: "did"; seq: number; calls: Did[] }
	| { kind: "made"; seq: number; urls: string[] }
	| { kind: "ask"; seq: number; ask: string; question: string; choices: string[]; answer?: string };
export type AskRow = Extract<Row, { kind: "ask" }>;

/** What is happening now, as one line. */
export interface Status {
	words: string;
	/** What stands before the words; none means the agent's face. */
	icon?: IconNode;
	/** The agent is at work: a spinner stands before the words, also between two tools, when the words are still the last tool's. */
	running: boolean;
	/** The words are a tool's or the page's own, not the agent's: they are drawn quieter. */
	tool: boolean;
	/** The question that waits for an answer, when the line is one. */
	ask?: AskRow;
}

/** The icon of a tool call, by what its name says it touches. */
export function toolIcon(name: string): IconNode {
	if (/control/i.test(name)) return SlidersHorizontal;
	if (/canvas|home/i.test(name)) return PenLine;
	if (/card/i.test(name)) return PanelTop;
	if (/bash|terminal|shell/i.test(name)) return SquareTerminal;
	if (/search|grep|glob|find/i.test(name)) return Search;
	if (/file|read|write|edit|asset/i.test(name)) return FileText;
	return Wrench;
}

/** The thread as rows: calls that follow each other share one row, and each turn ends with what it made. */
export function rowsOf(events: Said[], folder: string, storyMade: string[]): Row[] {
	const rows: Row[] = [];
	const turns = new Map<string, Said[]>();
	const calls = new Map<string, Did>();
	const asks = new Map<string, AskRow>();
	/** Where each turn's last row is, so what it made goes right under it. */
	const lastRow = new Map<string, number>();
	for (const event of events) {
		const data = event.data ?? {};
		turns.set(event.turn, [...(turns.get(event.turn) ?? []), event]);
		const before = rows.length;
		if (event.kind === "message") rows.push({ kind: event.author === "person" ? "mine" : "said", seq: event.seq, text: String(data.text ?? "") });
		else if (event.kind === "tool.call") {
			const did: Did = { seq: event.seq, title: String(data.title ?? data.name ?? "Used a tool"), name: String(data.name ?? ""), input: data.input ?? {} };
			calls.set(String(data.id ?? ""), did);
			const run = rows.at(-1);
			if (run?.kind === "did" && lastRow.get(event.turn) === rows.length - 1) run.calls.push(did);
			else rows.push({ kind: "did", seq: event.seq, calls: [did] });
		} else if (event.kind === "tool.result") {
			const did = calls.get(String(data.use ?? ""));
			if (did) Object.assign(did, { result: String(data.content ?? ""), failed: data.error === true });
		} else if (event.kind === "ask") {
			const row: AskRow = { kind: "ask", seq: event.seq, ask: String(data.ask ?? ""), question: String(data.question ?? ""), choices: Array.isArray(data.choices) && data.choices.length > 0 ? data.choices.map(String) : ["Yes", "No"] };
			asks.set(row.ask, row);
			rows.push(row);
		} else if (event.kind === "answer") {
			const row = asks.get(String(data.ask ?? ""));
			if (row) row.answer = String(data.value ?? "");
		} else if (event.kind === "status" && data.failed) rows.push({ kind: "failed", seq: event.seq, text: String(data.failed) });
		if (rows.length > before || event.kind === "tool.call") lastRow.set(event.turn, rows.length - 1);
	}
	// what each turn made goes under its last row; the newest turn also carries what the story lists
	const newest = events.at(-1)?.turn;
	const places = [...lastRow.entries()].sort((a, b) => b[1] - a[1]);
	for (const [turn, at] of places) {
		const made = madeBy(turns.get(turn) ?? [], folder);
		if (turn === newest) for (const url of storyMade) if (!made.includes(url)) made.push(url);
		const last = rows[at];
		if (made.length > 0 && last && last.kind !== "mine") rows.splice(at + 1, 0, { kind: "made", seq: last.seq + 0.5, urls: made });
	}
	return rows;
}

/**
 * The question an agent's events leave unanswered, read in their order: each answer closes the
 * question asked before it under the same id. A runtime that starts again counts its questions
 * from one again, so an id alone does not say which question an answer was for.
 */
export function waitingAsk(events: Said[]): { ask: string; question: string; choices: string[] } | undefined {
	const waiting = new Map<string, { ask: string; question: string; choices: string[] }>();
	for (const event of events) {
		const data = (event.data ?? {}) as { ask?: unknown; question?: unknown; choices?: unknown };
		const ask = String(data.ask ?? "");
		if (event.kind === "answer") waiting.delete(ask);
		else if (event.kind === "ask" && ask) {
			// asked again under an id used before: it is the newest question
			waiting.delete(ask);
			waiting.set(ask, { ask, question: String(data.question ?? ""), choices: Array.isArray(data.choices) && data.choices.length > 0 ? data.choices.map(String) : ["Yes", "No"] });
		}
	}
	return [...waiting.values()].at(-1);
}

/** The newest question, while the agent still waits for its answer: an older one went with the turn that asked it. */
export function openAsk(rows: Row[], status: string | undefined): AskRow | undefined {
	const row = rows.findLast((one) => one.kind === "ask");
	return row?.kind === "ask" && row.answer === undefined && status === "asking" ? row : undefined;
}

/**
 * What is happening now with an agent, as one line: the tool running, the reply's newest line, its
 * question, what was made; before anything was said, that it is ready. `titleOf` names a URL.
 */
export function statusOf(rows: Row[], agent: { name: string; status: string } | undefined, titleOf: (url: string) => string): Status {
	const name = agent?.name ?? "The agent";
	const working = agent?.status === "working";
	const row = rows.at(-1);
	const waiting = openAsk(rows, agent?.status);
	if (waiting && row === waiting) return { words: `${name} asks: ${waiting.question}`, icon: CircleHelp, running: false, tool: false, ask: waiting };
	// it asks, and the question has not come yet (the thread is still being read)
	if (agent?.status === "asking" && !waiting) return { words: `${name} asks a question`, icon: CircleHelp, running: false, tool: false };
	if (!row) return { words: working ? `${name} is working on it` : `${name} is ready`, running: working, tool: true };
	if (row.kind === "mine") return { words: working ? `${name} is working on it` : "Sent", running: working, tool: true };
	if (row.kind === "did") {
		const call = row.calls.at(-1)!;
		return { words: call.title, icon: toolIcon(call.name), running: working, tool: true };
	}
	if (row.kind === "made") return { words: `Made ${row.urls.map(titleOf).join(", ")}`, icon: ArrowUpRight, running: false, tool: true };
	if (row.kind === "ask") return { words: `${name} asked: ${row.question}`, icon: CircleHelp, running: false, tool: false };
	const lines = row.text.split("\n").map((line) => line.trim()).filter(Boolean);
	return { words: lines.at(-1) ?? "", running: working, tool: false };
}

/**
 * What the folded composer reads: the agent's status while it works or asks, and nothing (the
 * placeholder stands) when it rests.
 */
export function foldedStatus(status: Status, agent: { status: string } | undefined): Status | undefined {
	return agent?.status === "working" || agent?.status === "asking" ? status : undefined;
}
