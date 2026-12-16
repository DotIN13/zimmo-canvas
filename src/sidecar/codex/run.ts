// One turn as Codex runs it: ZimmoCanvas's id and Codex's, and what the turn has gathered so far.

import type { Json } from "../contract.ts";

/** A turn running: ZimmoCanvas's id, Codex's once known, and what the turn has gathered. */
export interface Running {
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

/** A new turn's state: ZimmoCanvas's id, and Codex's once it is known. */
export function newRun(turn: string): Running {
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
export const alive = (run: Running | null): run is Running => !!run && !run.finished;

/** The id Codex knows a run's live turn by, to interrupt, steer or change it. */
export const activeOf = (run: Running): string | null => run.inner ?? run.codex;
