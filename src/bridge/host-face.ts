// Hosts: the page elements that hold cards and apps. A card is HTML in a shadow root of its own;
// an app is a same-origin iframe. The same two functions mount them on a canvas and in a window,
// so a window is simply another mounting. The shell uses only what is here; `card.ts` and
// `app-host.ts` beside this file make them, and src/stage/world.ts places the ones on a
// canvas.

import type { Caller, Json, Url } from "../api/gen/api.ts";
import type { BridgeDeps, Layer, View } from "./face.ts";
import type { Contents } from "./fit.ts";

/** What a host needs from the page, beyond what its bridge needs. */
export interface HostDeps extends BridgeDeps {
	/** A card's manifest (card.json), its parts' hashes and its saved state, from the core. */
	card(url: Url): Promise<{ manifest: CardManifest; state: Record<string, Json>; version: string }>;
	/** An app as the core lists it. */
	app(url: Url): Promise<{ name: string; title: string; kind: "static" | "server"; status?: string; error?: string }>;
	/** Opens a link pressed inside a card or app: a deck URL, another card, or a web page. */
	open(href: string, from: Url): void;
	/** Says what a card or app exposes, whenever it changes. */
	exposed(url: Url, exposure: unknown): void;
	/** Says whether a card started with its newest code. */
	started(url: Url, version: string, ok: boolean, error?: string): void;
	/** The person asked to go back one version, from a card that failed to start. */
	goBack(url: Url): void;
	/** The person asked to tell the agent that last edited a card why it failed. */
	tellAgent(url: Url, error: string): void;
}

export interface CardManifest {
	version: number;
	title: string;
	size: { width: number; height: number };
	/** True: its box on a canvas is as tall as its contents. */
	grow: boolean;
	files: string[];
	notify?: string;
	/** Its accent (3.13): a "#rrggbb" that suits its content, or "app" for the colour the person chose; left out, the theme's own blue. */
	accent?: string;
}

/** A card or app mounted in an element. */
export interface Mounted {
	readonly url: Url;
	readonly element: HTMLElement;
	/** Resolves once its code has run, or failed to. */
	readonly started: Promise<{ ok: boolean; error?: string }>;
	setView(patch: Partial<View>): void;
	/** Its code changed: starts again, with its state as it was. Waits while the person is typing in it. */
	refresh(version: string): void;
	/** Only a style part changed: restyles in place. */
	restyle(version: string): void;
	/** An asset of the deck changed: a card that loads it starts again. */
	assetChanged?(url: Url): void;
	/** `url` is what the change was heard under: an instance's own URL for its own state (D.12). */
	stateChanged(keys: string[], state: Record<string, Json>, caller: Caller, url?: Url): void;
	/** What it is opened on changed (D.10): its page hears on("open"). */
	openChanged?(version: string, caller: Caller): void;
	/** Runs a control it exposes; `caller` is who asked. */
	runControl(name: string, args: Record<string, Json>, report: (fraction: number, message?: string) => void, caller?: Caller): Promise<Json>;
	/** True while the person is typing in it. */
	holdsFocus(): boolean;
	/** True while taking it down would cut the person off: they are typing in it, or it plays something they hear. */
	busy?(): boolean;
	/** A card: its contents as they are laid out now. */
	contents?(): Contents | undefined;
	/** A card: hears how tall its contents are whenever its box is not (D.3, `grow`). */
	onContents?(hear: (contents: Contents) => void): void;
	dispose(): void;
}

export type MountCard = (element: HTMLElement, url: Url, deps: HostDeps) => Mounted;
/** An app mounted as something other than its window: another page of its folder, see-through, as its layer (D.16). */
export interface AppMounting {
	/** The page of the app's folder to show, in place of index.html. */
	page?: string;
	/** What the page is handed as `zimmo.layer`: it names the boxes it is solid in. */
	layer?: Layer;
}
export type MountApp = (element: HTMLElement, url: Url, deps: HostDeps, how?: AppMounting) => Mounted;
