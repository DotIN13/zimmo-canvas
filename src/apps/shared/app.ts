// How a built-in app starts: it waits for the bridge that /zimmo.js puts on the window, keeps the
// page in the theme the bridge names, and from then on uses only the bridge. The same page runs in
// a window of the canvas and in a plain browser tab.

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
	const follow = () => (document.documentElement.dataset.theme = zimmo.view.theme);
	follow();
	zimmo.on("view", (_view, changed) => {
		if (changed.includes("theme")) follow();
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
 * Opens what a URL points at, by its kind: a canvas becomes the desktop in front, an item's canvas
 * does too, a card or app opens in a window, an agent gets the composer, and a web address opens
 * in the browser.
 */
export async function openUrl(zimmo: Bridge, url: string): Promise<void> {
	if (/^(https?:|mailto:)/i.test(url)) return void window.open(url, "_blank", "noopener");
	const canvas = /^#canvas\/([^/]+)/.exec(url) ?? /^#item\/([^/]+)\//.exec(url);
	if (canvas) return void (await zimmo.call("desktop.show", { canvas: decodeURIComponent(canvas[1]!) }));
	if (url.startsWith("#agent/")) return void (await zimmo.call("workspace.update", { set: { composer: { agent: url, open: true } } }));
	// A state value or a control of a card opens the card itself.
	const whole = /^#(?:card|app)\/[^/]+/.exec(url);
	if (whole) await zimmo.call("window.open", { url: whole[0] });
}

/** The id in an agent's URL: "#agent/7f3c" is "7f3c". */
export const agentId = (url: string): string => url.replace(/^#agent\//, "");
