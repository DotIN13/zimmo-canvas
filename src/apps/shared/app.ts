// How a built-in app starts: it waits for the bridge that /zimmo.js puts on the window, keeps the
// page in the theme the bridge names, and from then on uses only the bridge. The same page runs in
// a window of the canvas and in a plain browser tab.

import { switchTheme } from "../../look/theme.ts";
import type { Answer, Args, CallName } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";

declare global {
	interface Window {
		zimmo?: (Bridge & { ready: Promise<Bridge> }) | { ready: Promise<Bridge> };
	}
}

export type { Bridge };
/** Any API call as this app, as the bridge makes it. */
export type Call = <N extends CallName>(name: N, args: Args<N>) => Promise<Answer<N>>;

/** The bridge, once it is there, with the page following its theme. */
export async function startApp(): Promise<Bridge> {
	const waiting = window.zimmo;
	if (!waiting) throw new Error("This page needs /zimmo.js: load it before the app's own script.");
	const zimmo = await waiting.ready;
	document.documentElement.dataset.theme = zimmo.view.theme;
	// a change of theme switches at once, as the canvas around the window does
	zimmo.on("view", (_view, changed) => {
		if (changed.includes("theme") && document.documentElement.dataset.theme !== zimmo.view.theme) switchTheme(document, () => (document.documentElement.dataset.theme = zimmo.view.theme));
	});
	return zimmo;
}

/** A value of the app's own state as words, or "" when it is not set. */
export function stateText(zimmo: Bridge, key: string): string {
	const value = zimmo.state.get(key);
	return typeof value === "string" ? value : "";
}

/** What went wrong, in the words the core or the browser gave. */
export function said(error: unknown): string {
	if (error instanceof Error) return error.message || error.name;
	if (typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string") return (error as { message: string }).message;
	return String(error);
}

/**
 * Opens what a URL points at. The page that holds this app does it, as for a link on a canvas
 * (`openUrl` in canvas/core/actions.ts): an item is flown to, a file opens in its app, a picture is
 * shown over the desktop. With nothing holding the app (a plain tab) it is asked of the core by the
 * URL's kind, and the page that shows the deck follows.
 */
export async function openUrl(zimmo: Bridge, url: string): Promise<void> {
	if (window.frameElement?.dispatchEvent(new CustomEvent("zimmo-open", { detail: { url }, bubbles: true, composed: true, cancelable: true })) === false) return;
	if (/^(https?:|mailto:)/i.test(url)) return void window.open(url, "_blank", "noopener");
	const canvas = /^#canvas\/([^/]+)/.exec(url) ?? /^#item\/([^/]+)\//.exec(url);
	if (canvas) return void (await zimmo.call("desktop.show", { canvas: decodeURIComponent(canvas[1]!) }));
	if (url.startsWith("#agent/")) return void (await zimmo.call("workspace.update", { set: { composer: { agent: url.replace(/\?.*$/, ""), open: true } } }));
	// a task's report, in the Progress app
	if (url.startsWith("#task/")) return openApp(zimmo, "progress", { task: decodeURIComponent(url.slice("#task/".length)), agent: null });
	if (url.startsWith("#asset/")) return void window.open(zimmo.file(url), "_blank", "noopener");
	// A state value or a control of a card opens the card itself.
	const whole = /^#(?:card|app)\/[^/]+/.exec(url);
	if (whole) await zimmo.call("window.open", { url: whole[0] });
}

/** The id in an agent's URL: "#agent/7f3c" is "7f3c". */
/**
 * Opens this app on a file where the app is now (D.10), or on nothing with null: on a canvas the
 * item becomes that instance, in a window the window does. Preview and Documents both open what
 * is picked in their lists this way. Nothing holds a page in a plain tab: `otherwise` runs then,
 * and by default the instance opens in a window.
 */
export function openHere(zimmo: Bridge, open: string | null, otherwise?: () => void): void {
	const taken = window.frameElement?.dispatchEvent(new CustomEvent("zimmo-open-here", { detail: { open }, bubbles: true, cancelable: true })) === false;
	if (taken) return;
	if (otherwise) otherwise();
	else void zimmo.call("window.open", { url: open ?? zimmo.self }).catch(() => undefined);
}

/** Opens an app's window on what its state names: Settings on its Accounts page is
 * `openApp(zimmo, "settings", { view: "accounts" })`. The keys are set first, so the app reads
 * them as it starts, and hears them when it is already open; a key given as null is taken away,
 * which tells the app nothing is chosen there. */
export async function openApp(zimmo: Bridge, name: string, state: Record<string, string | null> = {}): Promise<void> {
	const url = `#app/${name}`;
	for (const [key, value] of Object.entries(state)) await (value === null ? zimmo.call("state.delete", { url, key }) : zimmo.call("state.set", { url, key, value }));
	await zimmo.call("window.open", { url });
}

/** A file's URL from the deck path it is listed under: "assets/papers/a.pdf" is "#asset/papers/a.pdf"; a file:/// URL is itself. */
export function fileUrl(path: string): string {
	if (path.startsWith("file://")) return path;
	return `#asset/${path.replace(/^assets\//, "").split("/").map(encodeURIComponent).join("/")}`;
}

export const agentId = (url: string): string => url.replace(/^#agent\//, "");
