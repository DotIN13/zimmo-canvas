// Where each turn began in a runtime's own conversation, by turn: what a rewind and a fork cut at. The
// core keeps them between runs and hands them back; what this process saw itself stands over those.

import type { Json } from "./contract.ts";

/** Takes in the core's marks for the turns not known here. */
export function takeMarks(known: Map<string, string>, given: Json): void {
	if (!given || typeof given !== "object") return;
	for (const [turn, mark] of Object.entries(given)) if (!known.has(turn) && typeof mark === "string" && mark) known.set(turn, mark);
}
