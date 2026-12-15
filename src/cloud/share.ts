// A shared canvas in the viewer (spec B.10, C.9): the copy its owner's machine sent to Zimmo Cloud,
// read from the cloud's one address and handed to the same stage a person's own canvases open on.
//
// It stands in one of two states and nothing between. Not trusted, it runs no code: the engine
// draws the canvas, each card is its picture and its still page, and nothing of the share is
// loaded as a script. Trusted, by the person saying so for this version, its cards run in the
// page as the person's own do. There is no frame and no second address.

import { createSignal } from "solid-js";
import type { Json, Url } from "../api/gen/api.ts";
import { BridgeError } from "../bridge/bridge.ts";
import { mountCard } from "../bridge/card.ts";
import type { CardManifest, HostDeps } from "../bridge/host-face.ts";
import { mountStill } from "../bridge/still.ts";
import type { Holder } from "../stage/holder.ts";
import { placeOf } from "../stage/holder.ts";
import { notice, theme } from "./page.ts";

/** What share.json says of one card placed on the canvas. */
export interface SharedCard {
	title?: string;
	/** Its picture, as a path of the copy. */
	picture?: string | null;
	/** Its still page, as a path of the copy. */
	still?: string | null;
	/** The folder of its own files, when the owner sent them. */
	live?: string | null;
	/** Its name in its owner's deck. */
	card?: string;
}

/** What share.json says. */
export interface Told {
	title?: string;
	owner?: string;
	version?: number;
	licence?: string;
	fork?: boolean;
	of?: string;
	items?: number;
	/** True for a share of the second kind, Edit together (C.9): there is no copy, and `canvas` names the canvas itself. */
	edit?: boolean;
	canvas?: string;
	cards?: Record<string, SharedCard>;
}

export interface Share {
	id: string;
	/** Where its files are read: "/s/<id>/". */
	base: string;
	told: Told;
	/** Its canvas as the engine takes it. */
	update: Uint8Array;
}

/** A path of the copy that stays inside it: plain parts, no way up or out. */
export function plainPath(path: unknown): path is string {
	return typeof path === "string" && path.length > 0 && path.length <= 300 && path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !part.startsWith(".") && /^[\p{L}\p{N}\-_. ()]+$/u.test(part));
}

/** Reads a share; null when nothing is shared there, or not with who asks. */
export async function readShare(id: string): Promise<Share | null> {
	const base = `/s/${id}/`;
	try {
		const asked = await fetch(`${base}share.json`);
		if (!asked.ok) return null;
		const told = (await asked.json()) as Told;
		// a canvas edited together has no copy to read: it is opened over the page's socket
		if (told.edit) return { id, base, told, update: new Uint8Array() };
		const update = await fetch(`${base}canvas.update`);
		if (!update.ok) return null;
		return { id, base, told, update: new Uint8Array(await update.arrayBuffer()) };
	} catch {
		return null;
	}
}

/** The cards of a share that came with their own code: only a share with some can be trusted. */
export const liveCards = (share: Share): SharedCard[] => Object.values(share.told.cards ?? {}).filter((card) => plainPath(card.live) && plainPath(card.card));

// ---- trust: said by the person for one version of one share, kept by this browser

const TRUSTED = "zimmo.cloud.trusted";
const kept = (): Record<string, number> => {
	try {
		return JSON.parse(localStorage.getItem(TRUSTED) ?? "{}") as Record<string, number>;
	} catch {
		return {};
	}
};
/** True when the person trusted this version of the share. A version its owner sent since is asked about again. */
export const isTrusted = (share: Share): boolean => liveCards(share).length > 0 && kept()[share.id] === (share.told.version ?? 0);
export function setTrusted(share: Share, trusted: boolean): void {
	try {
		const all = kept();
		if (trusted) all[share.id] = share.told.version ?? 0;
		else delete all[share.id];
		localStorage.setItem(TRUSTED, JSON.stringify(all));
	} catch {
		// a browser that keeps nothing trusts it for this visit only
	}
}

// ---- the holder: what a stage is handed for a shared canvas

/** The canvas's name on the stage: a share is one canvas. */
export const SHARED = "shared";

const refused = () => Promise.reject(new BridgeError("refused", "A shared canvas is looked at here: this needs a canvas of your own"));

/** The share's item a card stands for: "share:<item>" names it. */
const cardOf = (share: Share, url: string): SharedCard | undefined => (url.startsWith("share:") ? share.told.cards?.[url.slice("share:".length)] : undefined);
/** The share's card that runs under a card's URL, once trusted. */
const liveOf = (share: Share, url: string): SharedCard | undefined => liveCards(share).find((card) => `#card/${card.card}` === url.split("/state/")[0]);

/**
 * What a trusted share's cards need of the page (D.1). Their files are the copy's own; their state
 * is kept by the page for the visit, since a share is not theirs to change; and nothing of the
 * person's deck is reached through here.
 */
function hostsOf(share: Share): HostDeps {
	return {
		call: (name) => (name === "state.set" || name === "state.delete" ? Promise.resolve({}) : refused()),
		fileUrl: (self, name) => {
			const card = liveOf(share, self);
			return card && plainPath(name) ? `${share.base}${card.live}/${name}` : `${share.base}not-shared`;
		},
		theme,
		accent: () => null,
		async card(url) {
			const card = liveOf(share, url);
			if (!card) throw new BridgeError("not-found", "That card was not shared with its code");
			const read = await fetch(`${share.base}${card.live}/card.json`);
			const manifest = (read.ok ? await read.json() : {}) as Partial<CardManifest>;
			return {
				manifest: { version: 1, title: card.title ?? card.card ?? "", size: { width: 400, height: 300 }, grow: false, files: [], ...manifest },
				state: {} as Record<string, Json>,
				version: String(share.told.version ?? ""),
			};
		},
		app: () => refused(),
		open: (href) => follow(href),
		exposed: () => undefined,
		started: () => undefined,
		goBack: () => notice("This card is as its owner shared it: there is no earlier version here"),
		tellAgent: () => notice("Agents work on your machines, on canvases of your own"),
	};
}

/** A link followed on a shared canvas: a web address opens beside; what was not shared says so. */
function follow(href: string): void {
	if (/^https?:\/\//i.test(href)) return void window.open(href, "_blank", "noopener");
	notice(href.startsWith("not-shared:") ? "What this links to was not shared" : "This opens in a deck of your own");
}

/** The holder of a shared canvas. `trusted` is read when a card is put on the page: the view starts the stage again when it changes. */
export function shareHolder(share: Share, trusted: () => boolean): Holder {
	let screenReader = false;
	const hosts = hostsOf(share);
	return {
		// the copy is whole and does not change while it is looked at
		watch: (_canvas, take) => {
			let stopped = false;
			queueMicrotask(() => { if (!stopped) take(share.update); });
			return () => void (stopped = true);
		},
		send: () => undefined,
		on: () => () => undefined,
		call: () => refused() as never,
		page: () => undefined,
		may: () => placeOf("cloud-look", trusted()),
		who: () => "",
		theme,
		settings: () => ({ screenReader, accent: null }),
		setScreenReader: (on) => void (screenReader = on),
		canvases: () => [{ name: SHARED, title: share.told.title ?? "A shared canvas", items: share.told.items }],
		presence: () => [],
		// what was not shared is named so in the copy, and drawn as such
		broken: () => Promise.resolve([]),
		files: () => share.base,
		open: follow,
		hosts,
		mounts: {
			shows: (entry) => entry.kind === "card" && entry.url.startsWith("share:"),
			card: (element, url, deps) => {
				const card = cardOf(share, url);
				// trusted, and sent with its code: it runs as a card of the person's own does
				if (trusted() && card && plainPath(card.live) && plainPath(card.card)) return mountCard(element, `#card/${card.card}` as Url, deps);
				const still = card?.still;
				return mountStill(
					element,
					url,
					{
						title: card?.title ?? "",
						picture: plainPath(card?.picture) ? `${share.base}${card.picture}` : undefined,
						page: plainPath(still)
							? async () => {
									const read = await fetch(`${share.base}${still}`);
									if (!read.ok) throw new Error("The still page could not be read");
									return { html: await read.text(), base: new URL(`${share.base}${still}`, location.href).href };
								}
							: undefined,
					},
					theme(),
				);
			},
		},
		notice,
		offers: {},
	};
}

/** Whether the person is signed in to this cloud: a share by link needs no sign-in, and the page says which it is. */
export const [signedIn, setSignedIn] = createSignal<string | null>(null);
export async function readSignedIn(): Promise<void> {
	const response = await fetch("/api/who", { headers: { accept: "application/json" } }).catch(() => undefined);
	if (!response?.ok) return;
	setSignedIn(((await response.json()) as { name?: string | null }).name || null);
}
