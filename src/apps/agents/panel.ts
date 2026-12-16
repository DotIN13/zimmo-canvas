// Where an open chat stands on the Agents layer (spec 3.5, rules/agents.json). Until the person
// moves it, it is beside its agent's face (spots.ts), or beside the other chats where that place is
// taken; moved, it stays where it was let go. Its size and its place are kept as the person left
// them and fitted to the screen each time, so a smaller screen changes neither. Minimized, it goes to the tray at the foot of
// the screen, beside the minimized windows, which the page itself draws (canvas/desk/Windows.tsx).
// Only arithmetic is here (panel.test.ts).

import rules from "../../../rules/agents.json";
import { EDGE, FOOT, TOP, beside, type Beside, type Screen, type Spot } from "./spots.ts";

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** How the person left a chat; what is not there is as it comes. */
export interface Left {
	/** How far it is from the screen's right and top edges, once moved. */
	right?: number;
	top?: number;
	width?: number;
	height?: number;
}

/** What a drag pulls: the whole chat, or an edge or a corner of it by its compass letters. */
export type Pull = "move" | "n" | "e" | "s" | "w" | "ne" | "se" | "sw" | "nw";

/** What is kept, read back: only numbers that can be a place or a size count. */
export function leftFrom(value: unknown): Left {
	const given = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
	const left: Left = {};
	for (const key of ["right", "top", "width", "height"] as const) {
		const number = given[key];
		if (typeof number === "number" && Number.isFinite(number)) left[key] = number;
	}
	return left;
}

export const isMoved = (left: Left): left is Left & { right: number; top: number } => left.right !== undefined && left.top !== undefined;
/** True when there is a place or a size to put back. */
export const isChanged = (left: Left): boolean => isMoved(left) || left.width !== undefined || left.height !== undefined;

const sizeOf = (left: Left) => ({ width: left.width ?? rules.chat.width, height: left.height ?? rules.chat.height });

/** A box brought wholly onto the screen, between the top row and the foot; one larger than that is as large as fits. */
export function fitted(box: Box, screen: Screen): Box {
	const width = Math.min(box.width, screen.width - EDGE * 2);
	const height = Math.min(box.height, screen.height - TOP - FOOT);
	return {
		x: Math.round(Math.max(EDGE, Math.min(box.x, screen.width - width - EDGE))),
		y: Math.round(Math.max(TOP, Math.min(box.y, screen.height - height - FOOT))),
		width: Math.round(width),
		height: Math.round(height),
	};
}

/** The chat's place beside its face, of the size it was left; null where there is no room for it. */
const besideFace = (left: Left, spot: Spot, screen: Screen): Beside | null => beside(spot, { ...sizeOf(left), least: rules.chat.least }, screen, rules.chat.gap);

/** Where the chat stands: where it was moved to, else beside its face. Null where there is room for neither: it is a sheet then. */
export function chatBox(left: Left, spot: Spot, screen: Screen): (Box & { side?: "left" | "right" }) | null {
	if (!isMoved(left)) return besideFace(left, spot, screen);
	const size = sizeOf(left);
	return fitted({ x: screen.width - left.right - size.width, y: left.top, ...size }, screen);
}

/** True when two boxes lie over one another. */
export const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** How much of a chat's top shows its agent's name: one that lies over another leaves that much of it clear. */
const HEAD = 52;

/**
 * Where a chat opens among the `others` already there: in its own place (`home`, given back as it
 * is), or where one of them has that, the nearest place beside, above or under them that is clear
 * of them and of the `row` of faces. With none clear it lies over one of them, as low as that
 * one's name is tall and as much shorter as it has to be, so the name of every chat still shows.
 */
export function freeBox(home: Box, others: Box[], row: Box, screen: Screen): Box {
	if (!others.some((other) => overlap(home, other))) return home;
	const { gap } = rules.chat;
	const size = { width: home.width, height: home.height };
	const far = (box: Box) => Math.hypot(box.x - home.x, box.y - home.y);
	const clear = others
		.flatMap((other): Box[] => [
			// side by side, their tops are in line where they can be
			{ ...size, x: other.x - gap - size.width, y: fitted({ ...size, x: other.x, y: other.y }, screen).y },
			{ ...size, x: other.x + other.width + gap, y: fitted({ ...size, x: other.x, y: other.y }, screen).y },
			{ ...size, x: home.x, y: other.y - gap - size.height },
			{ ...size, x: home.x, y: other.y + other.height + gap },
		])
		.filter((box) => {
			const whole = fitted(box, screen);
			return whole.x === box.x && whole.y === box.y && ![...others, row].some((other) => overlap(box, other));
		})
		.sort((a, b) => far(a) - far(b));
	if (clear[0]) return clear[0];
	const names = others.map((other) => ({ ...other, height: HEAD }));
	const over = others
		.map((other) => ({ x: other.x, y: other.y + HEAD, width: size.width, height: Math.min(size.height, screen.height - FOOT - other.y - HEAD) }))
		.filter((box) => box.height >= rules.chat.smallest.height && fitted(box, screen).x === box.x && ![...names, row].some((other) => overlap(box, other)))
		// the stack with the fewest in it, then the nearest
		.sort((a, b) => a.y - b.y || far(a) - far(b));
	if (over[0]) return over[0];
	// no room for that either: a step in from whatever is there
	let box = home;
	const taken = () => others.some((other) => Math.abs(other.x - box.x) < HEAD / 2 && Math.abs(other.y - box.y) < HEAD / 2);
	for (let steps = 0; taken() && steps <= others.length; steps++) box = fitted({ ...size, x: box.x - HEAD, y: box.y + HEAD }, screen);
	return box;
}

/** The box a pull of so many pixels makes of the one it began with: never off the screen, nor smaller than a chat can be used at. */
export function pulled(start: Box, pull: Pull, dx: number, dy: number, screen: Screen): Box {
	if (pull === "move") return fitted({ ...start, x: start.x + dx, y: start.y + dy }, screen);
	const { width: narrowest, height: lowest } = rules.chat.smallest;
	let [west, north, east, south] = [start.x, start.y, start.x + start.width, start.y + start.height];
	// the edge pulled stops at the screen's and at the smallest size; the one across from it stays
	if (pull.includes("w")) west = Math.max(EDGE, Math.min(west + dx, east - narrowest));
	if (pull.includes("e")) east = Math.min(screen.width - EDGE, Math.max(east + dx, west + narrowest));
	if (pull.includes("n")) north = Math.max(TOP, Math.min(north + dy, south - lowest));
	if (pull.includes("s")) south = Math.min(Math.max(south, screen.height - FOOT), Math.max(south + dy, north + lowest));
	return { x: Math.round(west), y: Math.round(north), width: Math.round(east - west), height: Math.round(south - north) };
}

/**
 * What to keep once a pull ends. Let go near its face, the chat stands beside it again and follows
 * it; sized from where it stands there, it still does when its place is the same.
 */
export function leftAt(box: Box, pull: Pull, was: Left, spot: Spot, screen: Screen): Left {
	const sized: Left = { ...was, ...(pull === "move" ? {} : { width: box.width, height: box.height }) };
	delete sized.right;
	delete sized.top;
	const home = besideFace(sized, spot, screen);
	const near = pull === "move" ? rules.chat.near : 1;
	if (home && Math.hypot(home.x - box.x, home.y - box.y) <= near) return sized;
	return { ...sized, right: screen.width - box.x - box.width, top: box.y };
}

/** About where the tray shows a chat that is minimized: what it shrinks into, and grows out of. */
export const trayBox = (screen: Screen): Box => ({ x: screen.width - 150, y: screen.height - 52, width: 120, height: 36 });
