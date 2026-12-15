// The cloud's holder (spec C.9): what the viewer hands every stage. The canvas is kept by Zimmo
// Cloud, reached over the page's one socket: the same socket, in the same shapes, as a machine's
// core serves its shell, so the stage cannot tell which holds its canvas. The deck's own cards run
// here as they do on a machine, by the same card host, from the same addresses. What only a
// machine can do (agents, apps, files put in) is not offered here, and the cloud refuses it
// whatever a page says.

import type { Url } from "../api/gen/api.ts";
import { fileAddress } from "../bridge/addresses.ts";
import { BridgeError } from "../bridge/bridge.ts";
import type { HostDeps } from "../bridge/host-face.ts";
import type { Holder } from "../stage/holder.ts";
import { placeOf } from "../stage/holder.ts";
import { brokenAmong } from "../stage/links.ts";
import { call, canvases, guestOf, here, me, notice, socket, theme } from "./deck.ts";

/** Follows a link (set by the viewer: it owns where the page is). */
let follow: (href: string, from?: string) => void = () => undefined;
export function onOpen(open: (href: string, from?: string) => void): void {
	follow = open;
}

/**
 * Where this page's canvases open (rules/places.json). The person's own deck: edited, its cards
 * live, its apps a tile. A canvas someone shared to be edited together: edited, with nothing of
 * the deck around it, and its cards as they were last drawn.
 */
const own = placeOf(guestOf ? "cloud-edit" : "cloud-own");

/**
 * What the deck's cards need of the page (D.1). A card's parts and the deck's files are read at
 * the addresses a machine's core serves them; its calls go to the cloud as the card's own, and
 * one the cloud does not serve is refused in the cloud's words.
 */
const hosts: HostDeps = {
	call: (name, args, caller) => socket.call(name, args, caller),
	fileUrl: fileAddress,
	theme,
	accent: () => null,
	async card(url: Url) {
		const read = await call("card.read", { url });
		return { manifest: read.manifest as never, state: (read.state ?? {}) as never, version: (read as { codeVersion?: string }).codeVersion ?? read.version ?? "" };
	},
	app: () => Promise.reject(new BridgeError("machine-only", "Apps run on your machines")),
	open: (href, from) => follow(href, from),
	exposed: (url, exposure) => void socket.call("exposure.report", { url, exposure }).catch(() => undefined),
	started: (url, version, ok, error) => void socket.call("card.started", { url, version, ok, ...(error ? { error } : {}) }).catch(() => undefined),
	goBack: () => notice("A card's earlier versions are on your machines"),
	tellAgent: () => notice("Agents work on your machines"),
};

let screenReader = false;

export const cloudHolder: Holder = {
	// what the page already holds is not said: a canvas is opened afresh each time it is gone into
	watch: (canvas, take) => socket.watch(`#canvas/${canvas}`, { version: () => "", update: take }),
	send: (canvas, bytes) => socket.sendUpdate(canvas, bytes),
	on: (event, hear) => socket.on(event, hear),
	call,
	page: () => socket.page(),
	may: () => own,
	who: () => me()?.person ?? "",
	theme,
	settings: () => ({ screenReader, accent: null }),
	setScreenReader: (on) => void (screenReader = on),
	canvases,
	// the other people at work on the canvas, each in a browser of their own (an agent works on a
	// machine, and a machine's changes arrive as changes)
	presence: (canvas) => here(canvas).map((one) => ({ agent: one.person, name: one.name, color: one.color, items: [...one.items], ...(one.position ? { position: { x: one.position.x, y: one.position.y } } : {}) })),
	/** The canvas's links to what is outside it: those the cloud no longer finds. */
	broken: (canvas, placed) => brokenAmong(call, canvas, placed),
	open: (href, from) => follow(href, from),
	// a guest runs none of the owner's cards: they are the owner's code, on the owner's deck
	hosts: guestOf ? null : hosts,
	notice,
	offers: {},
};
