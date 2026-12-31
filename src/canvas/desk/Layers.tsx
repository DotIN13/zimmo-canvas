// Layers (spec D.16): an app's see-through page in front of the canvas and its windows, behind the
// page's own top row and menus. Each app whose layer is on (the person's switches in Settings, else
// ZimmoCanvas's own apps only) gets one page as large as the screen. The app says where it is solid
// (`zimmo.layer.solid(boxes)`) and the page keeps it to that shape (layer-cut.ts): outside it nothing is drawn and
// no press is taken, so the canvas and the windows under it are worked on as if it were not there.
//
// A layer is the app's second page, not its window: it shares the app's state, and what it exposes
// is run by this page alone (core/layers.ts), so the app's window stays what the core asks. While
// the keys are in a layer, the few that work from anywhere (open anything, the chat, Escape) still
// reach the page when the layer took none of them.

import { createEffect, createMemo, For, onSettled } from "solid-js";
import { mountApp } from "../../bridge/app-host.ts";
import type { SolidBox } from "../../bridge/face.ts";
import type { Mounted } from "../../bridge/host-face.ts";
import { layersShown, solidBoxes } from "../../bridge/layers.ts";
import { hostDeps } from "../core/actions.ts";
import { deck, socket } from "../core/deck.ts";
import { layerOf, setLayer } from "../core/layers.ts";
import { cutLayer, type LayerCut } from "./layer-cut.ts";

/** The keys a layer hands on to the page when it took none of them itself: the ones that work from anywhere. */
function reachesPage(event: KeyboardEvent): boolean {
	if (event.defaultPrevented) return false;
	const command = event.metaKey || event.ctrlKey;
	if (command) return ["k", "j"].includes(event.key.toLowerCase());
	const typing = (event.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]");
	return event.key === "Escape" || (event.key === "/" && !typing);
}

export function Layers() {
	// each layer by its app and its page, as words held still: a list read again that says the same keeps every page as it is
	const shown = createMemo(() => layersShown(deck.apps, deck.settings.layers).map((app) => `${app.name}\n${app.layer}\n${app.builtin === true}`));
	return (
		<div class="z-layers">
			<For each={shown()}>{(words) => <AppLayer name={words.split("\n")[0]!} page={words.split("\n")[1]!} own={words.split("\n")[2] === "true"} />}</For>
		</div>
	);
}

function AppLayer(props: { name: string; page: string; own: boolean }) {
	let host!: HTMLDivElement;
	let mounted: Mounted | undefined;
	onSettled(() => {
		const { name, page, own } = props;
		const url = `#app/${name}`;
		let boxes: SolidBox[] = [];
		let taking: LayerCut | undefined;
		const cut = () => {
			taking?.to(boxes);
			host.dataset.solid = String(boxes.length);
		};
		cut();
		const made = mountApp(
			host,
			url,
			// what a layer exposes is this page's to run: the core keeps hearing of the app's window only
			{ ...hostDeps, exposed: () => undefined },
			{ page, layer: { solid: (named) => { boxes = solidBoxes(named); cut(); }, cover: (on) => void host.toggleAttribute("data-cover", on === true) } },
		);
		setLayer(name, made);
		mounted = made;
		// each page the layer shows hands on the keys it did not take
		const frame = host.querySelector("iframe");
		taking = cutLayer(host, frame, own);
		cut();
		const handOn = (event: KeyboardEvent) => {
			if (!reachesPage(event)) return;
			const { key, code, metaKey, ctrlKey, shiftKey, altKey } = event;
			if (!window.dispatchEvent(new KeyboardEvent("keydown", { key, code, metaKey, ctrlKey, shiftKey, altKey, bubbles: true, cancelable: true }))) event.preventDefault();
		};
		const listen = () => {
			try {
				frame?.contentWindow?.addEventListener("keydown", handOn);
			} catch {
				// a page that is not the app's own hands on nothing
			}
		};
		frame?.addEventListener("load", listen);
		const size = () => made.setView({ width: host.clientWidth, height: host.clientHeight });
		const sized = new ResizeObserver(size);
		sized.observe(host);
		made.setView({ theme: deck.theme, accent: deck.settings.accent ?? null, active: true, awake: true });
		let status = "";
		const stops = [
			socket.on("state.changed", (data) => {
				const changed = data as { url: string; keys: string[]; state: Record<string, never>; caller: never };
				if (changed.url === url) made.stateChanged(changed.keys, changed.state, changed.caller, changed.url);
			}),
			// an app built again shows what was just built
			socket.on("app.changed", (data) => {
				const changed = (data as { app: { name: string; status?: string } }).app;
				if (changed.name !== name) return;
				if (status === "building" && changed.status !== "building" && changed.status !== "failed") made.refresh("");
				status = changed.status ?? "";
			}),
		];
		return () => {
			stops.forEach((stop) => stop());
			sized.disconnect();
			taking?.stop();
			frame?.removeEventListener("load", listen);
			if (layerOf(name) === made) setLayer(name, null);
			made.dispose();
		};
	});
	createEffect(() => [deck.theme, deck.settings.accent ?? null] as const, ([theme, accent]) => mounted?.setView({ theme, accent }));
	return <div class="z-layer" data-app={props.name} ref={host} />;
}
