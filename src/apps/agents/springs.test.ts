import { describe, expect, it } from "vitest";
import rules from "../../../rules/agents.json";
import { Spring } from "./springs.ts";

/** Steps a spring at a frame rate until it rests, and answers the places it passed. */
function run(spring: Spring, rate = 60): number[] {
	const passed: number[] = [];
	for (let frame = 0; frame < 600 && spring.step(1 / rate); frame++) passed.push(spring.value);
	return passed;
}

describe("a spring (3.6, rules/agents.json)", () => {
	it("goes a little past where it is sent, settles there and rests", () => {
		const spring = new Spring(0);
		spring.goal = 100;
		const passed = run(spring);
		expect(Math.max(...passed)).toBeGreaterThan(101);
		expect(Math.max(...passed)).toBeLessThan(108);
		expect(passed.length).toBeLessThan(60);
		expect([spring.value, spring.speed]).toEqual([100, 0]);
		expect(spring.step(1 / 60)).toBe(false);
	});

	it("keeps its speed when it is sent back on the way", () => {
		const spring = new Spring(0);
		spring.goal = 100;
		for (let frame = 0; frame < 5; frame++) spring.step(1 / 60);
		const [there, speed] = [spring.value, spring.speed];
		spring.goal = 0;
		spring.step(1 / 120);
		expect(speed).toBeGreaterThan(0);
		expect(spring.value).toBeGreaterThan(there);
	});

	it("goes past nothing on the stiffer spring what fades is on", () => {
		const spring = new Spring(0, 0.005, rules.fade);
		spring.goal = 1;
		expect(Math.max(...run(spring))).toBeLessThanOrEqual(1.01);
		expect(spring.value).toBe(1);
	});

	it("holds on a slow screen, and is there at once for ever", () => {
		const slow = new Spring(0);
		slow.goal = 100;
		expect(Math.max(...run(slow, 20))).toBeLessThan(108);
		const less = new Spring(0);
		less.goal = 100;
		expect(less.step(Infinity)).toBe(false);
		expect(less.value).toBe(100);
	});
});
