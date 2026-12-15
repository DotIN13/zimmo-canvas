import { describe, expect, it } from "vitest";
import { agent, story } from "../../kit/agents/testing.ts";
import { endOf, groupOf, lineOf, matches, seated, unseen, type Standing } from "./crowd.ts";

const ring = (state: string, done = 0, steps = 0) => ({ state, share: 0, done, steps }) as never;
/** A hundred agents at rest, but for those named. */
const hundred = (said: Record<number, Partial<Standing>> = {}): Standing[] => Array.from({ length: 100 }, (_, at) => ({ id: `a${at}`, state: "none", ...said[at] }));

describe("who floats when there are more agents than seats (3.6)", () => {
	it("stands everyone while there is a seat for each, at rest or not", () => {
		expect(seated(hundred().slice(0, 8), 8, new Set()).size).toBe(8);
	});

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

	it("keeps the face of the chat that is open, whatever the others do", () => {
		const asking = Object.fromEntries(Array.from({ length: 30 }, (_, at) => [at, { state: "asking" } as Partial<Standing>]));
		expect(seated(hundred({ ...asking, 99: { open: true } }), 8, new Set()).has("a99")).toBe(true);
	});

	it("leaves a seat to whoever has it, among equals, so the row does not shuffle", () => {
		const working = hundred(Object.fromEntries(Array.from({ length: 50 }, (_, at) => [at, { state: "working" } as Partial<Standing>])));
		const before = new Set(["a30", "a31", "a32", "a33", "a34", "a35", "a36", "a37"]);
		expect(seated(working, 8, before)).toEqual(before);
		// one that starts to ask takes the seat of one of them, and only one
		working[5] = { id: "a5", state: "asking" };
		const after = seated(working, 8, before);
		expect(after.has("a5")).toBe(true);
		expect([...after].filter((id) => before.has(id)).length).toBe(7);
	});
});

describe("what the list says of each", () => {
	it("groups by what the person would do about it", () => {
		expect((["asking", "failed", "planning", "working", "finished", "stopped", "none"] as const).map(groupOf)).toEqual(["needs", "needs", "working", "working", "finished", "rest", "rest"]);
	});

	it("marks the button with what is out of sight: who needs the person before what is to be read", () => {
		expect(unseen(["none", "working", "finished", "asking", "failed"])).toEqual({ group: "needs", count: 2 });
		expect(unseen(["none", "finished"])).toEqual({ group: "finished", count: 1 });
		expect(unseen(["none", "working", "stopped"])).toBeNull();
	});

	it("says one line of each, and how far it is", () => {
		const ada = agent("ada", { brief: "Looks after pricing", line: "Reading the plan" });
		expect(lineOf(ada, undefined, ring("none"))).toBe("Looks after pricing");
		expect(lineOf(ada, undefined, ring("failed"))).toBe("Failed: Reading the plan");
		// nothing told yet: what it was asked, as its own record says it
		const asked = { ...ada, work: { id: "t2", asked: "What is a ring?", status: "done" as const, updated: Date.now() } };
		expect(lineOf(asked, undefined, ring("finished"))).toBe("What is a ring?");
		expect(lineOf(asked, undefined, ring("none"))).toBe("Last: What is a ring?");
		expect(endOf(asked, undefined, ring("finished"))).not.toBe("");
		expect(lineOf(ada, story("t1", "ada", { title: "Tidy the plan" } as never), ring("none"))).toBe("Last: Tidy the plan");
		expect(endOf(ada, undefined, ring("working", 2, 5))).toBe("2 of 5");
		expect(endOf(ada, undefined, ring("asking", 2, 5))).toBe("");
	});

	it("finds by any of its words, in any order", () => {
		const ada = agent("ada", { brief: "Looks after pricing" });
		expect(matches(ada, "Tidy the plan", "plan ada")).toBe(true);
		expect(matches(ada, "Tidy the plan", "PRICING")).toBe(true);
		expect(matches(ada, "Tidy the plan", "ada hero")).toBe(false);
		expect(matches(ada, "", "")).toBe(true);
	});
});
