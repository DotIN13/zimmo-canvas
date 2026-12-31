// The one bubble of words on the Agents layer (spec 3.6). It grows out of a face's dot to say what
// is new, glides from face to face as the pointer does, takes the width and height of what it
// holds, and folds back into the face it left. What it holds is the layer's to draw; how it moves
// is here.

import { fill, h, type Child } from "../shared/dom.ts";
import { Spring } from "./springs.ts";

/** Where the bubble stands: its edge toward what it belongs to, the middle of its height, the side it is on, and the point it grows from. */
export interface Stand {
	x: number;
	y: number;
	side: "left" | "right";
	from: { x: number; y: number };
}

export interface Bubble {
	element: HTMLElement;
	/** Holds `words` beside something; drawn anew only when `key` says it differs. With null it folds away. */
	hold(what: { key: string; draw(): Child } | null): void;
	stand(where: Stand, top: number, bottom: number): void;
	/** Moves on by some seconds and answers whether it still moves. */
	step(seconds: number): boolean;
}

/** What it is folded: the size of a dot. */
const DOT = 8;
const ROUND = 18;

export function bubble(wake: () => void): Bubble {
	const inner = h("div", { class: "l-bubble-in" });
	const element = h("div", { class: "l-peek", "data-solid": "14", hidden: true, role: "status" }, inner);
	const [x, y, wide, tall] = [new Spring(0), new Spring(0), new Spring(DOT), new Spring(DOT)];
	const seen = new Spring(0, 0.005);
	let key: string | null = null;
	let held = false;
	let where: Stand | null = null;
	let [least, most] = [0, 0];
	// what it holds may grow by itself, as a picture in it arrives
	new ResizeObserver(wake).observe(inner);

	function aim(): void {
		if (!where) return;
		if (held) {
			[wide.goal, tall.goal] = [inner.offsetWidth || DOT, inner.offsetHeight || DOT];
			x.goal = where.x;
			y.goal = Math.max(least + tall.goal / 2, Math.min(where.y, most - tall.goal / 2));
			seen.goal = 1;
		} else {
			[x.goal, y.goal, wide.goal, tall.goal] = [where.from.x, where.from.y, DOT, DOT];
			// it fades only once it is nearly a dot again
			seen.goal = wide.value < 70 ? 0 : 1;
		}
	}

	return {
		element,
		hold(what) {
			if (!what) return void (held = false);
			if (key === null) {
				// from nothing, it starts as the dot it grows out of
				element.hidden = false;
				seen.put(0);
				where = null;
			}
			held = true;
			if (key === what.key) return;
			key = what.key;
			fill(inner, what.draw());
		},
		stand(at, top, bottom) {
			if (!where) {
				x.put(at.from.x);
				y.put(at.from.y);
				wide.put(DOT);
				tall.put(DOT);
			}
			where = at;
			[least, most] = [top, bottom];
			element.dataset.side = at.side;
		},
		step(seconds) {
			if (key === null) return false;
			aim();
			const still = [x, y, wide, tall, seen].map((spring) => spring.step(seconds));
			// at once means all of it at once: nothing is left to fade after the last step
			if (!held && !Number.isFinite(seconds)) seen.put(0);
			if (!held && seen.value < 0.02) {
				key = null;
				element.hidden = true;
				fill(inner);
				return false;
			}
			const [w, t] = [Math.max(DOT, wide.value), Math.max(DOT, tall.value)];
			const left = where?.side === "right" ? x.value : x.value - w;
			// read before anything is written, or the page would be laid out twice
			const words = Math.max(1, inner.offsetWidth);
			element.style.cssText = `width:${w.toFixed(1)}px;height:${t.toFixed(1)}px;border-radius:${Math.min(t / 2, ROUND).toFixed(1)}px;opacity:${Math.max(0, Math.min(1, seen.value)).toFixed(2)};transform:translate(${left.toFixed(1)}px,${(y.value - t / 2).toFixed(1)}px)`;
			// the words come in as there is room for them, and go first as it folds
			inner.style.opacity = Math.max(0, Math.min(1, (w / words - (held ? 0.45 : 0.6)) / 0.4)).toFixed(2);
			return still.some(Boolean) || !held;
		},
	};
}
