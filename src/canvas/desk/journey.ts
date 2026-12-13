// Going into a canvas and coming back out as one unbroken zoom (spec 3.16, C.7).
//
// Home and each canvas share one space: a tile on Home shows the canvas's whole window, scaled, so
// every camera on Home has an exact twin in the canvas that puts the same pixels on the screen.
// Going in therefore changes who draws and never what is seen. This file is that arithmetic, and
// the few rules that say who draws when:
//
//   under 50% of the view covered   Home alone; the tile is coloured boxes
//   50%                             the canvas's stage starts unseen and follows Home's twin
//   80%, and the canvas drawn whole the canvas fades in and takes the camera; Home follows, then sleeps
//   coming out, under 40% by size   Home wakes at its twin; the canvas fades out and is kept a while
//
// Nothing here touches the page: the stages, the clock and the desktop in front are handed in, so
// the rules can be tried without a browser (journey.test.ts). Journey.tsx is the part on the page.

import type { Box, Camera } from "../stage/face.ts";

/** Where a canvas's window lies on Home: its top-left corner in Home's units, and Home units per unit of the canvas. */
export interface Place {
	x: number;
	y: number;
	scale: number;
}

/** The size of the screen the canvas fills, in CSS pixels. */
export interface View {
	width: number;
	height: number;
}

export const HOME = "home";
/** The share of the view a tile covers when its canvas starts up unseen. */
export const START = 0.5;
/** Below this an approached canvas is let go again: lower than START, so one that hovers at the line does not flicker. */
export const LET_GO = 0.35;
/** The share at which the canvas takes over, once it has drawn the view whole. */
export const ENTER = 0.8;
/** Coming out: the canvas is left when its window, by its size alone, would cover less than this. */
export const LEAVE = 0.4;
/** How long one fades into the other, in milliseconds. */
export const FADE = 120;
/** How long a flight in or out takes: a press on a tile, open anything, a link, the way Home. */
export const FLIGHT = 450;
/** How long a canvas that was left keeps its stage, ready to be gone into again at once. */
export const KEPT_FOR = 30_000;
/** How many canvases may have a stage beside Home: three stages in all. */
export const MOST_CANVASES = 2;

/** The camera in the canvas that shows what `home` shows on Home. */
export function twinIn(home: Camera, place: Place, window: Box): Camera {
	return { zoom: home.zoom * place.scale, x: window.x + (home.x - place.x) / place.scale, y: window.y + (home.y - place.y) / place.scale };
}

/** The camera on Home that shows what `canvas` shows in the canvas: twinIn turned round. */
export function twinOut(canvas: Camera, place: Place, window: Box): Camera {
	return { zoom: canvas.zoom / place.scale, x: place.x + (canvas.x - window.x) * place.scale, y: place.y + (canvas.y - window.y) * place.scale };
}

/** How much of the view the window covers, looked at with a camera of its own canvas: 0 to 1. */
export function covered(camera: Camera, window: Box, view: View): number {
	const left = (window.x - camera.x) * camera.zoom;
	const top = (window.y - camera.y) * camera.zoom;
	const across = Math.max(0, Math.min(left + window.width * camera.zoom, view.width) - Math.max(left, 0));
	const down = Math.max(0, Math.min(top + window.height * camera.zoom, view.height) - Math.max(top, 0));
	return view.width > 0 && view.height > 0 ? (across * down) / (view.width * view.height) : 0;
}

/** How much of the view the window would cover from the middle: its size alone, wherever it has been panned to. */
export function sized(camera: Camera, window: Box, view: View): number {
	return Math.min(1, (window.width * camera.zoom) / view.width) * Math.min(1, (window.height * camera.zoom) / view.height);
}

/** The camera that shows the whole window in the middle of the view, filling `share` of it each way. */
export function fitted(window: Box, view: View, share = 0.9): Camera {
	const zoom = Math.min(view.width / window.width, view.height / window.height) * share;
	return { zoom, x: window.x + window.width / 2 - view.width / 2 / zoom, y: window.y + window.height / 2 - view.height / 2 / zoom };
}

/** The least zoom a canvas needs so its window can always shrink far enough to be left; never more than the rule's own. */
export function leastZoom(window: Box, view: View, rule = 0.02): number {
	return Math.min(rule, (Math.min(view.width / window.width, view.height / window.height) * 0.25));
}

/** A point of a flight from one camera to another, `part` from 0 to 1: the zoom eases in its own scale and the middle glides, so it reads as one move. */
export function between(from: Camera, to: Camera, view: View, part: number): Camera {
	const eased = 1 - (1 - Math.min(1, Math.max(0, part))) ** 3;
	const zoom = from.zoom * (to.zoom / from.zoom) ** eased;
	const middle = (camera: Camera) => [camera.x + view.width / 2 / camera.zoom, camera.y + view.height / 2 / camera.zoom] as const;
	const [fx, fy] = middle(from);
	const [tx, ty] = middle(to);
	return { zoom, x: fx + (tx - fx) * eased - view.width / 2 / zoom, y: fy + (ty - fy) * eased - view.height / 2 / zoom };
}

/** True when two cameras show the same thing, to within what a screen can tell. */
const same = (a: Camera, b: Camera) => Math.abs(a.zoom / b.zoom - 1) < 1e-6 && Math.abs(a.x - b.x) * a.zoom < 0.01 && Math.abs(a.y - b.y) * a.zoom < 0.01;

/** A stage as the journey needs it: its camera, and whether it has drawn its view whole. */
export interface JourneyStage {
	camera(): Camera;
	setCamera(camera: Camera): void;
	/** True once every part of the view has been drawn: a stage still starting up is not shown. */
	whole(): boolean;
}

/** What the journey is handed by the page. */
export interface JourneyDeps {
	/** The desktop in front: "home" or a canvas's name. */
	front(): string;
	/** Puts a desktop in front: shown at once, and the core is told. */
	show(name: string): void;
	/** A desktop's stage once it is ready. */
	stage(name: string): JourneyStage | undefined;
	/** Every tile on Home with where its canvas's window lies. */
	places(): Iterable<[canvas: string, place: Place]>;
	/** A canvas's window, from its outline. */
	window(name: string): Box | undefined;
	view(): View;
	/** The camera a canvas was last left at, if it was ever opened. */
	remembered(name: string): Camera | undefined;
	reducedMotion(): boolean;
	/** Whether zooming alone crosses: in, when a tile covers enough of the view, and out, when the canvas is zoomed out far enough. Off, only a flight goes in (a press on a tile, open anything, a link) and only the way Home comes out. On when not given. */
	crosses?(): boolean;
	/** Called when who is in front, unseen or asleep changed. */
	changed(): void;
}

/** How a desktop is on the page: in front, started but not shown yet (or fading away), or kept and hidden. */
export type Role = "front" | "unseen" | "asleep";

export interface Journey {
	/** Once per animation frame, before the stages draw. */
	frame(now: number): void;
	role(name: string): Role;
	/** True while a desktop's stage should draw frames. */
	awake(name: string, now: number): boolean;
	/** The camera a stage that is not in front takes this frame, to show what the one in front shows; null when it follows nothing. */
	follow(name: string): Camera | null;
	/** The canvases that have a desktop on the page now, beside Home. */
	canvases(): string[];
	/** Flies from Home into a canvas, to the view last left there. From anywhere else the canvas is simply shown. */
	flyInto(name: string, now: number): void;
}

interface Flight {
	from: Camera;
	to: Camera;
	started: number;
	/** Where the flight last put the camera: found anywhere else, the person has taken it, and the flight is over. */
	last?: Camera;
}

export function createJourney(deps: JourneyDeps): Journey {
	/** The canvas started unseen from Home, or fading away after being left. */
	let approach: string | null = null;
	/** The canvas a flight is going into: entered as soon as it is whole, whatever it covers. */
	let arriving: string | null = null;
	/** Home's camera in flight. */
	let flight: Flight | null = null;
	/** After a canvas took over: Home keeps following it until the fade is done. */
	let handover = 0;
	/** Canvases left lately, with when: their stages are kept a while. */
	const kept = new Map<string, number>();
	/** The desktop in front, as the journey has it. */
	let front = deps.front();
	/** A desktop this journey itself put in front, until the page says so too: a store that was just written still reads as it was. */
	let awaited: string | null = null;
	let lastZoom = Number.NaN;
	let clock = 0;

	const placeOf = (name: string): Place | undefined => { for (const [canvas, place] of deps.places()) if (canvas === name) return place; return undefined; };
	const keep = (name: string) => {
		if (name === HOME) return;
		kept.set(name, clock);
		// three stages in all: the oldest kept ones give theirs up first
		const others = (approach && approach !== name ? 1 : 0) + (front !== HOME && front !== name ? 1 : 0);
		while (kept.size + others > MOST_CANVASES) kept.delete([...kept].sort((a, b) => a[1] - b[1])[0]![0]);
	};
	const show = (name: string) => { front = name; awaited = name; deps.show(name); };

	/** The canvas takes the camera: it is already showing Home's twin, so nothing moves. */
	const enter = (name: string) => {
		// put exactly at Home's twin now: its own frame may not have followed Home's last step yet
		const [home, stage, place, window] = [deps.stage(HOME), deps.stage(name), placeOf(name), deps.window(name)];
		if (home && stage && place && window) stage.setCamera(twinIn(home.camera(), place, window));
		approach = null;
		arriving = null;
		flight = null;
		kept.delete(name);
		handover = clock + FADE;
		lastZoom = deps.stage(name)?.camera().zoom ?? Number.NaN;
		show(name);
		deps.changed();
	};

	/** Home takes the camera back at the twin of where the canvas is, so nothing moves; the canvas follows while it fades. */
	const leave = (name: string): boolean => {
		const [home, stage, place, window] = [deps.stage(HOME), deps.stage(name), placeOf(name), deps.window(name)];
		handover = 0;
		if (home && stage && place && window) {
			home.setCamera(twinOut(stage.camera(), place, window));
			approach = name;
		} else keep(name);
		show(HOME);
		deps.changed();
		return !!(home && stage && place && window);
	};

	/** The desktop in front was changed from outside: a link, the launcher, the Home button, another screen. */
	const switched = (from: string, to: string) => {
		arriving = null;
		flight = null;
		handover = 0;
		if (to === HOME && from !== HOME) {
			// the way Home: out at the twin, then Home's camera flies back until the tile is a third of the view
			const [home, stage, place, window] = [deps.stage(HOME), deps.stage(from), placeOf(from), deps.window(from)];
			if (home && stage && place && window) {
				const at = twinOut(stage.camera(), place, window);
				home.setCamera(at);
				approach = from;
				const view = deps.view();
				const zoom = view.width / 3 / (window.width * place.scale);
				const rest = { zoom, x: place.x + (window.width * place.scale) / 2 - view.width / 2 / zoom, y: place.y + (window.height * place.scale) / 2 - view.height / 2 / zoom };
				if (deps.reducedMotion()) home.setCamera(rest);
				else flight = { from: at, to: rest, started: clock };
			} else keep(from);
		} else {
			if (approach && approach !== to) keep(approach);
			approach = null;
			if (from !== HOME) keep(from);
			kept.delete(to);
			lastZoom = Number.NaN;
		}
		deps.changed();
	};

	return {
		frame(now) {
			clock = now;
			const shown = deps.front();
			if (awaited !== null) { if (shown === awaited) awaited = null; }
			else if (shown !== front) {
				const from = front;
				front = shown;
				switched(from, shown);
			}
			let changed = false;
			for (const [name, since] of kept) if (now - since > KEPT_FOR) { kept.delete(name); changed = true; }
			const view = deps.view();

			if (front === HOME) {
				const home = deps.stage(HOME);
				if (!home) { if (changed) deps.changed(); return; }
				if (flight?.last && !same(home.camera(), flight.last)) {
					// a pinch, a wheel or a press on the zoom control during a flight: the person's own move wins
					flight = null;
					arriving = null;
				}
				if (flight) {
					const part = (now - flight.started) / FLIGHT;
					home.setCamera(between(flight.from, flight.to, view, part));
					flight.last = home.camera();
					if (part >= 1) flight = null;
				}
				const camera = home.camera();
				// the tile that covers most of the view
				let most: { canvas: string; share: number } | null = null;
				let mine = 0;
				for (const [canvas, place] of deps.places()) {
					const window = deps.window(canvas);
					if (!window) continue;
					const share = covered(twinIn(camera, place, window), window, view);
					if (canvas === approach) mine = share;
					if (!most || share > most.share) most = { canvas, share };
				}
				// who is approached: the one a flight goes into; else the one already approached while it still covers enough; else the one that covers most
				const crosses = deps.crosses?.() ?? true;
				let wanted: string | null = arriving;
				if (!crosses) {
					// zooming alone goes into nothing: only a flight's canvas is approached
				} else if (!wanted && approach && mine >= LET_GO && !(most && most.canvas !== approach && most.share >= START && most.share > mine)) wanted = approach;
				if (crosses && !wanted && most && most.share >= START) wanted = most.canvas;
				if (wanted !== approach) {
					if (approach) keep(approach);
					approach = wanted;
					if (wanted) kept.delete(wanted);
					mine = wanted && most?.canvas === wanted ? most.share : 0;
					changed = true;
				}
				if (approach) {
					const stage = deps.stage(approach);
					const due = arriving === approach ? !flight : mine >= ENTER && !flight;
					if (stage && due && stage.whole()) return enter(approach);
				}
			} else {
				const stage = deps.stage(front);
				if (handover && now >= handover) { handover = 0; changed = true; }
				const window = deps.window(front);
				if (stage && window) {
					const camera = stage.camera();
					// only zooming out leaves: a canvas opened small, or panned aside, stays in front
					if ((deps.crosses?.() ?? true) && camera.zoom < lastZoom && sized(camera, window, view) < LEAVE) { leave(front); return; }
					lastZoom = camera.zoom;
				}
			}
			if (changed) deps.changed();
		},
		role(name) {
			if (name === front) return "front";
			return name === approach ? "unseen" : "asleep";
		},
		awake(name, now) {
			if (name === front || name === approach) return true;
			return name === HOME && handover > now;
		},
		follow(name) {
			if (front === HOME && name === approach) {
				const [home, place, window] = [deps.stage(HOME), placeOf(name), deps.window(name)];
				return home && place && window ? twinIn(home.camera(), place, window) : null;
			}
			if (front !== HOME && name === HOME && handover > clock) {
				const [stage, place, window] = [deps.stage(front), placeOf(front), deps.window(front)];
				return stage && place && window ? twinOut(stage.camera(), place, window) : null;
			}
			return null;
		},
		canvases() {
			return [...new Set([...(front !== HOME ? [front] : []), ...(approach ? [approach] : []), ...kept.keys()])];
		},
		flyInto(name, now) {
			clock = now;
			if (front !== HOME) return deps.show(name);
			const [home, place, window] = [deps.stage(HOME), placeOf(name), deps.window(name)];
			// a canvas with no tile or no outline yet has no way through Home: it is simply shown
			if (!home || !place || !window) return deps.show(name);
			const to = twinOut(deps.remembered(name) ?? fitted(window, deps.view()), place, window);
			arriving = name;
			if (deps.reducedMotion()) home.setCamera(to);
			else flight = { from: home.camera(), to, started: now };
			deps.changed();
		},
	};
}
