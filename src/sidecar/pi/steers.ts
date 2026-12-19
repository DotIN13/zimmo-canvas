// Words added to a running turn, followed in pi's queue until pi reads them, and given back until
// then (spec E.8 recall). Pi tells its queue whole each time it changes (`queue_update`) and takes a
// message out as it starts reading it, so words of ours that left the queue were read. It gives back
// its whole queue or none of it (`clearQueue`): to take one message back, the queue is cleared and
// the others are handed over again, in the order they came.

import type { Json } from "../contract.ts";

/** Words handed to pi and not read yet. */
interface Waiting {
	/** The core's name for them. */
	steer: string;
	words: string;
	images: Json[];
	/** As pi's queue names them, after its templates and skills; unknown until pi has queued them. */
	text?: string;
}

export interface Steers {
	/** Whether this pi can give words back. */
	recalls(): boolean;
	/** Hands words to pi under the core's name for them. */
	add(steer: string, words: string, images: Json[]): Promise<void>;
	/** Takes words back: false when pi has read them. */
	back(steer: string): Promise<boolean>;
	/** Pi's session said something. */
	heard(event: Json): void;
	/** The turn is over: what pi never read is taken out of its queue, and named. */
	left(): string[];
}

export function steersOf(given: { session(): Json; read(steer: string): void; lost(steer: string): void }): Steers {
	const unread: Waiting[] = [];
	/** The words being handed to pi now: the next queue it tells of that is one longer ends with them. */
	let adding: Waiting | null = null;
	/** How many messages pi's queue held when it last told of it. */
	let length = 0;
	/** Handing over and taking back wait on pi, one at a time. */
	let line: Promise<unknown> = Promise.resolve();
	const inLine = <T>(work: () => Promise<T>): Promise<T> => {
		const next = line.then(work, work);
		line = next.catch(() => undefined);
		return next;
	};
	const drop = (one: Waiting) => {
		const at = unread.indexOf(one);
		if (at >= 0) unread.splice(at, 1);
		return at >= 0;
	};

	/** Hands one message to pi, and learns how its queue names it. */
	async function hand(one: Waiting) {
		const session = given.session();
		one.text = undefined;
		length = session.getSteeringMessages().length;
		adding = one;
		try {
			await session.steer(one.words, one.images.length ? one.images : undefined);
		} catch (error) {
			// pi did not take them: they are the next turn instead
			if (drop(one)) given.lost(one.steer);
			throw error;
		} finally {
			if (adding === one) adding = null;
		}
		// given back while pi was taking them (the turn ended): out of its queue again
		if (!unread.includes(one)) return void (one.text !== undefined && requeue(one.text));
		// never queued: an extension of the person's took the words itself
		if (one.text === undefined && drop(one)) given.read(one.steer);
	}

	/** Clears pi's queue and hands back all of it but one message, in order. Ours are handed over anew, so their images go along. */
	async function requeue(without: string) {
		const session = given.session();
		const ours = unread.filter((one) => one.text !== undefined);
		/** Ours by how pi's queue names them, oldest first: two may have the same words. */
		const named = new Map<string, Waiting[]>();
		for (const one of ours) named.set(one.text!, [...(named.get(one.text!) ?? []), one]);
		// unknown to pi's queue from here: its telling of the empty queue is no reading of them
		for (const one of ours) one.text = undefined;
		const had = session.clearQueue();
		let skipped = false;
		for (const text of had.steering ?? []) {
			if (!skipped && text === without) {
				skipped = true;
				continue;
			}
			const mine = named.get(text)?.shift();
			try {
				if (mine) await hand(mine);
				// a message an extension queued: its words go back as they were
				else await session.steer(text);
			} catch (error) {
				console.error(`Pi did not take queued words again: ${(error as Error)?.message ?? error}`);
			}
		}
		for (const text of had.followUp ?? []) await session.followUp(text).catch((error: unknown) => console.error(error));
	}

	return {
		recalls: () => typeof given.session()?.clearQueue === "function" && typeof given.session()?.getSteeringMessages === "function",
		add: (steer, words, images) =>
			inLine(async () => {
				const one: Waiting = { steer, words, images };
				unread.push(one);
				await hand(one);
			}),
		back: (steer) =>
			inLine(async () => {
				const one = unread.find((kept) => kept.steer === steer);
				if (!one) return false;
				drop(one);
				if (given.session() && one.text !== undefined) await requeue(one.text);
				return true;
			}),
		heard(event) {
			if (event?.type !== "queue_update") return;
			const queue: string[] = [...(event.steering ?? [])];
			if (adding && adding.text === undefined && queue.length === length + 1) adding.text = queue.at(-1);
			length = queue.length;
			// pi takes a message out of its queue as it starts reading it, the oldest first: of ours, the
			// newest are matched with what still waits, so of two with the same words the older was read
			const read: Waiting[] = [];
			for (const one of [...unread].reverse()) {
				if (one.text === undefined) continue;
				const at = queue.lastIndexOf(one.text);
				if (at >= 0) queue.splice(at, 1);
				else read.unshift(one);
			}
			for (const one of read) if (drop(one)) given.read(one.steer);
		},
		left() {
			if (!unread.length) return [];
			const names = unread.map((one) => one.steer);
			const queued = unread.some((one) => one.text !== undefined);
			unread.length = 0;
			// with none of ours known to it any more, the queue pi tells of next reads none
			try {
				if (queued) given.session()?.clearQueue?.();
			} catch {}
			return names;
		},
	};
}
