// Looking at a card as it was (spec 3.12, D.8): the card's parts at an earlier version, running in
// place in the History app, with the state it had then. Nothing it does is kept: a change it makes
// to its own state shows on this page only, and every other call that would change anything is
// refused.
//
// The card is mounted by the same host that mounts cards on a canvas (src/bridge/card.ts), given
// the old version by the three things a host asks for: the card (card.read at the version), its
// files (the core serves /cards/<name>/<path>?version=<v>) and its calls.

import type { Json } from "../../api/gen/api.ts";
import { fileAddress } from "../../bridge/addresses.ts";
import { BridgeError, makeBridgeWith } from "../../bridge/bridge.ts";
import { mountCardWith } from "../../bridge/card.ts";
import type { CardManifest, HostDeps, Mounted } from "../../bridge/host-face.ts";
import { memoryOutbox } from "../../bridge/outbox.ts";
import { makeStores } from "../../bridge/state.ts";
import { openUrl, type Bridge } from "../shared/app.ts";
import { h } from "../shared/dom.ts";

/** The calls a card as it was may still make: the ones that only read. */
export function onlyReads(name: string): boolean {
	return /\.(read|list|history|diff|resolve|outgoing|incoming|find|get|events|logs)$/.test(name);
}

/** The calls that change the card's own state: in a card as it was they change it on this page only, so it can be tried, and nothing is kept. */
export function keptHere(name: string): boolean {
	return name === "state.set" || name === "state.delete";
}

/** A host of its own for the preview: its bridges keep nothing in the browser, so a state change waiting to reach the core is never touched from here. */
const mountAsItWas = mountCardWith({
	async fetchText(address, signal) {
		const response = await fetch(address, { signal, cache: "no-cache" });
		if (!response.ok) throw new Error(`${new URL(address).pathname} could not be read (${response.status}).`);
		return response.text();
	},
	importModule: (address) => import(/* @vite-ignore */ address),
	makeBridge: makeBridgeWith({ stores: makeStores(memoryOutbox()), requestFrame: (draw) => requestAnimationFrame(draw), cancelFrame: (id) => cancelAnimationFrame(id) }),
	stateRead: () => Promise.resolve(),
	startCap: 8000,
	sheetCap: 1500,
});

export interface CardPreview {
	element: HTMLElement;
	/** Shows the card at a version; the same card and version again changes nothing. */
	show(url: string, version: string): void;
	clear(): void;
}

export function cardPreview(zimmo: Bridge): CardPreview {
	const stage = h("div", { class: "y-stage" });
	const element = h("div", { class: "y-preview" }, stage);
	let mounted: Mounted | undefined;
	let shown = "";
	let size = { width: 470, height: 310 };

	/** The card is laid out at its own size and made smaller, never larger, to fit the pane. */
	const fit = () => {
		const scale = Math.min(1, element.clientWidth / size.width || 1);
		stage.style.width = `${size.width}px`;
		stage.style.height = `${size.height}px`;
		stage.style.transform = scale < 1 ? `scale(${scale})` : "";
		element.style.height = `${Math.round(size.height * scale)}px`;
	};
	if (typeof ResizeObserver !== "undefined") new ResizeObserver(fit).observe(element);
	zimmo.on("view", (_view, changed) => {
		if (changed.includes("theme")) mounted?.setView({ theme: zimmo.view.theme });
	});

	const clear = () => {
		mounted?.dispose();
		mounted = undefined;
		shown = "";
		stage.replaceChildren();
	};

	return {
		element,
		clear,
		show(url, version) {
			const key = `${url} ${version}`;
			if (key === shown) return;
			clear();
			shown = key;
			const refused = () => Promise.reject(new BridgeError("refused", "This is the card as it was: nothing can be changed from here."));
			const deps: HostDeps = {
				call: (name, args) => (onlyReads(name) ? (zimmo.call as (name: string, args: unknown) => Promise<unknown>)(name, args) : keptHere(name) ? Promise.resolve({}) : refused()),
				fileUrl: fileAddress,
				theme: () => zimmo.view.theme,
				accent: () => zimmo.view.accent,
				async card() {
					const read = await zimmo.call("card.read", { url, version });
					const manifest = (read.manifest ?? {}) as unknown as CardManifest;
					if (manifest.size?.width && manifest.size.height) size = manifest.size;
					if (shown === key) {
						fit();
						mounted?.setView({ width: size.width, height: size.height });
					}
					return { manifest, state: (read.state ?? {}) as Record<string, Json>, version };
				},
				app: () => Promise.reject(new Error("Not an app.")),
				open: (href) => void openUrl(zimmo, href),
				exposed: () => undefined,
				started: () => undefined,
				goBack: () => undefined,
				tellAgent: () => undefined,
			};
			const holder = h("div", { style: "width:100%;height:100%" });
			stage.append(holder);
			mounted = mountAsItWas(holder, url, deps);
			mounted.setView({ theme: zimmo.view.theme, awake: true, active: true, width: size.width, height: size.height });
			fit();
		},
	};
}
