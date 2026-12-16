import { describe, expect, it } from "vitest";
import rules from "../../../rules/agents.json";
import { chatBox, fitted, freeBox, isChanged, leftAt, leftFrom, overlap, pulled, type Box } from "./panel.ts";
import { EDGE, FOOT, TOP, rowSpot } from "./spots.ts";

const screen = { width: 1440, height: 900 };
const spot = rowSpot(1, screen, 120);
const right = (box: Box) => box.x + box.width;

describe("where an open chat stands (3.5, rules/agents.json)", () => {
	it("stands beside its face until it is moved, and then where it was let go, wherever its face goes", () => {
		const home = chatBox({}, spot, screen)!;
		expect(right(home)).toBeLessThan(spot.x);
		const box = pulled(home, "move", -300, 40, screen);
		expect([box.x, box.y, box.width]).toEqual([home.x - 300, home.y + 40, home.width]);
		const left = leftAt(box, "move", {}, spot, screen);
		expect(chatBox(left, spot, screen)).toEqual(box);
		expect(chatBox(left, rowSpot(5, screen, 120), screen)).toEqual(box);
	});

	it("stands beside its face again when it is let go near it, at the size it was given", () => {
		const left = { right: 500, top: 300, width: 500, height: 480 };
		const home = chatBox({ width: 500, height: 480 }, spot, screen)!;
		const back = leftAt({ ...home, x: home.x - 12, y: home.y + 9 }, "move", left, spot, screen);
		expect(back).toEqual({ width: 500, height: 480 });
		expect(isChanged(back)).toBe(true);
		expect(isChanged({})).toBe(false);
	});

	it("is sized by its edges and corners, the edge across staying where it is", () => {
		const start = { x: 400, y: 200, width: 420, height: 500 };
		expect(pulled(start, "w", -100, 50, screen)).toEqual({ x: 300, y: 200, width: 520, height: 500 });
		expect(pulled(start, "se", 60, 40, screen)).toEqual({ x: 400, y: 200, width: 480, height: 540 });
		expect(pulled(start, "n", 0, -60, screen)).toEqual({ x: 400, y: 140, width: 420, height: 560 });
		// no smaller than it can be used at, and no farther than the screen
		const { width, height } = rules.chat.smallest;
		expect(pulled(start, "nw", 900, 900, screen)).toEqual({ x: 820 - width, y: 700 - height, width, height });
		expect(pulled(start, "s", 0, 900, screen).height).toBe(screen.height - FOOT - 200);
		expect(pulled(start, "nw", -900, -900, screen)).toEqual({ x: EDGE, y: TOP, width: 820 - EDGE, height: 700 - TOP });
	});

	it("stays beside its face when the edges away from it are pulled, and keeps its place when another is", () => {
		const home = chatBox({}, spot, screen)!;
		const wider = leftAt(pulled(home, "sw", -80, 60, screen), "sw", {}, spot, screen);
		expect(wider).toEqual({ width: home.width + 80, height: home.height + 60 });
		const narrower = leftAt(pulled(home, "e", -60, 0, screen), "e", {}, spot, screen);
		expect(narrower.right).toBe(screen.width - right(home) + 60);
	});

	it("is wholly on a smaller screen, and is as it was on the larger one again", () => {
		const left = { right: 900, top: 600, width: 700, height: 800 };
		const small = { width: 700, height: 600 };
		const box = chatBox(left, rowSpot(1, small, 120), small)!;
		expect(box).toEqual(fitted(box, small));
		expect(box.x).toBeGreaterThanOrEqual(EDGE);
		expect(box.y + box.height).toBeLessThanOrEqual(small.height - FOOT);
	});

	it("opens beside the chats already there, clear of them and of the faces, and with no room there over one of them, every name still showing", () => {
		const row = { x: spot.x, y: TOP, width: 44, height: 800 };
		const home = chatBox({}, spot, screen)!;
		expect(freeBox(home, [], row, screen)).toBe(home);
		expect(freeBox(home, [{ x: EDGE, y: TOP, width: 400, height: 500 }], row, screen)).toBe(home);
		const open: Box[] = [home];
		for (let more = 0; more < 2; more++) {
			const box = freeBox(home, open, row, screen);
			expect([...open, row].some((other) => overlap(box, other))).toBe(false);
			expect(box).toEqual(fitted(box, screen));
			open.push(box);
		}
		// the nearest place first
		expect(right(open[1]!)).toBe(home.x - rules.chat.gap);
		// one opened from another face lines up with the chat it stands beside
		expect(freeBox({ ...home, y: home.y + 30 }, [home], row, screen).y).toBe(home.y);
		for (let more = 0; more < 5; more++) {
			const box = freeBox(home, open, row, screen);
			expect(open.some((other) => overlap(box, { ...other, height: 52 }))).toBe(false);
			expect(box).toEqual(fitted(box, screen));
			open.push(box);
		}
		// one over each before a second over any
		expect(open.slice(3, 6).map((box) => box.x).sort()).toEqual(open.slice(0, 3).map((box) => box.x).sort());
	});

	it("reads back only what can be a place or a size", () => {
		expect(leftFrom({ right: 10, top: "4", width: Number.NaN, other: 2 })).toEqual({ right: 10 });
		expect(leftFrom(null)).toEqual({});
	});
});
