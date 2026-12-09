// Counts presses: 1 for a press, 2 for a double press, 3 for a triple, as the engine's input wants.
//
// A browser does not say this for pointer events: Chrome's pointerdown carries `detail` 0, and the
// mousedown that would carry the count never comes once the pointerdown is taken. So the page
// counts for itself: a press soon enough after the last one (`press.doublePress` in the rules),
// and close enough to where it was (twice the press's slop), counts on from it.

import rulesFile from "../../../rules/devices.json";

export interface PressRules {
	/** The most milliseconds between two presses that make a double press. */
	doublePress: number;
	/** How far a pointer may move and still be pressing in place, in pixels. */
	slop: { mouse: number; touch: number };
}

/** The count a press at a point and a time makes, given the ones before it. */
export function createPressCounter(rules: PressRules = rulesFile.press) {
	let last: { x: number; y: number; time: number; count: number } | null = null;
	return (x: number, y: number, time: number, touch: boolean): number => {
		const near = (touch ? rules.slop.touch : rules.slop.mouse) * 2;
		const goesOn = last !== null && time - last.time <= rules.doublePress && Math.abs(x - last.x) <= near && Math.abs(y - last.y) <= near;
		const count = goesOn ? Math.min(last!.count + 1, 3) : 1;
		last = { x, y, time, count };
		return count;
	};
}
