import { expect, test } from "vitest";
import { createPressCounter } from "./presses.ts";

const rules = { doublePress: 350, slop: { mouse: 3, touch: 10 } };

test("presses close in time and place count on, up to three", () => {
	const count = createPressCounter(rules);
	expect([count(100, 100, 0, false), count(101, 100, 200, false), count(100, 102, 400, false), count(100, 100, 600, false)]).toEqual([1, 2, 3, 3]);
});

test("a press too late or too far starts over", () => {
	const count = createPressCounter(rules);
	expect(count(100, 100, 0, false)).toBe(1);
	expect(count(100, 100, 400, false)).toBe(1);
	expect(count(120, 100, 500, false)).toBe(1);
	// a finger may land further from its first touch than a mouse
	expect(count(135, 100, 600, true)).toBe(2);
});
