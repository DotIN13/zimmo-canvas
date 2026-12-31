// Which canvases the menu under the canvas's name lists (spec 3.1): those opened lately, or those
// found by what was typed.

import type { Canvas } from "../../api/gen/api.ts";

/** The canvases opened lately on this browser, newest first, then the ones changed last; never the one in front. */
export function recentCanvases(canvases: readonly Canvas[], visited: string[], front: string, most = 5): Canvas[] {
	const place = (one: Canvas) => {
		const at = visited.indexOf(`#canvas/${one.name}`);
		return at < 0 ? visited.length : at;
	};
	return canvases
		.filter((one) => one.name !== front)
		.sort((a, b) => place(a) - place(b) || (b.changed ?? 0) - (a.changed ?? 0))
		.slice(0, most);
}

/** The canvases whose title has every word typed, those that start with it first. */
export function foundCanvases(canvases: readonly Canvas[], typed: string, most = 8): Canvas[] {
	const whole = typed.trim().toLowerCase();
	const words = whole.split(/\s+/);
	const starts = (one: Canvas) => (one.title.toLowerCase().startsWith(whole) ? 0 : 1);
	return canvases
		.filter((one) => words.every((word) => one.title.toLowerCase().includes(word)))
		.sort((a, b) => starts(a) - starts(b) || (b.changed ?? 0) - (a.changed ?? 0))
		.slice(0, most);
}
