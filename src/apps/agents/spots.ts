// Where things stand on the Agents layer (spec 3.6, rules/agents.json): each agent's face, the peek
// and the chat beside it, and how the row swells under the pointer. Every face has a slot of one
// size, with the face smaller in its middle, so nothing shifts when an agent starts or ends a task
// and a small face is still easy to hit: in the row the slots touch.
// Only arithmetic is here, so it can be tried without a page (spots.test.ts).

import rules from "../../../rules/agents.json";

export interface Screen {
	width: number;
	height: number;
}

/** A slot's top-left corner on the screen. */
export interface Spot {
	x: number;
	y: number;
}

/** Where the person left a face: how far its slot is from the screen's right and top edges. */
export interface Kept {
	right: number;
	top: number;
}

export interface Camera {
	x: number;
	y: number;
	zoom: number;
}

/** A slot's side. */
export const SLOT = rules.face.size;
/** Nothing of the layer stands above this line: the page's own top row is there. */
export const TOP = 66;
/** How near the other edges of the screen a slot or a panel may come. */
export const EDGE = 8;
/** The row along the foot of the screen where the page's own controls float, in front of every layer: a panel ends above it. */
export const FOOT = 64;

/** A slot kept on the screen, under the top row. */
export function onScreen(spot: Spot, screen: Screen): Spot {
	return { x: Math.max(EDGE, Math.min(spot.x, screen.width - SLOT - EDGE)), y: Math.max(TOP, Math.min(spot.y, screen.height - SLOT - EDGE)) };
}

/** How many slots the row has on this screen, down the right edge from `top`, `gap` apart. */
const rowRoom = (screen: Screen, top: number, gap: number): number => Math.max(1, Math.floor((screen.height - top - EDGE + gap) / (SLOT + gap)));

/** How many of `count` faces the row seats: all of them while they are few and fit, else so many that the button to the others still has a slot under them. */
export function rowSeats(count: number, screen: Screen, top: number, gap: number = rules.face.gap): number {
	const room = rowRoom(screen, top, gap);
	return count <= Math.min(rules.face.seats, room) ? count : Math.min(rules.face.seats, room - 1);
}

/** A slot of the row faces stand in until they are dragged. */
export const rowSpot = (at: number, screen: Screen, top: number, gap: number = rules.face.gap): Spot => ({ x: screen.width - rules.face.edge - SLOT, y: top + at * (SLOT + gap) });

/** What the pointer does to a face of the row `off` pixels below it: how much larger it grows, and how far it moves aside to make room for the one under the pointer. */
export function swell(off: number): { size: number; push: number } {
	const { swell, reach, push, spread } = rules.wave;
	return { size: 1 + swell * Math.exp(-((off / reach) ** 2)), push: Math.sign(off) * push * (1 - Math.exp(-((off / spread) ** 2))) };
}

/** The slot of a face the person dragged somewhere, on a screen of any size. */
export function keptSpot(kept: Kept, screen: Screen): Spot {
	return onScreen({ x: screen.width - kept.right - SLOT, y: kept.top }, screen);
}

/** What to keep of a slot the person let go of. */
export function keepOf(spot: Spot, screen: Screen): Kept {
	return { right: Math.round(screen.width - spot.x - SLOT), top: Math.round(spot.y) };
}

/** The slot beside a point of the canvas (the middle of the item an agent is changing): just under and to the right of it, wherever the camera is. */
export function driftSpot(point: Spot, camera: Camera, screen: Screen): Spot {
	return onScreen({ x: (point.x - camera.x) * camera.zoom + rules.drift.beside, y: (point.y - camera.y) * camera.zoom + rules.drift.beside }, screen);
}

/**
 * Moves slots apart until none overlaps another. Those in `held` (one being dragged, one whose
 * chat is open) stay where they are and the others make room.
 */
export function pushApart(spots: Map<string, Spot>, held: ReadonlySet<string>, screen: Screen): void {
	const least = SLOT + rules.face.gap / 2;
	const ids = [...spots.keys()];
	for (let round = 0; round < 12; round++) {
		let moved = false;
		for (let first = 0; first < ids.length; first++) {
			for (let second = first + 1; second < ids.length; second++) {
				const [a, b] = [spots.get(ids[first]!)!, spots.get(ids[second]!)!];
				let [dx, dy] = [b.x - a.x, b.y - a.y];
				const apart = Math.hypot(dx, dy);
				if (apart >= least) continue;
				const [aHeld, bHeld] = [held.has(ids[first]!), held.has(ids[second]!)];
				if (aHeld && bHeld) continue;
				// two on the same point part downwards
				if (apart < 0.01) [dx, dy] = [0, 1];
				const scale = (least - apart) / Math.hypot(dx, dy);
				const [shareA, shareB] = aHeld ? [0, 1] : bHeld ? [1, 0] : [0.5, 0.5];
				spots.set(ids[first]!, onScreen({ x: a.x - dx * scale * shareA, y: a.y - dy * scale * shareA }, screen));
				spots.set(ids[second]!, onScreen({ x: b.x + dx * scale * shareB, y: b.y + dy * scale * shareB }, screen));
				moved = true;
			}
		}
		if (!moved) return;
	}
}

/** Where a panel stands beside a face. */
export interface Beside {
	x: number;
	y: number;
	width: number;
	height: number;
	/** The side of the face it is on. */
	side: "left" | "right";
}

/**
 * A panel beside a face's slot, on the side with more room, never over the face. It is as wide and
 * as tall as asked where the screen allows, and narrower down to `least`; with less room than that
 * on both sides there is no place beside the face and the answer is null (a phone shows a sheet).
 */
export function beside(spot: Spot, panel: { width: number; height: number; least: number }, screen: Screen, gap: number): Beside | null {
	const roomLeft = spot.x - gap - EDGE;
	const roomRight = screen.width - (spot.x + SLOT) - gap - EDGE;
	const side = roomLeft >= roomRight ? "left" : "right";
	const room = Math.max(roomLeft, roomRight);
	if (room < panel.least) return null;
	const width = Math.min(panel.width, room);
	const height = Math.min(panel.height, screen.height - TOP - FOOT);
	const x = side === "left" ? spot.x - gap - width : spot.x + SLOT + gap;
	const y = Math.max(TOP, Math.min(spot.y - EDGE, screen.height - height - FOOT));
	return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height), side };
}
