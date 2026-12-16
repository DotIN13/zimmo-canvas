import { expect, test } from "vitest";
import { ordered, paceOf, resetWords, tightest, type Limit } from "./limits.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Tuesday, 15 December 2026, 11 in the evening, where the checks run. */
const now = new Date(2026, 11, 15, 23, 0).getTime();
/** Sunday, 9 in the evening, as a runtime says it: a moment early. */
const sunday = new Date(2026, 11, 20, 21, 0).getTime() - 155;
const fable: Limit = { window: "seven_day_fable", title: "Fable", used: 0.74, resets: sunday, status: "allowed" };
const week: Limit = { window: "seven_day", used: 0.43, resets: sunday, status: "allowed" };
const session: Limit = { window: "five_hour", used: 0.12, resets: now + 3 * HOUR, status: "allowed" };

test("a plan that will not last says when it runs out, and warns when that is soon", () => {
	// 50 of 168 hours have passed
	expect(paceOf(fable, now)).toMatchObject({ used: 0.74, tone: "warn", says: "At this pace it runs out tomorrow, around 5 PM" });
	expect(paceOf(fable, now)!.even).toBeCloseTo(50 / 168, 3);
	expect(paceOf(week, now)).toMatchObject({ tone: "calm", says: "At this pace it runs out on Friday evening" });
	// behind an even pace it says nothing
	expect(paceOf(session, now)).toMatchObject({ tone: "calm" });
	expect(paceOf(session, now)!.says).toBeUndefined();
	// too early in its window to go by, however much an hour took
	expect(paceOf({ ...week, used: 0.05, resets: now + 7 * DAY - HOUR }, now)).toEqual({ used: 0.05, tone: "calm" });
	expect(paceOf({ ...session, used: 0 }, now)).toEqual({ used: 0, tone: "calm" });
	// nearly spent is a warning though it lasts
	expect(paceOf({ ...week, used: 0.95, resets: now + HOUR }, now)).toMatchObject({ tone: "warn" });
});

test("a limit whose use is not known, or that has started again since, is not drawn as an empty one", () => {
	expect(paceOf({ window: "seven_day", resets: sunday }, now)).toBeUndefined();
	expect(paceOf({ ...week, resets: now - 1 }, now)).toBeUndefined();
});

test("what runs out first is listed first, then the shorter window", () => {
	const last = { ...week, used: 0.1 };
	expect(ordered([last, week, session, fable], now)).toEqual([fable, week, session, last]);
	expect(ordered([fable, { ...week, used: 1 }], now)[0]!.window).toBe("seven_day");
	expect(resetWords([session, fable], now)).toBe("Week resets Sunday, 9 PM");
	expect(resetWords([{ window: "overage", used: 0.1 }], now)).toBe("");
	expect(tightest([session, week, { window: "monthly" }])).toBe(week);
	expect(tightest([{ window: "monthly" }])).toBeUndefined();
});
