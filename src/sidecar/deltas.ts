// A reply's words as they are written, told as `delta` events (can.stream): gathered so the page gets
// at most one every DELTA_GAP. Every runtime whose replies arrive word by word uses it.

import type { Json } from "./contract.ts";

/** The shortest time between two `delta` events, in milliseconds: at most 20 a second. */
export const DELTA_GAP = 50;

export interface Deltas {
	/** New words of a turn's reply: told at once when the last were told long enough ago, else gathered for the next. */
	heard(turn: string, text: string): void;
	/** Tells the words waiting now: what comes next (a whole message, a tool call, the turn's end) goes after them. */
	tell(): void;
	/** Lets the words waiting go: the message that holds them whole is told instead, or nobody needs them. */
	drop(): void;
}

export function deltas(say: (line: Json) => void): Deltas {
	let words = "";
	let whose = "";
	let told = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;

	function drop() {
		if (timer) clearTimeout(timer);
		timer = null;
		words = "";
	}

	function tell() {
		const text = words;
		drop();
		if (!text) return;
		told = Date.now();
		say({ type: "event", turn: whose, kind: "delta", data: { text } });
	}

	return {
		heard(turn, text) {
			if (!text) return;
			if (whose !== turn) tell();
			whose = turn;
			words += text;
			const wait = DELTA_GAP - (Date.now() - told);
			if (wait <= 0) return tell();
			if (timer) return;
			timer = setTimeout(tell, wait);
			timer.unref?.();
		},
		tell,
		drop,
	};
}
