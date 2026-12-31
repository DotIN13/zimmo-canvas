// How a layer (spec D.16) takes the pointer only where it is solid. Cut to its boxes with a
// `clip-path` it does so by itself, but the browser works the cut out again, as a mask over everything
// between the boxes, each time anything in the layer moves: a face at work, or the whole row as the
// mouse goes over it. So where the only pointer is a mouse, a layer of ZimmoCanvas's own, whose page
// draws nothing outside its boxes, is not cut. The mouse passes through it, until it comes over the
// unseen catcher that lies on each box; the layer then has the mouse until it leaves the boxes, which
// the layer's page says at its next move, before anything can be pressed there.
//
// A finger comes down without having come over anything first, and another app's page may draw
// anywhere: with a touch screen, and for any other app, the layer is cut.

import type { SolidBox } from "../../bridge/face.ts";
import { clipOf, inBoxes } from "../../bridge/layers.ts";

export interface LayerCut {
	/** The boxes the layer is solid in now. */
	to(boxes: readonly SolidBox[]): void;
	stop(): void;
}

export function cutLayer(host: HTMLElement, iframe: HTMLIFrameElement | null, own: boolean): LayerCut {
	const touch = matchMedia("(any-pointer: coarse)");
	const catchers: HTMLElement[] = [];
	const stopped = new AbortController();
	let page = new AbortController();
	let boxes: readonly SolidBox[] = [];
	/** Whether the layer's page is listened to: without that nothing would say the mouse left. */
	let heard = false;
	/** Whether the layer has the mouse, where it was last, and whether a button is down. */
	let held = false;
	let at = { x: 0, y: 0, pressed: false };

	const draw = () => {
		const open = own && heard && !touch.matches && boxes.length > 0;
		if (!open) held = false;
		const wants = { clipPath: open ? "none" : clipOf(boxes), pointerEvents: open && !held ? "none" : "" };
		if (host.style.clipPath !== wants.clipPath) host.style.clipPath = wants.clipPath;
		if (host.style.pointerEvents !== wants.pointerEvents) host.style.pointerEvents = wants.pointerEvents;
		const lying = open && !held ? boxes : [];
		while (catchers.length > lying.length) catchers.pop()!.remove();
		lying.forEach(({ x, y, width, height, radius = 0 }, index) => {
			const catcher = (catchers[index] ??= host.appendChild(document.createElement("div")));
			catcher.className = "z-layer-catcher";
			catcher.style.cssText = `left:${x}px;top:${y}px;width:${width}px;height:${height}px;border-radius:${radius}px`;
		});
	};
	const over = (event: MouseEvent) => {
		// something pressed on the canvas and drawn across a face is still the canvas's
		if (held || !(event.target as Element).classList.contains("z-layer-catcher") || (event.buttons !== 0 && !event.type.startsWith("drag"))) return;
		const from = host.getBoundingClientRect();
		at = { x: event.clientX - from.left, y: event.clientY - from.top, pressed: false };
		held = true;
		draw();
	};
	const leave = () => {
		if (!held) return;
		held = false;
		draw();
	};
	/** The mouse moved in the layer's page; what is pressed there keeps it until it is let go. */
	const moved = (event: MouseEvent) => {
		at = { x: event.clientX, y: event.clientY, pressed: event.buttons !== 0 && !event.type.startsWith("drag") };
		if (!at.pressed && !inBoxes(boxes, at.x, at.y)) leave();
	};
	const listen = () => {
		page.abort();
		page = new AbortController();
		heard = false;
		try {
			const [inside, shown] = [iframe?.contentWindow, iframe?.contentDocument];
			if (inside && shown && inside.location.href !== "about:blank") {
				for (const name of ["pointermove", "pointerdown", "pointerup", "dragover"] as const) inside.addEventListener(name, moved, { signal: page.signal, capture: true, passive: true });
				shown.documentElement.addEventListener("pointerleave", (event) => { if (event.buttons === 0) leave(); }, { signal: page.signal });
				heard = true;
			}
		} catch {
			// a page that is not ours to listen to is cut
		}
		draw();
	};
	for (const name of ["pointerover", "pointermove", "dragenter", "dragover"] as const) host.addEventListener(name, over, { signal: stopped.signal });
	iframe?.addEventListener("load", listen, { signal: stopped.signal });
	touch.addEventListener("change", draw, { signal: stopped.signal });
	draw();
	return {
		to(next) {
			boxes = next;
			// what the mouse stood on went away under it
			if (held && !at.pressed && !inBoxes(boxes, at.x, at.y)) held = false;
			draw();
		},
		stop() {
			stopped.abort();
			page.abort();
			for (const catcher of catchers.splice(0)) catcher.remove();
		},
	};
}
