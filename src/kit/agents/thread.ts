// The thread with one agent as rows, and its status: what is happening now, in one line (spec 3.5).
// The status is read in three places: on an agent's face when the pointer rests on it, on the line
// over the field of its chat, and wherever an app shows what an agent is doing. The conversation
// (conversation.ts) draws the rows. Nothing here touches the page, so the rules can be checked on
// their own.

import { Bot, Check, CircleHelp, ListChecks, FileText, PanelTop, PenLine, Search, SlidersHorizontal, SquareTerminal, Wrench } from "lucide";
import type { IconNode } from "lucide";
import { tokensWords } from "../../api/words.ts";
import { gathered, madeBy, type Said, type Thing } from "./made.ts";
import { plainLine } from "./words.ts";

/** One separate task of a personal assistant's plan (3.21, E.7): it goes whole to one agent. */
export interface PlanTask {
	title: string;
	brief: string;
	agent: string | null;
	new?: { name: string; brief?: string; model?: string; effort?: string; face?: { color?: string; emoji?: string } };
	how: "start" | "steer" | "queue";
	ahead?: number;
	why?: string;
	sure?: boolean;
	state: "planned" | "sent" | "done" | "failed" | "stopped" | "dropped";
	said?: string | null;
	movedFrom?: string;
}

/** A personal assistant's routing card: the separate tasks of one message, and who takes each. */
export interface Plan {
	id: string;
	agent: string;
	state: "waiting" | "sent" | "dropped";
	learned?: { from: string; said: string }[];
	tasks: PlanTask[];
}

export interface Did {
	seq: number;
	title: string;
	name: string;
	input: unknown;
	result?: string;
	failed?: boolean;
}

/** One thing the thread shows, made from one event or a run of them. */
export type Row = (
	/** The person's own words; `via` is the app they were sent from, when an app sent them. */
	| { kind: "mine"; seq: number; text: string; steered?: boolean; via?: string }
	| { kind: "said" | "failed" | "note"; seq: number; text: string }
	| { kind: "did"; seq: number; calls: Did[] }
	| { kind: "made"; seq: number; things: Thing[] }
	| { kind: "ask"; seq: number; ask: string; question: string; choices: string[]; answer?: string }
	/** A message from another agent or from the core (a task an assistant sent, what came back to it). */
	| { kind: "relayed"; seq: number; text: string; from?: string }
	/** An assistant's routing card, as it now is: shown where it was first made. */
	| { kind: "plan"; seq: number; plan: Plan }
	/** A helper agent the runtime started (E.2 helpers): one row where it began, its steps inside, kept up to date also after its turn ended. */
	| { kind: "helper"; seq: number; id: string; title: string; state: HelperState; summary?: string; calls: Did[]; said?: string }
	/** The agent's to-do list for a turn (E.2 todo): one row where it first came, kept as it now is. */
	| { kind: "todo"; seq: number; items: TodoItem[] }
) & { turn?: string; streaming?: boolean };
export interface TodoItem {
	text: string;
	state: "pending" | "active" | "done";
}
export type HelperState = "running" | "done" | "failed" | "stopped";
export type HelperRow = Extract<Row, { kind: "helper" }>;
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

/** A turn's number: u7 is 7. */
const turnNumber = (turn: string | undefined) => Number(/^u(\d+)$/.exec(turn ?? "")?.[1] ?? Number.NaN);

/**
 * The thread as rows: calls that follow each other share one row, and each turn ends with what it
 * made. Words the person added to a running turn are marked; a rewind takes away the rows of the
 * turns it went back past (3.22), and it and a compacting leave a quiet note.
 */
export function rowsOf(events: Said[], folder: string): Row[] {
	let rows: Row[] = [];
	const turns = new Map<string, Said[]>();
	const calls = new Map<string, Did>();
	const asks = new Map<string, AskRow>();
	const plans = new Map<string, Extract<Row, { kind: "plan" }>>();
	const helpers = new Map<string, HelperRow>();
	const todos = new Map<string, Extract<Row, { kind: "todo" }>>();
	/** A helper's row, made where its first word came when its start was not heard. */
	const helperRow = (id: string, event: Said): HelperRow => {
		let row = helpers.get(id);
		if (!row) {
			row = { kind: "helper", seq: event.seq, turn: event.turn, id, title: "A helper", state: "running", calls: [] };
			helpers.set(id, row);
			rows.push(row);
		}
		return row;
	};
	/** Where each turn's last row is, so what it made goes right under it. */
	const lastRow = new Map<string, number>();
	for (const event of events) {
		const data = event.data ?? {};
		const said = turns.get(event.turn);
		if (said) said.push(event);
		else turns.set(event.turn, [event]);
		const before = rows.length;
		const from = data.from as { kind?: string; id?: string } | undefined;
		// a helper's own steps go inside its row, not among the agent's
		const helperId = typeof data.helper === "string" && event.kind !== "ask" ? data.helper : null;
		if (event.kind === "todo" && Array.isArray(data.items)) {
			// one list per turn, shown where it first came, ticking as it changes
			const items = (data.items as { text?: unknown; state?: unknown }[]).map((item) => ({ text: String(item.text ?? ""), state: item.state === "done" || item.state === "active" ? item.state : "pending" }) as TodoItem);
			const known = todos.get(event.turn);
			if (known) known.items = items;
			else {
				const row: Extract<Row, { kind: "todo" }> = { kind: "todo", seq: event.seq, turn: event.turn, items };
				todos.set(event.turn, row);
				rows.push(row);
			}
			continue;
		}
		if (event.kind === "helper" && typeof data.id === "string") {
			const row = helperRow(data.id, event);
			if (typeof data.title === "string" && data.title) row.title = data.title;
			if (data.state === "running" || data.state === "done" || data.state === "failed" || data.state === "stopped") row.state = data.state;
			if (typeof data.summary === "string" && data.summary) row.summary = data.summary;
			continue;
		}
		if (helperId) {
			const row = helperRow(helperId, event);
			if (event.kind === "tool.call") {
				const did: Did = { seq: event.seq, title: String(data.title ?? data.name ?? "Used a tool"), name: String(data.name ?? ""), input: data.input ?? {} };
				calls.set(String(data.id ?? ""), did);
				row.calls.push(did);
			} else if (event.kind === "tool.result") {
				const did = calls.get(String(data.use ?? ""));
				if (did) Object.assign(did, { result: String(data.content ?? ""), failed: data.error === true });
			} else if (event.kind === "message") row.said = String(data.text ?? "");
			continue;
		}
		if (event.kind === "message" && event.author !== "person" && (from?.kind === "agent" || from?.kind === "core")) rows.push({ kind: "relayed", seq: event.seq, turn: event.turn, text: String(data.text ?? ""), ...(from.kind === "agent" && from.id ? { from: from.id } : {}) });
		else if (event.kind === "message") rows.push(event.author === "person" ? { kind: "mine", seq: event.seq, turn: event.turn, text: String(data.text ?? ""), ...(data.steered === true ? { steered: true } : {}), ...(from?.kind === "app" && typeof (from as { url?: unknown }).url === "string" ? { via: (from as { url: string }).url } : {}) } : { kind: "said", seq: event.seq, turn: event.turn, text: String(data.text ?? "") });
		else if (event.kind === "plan" && typeof data.id === "string") {
			// a plan is shown once, where it was made, as it now is: what the person did to it and what came back
			const known = plans.get(data.id);
			if (known) known.plan = data as unknown as Plan;
			else {
				const row: Extract<Row, { kind: "plan" }> = { kind: "plan", seq: event.seq, turn: event.turn, plan: data as unknown as Plan };
				plans.set(data.id, row);
				rows.push(row);
			}
		}
		else if (event.kind === "tool.call") {
			const did: Did = { seq: event.seq, title: String(data.title ?? data.name ?? "Used a tool"), name: String(data.name ?? ""), input: data.input ?? {} };
			calls.set(String(data.id ?? ""), did);
			const run = rows.at(-1);
			if (run?.kind === "did" && lastRow.get(event.turn) === rows.length - 1) run.calls.push(did);
			else rows.push({ kind: "did", seq: event.seq, turn: event.turn, calls: [did] });
		} else if (event.kind === "tool.result") {
			const did = calls.get(String(data.use ?? ""));
			if (did) Object.assign(did, { result: String(data.content ?? ""), failed: data.error === true });
		} else if (event.kind === "ask") {
			// a helper's question says whose it is
			const helper = typeof data.helper === "string" ? helpers.get(data.helper) : undefined;
			const row: AskRow = { kind: "ask", seq: event.seq, turn: event.turn, ask: String(data.ask ?? ""), question: `${helper ? `${helper.title}: ` : ""}${String(data.question ?? "")}`, choices: Array.isArray(data.choices) && data.choices.length > 0 ? data.choices.map(String) : ["Yes", "No"] };
			asks.set(row.ask, row);
			rows.push(row);
		} else if (event.kind === "answer") {
			const row = asks.get(String(data.ask ?? ""));
			if (row) row.answer = String(data.value ?? "");
		} else if (event.kind === "status" && typeof data.note === "string" && data.note) rows.push({ kind: "note", seq: event.seq, turn: event.turn, text: data.note });
		else if (event.kind === "status" && typeof data.begun === "string") rows.push({ kind: "note", seq: event.seq, turn: event.turn, text: `Went on by itself: ${data.begun}` });
		else if (event.kind === "status" && data.failed) rows.push({ kind: "failed", seq: event.seq, turn: event.turn, text: String(data.failed) });
		else if (event.kind === "status" && typeof data.rewound === "string") {
			// what came from that turn on is gone from the agent's conversation, so it goes from the thread
			const from = turnNumber(data.rewound);
			rows = rows.filter((row) => !(turnNumber(row.turn) >= from));
			for (const turn of [...lastRow.keys()]) if (turnNumber(turn) >= from) lastRow.delete(turn);
			const undone = Number(data.undone ?? 0);
			rows.push({ kind: "note", seq: event.seq, text: undone > 0 ? `Went back to before a message, and took back what ${undone} turn${undone === 1 ? "" : "s"} changed` : "Went back to before a message" });
			continue;
		} else if (event.kind === "status" && data.compacted && typeof data.compacted === "object") {
			const { before, after } = data.compacted as { before?: number; after?: number };
			rows.push({ kind: "note", seq: event.seq, turn: event.turn, text: before && after ? `The conversation was shortened, from ${tokensWords(before)} to ${tokensWords(after)} tokens` : "The conversation was shortened" });
		}
		if (rows.length > before || event.kind === "tool.call") lastRow.set(event.turn, rows.length - 1);
	}
	// what each turn made goes under its last row; what the whole task made is the story's to tell
	const places = [...lastRow.entries()].sort((a, b) => b[1] - a[1]);
	for (const [turn, at] of places) {
		const made = madeBy(turns.get(turn) ?? [], folder);
		const last = rows[at];
		if (made.length > 0 && last && last.kind !== "mine") rows.splice(at + 1, 0, { kind: "made", seq: last.seq + 0.5, things: made });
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

/** The work under way that a conversation shows turning: the tool calls still running, and whether the agent thinks. */
export interface Turning {
	/** The calls that have not answered yet, by their place in the conversation. */
	calls: Set<number>;
	/** True while the agent works with nothing to show for it: no call running, no helper at work, no words arriving. */
	thinking: boolean;
}

/**
 * What turns while an agent works. A call counts as running only until the agent says something
 * after it: a runtime that never tells a call's result must not leave it turning for the whole turn.
 */
export function turningOf(rows: Row[], status: string | undefined): Turning {
	const calls = new Set<number>();
	if (status !== "working") return { calls, thinking: false };
	let helping = false;
	for (let place = rows.length - 1; place >= 0; place--) {
		const row = rows[place]!;
		if (row.kind === "did") for (const did of row.calls) if (did.result === undefined) calls.add(did.seq);
		if (row.kind === "helper") helping ||= row.state === "running";
		// what a turn made is listed after it, and a to-do list stays where it first came: neither says the work went on
		if (row.kind !== "did" && row.kind !== "helper" && row.kind !== "todo" && row.kind !== "made") break;
	}
	const last = rows.at(-1);
	const writing = last?.kind === "said" && last.streaming === true;
	return { calls, thinking: calls.size === 0 && !helping && !writing };
}

/**
 * What is happening now with an agent, as one line: the tool running, the reply's newest line, its
 * question, what was made; before anything was said, that it is ready. `titleOf` names a URL.
 */
export function statusOf(rows: Row[], agent: { name: string; status: string; helpers?: { title?: string }[] } | undefined, titleOf: (url: string) => string): Status {
	const name = agent?.name ?? "The agent";
	const working = agent?.status === "working";
	// resting itself, with helpers still at work: the line says so
	const helping = agent?.helpers?.length ?? 0;
	if (!working && agent?.status !== "asking" && helping > 0) {
		return { words: helping === 1 ? `Helper working: ${agent?.helpers?.[0]?.title ?? "a helper"}` : `${helping} helpers working`, icon: Bot, running: true, tool: true };
	}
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
	if (row.kind === "made") return { words: madeWords(row.things, titleOf), icon: Check, running: false, tool: true };
	if (row.kind === "ask") return { words: `${name} asked: ${row.question}`, icon: CircleHelp, running: false, tool: false };
	if (row.kind === "plan") return { words: planWords(row.plan), running: working, tool: false };
	if (row.kind === "helper") return { words: helperWords(row), icon: Bot, running: working, tool: true };
	if (row.kind === "todo") return { words: todoWords(row.items), icon: ListChecks, running: working, tool: true };
	const lines = row.text.split("\n").map((line) => plainLine(line).trim()).filter(Boolean);
	return { words: lines.at(-1) ?? "", running: working, tool: false };
}

/** What a turn made in one line: its first thing by name, and how many more there are. */
function madeWords(things: Thing[], titleOf: (url: string) => string): string {
	const [first, ...rest] = gathered(things);
	if (!first) return "Done";
	const name = first.pictures ? `${first.pictures.length} pictures` : (first.thing.title ?? titleOf(first.thing.url));
	return `Made ${name}${rest.length ? ` and ${rest.length} more` : ""}`;
}

/** A to-do list in one line: how far it is, and what is being done now. */
function todoWords(items: TodoItem[]): string {
	const done = items.filter((item) => item.state === "done").length;
	const now = items.find((item) => item.state === "active");
	return `${done} of ${items.length} done${now ? `: ${now.text}` : ""}`;
}

/** A helper in one line: what it is doing now, or how it ended. */
export function helperWords(row: HelperRow): string {
	if (row.state === "running") return `${row.title}: ${row.calls.at(-1)?.title ?? "working"}`;
	const ended = { done: "done", failed: "could not finish", stopped: "stopped" }[row.state];
	return row.summary ? `${row.title}, ${ended}: ${row.summary}` : `${row.title}, ${ended}`;
}

/** A plan in one line, for the status. */
function planWords(plan: Plan): string {
	const kept = plan.tasks.filter((task) => task.state !== "dropped");
	const count = `${kept.length} task${kept.length === 1 ? "" : "s"}`;
	if (plan.state === "waiting") return `A plan of ${count} waits for you`;
	if (plan.state === "dropped") return "The plan was dropped";
	const open = kept.filter((task) => task.state === "sent").length;
	return open > 0 ? `${open} of ${count} at work` : `All ${count} came back`;
}

/** How a task goes to its agent, in words. */
export function howWords(task: Pick<PlanTask, "how" | "ahead">): string {
	if (task.how === "steer") return "Added to its work";
	if (task.how === "queue") return task.ahead ? `Waits behind ${task.ahead}` : "Waits its turn";
	return "Starts now";
}

/** Where a sent task is, in words. */
export function stateWords(state: PlanTask["state"]): string {
	return { planned: "", sent: "At work", done: "Done", failed: "Could not finish", stopped: "Stopped", dropped: "Dropped" }[state];
}
