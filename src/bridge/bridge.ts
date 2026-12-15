// Makes the bridge: the one object a card's module or an app's page gets (face.ts, spec D.1), and
// the page's own hold on it. The same function serves both; only the host differs, a shadow root
// for a card and nothing for an app.
//
// A bridge costs nothing while it is idle: no timer, no frame and no listener of its own runs
// until the card or app asks for one, and all of them go when it is taken down.

import type { Answer, Args, CallName, Caller, Json, Url } from "../api/gen/api.ts";
import type { Bridge, BridgeControl, BridgeDeps, Control, ControlArg, Desk, Exposed, Exposure, Instance, InstanceStart, Layer, MakeBridge, State, View } from "./face.ts";
import { browserOutbox } from "./outbox.ts";
import { makeStores, type StateMember, type Stores } from "./state.ts";

/** How long a control asked for before the page offers it is waited for, in milliseconds. */
const CONTROL_WAIT = 15_000;

/** A failure as every call gives it: a code to act on and words to read. */
export class BridgeError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.name = "BridgeError";
		this.code = code;
	}
}

/**
 * What a bridge is made in. Beyond the face's root and size, a host may ask to be told two things
 * the bridge alone knows, which the card host needs for spec D.9 and for reporting what is exposed.
 */
export interface BridgeHost {
	root?: ShadowRoot;
	width: number;
	height: number;
	/** What it exposes may have changed: its state, a computed value, its title or its controls. */
	exposureChanged?(): void;
	/** Someone else changed its state and it has no "state" listener to hear it. */
	stateUnheard?(keys: string[], caller: Caller): void;
	/** For an app's layer (D.16): how it says where it is solid. */
	layer?: Layer;
}

/** What is in front where no page says: a tab of an app's own, with no canvas behind it. */
const NO_DESK: Desk = { canvas: "home", camera: null, selection: [], window: null };

/** What makeBridge needs of the page besides its deps: where state waits, and the browser's frame clock. */
export interface BridgeParts {
	stores: Stores;
	requestFrame(draw: (time: number) => void): number;
	cancelFrame(id: number): void;
}

type ControlDescription = { label: string; args: Record<string, ControlArg>; progress: boolean };

export function makeBridgeWith(parts: BridgeParts) {
	return (self: Url, host: BridgeHost, deps: BridgeDeps, state: Record<string, Json>, opened?: InstanceStart): { bridge: Bridge; control: BridgeControl } => {
		const caller = { kind: self.startsWith("#app/") ? ("app" as const) : ("card" as const), url: self };
		const abort = new AbortController();
		let disposed = false;

		const view: View = { theme: deps.theme(), accent: deps.accent(), scale: 1, width: host.width, height: host.height, active: false, awake: true };
		const viewListeners = new Set<(view: View, changed: (keyof View)[]) => void>();
		const stateListeners = new Set<(keys: string[], caller: Caller) => void>();
		const instanceListeners = new Set<(keys: string[], caller: Caller) => void>();
		const openListeners = new Set<(version: string, caller: Caller) => void>();
		const deskListeners = new Set<(desk: Desk) => void>();
		/** Stops the page telling of the desk: asked for only while something listens. */
		let stopDesk: (() => void) | undefined;
		/** What stops each hearing of the core's events, so all end when it is taken down. */
		const hearings = new Set<() => void>();
		let listened = false;

		let exposed: Exposed = {};
		let controls: Record<string, ControlDescription> = {};
		/** Controls asked for before the page offered them: each waits for the next expose() (runControl). */
		const awaitingExpose = new Set<() => void>();
		const exposureChanged = () => {
			if (!disposed) host.exposureChanged?.();
		};

		// ---- state
		const member: StateMember = {
			changed(keys, changer) {
				if (disposed) return;
				// One that listened once is told and never refreshed, even after it stops listening: it chose to hear.
				if (listened) for (const listener of [...stateListeners]) guarded(() => listener(keys, changer));
				else host.stateUnheard?.(keys, changer);
				exposureChanged();
			},
		};
		const store = parts.stores.join(self, member, (name, args) => deps.call(name, args, caller), state);
		const stateFace: State = {
			get: <T extends Json = Json>(key: string) => store.get(key) as T | undefined,
			set(key, value) {
				let plain: Json;
				try {
					plain = plainJson(key, value);
				} catch (error) {
					return Promise.reject(error);
				}
				const saved = store.set(member, key, plain);
				exposureChanged();
				return saved;
			},
			delete(key) {
				const saved = store.remove(member, key);
				exposureChanged();
				return saved;
			},
			keys: () => store.keys(),
			all: () => store.all(),
		};

		// ---- what it is opened on, and that instance's own state (D.10, D.12)
		const open = opened ? instanceOpen(opened.url) : null;
		let instanceFace: State = stateFace;
		let instanceStore: ReturnType<Stores["join"]> | undefined;
		const instanceMember: StateMember = {
			changed(keys, changer) {
				if (disposed) return;
				for (const listener of [...instanceListeners]) guarded(() => listener(keys, changer));
				exposureChanged();
			},
		};
		if (opened && open) {
			// a set made quietly says so to the core: saved and heard, told to no agent
			const quiet = new Set<string>();
			const joined = parts.stores.join(opened.url, instanceMember, (name, args) => deps.call(name, quiet.has(args.key) ? { ...args, quiet: true } : args, caller), opened.state);
			instanceStore = joined;
			instanceFace = {
				get: <T extends Json = Json>(key: string) => joined.get(key) as T | undefined,
				set(key, value, options) {
					let plain: Json;
					try {
						plain = plainJson(key, value);
					} catch (error) {
						return Promise.reject(error);
					}
					if (options?.quiet) quiet.add(key);
					const saved = joined.set(instanceMember, key, plain).finally(() => quiet.delete(key));
					exposureChanged();
					return saved;
				},
				delete(key) {
					const saved = joined.remove(instanceMember, key);
					exposureChanged();
					return saved;
				},
				keys: () => joined.keys(),
				all: () => joined.all(),
			};
		}
		const instance: Instance = { url: opened && open ? opened.url : self, open, state: instanceFace };

		// ---- drawing loops: one frame request for all of them, and none while asleep
		const draws = new Set<(time: number) => void>();
		let frameId: number | undefined;
		const tick = (time: number) => {
			frameId = undefined;
			for (const draw of [...draws]) {
				if (!draws.has(draw)) continue;
				try {
					draw(time);
				} catch (error) {
					// A loop that throws would throw again every frame: it is stopped and said once.
					draws.delete(draw);
					console.error(`${self}: a frame loop failed and was stopped.`, error);
				}
			}
			runFrames();
		};
		const runFrames = () => {
			if (frameId === undefined && view.awake && draws.size && !disposed) frameId = parts.requestFrame(tick);
		};
		const restFrames = () => {
			if (frameId !== undefined) parts.cancelFrame(frameId);
			frameId = undefined;
		};

		const on = (event: "view" | "state" | "instance" | "open" | "desk", fn: unknown): (() => void) => {
			if (event !== "view" && event !== "state" && event !== "instance" && event !== "open" && event !== "desk") throw new TypeError(`There is no "${String(event)}" event: listen for "view", "state", "instance", "open" or "desk".`);
			if (typeof fn !== "function") throw new TypeError("A listener must be a function.");
			if (disposed) return () => undefined;
			if (event === "desk") {
				const listener = fn as (desk: Desk) => void;
				deskListeners.add(listener);
				stopDesk ??= deps.desk?.on((desk) => {
					for (const told of [...deskListeners]) guarded(() => told(desk));
				});
				return () => {
					deskListeners.delete(listener);
					if (!deskListeners.size) {
						stopDesk?.();
						stopDesk = undefined;
					}
				};
			}
			if (event === "open") {
				const listener = fn as (version: string, caller: Caller) => void;
				openListeners.add(listener);
				return () => void openListeners.delete(listener);
			}
			// opened on nothing, the instance's state is the app's own: "instance" hears what "state" hears
			const listeners = (event === "view" ? viewListeners : event === "instance" && instanceStore ? instanceListeners : stateListeners) as Set<unknown>;
			if (event !== "view") listened = true;
			listeners.add(fn);
			return () => void listeners.delete(fn);
		};

		const bridge: Bridge = {
			self,
			view,
			signal: abort.signal,
			...(host.root ? { root: host.root } : {}),
			call: <N extends CallName>(name: N, args: Args<N>) =>
				deps.call(name, args, caller).then((answer) => {
					// The core answered: whatever state waits for it can go now.
					if (parts.stores.waiting()) parts.stores.retry();
					return answer as Answer<N>;
				}),
			expose(what: Exposed): Exposure {
				exposed = what;
				controls = Object.fromEntries(Object.entries(what.controls ?? {}).map(([name, control]) => [name, describeControl(control)]));
				for (const wake of [...awaitingExpose]) wake();
				exposureChanged();
				return { changed: () => exposureChanged() };
			},
			on: on as Bridge["on"],
			frame(draw) {
				if (disposed) return () => undefined;
				// Wrapped, so the same function given twice makes two loops that stop separately.
				const loop = (time: number) => draw(time);
				draws.add(loop);
				runFrames();
				return () => {
					draws.delete(loop);
					if (!draws.size) restFrames();
				};
			},
			file: (name) => deps.fileUrl(self, name),
			state: stateFace,
			instance,
			get desk() {
				return deps.desk?.now() ?? NO_DESK;
			},
			...(host.layer ? { layer: host.layer } : {}),
			hear(names, fn, about) {
				if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) throw new TypeError("hear takes the events' names as a list: hear([\"agent.changed\"], listener).");
				if (typeof fn !== "function") throw new TypeError("A listener must be a function.");
				if (disposed || !deps.hear) return () => undefined;
				const stop = deps.hear(names, (name, data) => (disposed ? undefined : guarded(() => fn(name, data))), about);
				const end = () => {
					if (hearings.delete(end)) stop();
				};
				hearings.add(end);
				return end;
			},
		};

		const control: BridgeControl = {
			setView(patch) {
				if (disposed) return;
				const changed: (keyof View)[] = [];
				for (const key of Object.keys(patch) as (keyof View)[]) {
					const value = patch[key];
					if (value === undefined || view[key] === value) continue;
					(view as unknown as Record<string, unknown>)[key] = value;
					changed.push(key);
				}
				if (!changed.length) return;
				if (changed.includes("awake")) view.awake ? runFrames() : restFrames();
				for (const listener of [...viewListeners]) guarded(() => listener(view, changed));
			},
			stateChanged(keys, after, changer) {
				if (!disposed) store.taken(keys, after, changer);
			},
			instanceChanged(keys, after, changer) {
				if (!disposed) (instanceStore ?? store).taken(keys, after, changer);
			},
			openChanged(version, changer) {
				if (disposed || !open) return;
				for (const listener of [...openListeners]) guarded(() => listener(version, changer));
			},
			listensForState: () => listened,
			async runControl(name, args, report, asker) {
				// A page that has loaded may offer its controls a moment later (Preview once its PDF is open): asked
				// for while it offers none yet, a control waits for them, up to CONTROL_WAIT; once it offers some, a
				// name it does not offer is not there.
				const until = Date.now() + CONTROL_WAIT;
				while (!disposed && !Object.keys(exposed.controls ?? {}).length && Date.now() < until) {
					await new Promise<void>((resolve) => {
						const wake = () => (awaitingExpose.delete(wake), clearTimeout(timer), resolve());
						const timer = setTimeout(wake, until - Date.now());
						awaitingExpose.add(wake);
					});
				}
				const run = disposed ? undefined : exposed.controls?.[name];
				const description = controls[name];
				if (!run || !description) throw new BridgeError("not-found", `It has no control named "${name}".`);
				const filled = checkArgs(description.args, args);
				let value: Json | void;
				try {
					value = await run.run(filled, report, asker);
				} catch (error) {
					throw new BridgeError("control-failed", messageOf(error));
				}
				// A control usually moves something a computed value is worked out from.
				exposureChanged();
				return value ?? null;
			},
			exposure() {
				let computed: Record<string, Json> = {};
				try {
					computed = exposed.computed?.() ?? {};
				} catch (error) {
					console.error(`${self}: its computed values could not be worked out.`, error);
				}
				return { ...(exposed.title === undefined ? {} : { title: exposed.title }), state: store.all(), computed, controls };
			},
			dispose() {
				if (disposed) return;
				disposed = true;
				restFrames();
				draws.clear();
				viewListeners.clear();
				stateListeners.clear();
				instanceListeners.clear();
				openListeners.clear();
				deskListeners.clear();
				stopDesk?.();
				stopDesk = undefined;
				for (const end of [...hearings]) end();
				store.leave(member);
				instanceStore?.leave(instanceMember);
				abort.abort();
			},
		};

		return { bridge, control };
	};
}

/** The bridges of this page: their state waits in IndexedDB, and they draw on the browser's frames. */
let page: { make: ReturnType<typeof makeBridgeWith>; stores: Stores } | undefined;
function ofPage() {
	if (!page) {
		const stores = makeStores(browserOutbox());
		page = { stores, make: makeBridgeWith({ stores, requestFrame: (draw) => requestAnimationFrame(draw), cancelFrame: (id) => cancelAnimationFrame(id) }) };
	}
	return page;
}

export const makeBridge = ((self: Url, host: BridgeHost, deps: BridgeDeps, state: Record<string, Json>, instance?: InstanceStart) => ofPage().make(self, host, deps, state, instance)) satisfies MakeBridge;

/** What an instance's URL is opened on (D.10): "#app/preview?open=%23asset/a.pdf" is "#asset/a.pdf"; null for none. */
export function instanceOpen(url: string): string | null {
	const at = url.startsWith("#") ? url.indexOf("?open=") : -1;
	if (at < 0) return null;
	const open = url.slice(at + 6);
	return open ? decodeURIComponent(open) : null;
}

/** An instance's URL: a card or app opened on a URL, with #, ?, & and % in it written as %XX (D.10). */
export function instanceUrl(self: string, open: string | null | undefined): string {
	return open ? `${self}?open=${open.replace(/[#?&%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}` : self;
}

/** The card or app an instance's URL names: "#app/preview?open=…" is "#app/preview". */
export function instanceSelf(url: string): string {
	const at = url.startsWith("#") ? url.indexOf("?open=") : -1;
	return at < 0 ? url : url.slice(0, at);
}

/** Resolves once state changes left waiting by an earlier visit are read: a host waits for it before a card's or app's code runs. */
export function waitingStateRead(): Promise<void> {
	return ofPage().stores.ready;
}

/** The page calls this when its WebSocket is back, so waiting state changes go at once; without it they are tried again on a timer. */
export function retryWaitingState(): void {
	ofPage().stores.retry();
}

/** A control as the inspector and the core read it: an argument given as a list of words is a choice among them. */
export function describeControl(control: Control): ControlDescription {
	const args: Record<string, ControlArg> = {};
	for (const [name, arg] of Object.entries(control.args ?? {})) args[name] = Array.isArray(arg) ? { type: "choice", values: [...arg] } : arg;
	return { label: control.label, args, progress: control.progress === true };
}

/** The arguments a control runs with: defaults filled in, and each checked against what the control says it takes. */
export function checkArgs(described: Record<string, ControlArg>, given: Record<string, Json>): Record<string, Json> {
	const filled: Record<string, Json> = { ...given };
	for (const [name, arg] of Object.entries(described)) {
		const value = filled[name] ?? arg.default;
		const label = arg.label ?? name;
		if (value === undefined || value === null) {
			if (arg.required !== false) throw new BridgeError("bad-args", `"${label}" is needed.`);
			continue;
		}
		filled[name] = value;
		if (arg.type === "choice" && !arg.values.includes(value as string)) throw new BridgeError("bad-args", `"${label}" must be one of: ${arg.values.join(", ")}.`);
		if (arg.type === "number") {
			if (typeof value !== "number" || !Number.isFinite(value)) throw new BridgeError("bad-args", `"${label}" must be a number.`);
			if (arg.min !== undefined && value < arg.min) throw new BridgeError("bad-args", `"${label}" must be at least ${arg.min}.`);
			if (arg.max !== undefined && value > arg.max) throw new BridgeError("bad-args", `"${label}" must be at most ${arg.max}.`);
		}
		if ((arg.type === "text" || arg.type === "file") && typeof value !== "string") throw new BridgeError("bad-args", `"${label}" must be text.`);
		if (arg.type === "switch" && typeof value !== "boolean") throw new BridgeError("bad-args", `"${label}" must be true or false.`);
		if (arg.type === "list") {
			// one value alone stands for a list of one
			const list = Array.isArray(value) ? value : [value];
			const of = arg.of === "number" ? "number" : "string";
			if (list.some((item) => typeof item !== of || (of === "number" && !Number.isFinite(item as number)))) throw new BridgeError("bad-args", `"${label}" must be a list of ${arg.of === "number" ? "numbers" : "words"}.`);
			filled[name] = list;
		}
	}
	return filled;
}

/** A value as plain JSON of its own, so a later change to the object given cannot change what was saved. */
function plainJson(key: string, value: Json): Json {
	if (typeof key !== "string" || !key) throw new BridgeError("bad-args", "A state key must be a word.");
	let text: string | undefined;
	try {
		text = JSON.stringify(value);
	} catch {
		text = undefined;
	}
	if (text === undefined) throw new BridgeError("bad-args", `The value for "${key}" is not JSON. To remove a key, use state.delete.`);
	return JSON.parse(text) as Json;
}

export function messageOf(error: unknown): string {
	if (error instanceof Error) return error.message || error.name;
	if (typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string") return (error as { message: string }).message;
	return String(error);
}

/** One listener failing must not stop the others hearing. */
function guarded(run: () => void): void {
	try {
		run();
	} catch (error) {
		console.error(error);
	}
}
