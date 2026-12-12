// Motion the shell shares. What opens rises or grows into place; what closes gets a short moment
// to leave instead of vanishing; what changes place glides there. All of it is transform and
// opacity only, in the tokens' three lengths and one easing, and none of it when the person asked
// for less motion.

import { createEffect, createSignal } from "solid-js";

const still = matchMedia("(prefers-reduced-motion: reduce)");

/** True when the person asked their system for less motion. */
export const reducedMotion = () => still.matches;

/** The tokens' lengths in milliseconds (look/tokens.css), for motion a script times. */
export const FAST = 120;
export const QUICK = 180;
export const CALM = 260;
export const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/**
 * Keeps what was shown on the page for a moment after its source went away, so it can leave.
 * `value()` is the source while there is one and its last value while leaving; `leaving()` is
 * true during that moment, for the class that plays the way out.
 */
export function lingering<T extends object | string | number | true>(source: () => T | null | undefined | false, ms = FAST): { value: () => T | null; leaving: () => boolean } {
	const [value, setValue] = createSignal<T | null>(null);
	const [leaving, setLeaving] = createSignal(false);
	// what is on the page, kept beside the signal: a signal reads as it was until its write settles
	let held: T | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	createEffect(
		() => source() || null,
		(now) => {
			clearTimeout(timer);
			if (now) {
				held = now;
				setValue(() => now);
				setLeaving(false);
			} else if (held !== null) {
				const gone = () => {
					held = null;
					setValue(null);
					setLeaving(false);
				};
				if (reducedMotion()) return gone();
				setLeaving(true);
				timer = setTimeout(gone, ms);
			}
		},
	);
	return { value, leaving };
}

/** Where an element is on the screen now, to glide from once it has moved. */
export const placeOf = (element: Element) => element.getBoundingClientRect();

/**
 * Glides an element from where it was to where it now is (first, last, invert, play): the page
 * has already put it in its new place, and a transform that starts at the old one plays out.
 */
export function glideFrom(element: HTMLElement, first: { left: number; top: number; width: number; height: number }, ms = CALM, fade = false) {
	if (reducedMotion() || !element.isConnected) return;
	const last = element.getBoundingClientRect();
	if (last.width < 1 || last.height < 1) return;
	const [dx, dy, sx, sy] = [first.left - last.left, first.top - last.top, first.width / last.width, first.height / last.height];
	if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.005 && Math.abs(sy - 1) < 0.005) return;
	element.animate(
		[
			{ transformOrigin: "0 0", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, ...(fade ? { opacity: 0 } : {}) },
			{ transformOrigin: "0 0", transform: "none", ...(fade ? { opacity: 1 } : {}) },
		],
		{ duration: ms, easing: EASE },
	);
}

/**
 * Plays an element out towards a box (a window into its place in the minimized row). It stays
 * gone until the answer's `clear()` is called, so what hides it for good can be set first.
 */
export async function shrinkInto(element: HTMLElement, target: { left: number; top: number; width: number; height: number }, ms = CALM): Promise<{ clear(): void }> {
	if (reducedMotion() || !element.isConnected) return { clear() {} };
	const from = element.getBoundingClientRect();
	const scale = Math.max(0.05, Math.min(target.width / from.width, target.height / from.height, 0.3));
	const [dx, dy] = [target.left + target.width / 2 - (from.left + from.width / 2), target.top + target.height / 2 - (from.top + from.height / 2)];
	const playing = element.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0 }], { duration: ms, easing: EASE, fill: "forwards" });
	await playing.finished.catch(() => undefined);
	return { clear: () => playing.cancel() };
}

/**
 * Glides the children of a list to their new places when the list changes shape (a bubble that
 * shrank to its face lets the ones under it move up). Call `settle()` after every change.
 */
export function glidingList(list: () => HTMLElement | undefined) {
	const places = new WeakMap<Element, { left: number; top: number }>();
	const remember = () => {
		for (const child of list()?.children ?? []) {
			const box = child.getBoundingClientRect();
			places.set(child, { left: box.left, top: box.top });
		}
	};
	return {
		settle() {
			const parent = list();
			if (!parent) return;
			if (!reducedMotion()) {
				for (const child of parent.children) {
					const was = places.get(child);
					// one still gliding goes on from where it is seen, towards where it now rests
					const playing = child.getAnimations().filter((one) => one.id === "glide");
					const seen = playing.length > 0 ? child.getBoundingClientRect() : undefined;
					for (const one of playing) one.cancel();
					const box = child.getBoundingClientRect();
					// where it rests is what is remembered, measured before its glide starts: a glide begins
					// shifted back to the old place, and a place measured then would read as a move next time
					places.set(child, { left: box.left, top: box.top });
					const from = seen ?? was;
					if (!from) continue;
					const [dx, dy] = [from.left - box.left, from.top - box.top];
					if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
					child.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: CALM, easing: EASE, id: "glide" });
				}
			} else remember();
		},
	};
}
