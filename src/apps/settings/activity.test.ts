import { expect, test } from "vitest";
import { byAgent, money, sumOf, turnsWords, type Row } from "./activity.ts";

const rows: Row[] = [
	{ day: "2026-12-15", agent: "ada", account: "machine", turns: 2, tokens: 10, cost: 119.2 },
	{ day: "2026-12-15", agent: "bo", account: "k1", turns: 3, tokens: 10, cost: 4.2 },
	{ day: "2026-12-14", agent: "ada", account: "machine", turns: 1, tokens: 10, cost: 2 },
	{ day: "2026-12-14", agent: "cy", account: "c1", turns: 5, tokens: 10 },
	{ day: "2026-12-14", agent: "di", account: "c1", turns: 9, tokens: 10 },
];

test("turns are summed, and an agent with no known cost comes after those with one", () => {
	expect(sumOf(rows)).toEqual({ turns: 20, cost: 125.4 });
	expect(sumOf(rows.slice(3))).toEqual({ turns: 14, cost: null });
	expect(byAgent(rows)).toEqual([{ agent: "ada", turns: 3, cost: 121.2 }, { agent: "bo", turns: 3, cost: 4.2 }, { agent: "di", turns: 9, cost: null }, { agent: "cy", turns: 5, cost: null }]);
	expect([money(4.2), money(1234.5), turnsWords(1), turnsWords(1198)]).toEqual(["$4.20", "$1,235", "1 turn", "1,198 turns"]);
});
