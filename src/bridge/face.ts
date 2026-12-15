// The bridge: the one object every card and app gets from the page (spec, appendix D.1). Fourteen
// members, each doing one thing. `bridge.ts` beside this file makes it; this file is what a card's
// module, an app's page and the shell agree on.

import type { Answer, Args, CallName, Caller, Json, Url } from "../api/gen/api.ts";

/** How a card or app is shown right now. */
export interface View {
	theme: "light" | "dark";
	/** The accent colour the person chose in Settings ("#rrggbb"), which every app uses; null while each app keeps its own. */
	accent: string | null;
	/**
	 * How large it is shown: screen pixels per CSS pixel of its own, beyond the screen's pixel density.
	 * 1 in a window; on a canvas, the canvas's zoom (2 zoomed in, 0.5 out). Told once the canvas is
	 * still, never while it moves. What draws pixels of its own (a canvas, a picture made to size)
	 * draws them at this times devicePixelRatio to stay sharp.
	 */
	scale: number;
	width: number;
	height: number;
	/** True while the person has it selected or open in a window: the time to run what is heavy. */
	active: boolean;
	/** False while it is kept but out of sight: loops and animations stop. */
	awake: boolean;
}

/** Saved values that matter (a form, a choice): shared by every placement, kept with history, exposed. */
export interface State {
	get<T extends Json = Json>(key: string): T | undefined;
	/** Shows at once; resolves when the core has it on disk. Quiet: told to no agent (D.12), for where the person left something. */
	set(key: string, value: Json, options?: { quiet?: boolean }): Promise<void>;
	delete(key: string): Promise<void>;
	keys(): string[];
	all(): Record<string, Json>;
}

/** One argument of a control, as the inspector draws it. */
export type ControlArg = ({ type: "choice"; values: string[] } | { type: "number"; min?: number; max?: number; step?: number } | { type: "text"; multiline?: boolean } | { type: "switch" } | { type: "file"; accept?: string[] } | { type: "list"; of: "number" | "text" }) & {
	label?: string;
	hint?: string;
	required?: boolean;
	default?: Json;
};

export interface Control {
	label: string;
	/** An argument given as a list of words is a choice among them. */
	args?: Record<string, ControlArg | string[]>;
	/** True when `run` reports how far it has got. */
	progress?: boolean;
	/** `caller` is who asked: the person from the inspector, or an agent by control.run. */
	run(args: Record<string, Json>, report: (fraction: number, message?: string) => void, caller?: Caller): Json | void | Promise<Json | void>;
}

/** What a card or app is opened on, and that instance's own state (D.10, D.12). */
export interface Instance {
	/** Its own URL: "#app/preview?open=%23asset/a.pdf"; the same as self when opened on nothing. */
	readonly url: Url;
	/** What it is opened on, as a URL: "#asset/a.pdf" or "file:///…"; null when opened on nothing. */
	readonly open: string | null;
	/** This instance's own saved values; opened on nothing, the app's own state itself. */
	readonly state: State;
}

/** What is in front of the person on the page that shows it (D.16). */
export interface Desk {
	/** The canvas in front, by its name; "home" on Home. */
	canvas: string;
	/** The canvas point at the screen's top left corner and the zoom, so a canvas point p is on the screen at (p - camera) * zoom; null where no canvas is drawn (a tab of the app's own). */
	camera: { x: number; y: number; zoom: number } | null;
	/** The ids of the items selected on that canvas. */
	selection: string[];
	/** The window in front, as its URL; null while the canvas itself is in front. */
	window: Url | null;
}

/** A box on the screen, in CSS pixels; `radius` rounds its corners. */
export interface SolidBox {
	x: number;
	y: number;
	width: number;
	height: number;
	radius?: number;
}

/** What only an app's layer is given (D.16): the page in front of the canvas and its windows. */
export interface Layer {
	/**
	 * Says where the layer is solid, as boxes in its own CSS pixels. It shows and takes the pointer
	 * inside them only: everywhere else what is behind it shows and is pressed. Said again whenever
	 * what it draws moves; said with no boxes, the layer shows nothing.
	 */
	solid(boxes: SolidBox[]): void;
	/**
	 * While on, the layer is in front of the page's own floating controls too, not only its windows:
	 * for a sheet that fills a small screen, which those controls would otherwise lie across.
	 */
	cover(on: boolean): void;
}

/** What a card or app declares beyond its saved state. */
export interface Exposed {
	title?: string;
	/** Values worked out from its state, read on demand and after changed(). */
	computed?: () => Record<string, Json>;
	controls?: Record<string, Control>;
}

export interface Exposure {
	/** Says a computed value moved. */
	changed(keys?: string[]): void;
}

export interface Bridge {
	/** Who it is: "#card/pricing" or "#app/notes". */
	readonly self: Url;
	readonly view: View;
	/** Aborted when it is taken down. */
	readonly signal: AbortSignal;
	/** Its place in the page; a card only. An app has a document of its own. */
	readonly root?: ShadowRoot;
	/** Any API call; rejects with { code, message }. */
	call<N extends CallName>(name: N, args: Args<N>): Promise<Answer<N>>;
	expose(what: Exposed): Exposure;
	on(event: "view", fn: (view: View, changed: (keyof View)[]) => void): () => void;
	/** State changed in another placement, on another device, or by an agent. */
	on(event: "state", fn: (keys: string[], caller: Caller) => void): () => void;
	/** This instance's own state changed in another page showing it, or by an agent. */
	on(event: "instance", fn: (keys: string[], caller: Caller) => void): () => void;
	/** What it is opened on changed: written by a page, an agent or another program (D.10). Read it again. */
	on(event: "open", fn: (version: string, caller: Caller) => void): () => void;
	/** What is in front changed: the canvas, its camera, the selection or the window in front (D.16). At most once a frame. */
	on(event: "desk", fn: (desk: Desk) => void): () => void;
	/**
	 * The core's events as they happen (the api skill lists them), instead of asking again and
	 * again: `hear(["agent.changed"], (name, data) => …)`. With `about`, also what only those
	 * watching that URL are told: an agent's conversation is `hear(["agent.event", "agent.delta"], fn, "#agent/ada")`.
	 * The answer stops it; it stops by itself when the card or app is taken down.
	 */
	hear(names: string[], fn: (name: string, data: Json) => void, about?: Url): () => void;
	/** A drawing loop that runs only while awake. The answer stops it. */
	frame(draw: (time: number) => void): () => void;
	/** A URL the page can load: one of its own files, an #asset/, or a file outside the deck. */
	file(name: string): string;
	readonly state: State;
	/** What it is opened on, and that instance's own state. */
	readonly instance: Instance;
	/** What is in front of the person now; kept current. */
	readonly desk: Desk;
	/** An app's layer only (D.16): where it is solid. */
	readonly layer?: Layer;
}

/** What the page gives every bridge it makes. The shell provides one of these. */
export interface BridgeDeps {
	/** Makes an API call as this card or app. */
	call(name: string, args: unknown, caller: { kind: "card" | "app"; url: Url }): Promise<unknown>;
	/** Where the core serves a card's or app's file, an asset, or a file outside the deck. */
	fileUrl(self: Url, name: string): string;
	theme(): "light" | "dark";
	/** The person's accent colour, or null (3.13). */
	accent(): string | null;
	/** Hears the core's events by name and, with `about`, what only watchers of that URL are told. A page that cannot leaves it out, and nothing is heard. */
	hear?(names: string[], fn: (name: string, data: Json) => void, about?: Url): () => void;
	/** What is in front on this page, and a way to be told when it changes; left out where there is no canvas. */
	desk?: { now(): Desk; on(fn: (desk: Desk) => void): () => void };
}

/** The page's hold on a bridge it made: how it tells the card or app what changed. */
export interface BridgeControl {
	setView(patch: Partial<View>): void;
	/** State changed elsewhere; the state after is given whole. */
	stateChanged(keys: string[], state: Record<string, Json>, caller: Caller): void;
	/** This instance's own state changed elsewhere; the state after is given whole. */
	instanceChanged(keys: string[], state: Record<string, Json>, caller: Caller): void;
	/** What it is opened on changed (the core's open.changed for its file). */
	openChanged(version: string, caller: Caller): void;
	/** True once the card or app listens for state; one that never does is refreshed instead. */
	listensForState(): boolean;
	/** Runs one of its controls, for the core's control.request. */
	runControl(name: string, args: Record<string, Json>, report: (fraction: number, message?: string) => void, caller?: Caller): Promise<Json>;
	/** What it exposes now, as plain JSON for the core and the inspector. */
	exposure(): { title?: string; state: Record<string, Json>; computed: Record<string, Json>; controls: Record<string, { label: string; args: Record<string, ControlArg>; progress: boolean }> };
	/** Takes it down: aborts the signal, stops loops and listeners. */
	dispose(): void;
}

/** An instance a bridge is made for: its URL and its own state as it was (D.12). */
export type InstanceStart = { url: Url; state: Record<string, Json> };

export type MakeBridge = (self: Url, host: { root?: ShadowRoot; width: number; height: number }, deps: BridgeDeps, state: Record<string, Json>, instance?: InstanceStart) => { bridge: Bridge; control: BridgeControl };
