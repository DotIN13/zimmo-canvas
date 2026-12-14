import { expect, test } from "vitest";
import { summarize, untilWords, windowWords } from "./usage.ts";

test("usage is summed by day over every agent, and by agent, most costly first", () => {
	const { byDay, byAgent } = summarize([
		{ day: "2026-12-12", agent: "ada", turns: 2, tokens: 1000, cost: 0.5 },
		{ day: "2026-12-13", agent: "ada", turns: 1, tokens: 500, cost: 0.25 },
		{ day: "2026-12-13", agent: "bo", turns: 3, tokens: 9000, cost: null },
	]);
	expect(byDay).toEqual([{ day: "2026-12-13", turns: 4, tokens: 9500, cost: 0.25 }, { day: "2026-12-12", turns: 2, tokens: 1000, cost: 0.5 }]);
	expect(byAgent.map((one) => one.agent)).toEqual(["ada", "bo"]);
	expect(byAgent[1]!.cost).toBeNull();
});

test("a limit's window and its reset are said in plain words", () => {
	expect(windowWords("five_hour")).toBe("Five-hour limit");
	expect(windowWords("something_new")).toBe("Plan limit");
	const now = 1_000_000_000_000;
	expect(untilWords(now + 40 * 60_000, now)).toBe("resets in 40 min");
	expect(untilWords(now + 130 * 60_000, now)).toBe("resets in 2 h 10 min");
	expect(untilWords(now + 5 * 24 * 3_600_000, now)).toBe("resets in 5 days");
	expect(untilWords(null, now)).toBe("");
});
