// An app on the page: a same-origin iframe on the app's address (/app/<name>/), with the bridge
// set on its window (spec D.2). The same function mounts an app on a canvas and in a window.
//
// The bridge reaches the app's page in two ways, whichever comes first: the page's /zimmo.js asks
// for it by an event on the iframe element and gets it at once, before any of the app's own code
// runs; and when the iframe has loaded it is set anyway, for a page that never loaded /zimmo.js.
// Each page the iframe shows gets a bridge of its own, started with the state as it was.
//
// A server app is started by the core at the first request for it. Until the core says it runs,
// a starting word shows; if it fails, the error shows with a button that restarts it.

import type { Json, Url } from "../api/gen/api.ts";
import { BridgeError, instanceOpen, instanceSelf, makeBridge, messageOf, waitingStateRead, type BridgeHost } from "./bridge.ts";
import type { Bridge, BridgeControl, BridgeDeps, View } from "./face.ts";
import { makeReporter } from "./report.ts";
import { readState } from "./state.ts";
import { makeChrome, WORDS } from "./chrome.ts";
import type { MountApp, Mounted } from "./host-face.ts";
import { playsAloud } from "./playing.ts";

/** The event an app's /zimmo.js sends to its iframe element to get the bridge at once (app.ts). */
export const WANTED = "zimmo-wanted";

/**
 * The event an app sends to its iframe element to be opened on another file, or on nothing,
 * in the same place (D.10; detail { open }): the library of Preview opening a PDF where it is, as Documents does. It bubbles to
 * what holds the app, which takes it (preventDefault) by putting the instance's URL on the canvas
 * item or the window; an app nobody holds (a plain tab) opens a window instead.
 */
export const OPEN_HERE = "zimmo-open-here";

/**
 * The event an app sends to its iframe element to have a URL opened by the page that holds it
 * (detail { url }), as a link on a canvas is: only that page has the camera that flies to an item
 * and shows a picture over the desktop. The page takes it with preventDefault.
 */
export const OPEN = "zimmo-open";

/** What mounting an app needs of the browser, so a test can stand in for each. */
export interface AppParts {
	makeBridge(self: Url, host: BridgeHost, deps: BridgeDeps, state: Record<string, Json>, instance?: { url: Url; state: Record<string, Json> }): { bridge: Bridge; control: BridgeControl };
	/** The iframe an app is shown in. */
	makeFrame(): HTMLIFrameElement;
	/** Resolves once state changes left waiting by an earlier visit are read. */
	stateRead(): Promise<void>;
	/** The page the iframe shows now: its window and its document, or null while it shows none of the app's. */
	pageOf(iframe: HTMLIFrameElement): { window: { zimmo?: unknown }; document: object } | null;
	/** The first request for a server app, which makes the core start it. */
	wake(address: string): void;
	/** How often the core is asked whether a starting app runs yet: the first wait, the longest, and when to give up, in milliseconds. */
	ask: { first: number; longest: number; giveUp: number };
}

export function mountAppWith(parts: AppParts): MountApp {
	return (element, url, deps, how = {}) => {
		// an app opened on something (D.10): the app is `self`, the window's URL is the instance's
		const self = instanceSelf(url);
		const open = instanceOpen(url);
		const name = self.replace(/^#app\//, "");
		const caller = { kind: "app" as const, url: self };
		// The app's folder: where its index.html is served, without the file's name; an instance says what it is opened on.
		const folder = new URL(deps.fileUrl(self, "index.html"), document.baseURI).href.replace(/index\.html$/, "");
		const address = how.page ? `${folder}${how.page}` : open ? `${folder}?open=${encodeURIComponent(open)}` : folder;

		const frame = document.createElement("div");
		frame.className = "zimmo-app";
		frame.style.cssText = "position:relative;width:100%;height:100%";
		const iframe = parts.makeFrame();
		// a layer's page is see-through: what it leaves undrawn shows the canvas under it
		iframe.style.cssText = `display:block;width:100%;height:100%;border:0;visibility:hidden${how.layer ? ";background:transparent" : ""}`;
		iframe.title = name;
		frame.append(iframe);
		element.append(frame);

		const view: View = { theme: deps.theme(), accent: deps.accent(), scale: 1, width: 0, height: 0, active: false, awake: true };
		const chrome = makeChrome(frame, view.theme);
		/** The bridge of the page the iframe shows now. */
		let current: { bridge: Bridge; control: BridgeControl; document: object } | undefined;
		/** The app's state while no page holds it, and the instance's own. */
		let state: Record<string, Json> | undefined;
		let instanceState: Record<string, Json> = {};
		let title = name;
		let turn = 0;
		let disposed = false;

		let settleFirst!: (result: { ok: boolean; error?: string }) => void;
		const started = new Promise<{ ok: boolean; error?: string }>((resolve) => (settleFirst = resolve));

		const reporter = makeReporter(
			() => {
				if (!current) return undefined;
				const exposure = current.control.exposure();
				return exposure.title === undefined ? { ...exposure, title } : exposure;
			},
			(exposure) => deps.exposed(url, exposure),
		);

		/** Sets the bridge on the window of the page the iframe shows, making a new one for a new page. */
		const give = () => {
			const page = disposed || !state ? null : parts.pageOf(iframe);
			if (!page || current?.document === page.document) return;
			// A new page in the iframe: the bridge of the page before ends, and this one starts with the state as it was.
			const kept = current ? current.bridge.state.all() : state!;
			const keptInstance = current ? current.bridge.instance.state.all() : instanceState;
			current?.control.dispose();
			if (!view.width) view.width = frame.clientWidth;
			if (!view.height) view.height = frame.clientHeight;
			const made = parts.makeBridge(self, { width: view.width, height: view.height, exposureChanged: () => reporter.changed(), ...(how.layer ? { layer: how.layer } : {}) }, deps, kept, open ? { url, state: keptInstance } : undefined);
			made.control.setView({ theme: view.theme, active: view.active, awake: view.awake });
			current = { ...made, document: page.document };
			page.window.zimmo = made.bridge;
			reporter.changed();
		};
		const onLoad = () => {
			give();
			if (!current) return;
			chrome.clearPanel();
			iframe.style.visibility = "";
			settleFirst({ ok: true });
		};
		iframe.addEventListener(WANTED, give);
		iframe.addEventListener("load", onLoad);

		/** Looks at the app as the core lists it, waits for a server app to run, then loads its page. */
		const begin = async (): Promise<void> => {
			const mine = ++turn;
			const stale = () => disposed || mine !== turn;
			try {
				await parts.stateRead();
				const info = await deps.app(self);
				if (stale()) return;
				title = info.title || name;
				iframe.title = title;
				if (info.kind === "server" && info.status !== "running") {
					let now: { status?: string; error?: string } = info;
					if (info.status !== "failed") {
						chrome.showStarting(WORDS.appStarting(title));
						parts.wake(address);
						now = await untilSettled(stale);
						if (stale()) return;
					}
					if (now.status !== "running") return failed(now.error || WORDS.appSlow);
				}
				if (!current) state = await readState((callName, args) => deps.call(callName, args, caller), self);
				if (!current && open) instanceState = await readState((callName, args) => deps.call(callName, args, caller), url);
				if (stale()) return;
				iframe.src = address;
			} catch (error) {
				if (!stale()) failed(messageOf(error));
			}
		};

		/** Asks the core again and again, a little less often each time, until the app runs or has failed. */
		const untilSettled = async (stale: () => boolean): Promise<{ status?: string; error?: string }> => {
			let wait = parts.ask.first;
			let waited = 0;
			for (;;) {
				await new Promise((resolve) => setTimeout(resolve, wait));
				waited += wait;
				if (stale()) return { status: "stopped" };
				const info = await deps.app(self);
				if (info.status === "running" || info.status === "failed") return info;
				if (waited >= parts.ask.giveUp) return { status: "failed", error: WORDS.appSlow };
				wait = Math.min(wait * 1.5, parts.ask.longest);
			}
		};

		const failed = (error: string) => {
			iframe.style.visibility = "hidden";
			chrome.showFailure({ title: WORDS.appFailed(title), error, actions: [{ label: WORDS.restart, main: true, press: restart }] });
			settleFirst({ ok: false, error });
		};

		const restart = () => {
			chrome.showStarting(WORDS.appStarting(title));
			deps.call("app.restart", { app: name }, caller).then(
				() => void begin(),
				(error: unknown) => (disposed ? undefined : failed(messageOf(error))),
			);
		};

		void begin();

		const mounted: Mounted = {
			url,
			element,
			started,
			setView(patch) {
				for (const key of Object.keys(patch) as (keyof View)[]) if (patch[key] !== undefined) (view as unknown as Record<string, unknown>)[key] = patch[key];
				chrome.setTheme(view.theme);
				current?.control.setView(patch);
			},
			// An app has no parts the page loads piece by piece: a change to it loads its page again.
			refresh: () => void begin(),
			restyle: () => undefined,
			stateChanged(keys, after, changer, about) {
				// a change heard under the instance's URL is its own state's; under the app's, the app's (D.12)
				if (open && about === url) {
					if (current) current.control.instanceChanged(keys, after, changer);
					else instanceState = after;
					return;
				}
				if (current) current.control.stateChanged(keys, after, changer);
				else if (state) state = after;
			},
			openChanged(version, changer) {
				current?.control.openChanged(version, changer);
			},
			async runControl(controlName, args, report, asker) {
				if (!current) await started;
				if (!current) throw new BridgeError("not-found", "This app is not running, so it has no controls to run.");
				return current.control.runControl(controlName, args, report, asker);
			},
			holdsFocus: () => document.activeElement === iframe,
			busy() {
				try {
					return document.activeElement === iframe || playsAloud(iframe.contentDocument);
				} catch {
					return false;
				}
			},
			dispose() {
				if (disposed) return;
				disposed = true;
				turn++;
				iframe.removeEventListener(WANTED, give);
				iframe.removeEventListener("load", onLoad);
				reporter.stop();
				current?.control.dispose();
				current = undefined;
				chrome.dispose();
				frame.remove();
				settleFirst({ ok: false, error: "The app was taken down before it started." });
			},
		};
		return mounted;
	};
}

export const mountApp: MountApp = mountAppWith({
	makeBridge,
	makeFrame: () => document.createElement("iframe"),
	stateRead: waitingStateRead,
	pageOf(iframe) {
		try {
			const page = iframe.contentWindow;
			const shown = iframe.contentDocument;
			// Before its first page arrives an iframe shows an empty one, which is not the app's.
			if (!page || !shown || page.location.href === "about:blank") return null;
			return { window: page as unknown as { zimmo?: unknown }, document: shown };
		} catch {
			return null;
		}
	},
	wake: (address) => void fetch(address, { cache: "no-store" }).catch(() => undefined),
	ask: { first: 300, longest: 2000, giveUp: 60_000 },
});
