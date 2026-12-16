// What agents' turns used, summed for the Usage page (spec 3.22): by day for its chart, by agent for
// the list under it. Days are the person's own, by the calendar of the machine they look from.

import type { Answer } from "../../api/gen/api.ts";

/** One agent's turns on one day, paid by one account. */
export type Row = NonNullable<Answer<"usage.read">["days"]>[number];
export interface Sum {
	turns: number;
	/** In US dollars; null when no turn said what it cost. */
	cost: number | null;
}

/** A day by its date where the person is, as usage.read names it: "2026-12-15". */
export const dayName = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** The last days up to today, oldest first. */
export function lastDays(count: number, now: number): string[] {
	const today = new Date(now);
	// by the calendar, not by 24 hours: a day the clocks change on is longer or shorter
	return Array.from({ length: count }, (_, at) => dayName(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (count - 1 - at))));
}

/** The moment a day's name stands for: its noon, the same day in every reading. */
export const noonOf = (day: string): Date => new Date(`${day}T12:00:00`);

export function sumOf(rows: Row[]): Sum {
	return rows.reduce<Sum>((sum, row) => ({ turns: sum.turns + (row.turns ?? 0), cost: typeof row.cost === "number" ? (sum.cost ?? 0) + row.cost : sum.cost }), { turns: 0, cost: null });
}

/** Each agent's sum, most costly first; those with no known cost last, by their turns. */
export function byAgent(rows: Row[]): ({ agent: string } & Sum)[] {
	const agents = [...new Set(rows.map((row) => row.agent ?? ""))];
	return agents.map((agent) => ({ agent, ...sumOf(rows.filter((row) => row.agent === agent)) })).sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || b.turns - a.turns);
}

/** Dollars as the page shows them: cents only while they matter. */
export const money = (cost: number): string => `$${cost < 10 ? cost.toFixed(2) : Math.round(cost).toLocaleString("en-US")}`;

export const turnsWords = (turns: number): string => `${turns.toLocaleString("en-US")} ${turns === 1 ? "turn" : "turns"}`;

/**
 * What the dollars are, since most of them are no bill: a plan covers its turns whatever they would
 * have cost. `byUse` are the accounts that do get a bill.
 */
export function costWords(rows: Row[], byUse: string[]): string {
	const { cost, turns } = sumOf(rows);
	if (!turns) return "No activity";
	if (cost === null) return "Their runtimes don't say what they cost";
	const billed = sumOf(rows.filter((row) => row.account && byUse.includes(row.account))).cost ?? 0;
	if (billed > 0) return billed >= cost - 0.005 ? "Billed to your API accounts" : `At API prices. ${money(billed)} is billed to your API accounts, and your plans cover the rest`;
	// turns from before turns said who paid may have been billed, when there is an account that bills
	if (byUse.length && rows.some((row) => !row.account)) return "At API prices";
	return "At API prices. Your plans cover it, so it isn't a bill";
}
