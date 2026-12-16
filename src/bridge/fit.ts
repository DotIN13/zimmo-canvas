// A card's contents and its box. Contents always fit the card's width: laid out wider than the card
// (a long table, a picture at a set size), they are drawn smaller until they do. How tall they then
// are, with what runs out of the bottom of a box in them, is said to whoever placed the card, which makes its box as tall (spec D.3, `grow`).
//
// Only a change of size is looked at, once it has settled, so a card at rest costs nothing.

import rules from "../../rules/devices.json";

/** A card's contents as they are laid out in its box. */
export interface Contents {
	/** The width they are laid out in: the card's. */
	width: number;
	/** How tall they are at that width. */
	height: number;
	/** How wide they would be, undrawn smaller: more than `width` for contents too wide for the card. */
	across: number;
}

const { shortest, narrowest, settle, tries } = rules.fit;

/**
 * How far right and down the contents reach in their layout, never past what the browser says of
 * them. What is placed by hand or scrolled in a box of its own does not count.
 */
function reachOf(body: HTMLElement): { right: number; bottom: number } {
	let [right, bottom] = [body.clientWidth, body.clientHeight];
	const walk = (inside: Element) => {
		for (const child of inside.children) {
			if (!(child instanceof HTMLElement)) continue;
			const style = getComputedStyle(child);
			if (style.position === "absolute" || style.position === "fixed" || style.display === "none") continue;
			const open = style.overflowX === "visible";
			// words in a line have no box of their own: the block they are in has
			if (style.display !== "inline" && style.display !== "contents") {
				let [left, top] = [0, 0];
				for (let at: Element | null = child; at instanceof HTMLElement && at !== body; at = at.offsetParent) [left, top] = [left + at.offsetLeft, top + at.offsetTop];
				const words = open && !child.firstElementChild;
				right = Math.max(right, left + (words ? child.scrollWidth : child.offsetWidth));
				bottom = Math.max(bottom, top + (words ? child.scrollHeight : child.offsetHeight));
			}
			if (open) walk(child);
		}
	};
	walk(body);
	return { right: Math.ceil(Math.min(right, body.scrollWidth)), bottom: Math.ceil(Math.min(bottom, body.scrollHeight)) };
}

/** Makes the contents fit the width, and answers how they now lie; undefined when nothing in them says how tall they are. */
export function layOut(body: HTMLElement): Contents | undefined {
	const { style } = body;
	style.removeProperty("zoom");
	style.removeProperty("min-height");
	const width = body.clientWidth;
	let across = width;
	let zoom = 1;
	// the browser's own figures are cheap and never too small: only past them is each box looked at
	if (width > 0 && body.scrollWidth > width + 1) {
		across = reachOf(body).right;
		if (across > width + 1 && width / across >= narrowest) style.setProperty("zoom", String((zoom = Math.floor((width / across) * 10_000) / 10_000)));
	}
	// what runs out of the bottom of a box of a set height would be cut off there
	if (body.scrollHeight > body.clientHeight + 1) {
		const { bottom } = reachOf(body);
		if (bottom > body.clientHeight + 1) style.setProperty("min-height", `${bottom}px`);
	}
	const height = Math.ceil(Number.parseFloat(getComputedStyle(body).height) * zoom - 0.01);
	return width > 0 && height >= shortest ? { width, height, across } : undefined;
}

/** Whether the contents are only as tall as their box makes them: in a box as tall as they are now, they would be another height. */
function followsBox(host: HTMLElement, body: HTMLElement, height: number): boolean {
	const { height: was, bottom } = host.style;
	host.style.height = `${height}px`;
	host.style.bottom = "auto";
	const then = layOut(body);
	host.style.height = was;
	host.style.bottom = bottom;
	return !then || Math.abs(then.height - height) > 1;
}

/**
 * Keeps a card's contents fitting, and says how tall they are whenever their box is not. Each height
 * is said once: a box that then stays as it is was left so by someone. Contents that answer every new
 * box with another height are left alone after a few.
 */
export function keepFitting(host: HTMLElement, body: HTMLElement, hear: (contents: Contents) => void): { look(): void; stop(): void } {
	let said: Contents | undefined;
	let left = tries;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const look = () => {
		timer = undefined;
		const now = layOut(body);
		if (!now) return;
		if (Math.abs(now.height - host.clientHeight) <= 1) return void (left = tries);
		if ((said && said.height === now.height && said.width === now.width) || left === 0 || followsBox(host, body, now.height)) return;
		left--;
		said = now;
		hear(now);
	};
	const soon = () => {
		clearTimeout(timer);
		timer = setTimeout(look, settle);
	};
	const observer = typeof ResizeObserver === "function" ? new ResizeObserver(soon) : undefined;
	observer?.observe(body);
	observer?.observe(host);
	return {
		look: soon,
		stop() {
			clearTimeout(timer);
			observer?.disconnect();
		},
	};
}
