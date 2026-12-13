// A line between two panes that is dragged to change how wide they are. It takes no room of its
// own: a thin line with a wider reach drawn over the panes' edge. Dragged, it reports the new value
// as it goes and once more when let go, so the app can keep it; a double press puts the value back
// where it started, and with the keyboard the arrow keys move it.
//
// The value is in whatever the app likes (pixels for a list's width, a share for a split), and
// `perPixel` says how much one pixel of travel is worth in it.

import { h } from "./dom.ts";

export interface DividerOptions {
	/** What it divides, for a screen reader: "Width of the list of files". */
	label: string;
	/** The value now. */
	value(): number;
	min: number;
	max: number;
	/** The value a double press puts back. */
	reset: number;
	/** How much one pixel of travel is worth in the value: 1 for pixels. */
	perPixel?(): number;
	/** The new value, while dragging (done false) and when let go (done true). */
	change(next: number, done: boolean): void;
	/** Dragging to the left makes the value larger (a pane on the right). */
	reversed?: boolean;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A vertical divider: put it between the two panes it divides, in a row. */
export function divider(options: DividerOptions): HTMLElement {
	const per = () => options.perPixel?.() ?? 1;
	const sign = options.reversed ? -1 : 1;
	const say = (value: number) => line.setAttribute("aria-valuenow", String(Math.round(((value - options.min) / (options.max - options.min)) * 100)));
	let start: { x: number; value: number } | null = null;
	const line = h("div", {
		class: "a-divider",
		role: "separator",
		"aria-orientation": "vertical",
		"aria-label": options.label,
		"aria-valuemin": 0,
		"aria-valuemax": 100,
		tabindex: 0,
		title: `${options.label}: drag, or double press to put it back`,
		onpointerdown: (event: PointerEvent) => {
			if (event.button !== 0) return;
			event.preventDefault();
			line.setPointerCapture(event.pointerId);
			start = { x: event.clientX, value: options.value() };
			document.documentElement.classList.add("a-dividing");
			line.classList.add("a-divider-on");
		},
		onpointermove: (event: PointerEvent) => {
			if (!start) return;
			const next = clamp(start.value + sign * (event.clientX - start.x) * per(), options.min, options.max);
			say(next);
			options.change(next, false);
		},
		onpointerup: (event: PointerEvent) => {
			if (!start) return;
			const next = clamp(start.value + sign * (event.clientX - start.x) * per(), options.min, options.max);
			start = null;
			document.documentElement.classList.remove("a-dividing");
			line.classList.remove("a-divider-on");
			options.change(next, true);
		},
		onlostpointercapture: () => {
			if (!start) return;
			start = null;
			document.documentElement.classList.remove("a-dividing");
			line.classList.remove("a-divider-on");
			options.change(options.value(), true);
		},
		ondblclick: () => {
			say(options.reset);
			options.change(options.reset, true);
		},
		onkeydown: (event: KeyboardEvent) => {
			const step = (event.shiftKey ? 64 : 16) * per() * sign;
			const by = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
			if (!by) return;
			event.preventDefault();
			const next = clamp(options.value() + by, options.min, options.max);
			say(next);
			options.change(next, true);
		},
	});
	say(options.value());
	return line;
}
