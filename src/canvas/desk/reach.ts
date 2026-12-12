// Where a window is drawn on this screen (spec 3.11, C.5). A window keeps the place it was left
// at, and that place may be off this screen: it was opened on a wider one, or the browser's window
// has been made smaller since. Then it is drawn within the screen, where it can be reached; its
// kept place is not changed until the person moves it, so on the wider screen it is where it was.

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** From rules/devices.json: how much of the top row must be on the screen, and the gaps a window brought in keeps. */
export interface ReachRules {
	/** The least width of a window's top row that must be on the screen for it to count as within reach. */
	reach: number;
	/** The gap kept from the screen's edges when a window is brought in. */
	margin: number;
	/** The gap kept from the top, under the shell's own top row. */
	top: number;
}

/** The height of a window's top row: what it is dragged by. */
const ROW = 44;

/**
 * Where to draw a window left at `box`: there, when enough of its top row is on the screen to
 * take hold of; else moved in, each way only as far as it must, until it is wholly on the screen
 * (or, when it is larger than the screen, until its top-left corner is).
 */
export function withinReach(box: Box, screen: { width: number; height: number }, rules: ReachRules): { x: number; y: number } {
	const onScreen = Math.min(box.x + box.width, screen.width) - Math.max(box.x, 0);
	const reachedAcross = onScreen >= Math.min(rules.reach, box.width);
	const reachedDown = box.y >= 0 && box.y + ROW <= screen.height;
	const between = (value: number, least: number, most: number) => Math.max(least, Math.min(value, Math.max(least, most)));
	return {
		x: reachedAcross ? box.x : between(box.x, rules.margin, screen.width - box.width - rules.margin),
		y: reachedDown ? box.y : between(box.y, rules.top, screen.height - box.height - rules.margin),
	};
}
