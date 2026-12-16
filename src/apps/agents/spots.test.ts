import { describe, expect, it } from "vitest";
import rules from "../../../rules/agents.json";
import { SLOT, TOP, beside, driftSpot, keepOf, keptSpot, onScreen, pushApart, rowSeats, rowSpot, swell, type Spot } from "./spots.ts";

const screen = { width: 1440, height: 900 };

describe("where faces stand (3.6, rules/agents.json)", () => {
	it("stands them down the right edge, a gap apart", () => {
		const row = [0, 1, 2].map((at) => rowSpot(at, screen, 120));
		expect(row[0]).toEqual({ x: screen.width - rules.face.edge - SLOT, y: 120 });
		expect(row[1]!.y - row[0]!.y).toBe(SLOT + rules.face.gap);
		expect(new Set(row.map((spot) => spot.x)).size).toBe(1);
	});

	it("swells the face under the pointer and moves its neighbours aside, and reaches no further than a few", () => {
		expect(swell(0)).toEqual({ size: 1 + rules.wave.swell, push: 0 });
		const [near, far] = [swell(SLOT), swell(SLOT * 4)];
		expect(near.size).toBeGreaterThan(1);
		expect(near.size).toBeLessThan(1.15);
		expect(near.push).toBeGreaterThan(0);
		expect(swell(-SLOT).push).toBeCloseTo(-near.push);
		expect(far.size).toBeCloseTo(1, 3);
		// the swollen face and its neighbour, pushed aside, do not meet
		const disc = rules.face.disc / 2;
		expect(SLOT + near.push).toBeGreaterThan(disc * swell(0).size + disc * near.size);
	});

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

	it("never stands a face over the top row or off the screen", () => {
		expect(onScreen({ x: -50, y: 0 }, screen).y).toBe(TOP);
		expect(onScreen({ x: 5000, y: 5000 }, screen).x).toBeLessThanOrEqual(screen.width - SLOT);
	});

	it("drifts a face beside the item its agent changes, wherever the camera is", () => {
		const camera = { x: 100, y: 200, zoom: 2 };
		expect(driftSpot({ x: 300, y: 400 }, camera, screen)).toEqual({ x: 400 + rules.drift.beside, y: 400 + rules.drift.beside });
		// an item out of view holds the face at the edge nearest it
		expect(driftSpot({ x: 99999, y: 400 }, camera, screen).x).toBeLessThanOrEqual(screen.width - SLOT);
	});
});

describe("faces never overlap", () => {
	const distance = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);

	it("pushes two on the same point apart", () => {
		const spots = new Map<string, Spot>([["a", { x: 500, y: 500 }], ["b", { x: 500, y: 500 }]]);
		pushApart(spots, new Set(), screen);
		expect(distance(spots.get("a")!, spots.get("b")!)).toBeGreaterThanOrEqual(SLOT);
	});

	it("leaves a held face where it is and moves the other", () => {
		const spots = new Map<string, Spot>([["a", { x: 500, y: 500 }], ["b", { x: 510, y: 500 }]]);
		pushApart(spots, new Set(["a"]), screen);
		expect(spots.get("a")).toEqual({ x: 500, y: 500 });
		expect(distance(spots.get("a")!, spots.get("b")!)).toBeGreaterThanOrEqual(SLOT);
	});

	it("leaves faces already apart alone", () => {
		const spots = new Map<string, Spot>([["a", { x: 100, y: 100 }], ["b", { x: 400, y: 400 }]]);
		pushApart(spots, new Set(), screen);
		expect(spots.get("b")).toEqual({ x: 400, y: 400 });
	});
});

describe("a panel beside a face", () => {
	const panel = { width: rules.chat.width, height: rules.chat.height, least: rules.chat.least };

	it("opens on the side with more room and never covers the face", () => {
		const right = { x: screen.width - rules.face.edge - SLOT, y: 200 };
		const place = beside(right, panel, screen, rules.chat.gap)!;
		expect(place.side).toBe("left");
		expect(place.x + place.width).toBeLessThanOrEqual(right.x - rules.chat.gap);
		const left = beside({ x: 40, y: 200 }, panel, screen, rules.chat.gap)!;
		expect(left.side).toBe("right");
		expect(left.x).toBeGreaterThanOrEqual(40 + SLOT + rules.chat.gap);
	});

	it("stays on the screen, under the top row", () => {
		const low = beside({ x: 1300, y: 880 }, panel, screen, rules.chat.gap)!;
		expect(low.y + low.height).toBeLessThanOrEqual(screen.height);
		expect(beside({ x: 1300, y: TOP }, panel, screen, rules.chat.gap)!.y).toBeGreaterThanOrEqual(TOP);
	});

	it("narrows to the room there is, and has no place on a screen as narrow as a phone", () => {
		const narrow = beside({ x: 420, y: 200 }, panel, { width: 800, height: 900 }, rules.chat.gap)!;
		expect(narrow.width).toBeLessThan(rules.chat.width);
		expect(narrow.width).toBeGreaterThanOrEqual(rules.chat.least);
		expect(beside({ x: 300, y: 200 }, panel, { width: 390, height: 800 }, rules.chat.gap)).toBeNull();
	});
});
