// A window is drawn where it can be reached (spec 3.11, C.5), whatever screen it was left on.

import { expect, test } from "vitest";
import rules from "../../../rules/devices.json";
import { withinReach } from "./reach.ts";

const laptop = { width: 1512, height: 900 };
const wide = { width: 2720, height: 1100 };
const progress = { x: 1910, y: 187, width: 740, height: 640 };

test("a window on the screen is drawn where it was left", () => {
	expect(withinReach(progress, wide, rules.windows)).toEqual({ x: 1910, y: 187 });
	expect(withinReach({ x: 250, y: 64, width: 460, height: 620 }, laptop, rules.windows)).toEqual({ x: 250, y: 64 });
});

test("a window left beyond the right edge of a narrower screen is brought wholly onto it, at its own height", () => {
	expect(withinReach(progress, laptop, rules.windows)).toEqual({ x: 1512 - 740 - rules.windows.margin, y: 187 });
});

test("a window left below the bottom edge comes up until it is wholly on the screen", () => {
	expect(withinReach({ x: 100, y: 980, width: 460, height: 620 }, laptop, rules.windows)).toEqual({ x: 100, y: 900 - 620 - rules.windows.margin });
});

test("a window larger than the screen is drawn from the top-left gap, so its top row is there", () => {
	expect(withinReach({ x: 3000, y: 2000, width: 1800, height: 1200 }, laptop, rules.windows)).toEqual({ x: rules.windows.margin, y: rules.windows.top });
});
