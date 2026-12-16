// The helper agents Codex starts for an agent (its sub-agents, E.2's helpers), each in a thread of its
// own: told as they start, as they work (their threads' items are their steps) and as they end, also
// after the turn that started them ended.

import type { Json } from "../contract.ts";
import type { Peer } from "./app-server.ts";
import { collabStateOf, failureOf, helperEndOf, helperNameOf, type HelperState, linesOf, summaryOf } from "./events.ts";

/** How long a stopped helper is given to say it stopped before it is told as stopped here. */
const HELPER_STOP_WAIT = 4000;

/** A helper agent Codex started for this agent: a thread of its own (E.2's helpers). */
export interface Helper {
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

/** The agent whose helpers these are. */
export interface HelperHost {
	say(line: Json): void;
	/** The turn a helper is told under when nothing more exact is known. */
	turn(): string;
	/** The app-server, while there is one. */
	peer(): Peer | null;
	cwd(): string;
	/** Has what a helper's thread says and asks handed to the agent. */
	follow(thread: string): void;
}

export type HelperThreads = ReturnType<typeof helperThreads>;

export function helperThreads(host: HelperHost) {
	/** By their thread's id, kept after they end so a later turn of theirs is known. */
	const helpers = new Map<string, Helper>();
	/** Items they started, by id: a file change's approval names its files from here. */
	const items = new Map<string, Json>();
	/** One ended since `cameBack` was last asked. */
	let ended = false;

	/** Tells the core a helper's state. */
	function tell(helper: Helper, summary?: string) {
		host.say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state: helper.state, ...(summary ? { summary } : {}) } });
	}

	/**
	 * A helper is working: announced when it is new, told again when its title got better or when it
	 * works again after it ended (only when `revive`: a late word of its start must not undo its end).
	 */
	function working(id: string, how: { title?: string; rank?: number; turn?: string; revive?: boolean } = {}): Helper {
		const title = summaryOf(how.title).slice(0, 80);
		const rank = title ? (how.rank ?? 1) : 0;
		let helper = helpers.get(id);
		if (!helper) {
			helper = { id, title: title || "A helper", rank, turn: how.turn || host.turn(), state: "running", codexTurn: null, last: "", error: "", timer: null };
			helpers.set(id, helper);
			host.follow(id);
			tell(helper);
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
		if (changed) tell(helper);
		return helper;
	}

	/** A helper ended: told once, with a one-line summary from what it said last. */
	function end(id: string, state: Exclude<HelperState, "running">, said?: unknown) {
		const helper = helpers.get(id);
		if (!helper || helper.state !== "running") return;
		if (helper.timer) clearTimeout(helper.timer);
		helper.timer = null;
		helper.state = state;
		helper.codexTurn = null;
		ended = true;
		const words = summaryOf(said) || summaryOf(state === "failed" ? helper.error : "") || summaryOf(helper.last);
		tell(helper, words || (state === "done" ? "Finished" : state === "failed" ? "Failed" : "Stopped"));
	}

	/**
	 * Stops every helper still working: its thread's turn interrupted, and, when `tell`, told as stopped
	 * should Codex not say so in time.
	 */
	function stop(tell: boolean) {
		for (const helper of helpers.values()) {
			if (helper.state !== "running" || helper.timer) continue;
			if (tell) {
				helper.timer = setTimeout(() => end(helper.id, "stopped"), HELPER_STOP_WAIT);
				helper.timer.unref?.();
			}
			const mine = host.peer();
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
	function heard(id: string, method: string, params: Json) {
		if (method === "thread/closed") return end(id, "stopped");
		if (method === "turn/started") {
			const helper = working(id, { revive: true });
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
			if (state) end(id, state, state === "failed" ? failureOf(turn.error) : undefined);
			return;
		}
		if (method !== "item/started" && method !== "item/completed") return;
		const item = params.item ?? {};
		const helper = working(id);
		if (method === "item/started") items.set(String(item.id), item);
		else items.delete(String(item.id));
		if (method === "item/completed" && item.type === "agentMessage" && String(item.text ?? "").trim()) helper.last = String(item.text);
		// a helper's own helpers are told by their own threads; its compacting is its own conversation's
		if (item.type === "collabAgentToolCall" || item.type === "subAgentActivity") return told(method, item, helper.turn);
		for (const one of linesOf(method === "item/started" ? "started" : "completed", item, host.cwd())) {
			if (!one.line) host.say({ type: "event", turn: helper.turn, kind: one.kind, data: one.data, helper: id });
		}
	}

	/**
	 * What a thread says of the helpers it started (its collabAgentToolCall and subAgentActivity items):
	 * which helper a spawn made and its task, and how each one the thread waited on or closed ended.
	 */
	function told(method: string, item: Json, turn: string) {
		if (item.type === "subAgentActivity") {
			const id = String(item.agentThreadId ?? "");
			if (!id) return;
			if (item.kind === "interrupted") return end(id, "stopped");
			if (item.kind === "completed") return end(id, "done");
			working(id, { title: helperNameOf(item), rank: 1, turn, revive: item.kind === "interacted" });
			return;
		}
		const receivers: string[] = (Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []).map(String).filter(Boolean);
		if (item.tool === "spawnAgent") for (const id of receivers) working(id, { title: item.prompt, rank: 2, turn });
		if (method !== "item/completed") return;
		for (const [id, state] of Object.entries(item.agentsStates && typeof item.agentsStates === "object" ? item.agentsStates : {})) {
			const now = collabStateOf((state as Json)?.status);
			if (now === "running") working(id, { turn });
			else if (now) end(id, now, (state as Json)?.message);
		}
	}

	return {
		get: (id: string) => helpers.get(id),
		item: (id: string) => items.get(id),
		working,
		heard,
		told,
		stop,
		/** The app-server they ran in is gone, and they with it. */
		lost(why: string) {
			for (const helper of helpers.values()) end(helper.id, "failed", why);
			items.clear();
		},
		/** Whether one ended since this was last asked: what a turn Codex begins by itself is likely for. */
		cameBack(): boolean {
			const was = ended;
			ended = false;
			return was;
		},
	};
}
