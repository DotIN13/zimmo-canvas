// The questions a runtime asked the person and still waits on, so that a stop takes all of them back.

import type { Json, Wire } from "./contract.ts";

export interface Asks {
	/** Asks, and waits for the answer: null when the question was taken back. A `signal` that fires takes this one back. */
	ask(turn: string, question: string, choices: string[], detail?: Json, how?: { helper?: string; signal?: AbortSignal }): Promise<Json>;
	/** Takes back every question still waiting. */
	withdraw(): void;
}

export function asks(wire: Pick<Wire, "ask">): Asks {
	const waiting = new Set<{ withdraw(): void }>();
	return {
		async ask(turn, question, choices, detail, { helper, signal } = {}) {
			const one = wire.ask(turn, question, choices, detail, helper ? { helper } : undefined);
			waiting.add(one);
			signal?.addEventListener("abort", () => one.withdraw(), { once: true });
			try {
				return await one.answer;
			} finally {
				waiting.delete(one);
			}
		},
		withdraw() {
			for (const one of [...waiting]) one.withdraw();
			waiting.clear();
		},
	};
}
