import { describe, expect, it } from "vitest";
import rules from "../../rules/layers.json";
import { inBoxes, layerOn, layersShown, solidBoxes } from "./layers.ts";

describe("which layers show (D.16, rules/layers.json)", () => {
	const agents = { name: "agents", builtin: true, layer: "layer.html" };
	const theirs = { name: "pets", layer: "layer.html" };

	it("an app with no layer never shows one", () => {
		expect(layerOn({ name: "notes", builtin: true }, { notes: true })).toBe(false);
	});

	it("ZimmoCanvas's own start on, anyone else's off, until the person says", () => {
		expect(layerOn(agents, undefined)).toBe(true);
		expect(layerOn(theirs, {})).toBe(false);
	});

	it("the person's switch decides, either way", () => {
		expect(layerOn(agents, { agents: false })).toBe(false);
		expect(layerOn(theirs, { pets: true })).toBe(true);
	});

	it("shows ZimmoCanvas's own first, and no more than the rules allow", () => {
		const many = Array.from({ length: rules.most + 2 }, (_, at) => ({ name: `app${at}`, layer: "layer.html" }));
		const switches = Object.fromEntries(many.map((app) => [app.name, true]));
		const shown = layersShown([...many, agents], switches);
		expect(shown).toHaveLength(rules.most);
		expect(shown[0]).toBe(agents);
	});
});

describe("the boxes a layer is solid in", () => {
	it("keeps real boxes only, with a radius no larger than half the box", () => {
		expect(solidBoxes([{ x: 1.26, y: 2, width: 40, height: 20, radius: 99 }, { x: 0, y: 0, width: 0, height: 10 }, null, "box", { x: "a", y: 3, width: 5, height: 5 }])).toEqual([
			{ x: 1.3, y: 2, width: 40, height: 20, radius: 10 },
			{ x: 0, y: 3, width: 5, height: 5 },
		]);
		expect(solidBoxes("none")).toEqual([]);
	});

	it("a point is in a box, but not in the corner its radius rounds off, nor between two boxes", () => {
		const boxes = [{ x: 10, y: 10, width: 40, height: 40, radius: 20 }, { x: 100, y: 10, width: 40, height: 40 }];
		expect([[30, 30], [10, 30], [101, 11]].map(([x, y]) => inBoxes(boxes, x!, y!))).toEqual([true, true, true]);
		expect([[12, 12], [48, 48], [75, 30], [30, 51]].map(([x, y]) => inBoxes(boxes, x!, y!))).toEqual([false, false, false, false]);
	});

	it("keeps no more boxes than the rules allow", () => {
		const boxes = Array.from({ length: rules.box.most + 5 }, (_, at) => ({ x: at, y: 0, width: 4, height: 4 }));
		expect(solidBoxes(boxes)).toHaveLength(rules.box.most);
	});
});
