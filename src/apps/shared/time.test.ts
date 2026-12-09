import { expect, test } from "vitest";
import { ago, day, dayWhen, shortWhen } from "./time.ts";

const now = new Date(2026, 11, 7, 15, 0, 0).getTime();
const before = (ms: number) => now - ms;

test("how long ago is said in a few words", () => {
	expect(ago(before(10_000), now)).toBe("just now");
	expect(ago(before(60_000), now)).toBe("1 min ago");
	expect(ago(before(29 * 60_000), now)).toBe("29 min ago");
	expect(ago(before(3 * 3_600_000), now)).toBe("3 h ago");
	expect(ago(before(30 * 3_600_000), now)).toBe("yesterday");
	expect(ago(before(4 * 86_400_000), now)).toBe("4 days ago");
	expect(ago(before(20 * 86_400_000), now)).toBe("17 Nov");
});

test("a date in another year says the year", () => {
	expect(day(new Date(2025, 2, 3).getTime(), now)).toBe("3 Mar 2025");
	expect(day(new Date(2026, 2, 3).getTime(), now)).toBe("3 Mar");
});

test("a time that is not a number says nothing", () => {
	expect(ago(Number.NaN, now)).toBe("");
});

test("when something happened, as a list says it", () => {
	expect(shortWhen(new Date(2026, 11, 7, 14, 6).getTime(), now)).toBe("14:06");
	expect(shortWhen(new Date(2026, 11, 6, 23, 0).getTime(), now)).toBe("Yesterday");
	expect(shortWhen(new Date(2026, 11, 2, 9, 0).getTime(), now)).toBe("2 Dec");
	expect(dayWhen(new Date(2026, 11, 7, 9, 5).getTime(), now)).toBe("Today, 09:05");
	expect(dayWhen(new Date(2026, 11, 6, 9, 5).getTime(), now)).toBe("Yesterday");
});
