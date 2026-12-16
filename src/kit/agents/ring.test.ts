import { expect, test } from "vitest";
import rules from "../../../rules/agents.json";
import { progressOf, ringOf, ringWords } from "./ring.ts";

const story = (done: number, steps: number, status: "working" | "done" = "working") => ({ id: "t_one", status, steps: Array.from({ length: steps }, (_, at) => ({ id: at, title: `Step ${at}`, status: at < done ? ("done" as const) : ("todo" as const) })) });

test("the ring fills as the steps of the task are done (3.6)", () => {
	expect(ringOf({ status: "working" }, story(2, 5))).toEqual({ state: "working", share: 0.4, done: 2, steps: 5 });
	// nothing done yet still shows a little of the ring, so it reads as begun (rules/agents.json)
	expect(ringOf({ status: "working" }, story(0, 5)).share).toBe(rules.ring.least);
	expect(progressOf(story(5, 5, "done"))).toBe(1);
	expect(progressOf(undefined)).toBe(0);
});

test("at work before its steps are known, the ring promises no number", () => {
	expect(ringOf({ status: "working" }, undefined)).toEqual({ state: "planning", share: rules.ring.planning, done: 0, steps: 0 });
	expect(ringOf({ status: "working" }, story(0, 0)).state).toBe("planning");
	// a task that ended before does not lend its steps to the next one
	expect(ringOf({ status: "working" }, story(5, 5, "done")).state).toBe("planning");
	// resting itself, with helpers still working
	expect(ringOf({ status: "idle", helpers: [{}] }, story(1, 4)).state).toBe("working");
});

test("asking, failed and stopped each say so, and stopped keeps how far it got", () => {
	expect(ringOf({ status: "asking" }, story(1, 4))).toEqual({ state: "asking", share: 0.25, done: 1, steps: 4 });
	// one that asks before its new task has a plan has no line: what ended before says nothing of it
	expect(ringOf({ status: "asking" }, story(4, 4, "done")).share).toBe(0);
	expect(ringOf({ status: "failed" }, story(1, 4)).state).toBe("failed");
	expect(ringOf({ status: "stopped" }, story(1, 4))).toEqual({ state: "stopped", share: 0.25, done: 1, steps: 4 });
});

test("a finished task keeps its whole ring until its chat is opened, then the face has no task", () => {
	expect(ringOf({ status: "idle" }, story(3, 3, "done"))).toEqual({ state: "finished", share: 1, done: 3, steps: 3 });
	expect(ringOf({ status: "idle" }, story(3, 3, "done"), "t_one").state).toBe("none");
	expect(ringOf({ status: "idle" }, story(3, 3, "done"), "t_other").state).toBe("finished");
	expect(ringOf({ status: "idle" }, undefined).state).toBe("none");
});

test("a ring is said in a few words", () => {
	expect(ringWords(ringOf({ status: "working" }, story(2, 5)))).toBe("Working, 2 of 5");
	expect(ringWords(ringOf({ status: "working" }, undefined))).toBe("Working");
	expect(ringWords(ringOf({ status: "asking" }, undefined))).toBe("Asks you");
	expect(ringWords(ringOf({ status: "idle" }, undefined))).toBe("No task");
});
