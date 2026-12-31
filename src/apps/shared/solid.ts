// For an app's layer (spec D.16): keeps the page told where the layer is solid. A layer shows and
// takes the pointer only inside the boxes it names, so everything it draws has to be inside one.
// Marking an element is enough:
//
//   <div data-solid>            the element's own box, with its rounded corners
//   <div data-solid="16">       and 16 px round it, for a shadow that should show
//
// The boxes are measured again whenever the page changes, is resized, or something in it moves
// (an animation, a drag), and told only when they differ from what was told last.

import type { Bridge, SolidBox } from "../../bridge/face.ts";

export interface Solid {
	/** Measures again now: for a move no change of the page announces. */
	again(): void;
	stop(): void;
}

/** How many frames are measured after the last change seen: long enough for an eased move to end. */
const SETTLE = 24;

/** An element's box on the screen with the margin its `data-solid` names, and the radius of its corners. */
function boxOf(element: Element): SolidBox | null {
	const box = element.getBoundingClientRect();
	if (box.width <= 0 || box.height <= 0) return null;
	const margin = Math.max(0, Number(element.getAttribute("data-solid")) || 0);
	const corner = getComputedStyle(element).borderTopLeftRadius;
	const size = parseFloat(corner) || 0;
	const radius = Math.min(corner.endsWith("%") ? (Math.min(box.width, box.height) * size) / 100 : size, box.width / 2, box.height / 2);
	return { x: box.left - margin, y: box.top - margin, width: box.width + margin * 2, height: box.height + margin * 2, radius: radius + margin };
}

/**
 * Tells the page the boxes of every `[data-solid]` element under `root`, and keeps telling as they
 * change. Outside a layer (the same page opened in a tab) it does nothing.
 */
export function keepSolid(zimmo: Bridge, root: Element = document.body): Solid {
	const layer = zimmo.layer;
	if (!layer) return { again: () => undefined, stop: () => undefined };
	let told = "";
	let left = 0;
	let frame = 0;
	/** Measured since the last frame began: what moves changes the page, and is measured by that. */
	let fresh = false;
	const measure = (): boolean => {
		const boxes: SolidBox[] = [];
		for (const element of root.querySelectorAll("[data-solid]")) {
			const box = boxOf(element);
			if (box) boxes.push(box);
		}
		const words = JSON.stringify(boxes);
		if (words === told) return false;
		told = words;
		layer.solid(boxes);
		return true;
	};
	const tick = () => {
		frame = 0;
		// something still moving keeps the measuring going; once it rests, the frames run out
		if (fresh) fresh = false;
		else if (measure()) left = SETTLE;
		if (--left > 0) frame = requestAnimationFrame(tick);
	};
	const again = () => {
		measure();
		fresh = true;
		left = SETTLE;
		if (!frame) frame = requestAnimationFrame(tick);
	};
	const changed = new MutationObserver(again);
	changed.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
	const stop = new AbortController();
	const options = { signal: stop.signal, passive: true, capture: true } as const;
	for (const name of ["resize", "scroll", "transitionrun", "transitionend", "animationstart", "animationend", "pointerover", "pointerout", "load"]) window.addEventListener(name, again, options);
	again();
	return {
		again,
		stop() {
			changed.disconnect();
			stop.abort();
			if (frame) cancelAnimationFrame(frame);
			frame = 0;
		},
	};
}
