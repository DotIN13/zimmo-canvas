// What is pressed on the Agents layer goes in under the finger and springs back when it is let go
// (spec 3.6): the faces, the plus and its words, the beads, a line a face says, and every button of
// a chat and the list. Each goes in by the same few pixels, so a small face gives a lot and a long
// row a little. It is played over whatever else moves the thing, and a press however short is seen.

/** How many pixels narrower a pressed thing is, and the smallest it gets. */
const DEEP = 8;
const LEAST = 0.78;
/** How long it takes to go in, and to spring back, in milliseconds. */
const IN = 90;
const BACK = 460;
/** Farther than this from what was pressed, in pixels, the pointer has changed its mind. */
const SLACK = 6;

/** What goes in for a press on `target`: the button, or for a line of words the bubble that holds it. */
function pressed(target: EventTarget | null): HTMLElement | null {
	const button = (target as Element | null)?.closest?.<HTMLButtonElement>("button:not(:disabled)");
	return button?.classList.contains("l-say") ? button.closest<HTMLElement>(".l-peek") : (button ?? null);
}

/** Makes every button under `root` go in when it is pressed. */
export function pushes(root: HTMLElement): void {
	const less = matchMedia("(prefers-reduced-motion: reduce)");
	const spring = getComputedStyle(root).getPropertyValue("--z-spring").trim() || "ease-out";

	/** Sends a thing in, and answers what lets it back out. */
	function push(thing: HTMLElement): () => void {
		const wide = thing.offsetWidth;
		if (less.matches || !wide || typeof thing.animate !== "function") return () => undefined;
		const deep = { transform: `scale(${Math.max(LEAST, 1 - DEEP / wide)})` };
		const whole = { transform: "scale(1)" };
		// added to the transform it has, which places it or is a spring's own
		const going = thing.animate([whole, deep], { duration: IN, easing: "ease-out", fill: "forwards", composite: "add" });
		let released = false;
		return () => {
			if (released) return;
			released = true;
			void going.finished.then(
				() => {
					thing.animate([deep, whole], { duration: BACK, easing: spring, composite: "add" });
					going.cancel();
				},
				() => undefined,
			);
		};
	}

	root.addEventListener("pointerdown", (event) => {
		const thing = event.button === 0 ? pressed(event.target) : null;
		if (!thing) return;
		const back = push(thing);
		const from = { x: event.clientX, y: event.clientY };
		const box = thing.getBoundingClientRect();
		const button = (event.target as Element).closest("button")!;
		// smaller now, it may not be under the pointer that pressed its edge: the press is still its own
		button.setPointerCapture(event.pointerId);
		const move = (now: PointerEvent) => {
			const off = now.clientX < box.left - SLACK || now.clientX > box.right + SLACK || now.clientY < box.top - SLACK || now.clientY > box.bottom + SLACK;
			// a face is dragged from here on
			const dragged = button.classList.contains("l-face") && Math.hypot(now.clientX - from.x, now.clientY - from.y) >= SLACK;
			if (dragged) back();
			else if (off) {
				back();
				if (button.hasPointerCapture(now.pointerId)) button.releasePointerCapture(now.pointerId);
			}
		};
		const end = () => {
			back();
			window.removeEventListener("pointermove", move, true);
			window.removeEventListener("pointerup", end, true);
			window.removeEventListener("pointercancel", end, true);
		};
		window.addEventListener("pointermove", move, true);
		window.addEventListener("pointerup", end, true);
		window.addEventListener("pointercancel", end, true);
	}, true);

	// a press by the keys looks the same
	root.addEventListener("click", (event) => {
		const thing = event.detail === 0 ? pressed(event.target) : null;
		if (thing) push(thing)();
	}, true);
}
