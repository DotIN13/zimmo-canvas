// The cards and apps of one canvas, placed as the engine says (spec C.2). The engine decides which
// hosts are mounted, awake and active; the world only carries that out on the page.
//
// Every frame the engine hands over a table of 12 numbers per host (face.ts, `hosts()`):
//
//   [ id, state, a, b, c, d, tx, ty, width, height, zIndex, _ ]
//   state  0 far      no element; the engine draws its picture (away from the screen, or too small to read)
//          1 near     mounted and asleep (view.awake false), hidden behind its picture
//          2 shown    awake and visible
//          3 active   selected or opened (view.active true)
//
// Each host is a div in the one layer over the engine's canvas, holding a card's shadow root or an
// app's iframe, moved by the CSS matrix(a, b, c, d, tx, ty). A host is mounted when its state
// leaves 0 and taken down when it returns to 0 or it is no longer in the table; one the person is
// typing in or listening to stays until they are done, and one woken for a control a while after. `place` runs every
// frame, so it allocates nothing and writes a style only when that host's numbers differ from the
// frame before.

import type { Caller, Json, Url } from "../api/gen/api.ts";
import { mountApp } from "../bridge/app-host.ts";
import { instanceOpen, instanceSelf } from "../bridge/bridge.ts";
import { BridgeError } from "../bridge/bridge.ts";
import { mountCard } from "../bridge/card.ts";
import type { View } from "../bridge/face.ts";
import type { Contents } from "../bridge/fit.ts";
import type { HostDeps, MountApp, MountCard, Mounted } from "../bridge/host-face.ts";
import { needOf } from "../bridge/refresh.ts";
import rules from "../../rules/devices.json";
import { HOST_NUMBERS, HostField, HostState, type HostInfo, type Mode } from "./face.ts";

/** What the first number of a table row stands for: the engine's HostInfo without the number itself. */
export type HostEntry = Pick<HostInfo, "id" | "kind" | "url"> & Partial<Pick<HostInfo, "radii">>;

export interface World {
	/** Which host each number in the table is; given when the set of hosts on the canvas changes. */
	setHosts(entries: Map<number, HostEntry>): void;
	/** Every frame: where each host is and what state it is in. */
	place(table: Float32Array): void;
	setMode(mode: Mode): void;
	/** The tool in hand: in edit mode cards and apps take the pointer under the select tool only (C.8). */
	setTool(tool: string): void;
	setTheme(theme: "light" | "dark"): void;
	/** The person's accent colour changed (3.13): every card and app hears it in its view. */
	setAccent(accent: string | null): void;
	/** In edit mode, lets one card or app (by its item id) take the pointer until Escape; null ends it. */
	letIn(id: string | null): void;
	/** While a pan or drag runs, apps take no pointer. */
	setMoving(moving: boolean): void;
	/** A card's parts changed: it refreshes, or restyles when only stylesheets did. */
	cardChanged(url: Url, files: string[], version: string): void;
	/** An asset of the deck changed: the cards that load it start again. */
	assetChanged(url: Url): void;
	stateChanged(url: Url, keys: string[], state: Record<string, Json>, caller: Caller): void;
	/** A file apps on the canvas are opened on changed (D.10): each such app's page hears on("open"). */
	openChanged(open: string, version: string, caller: Caller): void;
	/** Runs a control on a card or app mounted here; rejects when it is not. */
	runControl(url: Url, name: string, args: Record<string, Json>, report: (fraction: number, message?: string) => void, caller?: Caller): Promise<Json>;
	/** Starts a card or app of this canvas that is not running, out of sight, for a control to run in: true once it has started. */
	wake(url: Url): Promise<boolean>;
	/** Whether the box of a running card is as tall as its contents; undefined for a card that is not running, or an app. */
	fits(id: string): boolean | undefined;
	/** True while the person is typing in a card or app here: it owns the keyboard. */
	holdsFocus(): boolean;
	destroy(): void;
}

/** Hears how tall the contents of the card in an item are, when its box is not (D.3). */
export type HearContents = (item: string, contents: Contents) => void;

/** `layer` is the one element over the engine's canvas; the world puts each host in it. */
export type CreateWorld = (layer: HTMLElement, deps: HostDeps, heard?: HearContents) => World;

/** Rounds a card's or app's element by its item's corners, in canvas units like its size, so its
 * matrix scales them with it. They are the corners its frame is drawn with: the item's
 * cornerRadius, 12 when it sets none. A radius past half the shorter side is trimmed by the browser. */
function round(element: HTMLElement, entry: HostEntry): void {
	if (entry.radii) element.style.borderRadius = entry.radii.map((radius) => `${radius}px`).join(" ");
}

/** What the engine's hostInfo() lists, by each host's number: what setHosts takes. */
export function hostEntries(info: HostInfo[]): Map<number, HostEntry> {
	return new Map(info.map((host) => [host.host, host]));
}

/** What each state says of the view. Made once: `place` gives these and makes no object of its own. */
const VIEWS: readonly (Partial<View> | undefined)[] = [undefined, { awake: false, active: false }, { awake: true, active: false }, { awake: true, active: true }];

interface Slot {
	/** Its number in the table. */
	number: number;
	entry: HostEntry;
	element: HTMLElement;
	mounted: Mounted;
	/** Its row as it was last applied. */
	last: Float32Array;
	/** The frame it was last in the table. */
	seen: number;
	state: number;
	/** Whether it stays though the engine has let it go, and the frame to find out again. */
	stays: boolean;
	asksAgain: number;
	takesPointer: boolean;
	/** How large it is drawn now (the length of its matrix's first column: the canvas's zoom), and the scale its view was last told. */
	scale: number;
	told: number;
}

/** How many frames pass between asking a card that the engine let go whether it is still busy. */
const ASK_EVERY = 30;
/** How long a card woken for a control keeps running after, for the next one, in milliseconds; and how long it may take to start. */
const WOKEN_FOR = 60_000;
const WAKES_WITHIN = 10_000;

export interface WorldParts {
	mountCard: MountCard;
	mountApp: MountApp;
	/** Which row of the layer rules applies (rules/devices.json). */
	engine: "chromium" | "webkit" | "other";
	/** Which cards and apps these parts mount; left out, the deck's own ("#card/…", "#app/…"). */
	mounts?(entry: HostEntry): boolean;
}

export function createWorldWith(parts: WorldParts): CreateWorld {
	return (layer, deps, heard) => {
		const slots = new Map<number, Slot>();
		/** The same slots in a list, for the passes that visit every one without making an iterator. */
		const list: Slot[] = [];
		let entries = new Map<number, HostEntry>();
		let mode: Mode = "browse";
		let tool = "select";
		let moving = false;
		let letInId: string | null = null;
		let theme: "light" | "dark" | undefined;
		let frame = 0;
		/** Cards and apps woken for a control, by url, and until when. */
		const woken = new Map<Url, number>();
		/** Whether a moving host gets a layer of its own in this browser. */
		const layered = rules.layers[parts.engine].whilePanning;

		const mount = (number: number, entry: HostEntry): Slot => {
			const element = document.createElement("div");
			element.className = "zimmo-host";
			element.dataset.kind = entry.kind;
			element.dataset.item = entry.id;
			// Hidden until its state says shown; placed by its matrix from the layer's corner.
			element.style.cssText = "position:absolute;left:0;top:0;transform-origin:0 0;visibility:hidden;pointer-events:none";
			round(element, entry);
			if (moving && layered) element.style.willChange = "transform";
			layer.append(element);
			const mounted = entry.kind === "card" ? parts.mountCard(element, entry.url, deps) : parts.mountApp(element, entry.url, deps);
			if (theme) mounted.setView({ theme });
			const slot: Slot = { number, entry, element, mounted, last: new Float32Array(HOST_NUMBERS).fill(Number.NaN), seen: frame, state: HostState.Far, stays: false, asksAgain: 0, takesPointer: false, scale: 1, told: 1 };
			slots.set(number, slot);
			list.push(slot);
			if (heard) mounted.onContents?.((contents) => heard(slot.entry.id, contents));
			return slot;
		};

		const unmount = (slot: Slot) => {
			slot.mounted.dispose();
			slot.element.remove();
			slots.delete(slot.number);
			const index = list.indexOf(slot);
			const end = list.pop()!;
			if (end !== slot) list[index] = end;
		};

		/** Cards and apps take the pointer in both modes (C.8); an app never while the canvas moves.
		 *  While a gesture is in hand the stage holds the pointer (pointer capture), so none takes it then. */
		const point = (slot: Slot) => {
			// browse: every card; edit: only the one a click made active, under the select tool (C.8, 0.19)
			const takes = slot.state >= HostState.Shown && !(moving && slot.entry.kind === "app") && (mode === "browse" || (tool === "select" && slot.entry.id === letInId));
			if (takes === slot.takesPointer) return;
			slot.takesPointer = takes;
			slot.element.style.pointerEvents = takes ? "auto" : "none";
		};
		const pointAll = () => {
			for (let index = 0; index < list.length; index++) point(list[index]!);
		};

		/**
		 * Tells a card or app how large it is shown (view.scale), so what it draws in pixels of its own
		 * stays sharp. Only once the canvas is still: drawing again at every frame of a zoom would cost
		 * more than it shows. Rounded to a hundredth, so a camera at rest is told once.
		 */
		const tellScale = (slot: Slot) => {
			const scale = Math.round(slot.scale * 100) / 100 || 1;
			if (scale === slot.told) return;
			slot.told = scale;
			slot.mounted.setView({ scale });
		};

		const isWoken = (url: Url): boolean => {
			const until = woken.get(url);
			if (until === undefined) return false;
			if (until > performance.now()) return true;
			woken.delete(url);
			return false;
		};

		/** Whether a host the engine let go stays on the page for now. */
		const stays = (slot: Slot): boolean => {
			if (frame < slot.asksAgain) return slot.stays;
			slot.asksAgain = frame + ASK_EVERY;
			return (slot.stays = isWoken(slot.entry.url) || slot.mounted.busy?.() === true);
		};

		/** Writes what differs between a row of the table and the row applied last, in the state given. */
		const apply = (slot: Slot, table: Float32Array, offset: number, state: number) => {
			const last = slot.last;
			const style = slot.element.style;
			if (last[HostField.State] !== state) {
				slot.state = state;
				style.visibility = state >= HostState.Shown ? "visible" : "hidden";
				const view = VIEWS[state];
				if (view) slot.mounted.setView(view);
				point(slot);
			}
			let moved = false;
			for (let index = HostField.A; index <= HostField.Ty; index++) if (last[index] !== table[offset + index]) moved = true;
			if (moved) {
				style.transform = `matrix(${table[offset + HostField.A]},${table[offset + HostField.B]},${table[offset + HostField.C]},${table[offset + HostField.D]},${table[offset + HostField.Tx]},${table[offset + HostField.Ty]})`;
				slot.scale = Math.hypot(table[offset + HostField.A]!, table[offset + HostField.B]!);
				if (!moving) tellScale(slot);
			}
			if (last[HostField.Width] !== table[offset + HostField.Width] || last[HostField.Height] !== table[offset + HostField.Height]) {
				const width = table[offset + HostField.Width]!;
				const height = table[offset + HostField.Height]!;
				style.width = `${width}px`;
				style.height = `${height}px`;
				slot.mounted.setView({ width, height });
			}
			if (last[HostField.ZIndex] !== table[offset + HostField.ZIndex]) style.zIndex = String(table[offset + HostField.ZIndex]);
			for (let index = 0; index < HOST_NUMBERS; index++) last[index] = table[offset + index]!;
			last[HostField.State] = state;
		};

		return {
			setHosts(given) {
				entries = given;
				for (let index = list.length - 1; index >= 0; index--) {
					const slot = list[index]!;
					const entry = given.get(slot.number);
					// Gone from the canvas, or the number now stands for something else: mounted afresh by the next frame if it is near.
					if (!entry || entry.url !== slot.entry.url || entry.kind !== slot.entry.kind) {
						unmount(slot);
						continue;
					}
					slot.entry = entry;
					slot.element.dataset.item = entry.id;
					round(slot.element, entry);
					point(slot);
				}
			},
			place(table) {
				frame++;
				let seen = 0;
				for (let offset = 0; offset + HOST_NUMBERS <= table.length; offset += HOST_NUMBERS) {
					const number = table[offset + HostField.Id]!;
					let slot = slots.get(number);
					let state = table[offset + HostField.State]!;
					if (state === HostState.Far) {
						if (slot ? !stays(slot) : woken.size === 0 || !isWoken(entries.get(number)?.url ?? "")) {
							if (slot) unmount(slot);
							continue;
						}
						// as it was: one in use goes on showing, one only woken stays out of sight
						state = slot ? Math.max(slot.state, HostState.Near) : HostState.Near;
					} else if (slot) slot.asksAgain = 0;
					if (!slot) {
						const entry = entries.get(number);
						// Not said yet by setHosts, or not a card or an app (a portal on Home): nothing to mount.
						if (!entry || !(parts.mounts ?? mountable)(entry)) continue;
						slot = mount(number, entry);
					}
					slot.seen = frame;
					seen++;
					apply(slot, table, offset, state);
				}
				// A host no longer in the table is taken down as one that went far.
				if (seen < list.length) for (let index = list.length - 1; index >= 0; index--) if (list[index]!.seen !== frame) unmount(list[index]!);
			},
			setMode(next) {
				mode = next;
				pointAll();
			},
			setTool(next) {
				tool = next;
				pointAll();
			},
			setTheme(next) {
				theme = next;
				for (const slot of list) slot.mounted.setView({ theme: next });
			},
			setAccent(next) {
				for (const slot of list) slot.mounted.setView({ accent: next });
			},
			letIn(id) {
				letInId = id;
				pointAll();
			},
			setMoving(next) {
				if (moving === next) return;
				moving = next;
				pointAll();
				// A layer of its own while it moves, where the browser moves layers well; none at rest, so the memory is given back.
				if (layered) for (const slot of list) slot.element.style.willChange = next ? "transform" : "";
				// still again: each is told how large it is now shown
				if (!next) for (const slot of list) tellScale(slot);
			},
			cardChanged(url, files, version) {
				const restyle = needOf(files) === "restyle";
				for (const slot of list) {
					if (slot.entry.url !== url || slot.entry.kind !== "card") continue;
					if (restyle) slot.mounted.restyle(version);
					else slot.mounted.refresh(version);
				}
			},
			assetChanged(url) {
				for (const slot of list) if (slot.entry.kind === "card") slot.mounted.assetChanged?.(url);
			},
			stateChanged(url, keys, state, caller) {
				// an app opened on something hears its own state's changes and the app's (D.12)
				for (const slot of list) if (slot.entry.url === url || instanceSelf(slot.entry.url) === url) slot.mounted.stateChanged(keys, state, caller, url);
			},
			openChanged(open, version, caller) {
				for (const slot of list) if (instanceOpen(slot.entry.url) === open) slot.mounted.openChanged?.(version, caller);
			},
			runControl(url, name, args, report, caller) {
				// The one most in use answers: active before shown before asleep.
				let best: Slot | undefined;
				for (const slot of list) if (slot.entry.url === url && (!best || slot.state > best.state)) best = slot;
				if (!best) return Promise.reject(new BridgeError("not-found", `${url} is not open on this canvas, so its controls cannot run.`));
				return best.mounted.runControl(name, args, report, caller);
			},
			async wake(url) {
				let known = false;
				for (const entry of entries.values()) if (entry.url === url && (parts.mounts ?? mountable)(entry)) known = true;
				if (!known) return false;
				const by = performance.now() + WAKES_WITHIN;
				woken.set(url, performance.now() + WOKEN_FOR);
				while (performance.now() < by) {
					const slot = list.find((one) => one.entry.url === url);
					if (slot) return (await slot.mounted.started).ok;
					// the next frame puts it on the page; a canvas that is not drawing has none
					await new Promise((resolve) => setTimeout(resolve, 30));
				}
				return false;
			},
			fits(id) {
				const slot = list.find((one) => one.entry.id === id);
				const contents = slot?.mounted.contents?.();
				return contents && Math.abs(contents.height - slot!.last[HostField.Height]!) <= 1;
			},
			holdsFocus() {
				for (let index = 0; index < list.length; index++) if (list[index]!.mounted.holdsFocus()) return true;
				return false;
			},
			destroy() {
				for (let index = list.length - 1; index >= 0; index--) unmount(list[index]!);
			},
		};
	};
}

const mountable = (entry: HostEntry) => (entry.kind === "card" && entry.url.startsWith("#card/")) || (entry.kind === "app" && entry.url.startsWith("#app/"));

/** Which browser engine draws the page, for the layer rules. */
function engineOfBrowser(): WorldParts["engine"] {
	const agent = globalThis.navigator?.userAgent ?? "";
	if (/Chrome|Chromium|Edg\//.test(agent)) return "chromium";
	if (/AppleWebKit/.test(agent)) return "webkit";
	return "other";
}

export const createWorld: CreateWorld = createWorldWith({ mountCard, mountApp, engine: engineOfBrowser() });

/** A world whose cards are mounted by whoever holds the canvas (C.9): a shared canvas's cards are not the deck's own. */
export const createWorldOf = (mounts: { card: MountCard; shows(entry: HostEntry): boolean }): CreateWorld =>
	createWorldWith({ mountCard: mounts.card, mountApp, engine: engineOfBrowser(), mounts: (entry) => entry.kind === "card" && mounts.shows(entry) });
