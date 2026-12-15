// What an app's page loads as /zimmo.js (spec D.2). It is built as a bundle of its own and exports
// nothing: it sets `window.zimmo`.
//
// Inside the canvas the page that holds the app's iframe makes the bridge and sets it on this
// window; this script asks for it, waits if it must, and sets `zimmo.ready`. Opened in a plain
// browser tab there is no such page, so it makes the same bridge itself over a WebSocket of its own
// and the app runs the same.
//
//   <script src="/zimmo.js"></script>
//   <script type="module"> await zimmo.ready; zimmo.state.get("plan") … </script>

import type { Caller, Json } from "../api/gen/api.ts";
import { fileAddress, selfOfLocation } from "./addresses.ts";
import { BridgeError, instanceUrl, makeBridge, messageOf, retryWaitingState, waitingStateRead } from "./bridge.ts";
import type { Bridge, BridgeDeps } from "./face.ts";
import { makeReporter } from "./report.ts";
import { hearOn, openSocket } from "./socket.ts";
import { guardPinch } from "./pinch.ts";
import { readState } from "./state.ts";

/** The event this script sends to its iframe element, which the page answers by setting the bridge at once (app-host.ts). */
const WANTED = "zimmo-wanted";

type ReadyBridge = Bridge & { ready: Promise<Bridge> };
/** `window.zimmo` until the bridge is there: only something to wait on. */
type Waiting = { ready: Promise<Bridge> };

const page = window as unknown as { zimmo?: ReadyBridge | Waiting };

function start(): void {
	const already = page.zimmo;
	if (isBridge(already)) return void markReady(already);

	let arrived!: (bridge: Bridge) => void;
	let failed!: (error: unknown) => void;
	const ready = new Promise<Bridge>((resolve, reject) => {
		arrived = resolve;
		failed = reject;
	});
	let current: ReadyBridge | Waiting = { ready };
	const take = (bridge: Bridge) => {
		current = markReady(bridge);
		arrived(bridge);
	};
	// The page gives the bridge by setting `iframe.contentWindow.zimmo`; this is where it lands.
	Object.defineProperty(window, "zimmo", {
		configurable: true,
		enumerable: true,
		get: () => current,
		set: (given: unknown) => {
			if (isBridge(given)) take(given);
		},
	});

	const frame = frameOfPage();
	if (frame) {
		// framed in ZimmoCanvas, a pinch must not zoom the whole page round it; in a tab of its own it may
		guardPinch(window);
		frame.dispatchEvent(new CustomEvent(WANTED));
		if (isBridge(current)) return;
		// A page that sets the bridge only once the iframe has loaded: wait for that, then go alone.
		const alone = () => setTimeout(() => (isBridge(current) ? undefined : standalone().then(take, failed)), 0);
		if (document.readyState === "complete") alone();
		else window.addEventListener("load", alone, { once: true });
		return;
	}
	standalone().then(take, failed);
}

/** The bridge over this page's own WebSocket: what the canvas page would have made, with the tab as its view. */
async function standalone(): Promise<Bridge> {
	const self = selfOfLocation(location.pathname);
	if (!self) throw new BridgeError("not-found", "This page is not an app of the deck: its address is not under /app/.");

	let accent: string | null = null;
	const socket = openSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
	const dark = window.matchMedia("(prefers-color-scheme: dark)");
	const deps: BridgeDeps = {
		call: (name, args, caller) => socket.call(name, args, caller),
		fileUrl: fileAddress,
		theme: () => (dark.matches ? "dark" : "light"),
		accent: () => accent,
		// a tab of its own has no canvas behind it, so no desk; the core's events it hears on its own connection
		hear: hearOn(socket),
	};
	const callAsApp = (name: string, args: unknown) => socket.call(name, args, { kind: "app", url: self });
	// a tab of an app opened on something says so in its address: /app/preview/?open=%23asset%2Fa.pdf (D.10)
	const open = new URLSearchParams(location.search).get("open");
	const instance = instanceUrl(self, open);

	await Promise.all([socket.up, waitingStateRead()]);
	// the person's accent colour (3.13), read once: a tab of its own hears no settings
	accent = ((await socket.call("settings.read", {}, { kind: "app", url: self }).catch(() => ({}))) as { accent?: string | null }).accent ?? null;
	const state = await readState(callAsApp, self);
	const instanceState = open ? await readState(callAsApp, instance) : {};

	const reporter = makeReporter(
		() => control.exposure(),
		(exposure) => void callAsApp("exposure.report", { url: instance, exposure }).catch(() => undefined),
	);
	const { bridge, control } = makeBridge(self, { width: window.innerWidth, height: window.innerHeight, exposureChanged: () => reporter.changed() }, deps, state, open ? { url: instance, state: instanceState } : undefined);
	reporter.changed();

	// The tab is the view: its size, the system's theme, and whether it is in front.
	const seen = () => document.visibilityState === "visible";
	control.setView({ awake: seen(), active: seen() });
	const stop = new AbortController();
	window.addEventListener("resize", () => control.setView({ width: window.innerWidth, height: window.innerHeight }), { signal: stop.signal });
	document.addEventListener("visibilitychange", () => control.setView({ awake: seen(), active: seen() }), { signal: stop.signal });
	dark.addEventListener("change", () => control.setView({ theme: deps.theme() }), { signal: stop.signal });

	socket.on("state.changed", (data) => {
		const event = data as { url?: string; keys?: string[]; state?: Record<string, Json>; caller?: Caller };
		if (event.url === self) control.stateChanged(event.keys ?? [], event.state ?? {}, event.caller ?? { kind: "core" });
		else if (open && event.url === instance) control.instanceChanged(event.keys ?? [], event.state ?? {}, event.caller ?? { kind: "core" });
	});
	socket.on("open.changed", (data) => {
		const event = data as { url?: string; version?: string; caller?: Caller };
		if (open && event.url === open) control.openChanged(event.version ?? "", event.caller ?? { kind: "core" });
	});
	socket.on("control.request", (data) => {
		const event = data as { request?: string; url?: string; control?: string; args?: Record<string, Json>; caller?: Caller; page?: number };
		// only the page the core asked runs it, as in a window; others showing the same instance leave it
		if (event.url !== instance || !event.request || !event.control || (event.page !== undefined && event.page !== socket.page())) return;
		// control.done is the person's call (the tab's own connection), as the canvas page makes it
		const done = (answer: { ok: boolean; value?: Json; error?: string }) => void socket.call("control.done", { request: event.request, ...answer }).catch(() => undefined);
		control.runControl(event.control, event.args ?? {}, () => undefined, event.caller).then(
			(value) => done({ ok: true, value }),
			(error) => done({ ok: false, error: messageOf(error) }),
		);
	});
	socket.onBack(() => retryWaitingState());

	window.addEventListener(
		"pagehide",
		() => {
			stop.abort();
			reporter.stop();
			control.dispose();
			socket.close();
		},
		{ once: true },
	);
	return bridge;
}

/** The iframe this page is shown in, when the page around it is of the same origin; null in a tab of its own. */
function frameOfPage(): Element | null {
	try {
		return window.parent !== window ? window.frameElement : null;
	} catch {
		return null;
	}
}

function isBridge(value: unknown): value is Bridge {
	return typeof value === "object" && value !== null && typeof (value as Bridge).self === "string" && typeof (value as Bridge).call === "function";
}

function markReady(bridge: Bridge): ReadyBridge {
	if (!("ready" in bridge)) Object.defineProperty(bridge, "ready", { value: Promise.resolve(bridge), configurable: true });
	return bridge as ReadyBridge;
}

start();
