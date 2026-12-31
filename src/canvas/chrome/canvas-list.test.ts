import { expect, test } from "vitest";
import type { Canvas } from "../../api/gen/api.ts";
import { foundCanvases, recentCanvases } from "./canvas-list.ts";

const canvases: Canvas[] = [
	{ name: "a", title: "Launch plan", changed: 1 },
	{ name: "b", title: "Garden", changed: 9 },
	{ name: "c", title: "Plan of the garden", changed: 5 },
	{ name: "d", title: "Notes", changed: 7 },
];
const names = (list: Canvas[]) => list.map((one) => one.name);

test("the canvases opened lately come first, then those changed last, without the one in front", () => {
	expect(names(recentCanvases(canvases, ["#canvas/d", "#card/x", "#canvas/a", "#canvas/c"], "d"))).toEqual(["a", "c", "b"]);
	expect(names(recentCanvases(canvases, [], "home", 2))).toEqual(["b", "d"]);
});

test("a canvas is found by every word typed, a title that starts with them first", () => {
	expect(names(foundCanvases(canvases, " garden "))).toEqual(["b", "c"]);
	expect(names(foundCanvases(canvases, "gard PLAN"))).toEqual(["c"]);
	expect(foundCanvases(canvases, "zebra")).toEqual([]);
});
