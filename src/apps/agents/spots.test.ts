import { describe, expect, it } from "vitest";
import rules from "../../../rules/agents.json";
import { SLOT, TOP, beside, driftSpot, keepOf, keptSpot, onScreen, pushApart, rowSeats, rowSpot, type Spot } from "./spots.ts";

const screen = { width: 1440, height: 900 };

describe("where faces stand (3.6, rules/agents.json)", () => {
	it("seats them all while they are few, and past that leaves a slot for the button to the rest", () => {
		expect(rowSeats(3, screen, 120)).toBe(3);
		expect(rowSeats(rules.face.seats, screen, 120)).toBe(rules.face.seats);
		expect(rowSeats(100, screen, 120)).toBe(rules.face.seats);
		// a short screen has fewer seats, and the button's slot is still on it
		const short = { width: 800, height: 420 };
		const seats = rowSeats(100, short, 120);
		expect(seats).toBeLessThan(rules.face.seats);
		expect(rowSpot(seats, short, 120).y + SLOT).toBeLessThanOrEqual(short.height);
	});

	it("keeps a dragged face by its distance to the right and top edges, on a screen of any size", () => {
		const kept = keepOf({ x: 1000, y: 300 }, screen);
		expect(kept).toEqual({ right: screen.width - 1000 - SLOT, top: 300 });
		expect(keptSpot(kept, screen)).toEqual({ x: 1000, y: 300 });
		// a smaller screen still shows it
		const small = keptSpot({ right: 2000, top: 2000 }, { width: 600, height: 500 });
		expect(small.x).toBeGreaterThanOrEqual(0);
		expect(small.y).toBeLessThanOrEqual(500 - SLOT);
	});

	it("drifts a face beside the item its agent changes, wherever the camera is", () => {
		const camera = { x: 100, y: 200, zoom: 2 };
		expect(driftSpot({ x: 300, y: 400 }, camera, screen)).toEqual({ x: 400 + rules.drift.beside, y: 400 + rules.drift.beside });
		// an item out of view holds the face at the edge nearest it
		expect(driftSpot({ x: 99999, y: 400 }, camera, screen).x).toBeLessThanOrEqual(screen.width - SLOT);
	});

	it("never stands a face over the top row or off the screen", () => {
		expect(onScreen({ x: -50, y: 0 }, screen).y).toBe(TOP);
		expect(onScreen({ x: 5000, y: 5000 }, screen).x).toBeLessThanOrEqual(screen.width - SLOT);
	});
});

describe("faces never overlap", () => {
	const distance = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);

	it("pushes two on the same point apart", () => {
		const spots = new Map<string, Spot>([["a", { x: 500, y: 500 }], ["b", { x: 500, y: 500 }]]);
		pushApart(spots, new Set(), screen);
		expect(distance(spots.get("a")!, spots.get("b")!)).toBeGreaterThanOrEqual(SLOT);
	});
});

describe("a panel beside a face", () => {
	const panel = { width: rules.chat.width, height: rules.chat.height, least: rules.chat.least };

	it("stays on the screen, under the top row", () => {
		const low = beside({ x: 1300, y: 880 }, panel, screen, rules.chat.gap)!;
		expect(low.y + low.height).toBeLessThanOrEqual(screen.height);
		expect(beside({ x: 1300, y: TOP }, panel, screen, rules.chat.gap)!.y).toBeGreaterThanOrEqual(TOP);
	});
});
