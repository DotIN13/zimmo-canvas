// The journey's arithmetic and its rules, tried without a page: twin cameras show the same pixels,
// a canvas starts unseen at half the view, takes over at four fifths once it is whole, and is left
// by zooming out, with Home put at its twin so nothing moves.

import { describe, expect, it } from "vitest";
import type { Box, Camera } from "../../stage/face.ts";
import { ENTER, FADE, FLIGHT, HOME, KEPT_FOR, LEAVE, START, between, covered, createJourney, fitted, leastZoom, sized, twinIn, twinOut, type JourneyStage, type Place } from "./journey.ts";

const VIEW = { width: 1440, height: 900 };
// a canvas whose window is 3,000 by 1,875, shown in a tile 300 wide on Home at 400, 200
const WINDOW: Box = { x: -500, y: -200, width: 3000, height: 1875 };
const PLACE: Place = { x: 400, y: 200, scale: 0.1 };

/** Where a point of a canvas lands on the screen under a camera. */
const onScreen = (camera: Camera, x: number, y: number) => [(x - camera.x) * camera.zoom, (y - camera.y) * camera.zoom] as const;

describe("twin cameras", () => {
	it("put the same canvas point on the same pixel from either side", () => {
		const home: Camera = { x: 380, y: 170, zoom: 3.2 };
		const canvas = twinIn(home, PLACE, WINDOW);
		// a point of the canvas, and where it lies on Home
		const [px, py] = [820, 455];
		const [hx, hy] = [PLACE.x + (px - WINDOW.x) * PLACE.scale, PLACE.y + (py - WINDOW.y) * PLACE.scale];
		const [a, b] = [onScreen(canvas, px, py), onScreen(home, hx, hy)];
		expect(a[0]).toBeCloseTo(b[0], 6);
		expect(a[1]).toBeCloseTo(b[1], 6);
		expect(canvas.zoom).toBeCloseTo(0.32, 9);
	});

	it("turn round exactly", () => {
		const home: Camera = { x: 412.5, y: 233.25, zoom: 5.75 };
		const back = twinOut(twinIn(home, PLACE, WINDOW), PLACE, WINDOW);
		expect(back.x).toBeCloseTo(home.x, 9);
		expect(back.y).toBeCloseTo(home.y, 9);
		expect(back.zoom).toBeCloseTo(home.zoom, 9);
	});
});

describe("how much of the view a window covers", () => {
	it("is all of it when the window is larger than the view, and its share when it is inside", () => {
		expect(covered({ x: 0, y: 0, zoom: 1 }, WINDOW, VIEW)).toBe(1);
		const whole = fitted(WINDOW, VIEW, 0.5);
		// half as wide and half as tall as it could be: the limiting side is half the view, the other less
		expect(covered(whole, WINDOW, VIEW)).toBeCloseTo((3000 * whole.zoom * 1875 * whole.zoom) / (1440 * 900), 9);
		expect(covered(whole, WINDOW, VIEW)).toBeLessThan(0.3);
	});

	it("falls when the window is panned aside, while its size stays", () => {
		const at = fitted(WINDOW, VIEW, 1);
		const aside = { ...at, x: at.x + 2000 };
		expect(covered(aside, WINDOW, VIEW)).toBeLessThan(covered(at, WINDOW, VIEW) / 2);
		expect(sized(aside, WINDOW, VIEW)).toBe(sized(at, WINDOW, VIEW));
	});

	it("lets a huge canvas zoom out far enough to be left", () => {
		const huge: Box = { x: 0, y: 0, width: 400_000, height: 250_000 };
		const least = leastZoom(huge, VIEW);
		expect(least).toBeLessThan(0.02);
		expect(sized({ x: 0, y: 0, zoom: least }, huge, VIEW)).toBeLessThan(LEAVE);
		expect(leastZoom(WINDOW, VIEW)).toBe(0.02);
	});
});

describe("a flight", () => {
	it("starts and ends at its cameras, and passes between", () => {
		const from: Camera = { x: 0, y: 0, zoom: 0.5 };
		const to: Camera = { x: 600, y: 300, zoom: 4 };
		expect(between(from, to, VIEW, 0)).toEqual(from);
		const end = between(from, to, VIEW, 1);
		expect(end.zoom).toBeCloseTo(4, 9);
		expect(end.x).toBeCloseTo(600, 6);
		const mid = between(from, to, VIEW, 0.3);
		expect(mid.zoom).toBeGreaterThan(0.5);
		expect(mid.zoom).toBeLessThan(4);
	});
});

/** A page of stages for the journey: Home and one canvas, each a camera that can say whether it is whole. */
function page() {
	const stage = (camera: Camera, whole = true) => {
		const state = { camera, whole, set: 0 };
		const face: JourneyStage = { camera: () => state.camera, setCamera: (next) => { state.camera = next; state.set++; }, whole: () => state.whole };
		return { state, face };
	};
	const stages = new Map<string, ReturnType<typeof stage>>([[HOME, stage({ x: 0, y: 0, zoom: 1 })]]);
	const shown: string[] = [];
	const world = { front: HOME, remembered: undefined as Camera | undefined, reducedMotion: false, changes: 0, crosses: true };
	const journey = createJourney({
		front: () => world.front,
		show: (name) => { world.front = name; shown.push(name); },
		stage: (name) => stages.get(name)?.face,
		places: () => [["plan", PLACE] as [string, Place]],
		window: (name) => (name === "plan" ? WINDOW : undefined),
		view: () => VIEW,
		remembered: () => world.remembered,
		reducedMotion: () => world.reducedMotion,
		crosses: () => world.crosses,
		changed: () => void world.changes++,
	});
	/** Home's camera with the tile in the middle of the view, covering `share` of it by width. */
	const homeAt = (share: number): Camera => {
		const zoom = (VIEW.width * share) / (WINDOW.width * PLACE.scale);
		return { zoom, x: PLACE.x + (WINDOW.width * PLACE.scale) / 2 - VIEW.width / 2 / zoom, y: PLACE.y + (WINDOW.height * PLACE.scale) / 2 - VIEW.height / 2 / zoom };
	};
	return { journey, stages, stage, shown, world, homeAt };
}

describe("going in by zooming", () => {
	it("starts the canvas unseen at half the view and lets it follow Home's twin", () => {
		const { journey, stages, homeAt } = page();
		const home = stages.get(HOME)!;
		home.state.camera = homeAt(0.5);
		journey.frame(0);
		expect(journey.canvases()).toEqual([]);
		// wide enough that the tile covers over half the view's area
		home.state.camera = homeAt(0.8);
		expect(covered(twinIn(home.state.camera, PLACE, WINDOW), WINDOW, VIEW)).toBeGreaterThan(START);
		journey.frame(16);
		expect(journey.canvases()).toEqual(["plan"]);
		expect(journey.role("plan")).toBe("unseen");
		expect(journey.awake("plan", 16)).toBe(true);
		expect(journey.follow("plan")).toEqual(twinIn(home.state.camera, PLACE, WINDOW));
		expect(journey.role(HOME)).toBe("front");
	});

	it("takes over at four fifths, but only once the canvas is whole: until then Home holds the screen", () => {
		const { journey, stages, stage, shown, homeAt } = page();
		const home = stages.get(HOME)!;
		home.state.camera = homeAt(0.8);
		journey.frame(0);
		home.state.camera = homeAt(1.2);
		expect(covered(twinIn(home.state.camera, PLACE, WINDOW), WINDOW, VIEW)).toBeGreaterThan(ENTER);
		// the canvas's stage is not there yet
		journey.frame(16);
		expect(shown).toEqual([]);
		// it is there, but has not drawn its view
		const plan = stage(twinIn(home.state.camera, PLACE, WINDOW), false);
		stages.set("plan", plan);
		journey.frame(32);
		expect(shown).toEqual([]);
		expect(journey.role(HOME)).toBe("front");
		plan.state.whole = true;
		journey.frame(48);
		expect(shown).toEqual(["plan"]);
		expect(journey.role("plan")).toBe("front");
		// Home follows the canvas while one fades into the other, then sleeps
		expect(journey.awake(HOME, 60)).toBe(true);
		expect(journey.follow(HOME)).toEqual(twinOut(plan.state.camera, PLACE, WINDOW));
		journey.frame(48 + FADE + 1);
		expect(journey.awake(HOME, 48 + FADE + 1)).toBe(false);
		expect(journey.follow(HOME)).toBeNull();
	});
});

describe("coming out by zooming", () => {
	/** A page with the canvas in front at a camera that fits its window. */
	const inside = () => {
		const made = page();
		const home = made.stages.get(HOME)!;
		home.state.camera = made.homeAt(1.2);
		const plan = made.stage(twinIn(home.state.camera, PLACE, WINDOW));
		made.stages.set("plan", plan);
		made.journey.frame(0);
		made.journey.frame(16);
		expect(made.world.front).toBe("plan");
		return { ...made, home, plan };
	};

	it("leaves when the window grows small, with Home at the twin of where the canvas was", () => {
		const { journey, home, plan, shown } = inside();
		journey.frame(200);
		// zoomed out until the window is small in the middle
		const small = fitted(WINDOW, VIEW, 0.55);
		expect(sized(small, WINDOW, VIEW)).toBeLessThan(LEAVE);
		plan.state.camera = small;
		journey.frame(216);
		expect(shown).toEqual(["plan", HOME]);
		expect(home.state.camera).toEqual(twinOut(small, PLACE, WINDOW));
		// the canvas fades away following Home, then is kept a while, then gives its stage up
		expect(journey.role("plan")).toBe("unseen");
		home.state.camera = { ...home.state.camera, zoom: home.state.camera.zoom / 3 };
		journey.frame(232);
		expect(journey.role("plan")).toBe("asleep");
		expect(journey.canvases()).toEqual(["plan"]);
		journey.frame(232 + KEPT_FOR + 1);
		expect(journey.canvases()).toEqual([]);
	});

	it("does not leave a canvas that is only panned aside, or was opened small", () => {
		const { journey, plan, shown } = inside();
		journey.frame(200);
		plan.state.camera = { ...plan.state.camera, x: plan.state.camera.x + 50_000 };
		journey.frame(216);
		expect(shown).toEqual(["plan"]);
	});

	it("can go straight back in after coming out", () => {
		const { journey, home, plan, shown, homeAt } = inside();
		journey.frame(200);
		plan.state.camera = fitted(WINDOW, VIEW, 0.55);
		journey.frame(216);
		expect(shown.at(-1)).toBe(HOME);
		// zooming in again on Home, from the camera it was put at, until the tile covers the view
		expect(home.state.camera).toEqual(twinOut(plan.state.camera, PLACE, WINDOW));
		home.state.camera = homeAt(1.2);
		journey.frame(232);
		journey.frame(248);
		expect(covered(twinIn(home.state.camera, PLACE, WINDOW), WINDOW, VIEW)).toBeGreaterThan(ENTER);
		expect(shown.at(-1)).toBe("plan");
	});
});

describe("with zooming across switched off (the experimental setting)", () => {
	it("zooming in on a tile goes into nothing, and a press on it still flies in", () => {
		const { journey, stages, stage, shown, world, homeAt } = page();
		world.crosses = false;
		const home = stages.get(HOME)!;
		stages.set("plan", stage(twinIn(homeAt(1.2), PLACE, WINDOW)));
		home.state.camera = homeAt(1.2);
		journey.frame(0);
		journey.frame(16);
		expect(covered(twinIn(home.state.camera, PLACE, WINDOW), WINDOW, VIEW)).toBeGreaterThan(ENTER);
		expect(shown).toEqual([]);
		expect(journey.canvases()).toEqual([]);
		journey.flyInto("plan", 32);
		journey.frame(32 + FLIGHT);
		expect(shown).toEqual(["plan"]);
	});

	it("zooming far out of a canvas stays in it", () => {
		const { journey, stages, stage, shown, world, homeAt } = page();
		const home = stages.get(HOME)!;
		home.state.camera = homeAt(1.2);
		const plan = stage(twinIn(home.state.camera, PLACE, WINDOW));
		stages.set("plan", plan);
		journey.frame(0);
		journey.frame(16);
		expect(world.front).toBe("plan");
		world.crosses = false;
		journey.frame(200);
		plan.state.camera = fitted(WINDOW, VIEW, 0.3);
		journey.frame(216);
		expect(shown).toEqual(["plan"]);
	});
});

describe("other ways in and out", () => {
	it("a press on a tile flies Home's camera to the view last left, then the canvas takes over there", () => {
		const { journey, stages, stage, shown, world } = page();
		const home = stages.get(HOME)!;
		world.remembered = { x: 300, y: 120, zoom: 0.9 };
		journey.flyInto("plan", 0);
		// started at once, whatever it covers
		journey.frame(0);
		expect(journey.canvases()).toEqual(["plan"]);
		const plan = stage(twinIn(home.state.camera, PLACE, WINDOW));
		stages.set("plan", plan);
		journey.frame(FLIGHT / 2);
		expect(shown).toEqual([]);
		journey.frame(FLIGHT);
		const landed = twinOut(world.remembered, PLACE, WINDOW);
		expect(home.state.camera.zoom).toBeCloseTo(landed.zoom, 6);
		expect(home.state.camera.x).toBeCloseTo(landed.x, 4);
		// entered in the frame the flight ended, at exactly Home's twin
		expect(shown).toEqual(["plan"]);
		expect(plan.state.camera.zoom).toBeCloseTo(0.9, 6);
	});

	it("the way Home puts Home at the twin, then flies back until the tile is a third of the view", () => {
		const { journey, stages, stage, world, homeAt } = page();
		const home = stages.get(HOME)!;
		home.state.camera = homeAt(1.2);
		const plan = stage(twinIn(home.state.camera, PLACE, WINDOW));
		stages.set("plan", plan);
		journey.frame(0);
		journey.frame(16);
		expect(world.front).toBe("plan");
		plan.state.camera = { x: 100, y: 80, zoom: 0.7 };
		journey.frame(1000);
		// the Home button: the page puts Home in front
		world.front = HOME;
		journey.frame(1016);
		expect(journey.role("plan")).toBe("unseen");
		journey.frame(1016 + FLIGHT + 16);
		expect((WINDOW.width * PLACE.scale * home.state.camera.zoom) / VIEW.width).toBeCloseTo(1 / 3, 6);
		expect(journey.role("plan")).toBe("asleep");
	});

	it("a flight ends when the person takes the camera themselves", () => {
		const { journey, stages, stage, shown, homeAt } = page();
		const home = stages.get(HOME)!;
		journey.flyInto("plan", 0);
		journey.frame(0);
		stages.set("plan", stage(twinIn(home.state.camera, PLACE, WINDOW)));
		journey.frame(FLIGHT / 3);
		// their own zoom, to somewhere the tile is small
		home.state.camera = homeAt(0.2);
		journey.frame(FLIGHT / 3 + 16);
		journey.frame(FLIGHT + 100);
		expect(home.state.camera).toEqual(homeAt(0.2));
		expect(shown).toEqual([]);
		expect(journey.role("plan")).toBe("asleep");
	});

	it("another canvas opened from inside one is simply shown, and the first is kept", () => {
		const { journey, stages, stage, world, homeAt } = page();
		const home = stages.get(HOME)!;
		home.state.camera = homeAt(1.2);
		stages.set("plan", stage(twinIn(home.state.camera, PLACE, WINDOW)));
		journey.frame(0);
		journey.frame(16);
		world.front = "notes";
		journey.frame(32);
		expect(journey.role("notes")).toBe("front");
		expect(journey.role("plan")).toBe("asleep");
		expect(journey.canvases().sort()).toEqual(["notes", "plan"]);
	});
});
