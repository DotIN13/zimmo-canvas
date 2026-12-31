// What the person can do from anywhere in the shell, each as one function: open a URL, switch
// desktops, make a canvas, open a window on something, change the theme. Menus, keys, links in
// cards and the launcher all end here, so one press means one thing wherever it is made.

import { createSignal } from "solid-js";
import type { Url } from "../../api/gen/api.ts";
import type { Question } from "../../apps/shared/panels.ts";
import type { HostDeps } from "../../bridge/host-face.ts";
import { fileAddress } from "../../bridge/addresses.ts";
import { hearOn } from "../../bridge/socket.ts";
import { desk } from "./desk.ts";
import { layersShown } from "../../bridge/layers.ts";
import { runLayer } from "./layers.ts";
import { OPEN } from "../../bridge/app-host.ts";
import { fileName, kindOf } from "../../look/kinds.ts";
import { HOME, attempt, call, canvasName, canvasUrl, chatAsked, deck, desktopName, notice, putInFront, said, socket, tab } from "./deck.ts";
import type { LinkShow } from "../../stage/holder.ts";

/** Something the shell should show next that is not the core's to keep: where to fly on a canvas, which overlay is open. */
export interface Flight {
	canvas: string;
	item: string;
}
export const [flight, setFlight] = createSignal<Flight | null>(null);

export type { LinkShow };

/**
 * The launcher, opened to open something or to choose something. With `pick` it answers what was
 * chosen instead of opening it; `kinds` keeps the list to those kinds; `link` adds a link's label
 * and how it shows (spec 3.9), handed to `pick` beside the URL.
 */
export interface LauncherRequest {
	kind: "launcher";
	pick?: (url: string, link?: { label?: string; show?: LinkShow }) => void;
	hint?: string;
	kinds?: string[];
	link?: { label?: string; show?: LinkShow };
}

/** A question asked before something that is not done lightly; `answer` hears yes or no, once. */
export interface AskRequest {
	kind: "ask";
	question: Question;
	answer(agreed: boolean): void;
}

/** Which overlay is open over the desktop, if any: the launcher, find, the person's menu, the menu of canvases, a sheet to share a canvas or open a shared one (B.10), a picture looked at, or a question asked first. */
export type Overlay = null | LauncherRequest | AskRequest | { kind: "find" } | { kind: "menu" } | { kind: "canvases" } | { kind: "share"; canvas: string } | { kind: "fork" } | { kind: "picture"; title: string; address: string };
export const [overlay, setOverlay] = createSignal<Overlay>(null);

/** Asks before going ahead, over the desktop. Resolves true when the person agrees; Escape, the other button, a press beside it or anything else opening in its place is a no. */
export function askFirst(question: Question): Promise<boolean> {
	return new Promise((resolve) => {
		let answered = false;
		const request: AskRequest = {
			kind: "ask",
			question,
			answer: (agreed) => {
				if (answered) return;
				answered = true;
				if (overlay() === request) setOverlay(null);
				resolve(agreed);
			},
		};
		setOverlay(request);
	});
}

// ---- what was opened lately, for the launcher's empty field (3.4). Kept in this browser: the
// core's search answers by name, and the workspace keeps no order of visits.

const RECENT = "zimmo.recent";
/** The URLs opened lately, newest first. */
export function recentUrls(): string[] {
	try {
		const kept: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
		return Array.isArray(kept) ? kept.filter((url): url is string => typeof url === "string") : [];
	} catch {
		return [];
	}
}
function noteOpened(url: string) {
	try {
		localStorage.setItem(RECENT, JSON.stringify([url, ...recentUrls().filter((known) => known !== url)].slice(0, 12)));
	} catch {
		// no storage in this browser: the launcher lists by name
	}
}

/** The canvas to fly into from Home: Home's camera goes to its tile and on to the view last left there (3.16 "Finding", C.7). */
export const [homeVisit, setHomeVisit] = createSignal<string | null>(null);

/** Switches to a canvas's desktop, or to Home. Shown at once; the core is told. */
export function showDesktop(name: string) {
	if (name === desktopName()) return;
	if (name !== HOME) noteOpened(canvasUrl(name));
	void attempt(putInFront(name));
}

/** Opens a canvas in another browser tab, which keeps its own canvas in front and its own chats. */
export function openInNewTab(name: string) {
	noteOpened(canvasUrl(name));
	window.open(`${location.pathname}${location.search}${canvasUrl(name)}`, "_blank", "noopener");
}

/** Opens a card or an app in a window on the desktop in front. */
export function openWindow(url: Url, place?: { x?: number; y?: number; width?: number; height?: number }) {
	noteOpened(url);
	return attempt(call("window.open", { url, ...place }));
}

/**
 * Opens a built-in app on a subject: the inspector on a card, History on a canvas, Progress on an
 * agent. `place` says where its window goes when it should open beside what was pressed.
 */
export async function openApp(name: string, subject?: Record<string, unknown>, place?: { x: number; y: number; width?: number; height?: number }) {
	const url = `#app/${name}`;
	try {
		// a key given as null is taken away: the app is told nothing is chosen there
		for (const [key, value] of Object.entries(subject ?? {})) await (value === null ? call("state.delete", { url, key }) : call("state.set", { url, key, value: value as never }));
		await call("window.open", { url, ...place });
	} catch (error) {
		notice(said(error));
	}
}

/**
 * Opens whatever a URL points at (spec 4): something on this canvas is flown to, a card or app
 * opens its window here or comes forward, another canvas becomes the desktop, an agent's chat
 * opens beside its face, and a web address opens in the browser. A picture is shown over the
 * desktop, and any other file opens in the app set for its kind (D.10), or else in the browser.
 */
export async function openUrl(href: string, from?: Url) {
	const url = href.trim();
	if (!url) return;
	if (/^(https?:|mailto:)/i.test(url)) return void window.open(url, "_blank", "noopener");
	if (url.startsWith("#canvas/")) {
		// from Home, the camera first flies to the canvas's tile, so the person sees where it lives
		if (desktopName() === HOME && canvasName(url) !== HOME) return void setHomeVisit(canvasName(url));
		return showDesktop(canvasName(url));
	}
	if (url.startsWith("#item/")) {
		const [, canvas = "", item = ""] = /^#item\/([^/]+)\/(.+)$/.exec(url) ?? [];
		noteOpened(url);
		showDesktop(decodeURIComponent(canvas));
		setFlight({ canvas: decodeURIComponent(canvas), item: decodeURIComponent(item) });
		return;
	}
	if (url.startsWith("#agent/")) {
		// "#agent/<id>?at=<n>": a message found in its conversation, shown where it was said (3.22)
		const [, agent = "", at] = /^#agent\/([^?]+)(?:\?at=(\d+))?/.exec(url) ?? [];
		return talkTo(decodeURIComponent(agent), at ? { at: Number(at) } : {});
	}
	// a task's report, in the Progress app (E.4, 3.7)
	if (url.startsWith("#task/")) return void openApp("progress", { task: decodeURIComponent(url.slice("#task/".length)), agent: null });
	if (url.startsWith("#asset/") || /^file:\/\//i.test(url)) return openFile(url, fileAddress(from ?? "#card/none", url));
	if (url.startsWith("#card/") || url.startsWith("#app/")) {
		// an app or a card opened on something is its own window (D.10); what it is opened on may hold slashes
		if (url.includes("?open=")) return void openWindow(url);
		// a value or a control under a card or app opens the inspector on it
		const whole = /^#(card|app)\/[^/]+/.exec(url)?.[0] ?? url;
		if (whole !== url) return void openApp("inspector", { subject: whole });
		return void openWindow(whole);
	}
	notice(`${url} does not point at anything this deck can open`);
}

async function openFile(url: string, address: string) {
	if (kindOf(url) === "picture") return void setOverlay({ kind: "picture", title: fileName(url), address });
	const openers = await call("app.openers", { url }).catch(() => []);
	if (openers.length) return void openWindow(url);
	window.open(address, "_blank", "noopener");
}

// what an app asks to have opened (a link in a chat, a source in a report) opens as a link on the canvas does
document.addEventListener(OPEN, (event) => {
	const url = (event as CustomEvent<{ url?: unknown }>).detail?.url;
	if (typeof url !== "string") return;
	event.preventDefault();
	void openUrl(url);
});

/**
 * Opens an agent's chat (3.6): beside its face, in the Agents app's layer. With no agent named it
 * is the one spoken to last; `toggle` closes the chat when it is open (the key that opens it), and
 * `at` shows a message found by search. Where the layer is switched off the same chat opens in
 * the Agents app's window instead. With no agent to talk to, a new one is offered.
 */
export function talkTo(agent?: string, how: { at?: number; toggle?: boolean } = {}) {
	void (async () => {
		const taken = await runLayer("agents", "talk", { ...(agent ? { agent } : {}), ...how });
		if (taken === true || taken === null) return;
		// no layer to open it in: the Agents app, on that agent
		const known = agent ?? deck.workspace.composer.agent?.replace(/^#agent\//, "") ?? deck.agents.find((one) => one.id !== "narrator")?.id;
		if (known && taken === undefined) await openApp("agents", { agent: `#agent/${known}`, view: "chat" });
		else newAgent();
	})();
}

/** Asks which runtime a new agent runs on (3.10): under the plus of the agents' layer, or in the Agents app where that layer is switched off. */
export function newAgent() {
	void (async () => {
		if ((await runLayer("agents", "add")) === undefined) await openApp("agents", { view: "new" });
	})();
}

// A chat asked for from an app or another screen is the Agents layer's to open. With that layer
// switched off it opens in the Agents app's window, so a link to an agent always leads somewhere.
chatAsked.add((agent) => {
	if (layersShown(deck.apps, deck.settings.layers).some((app) => app.name === "agents")) return;
	void openApp("agents", { agent, view: "chat" });
	// no chat is open over the canvas, so the workspace does not say one is: asking again is a change again
	void call("workspace.update", { set: { composer: { agent, open: false } } }).catch(() => undefined);
});

/** The canvas whose title is being typed over in its top row: Rename starts it, and so does a canvas just made. Only that canvas's row shows the field. */
export const [renaming, setRenaming] = createSignal<string | null>(null);

/**
 * Makes a canvas and goes into it, with its title field open to type its name over "Untitled
 * canvas" (3.16). `group` is the Home group its tile goes in; left out, the core puts it in "New".
 * A canvas given a title already (the first run, the launcher) is not asked again.
 */
export async function newCanvas(title = "Untitled canvas", group?: string) {
	const made = await attempt(call("canvas.create", { title, ...(group ? { group } : {}) }));
	if (made) {
		showDesktop(made.name);
		if (title === "Untitled canvas") setRenaming(made.name);
	}
	return made;
}

/** Gives a canvas another title; its name and every URL stay (canvas.rename). */
export function renameCanvas(canvas: string, title: string) {
	const now = deck.canvases.find((one) => one.name === canvas)?.title ?? canvas;
	if (title.trim() && title.trim() !== now) void attempt(call("canvas.rename", { canvas, title: title.trim() }));
}

/**
 * Moves a canvas to the trash, where it waits 30 days: nothing is asked first, and a notice offers
 * Undo, which brings it back with its tile where it stood (canvas.untrash). From inside it, Home
 * comes forward.
 */
export async function trashCanvas(canvas: string) {
	const title = deck.canvases.find((one) => one.name === canvas)?.title ?? canvas;
	if (desktopName() === canvas) showDesktop(HOME);
	try {
		await call("canvas.remove", { canvas });
	} catch (error) {
		return notice(said(error));
	}
	notice(`Moved ${title} to the trash`, "info", { label: "Undo", run: () => void attempt(call("canvas.untrash", { canvas })) });
}

export async function newCard(title = "Untitled card") {
	const made = await attempt(call("card.create", { title }));
	if (made) void openWindow(made.url);
	return made;
}

export function toggleTheme() {
	const next = deck.theme === "dark" ? "light" : "dark";
	void attempt(call("settings.update", { set: { theme: next } }));
}

export const goHome = () => showDesktop(HOME);

/** What cards and apps mounted by this page need from it (docs/HOSTS.md, "What the shell must provide"). */
export const hostDeps: HostDeps = {
	call: (name, args, caller) => tab.call(name, args, caller),
	fileUrl: fileAddress,
	theme: () => deck.theme,
	accent: () => deck.settings.accent ?? null,
	// the workspace an app hears of is the one this tab shows
	hear: (names, fn, about) => hearOn(socket)(names, (name, data) => fn(name, name === "workspace.changed" ? ({ ...(data as object), workspace: tab.own((data as { workspace: object }).workspace) } as never) : data), about),
	desk,
	async card(url) {
		const read = await call("card.read", { url });
		return { manifest: read.manifest as never, state: (read.state ?? {}) as never, version: (read as { codeVersion?: string }).codeVersion ?? read.version ?? "" };
	},
	async app(url) {
		const name = decodeURIComponent(url.replace(/^#app\//, ""));
		const found = (await call("app.list", {})).find((app) => app.name === name);
		if (!found) throw new Error(`There is no app called ${name}`);
		return found;
	},
	open: (href, from) => void openUrl(href, from),
	exposed: (url, exposure) => void socket.call("exposure.report", { url, exposure }).catch(() => undefined),
	started: (url, version, ok, error) => void socket.call("card.started", { url, version, ok, ...(error ? { error } : {}) }).catch(() => undefined),
	goBack: (url) =>
		void (async () => {
			try {
				const history = await call("card.history", { url, kind: "code", limit: 2 });
				const before = history[1];
				if (!before) return notice("This is the card's first version: there is none to go back to");
				await call("card.restore", { url, version: before.version, include: ["code"] });
			} catch (error) {
				notice(said(error));
			}
		})(),
	tellAgent: (url, error) =>
		void (async () => {
			try {
				const history = await call("card.history", { url, kind: "code", limit: 5 });
				const agent = history.map((revision) => revision.caller).find((caller) => caller.kind === "agent")?.id ?? deck.agents.find((a) => a.id !== "narrator")?.id;
				if (!agent) return notice("No agent has worked on this card. Make one, then tell it.");
				await call("agent.send", { agent, message: `The card ${url} failed to start with this error:\n\n${error}\n\nPlease fix it.`, subject: url });
				talkTo(agent);
			} catch (failed) {
				notice(said(failed));
			}
		})(),
};
