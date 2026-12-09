// The bridge: the one object every card and app gets from the page (spec, appendix D.1). Ten
// members, each doing one thing. `bridge.ts` beside this file makes it; this file is what a card's
// module, an app's page and the shell agree on.

import type { Answer, Args, CallName, Caller, Json, Url } from "../api/gen/api.ts";

/** How a card or app is shown right now. */
export interface View {
	theme: "light" | "dark";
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
	/** Shows at once; resolves when the core has it on disk. */
	set(key: string, value: Json): Promise<void>;
	delete(key: string): Promise<void>;
	keys(): string[];
	all(): Record<string, Json>;
}

/** One argument of a control, as the inspector draws it. */
export type ControlArg = ({ type: "choice"; values: string[] } | { type: "number"; min?: number; max?: number; step?: number } | { type: "text"; multiline?: boolean } | { type: "switch" } | { type: "file"; accept?: string[] }) & {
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
	run(args: Record<string, Json>, report: (fraction: number, message?: string) => void): Json | void | Promise<Json | void>;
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
	/** A drawing loop that runs only while awake. The answer stops it. */
	frame(draw: (time: number) => void): () => void;
	/** A URL the page can load: one of its own files, an #asset/, or a file outside the deck. */
	file(name: string): string;
	readonly state: State;
}

/** What the page gives every bridge it makes. The shell provides one of these. */
export interface BridgeDeps {
	/** Makes an API call as this card or app. */
	call(name: string, args: unknown, caller: { kind: "card" | "app"; url: Url }): Promise<unknown>;
	/** Where the core serves a card's or app's file, an asset, or a file outside the deck. */
	fileUrl(self: Url, name: string): string;
	theme(): "light" | "dark";
}

/** The page's hold on a bridge it made: how it tells the card or app what changed. */
export interface BridgeControl {
	setView(patch: Partial<View>): void;
	/** State changed elsewhere; the state after is given whole. */
	stateChanged(keys: string[], state: Record<string, Json>, caller: Caller): void;
	/** True once the card or app listens for state; one that never does is refreshed instead. */
	listensForState(): boolean;
	/** Runs one of its controls, for the core's control.request. */
	runControl(name: string, args: Record<string, Json>, report: (fraction: number, message?: string) => void): Promise<Json>;
	/** What it exposes now, as plain JSON for the core and the inspector. */
	exposure(): { title?: string; state: Record<string, Json>; computed: Record<string, Json>; controls: Record<string, { label: string; args: Record<string, ControlArg>; progress: boolean }> };
	/** Takes it down: aborts the signal, stops loops and listeners. */
	dispose(): void;
}

export type MakeBridge = (self: Url, host: { root?: ShadowRoot; width: number; height: number }, deps: BridgeDeps, state: Record<string, Json>) => { bridge: Bridge; control: BridgeControl };
