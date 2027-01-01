// Where a chat's window first opens (spec 3.5, rules/agents.json): beside its agent's face
// (spots.ts), or beside the other chats where that place is taken. From then on it is where the
// person leaves it, as every window. Only arithmetic is here (panel.test.ts).

import rules from "../../../rules/agents.json";
import { EDGE, FOOT, TOP, type Screen } from "./spots.ts";

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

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
