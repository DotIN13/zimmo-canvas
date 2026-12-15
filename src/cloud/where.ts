// Where the viewer's page is (spec C.9): on Home or the list, or on one canvas and maybe an item
// of it. It stands in the address, so a canvas has a link of its own. Beside it, what each canvas
// was left as in this browser, and the two things that are begun in one place and shown in
// another: a canvas whose title is being typed, and a canvas just made.

import { createSignal } from "solid-js";
import type { Camera, Mode } from "../stage/face.ts";
import { newCanvas, notice } from "./deck.ts";
import { onOpen } from "./holder.ts";
import { placeIn, type Place } from "./place.ts";

// ---- the place: the list, or a canvas (and an item of it to go to)

const [place, setPlace] = createSignal<Place>(placeIn(location.hash));
export { place };
window.addEventListener("hashchange", () => setPlace(placeIn(location.hash)));
export const go = (hash: string) => { if (location.hash !== hash) location.hash = hash; else setPlace(placeIn(hash)); };
export const goToList = () => { history.pushState(null, "", location.pathname + location.search); setPlace({ canvas: null }); };

// a link followed on a canvas: a canvas or an item is gone to here, a web address opens beside,
// a file of the deck is fetched, and what only a machine has says so
onOpen((href) => {
	if (/^#(canvas|item)\//.test(href)) return go(href);
	if (/^https?:\/\//i.test(href)) return void window.open(href, "_blank", "noopener");
	if (href.startsWith("#asset/")) return void window.open(`/assets/${href.slice("#asset/".length)}`, "_blank", "noopener");
	notice("This opens on one of your machines");
});

// ---- what each canvas was left as, kept by this browser: its mode and its camera

interface Left {
	mode?: Mode;
	camera?: Camera;
}
const KEPT = "zimmo.cloud.canvases";
export function leftAs(canvas: string): Left {
	try {
		return (JSON.parse(localStorage.getItem(KEPT) ?? "{}") as Record<string, Left>)[canvas] ?? {};
	} catch {
		return {};
	}
}
export function keep(canvas: string, change: Left): void {
	try {
		const all = JSON.parse(localStorage.getItem(KEPT) ?? "{}") as Record<string, Left>;
		all[canvas] = { ...all[canvas], ...change };
		localStorage.setItem(KEPT, JSON.stringify(all));
	} catch {
		// a browser that keeps nothing opens each canvas fitted, in edit mode
	}
}

// ---- a canvas being named, and a canvas being made

/** The canvas whose title is being typed, if any. */
const [renaming, setRenaming] = createSignal<string | null>(null);
export { renaming, setRenaming };

/** Makes a canvas and goes into it, its title ready to be typed. */
export async function makeCanvas(group?: string) {
	const made = await newCanvas("Untitled canvas", group);
	if (!made) return;
	go(`#canvas/${encodeURIComponent(made.name)}`);
	setRenaming(made.name);
}
