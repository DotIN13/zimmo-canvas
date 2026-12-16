// What the open chat is pulled by (spec 3.5): its top, which moves it, and its edges and corners,
// which size it. Only the pointer is followed here; where the chat goes is panel.ts's to work out.

import { h } from "../shared/dom.ts";
import type { Pull } from "./panel.ts";

/** A press moves nothing until it has gone this far, in pixels. */
const SLACK = 4;

export interface Pulling {
	/** Whether the chat can be pulled now: a sheet cannot. */
	ready(): boolean;
	/** The pointer is so far from where it was pressed. */
	pull(pull: Pull, dx: number, dy: number): void;
	end(): void;
}

/** Follows the pointer from a press on `handle` until it is let go; the press that ends a pull is no click. */
function follow(handle: HTMLElement, pressed: PointerEvent, pull: Pull, does: Pulling): void {
	let going = false;
	const move = (now: PointerEvent) => {
		const [dx, dy] = [now.clientX - pressed.clientX, now.clientY - pressed.clientY];
		if (!going && Math.hypot(dx, dy) < SLACK) return;
		going = true;
		does.pull(pull, dx, dy);
	};
	const end = () => {
		handle.removeEventListener("pointermove", move);
		handle.removeEventListener("pointerup", end);
		handle.removeEventListener("pointercancel", end);
		if (!going) return;
		const swallow = (event: Event) => event.stopPropagation();
		window.addEventListener("click", swallow, { capture: true, once: true });
		window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
		does.end();
	};
	handle.setPointerCapture(pressed.pointerId);
	handle.addEventListener("pointermove", move);
	handle.addEventListener("pointerup", end);
	handle.addEventListener("pointercancel", end);
}

/** Makes the bare parts of a chat's top move it: its name and the room beside its tabs, never a button. */
export function movedBy(top: Iterable<HTMLElement>, does: Pulling): void {
	for (const part of top) {
		part.classList.add("l-mover");
		part.addEventListener("pointerdown", (event) => {
			if (event.button !== 0 || !does.ready() || (event.target as Element).closest("button, .z-menu")) return;
			follow(part, event, "move", does);
		});
	}
}

/** The chat's four edges and four corners, to lay over it. */
export function edges(does: Pulling): HTMLElement[] {
	return (["n", "e", "s", "w", "ne", "se", "sw", "nw"] as const).map((pull) => {
		const edge = h("div", { class: `l-edge l-edge-${pull}` });
		edge.addEventListener("pointerdown", (event) => {
			if (event.button !== 0 || !does.ready()) return;
			event.preventDefault();
			follow(edge, event, pull, does);
		});
		return edge;
	});
}
