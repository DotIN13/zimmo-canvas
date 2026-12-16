import { describe, expect, it } from "vitest";
import { seated, unseen, type Standing } from "./crowd.ts";

/** A hundred agents at rest, but for those named. */
const hundred = (said: Record<number, Partial<Standing>> = {}): Standing[] => Array.from({ length: 100 }, (_, at) => ({ id: `a${at}`, state: "none", ...said[at] }));

describe("who floats when there are more agents than seats (3.6)", () => {
	it("gives no seat to an agent at rest past that, unless it is kept", () => {
		expect([...seated(hundred({ 40: { state: "working" }, 70: { kept: true } }), 8, new Set())].sort()).toEqual(["a40", "a70"]);
		expect(seated(hundred(), 8, new Set()).size).toBe(0);
	});

	it("never stands more than there are seats, those that need the person first", () => {
		const busy = hundred(Object.fromEntries(Array.from({ length: 60 }, (_, at) => [at, { state: at === 55 ? "asking" : at === 58 ? "failed" : at < 20 ? "finished" : "working" } as Partial<Standing>])));
		const row = seated(busy, 8, new Set());
		expect(row.size).toBe(8);
		expect(row.has("a55") && row.has("a58")).toBe(true);
		// work under way before work to read
		expect([...row].filter((id) => Number(id.slice(1)) < 20)).toEqual([]);
	});
});

describe("what the list says of each", () => {
	it("marks the button with what is out of sight: who needs the person before what is to be read", () => {
		expect(unseen(["none", "working", "finished", "asking", "failed"])).toEqual({ group: "needs", count: 2 });
		expect(unseen(["none", "finished"])).toEqual({ group: "finished", count: 1 });
		expect(unseen(["none", "working", "stopped"])).toBeNull();
	});
});
