// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mountAppWith, WANTED } from "./app-host.ts";
import { WORDS } from "./chrome.ts";
import type { Bridge } from "./face.ts";
import type { HostDeps } from "./host-face.ts";
import { fakeBridges, fakeCore } from "./testing.ts";

const APP = "#app/notes";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	document.body.replaceChildren();
});

/** A deck with one app, and a page that mounts it. `status` is what the core says of the app now. */
function desk(app: { kind: "static" | "server"; status?: string; error?: string }) {
	const core = fakeCore({ "exposure.read": () => ({ state: { open: "inbox" } }) });
	const bridges = fakeBridges();
	const log = { woken: [] as string[], exposed: [] as unknown[] };
	/** The page the iframe shows now; a test puts a new one here to stand for a navigation. */
	const shown: { page: { window: { zimmo?: Bridge }; document: object } | null } = { page: null };
	const deps = {
		...core.deps,
		card: () => Promise.reject(new Error("not a card")),
		app: async () => ({ name: "notes", title: "Notes", ...app }),
		open: () => undefined,
		exposed: (_url: string, exposure: unknown) => void log.exposed.push(exposure),
		started: () => undefined,
		goBack: () => undefined,
		tellAgent: () => undefined,
	} satisfies HostDeps;
	// An element that stands for the iframe: the test page loads no pages, and the tests say when one has loaded.
	const iframe = document.createElement("test-frame") as unknown as HTMLIFrameElement;
	const mount = mountAppWith({
		makeBridge: bridges.make,
		makeFrame: () => iframe,
		stateRead: () => Promise.resolve(),
		pageOf: () => shown.page,
		wake: (address) => void log.woken.push(address),
		ask: { first: 300, longest: 2000, giveUp: 5000 },
	});
	const element = document.createElement("div");
	document.body.append(element);
	const mounted = mount(element, APP, deps);
	return {
		app,
		core,
		log,
		shown,
		element,
		mounted,
		iframe,
		chrome: () => element.querySelector<HTMLElement>(".zimmo-host-chrome")?.shadowRoot ?? null,
		/** The iframe shows a page of the app. */
		navigate() {
			shown.page = { window: {}, document: {} };
			return shown.page;
		},
	};
}

test("a static app is an iframe on its address, and its page gets the bridge the moment /zimmo.js asks", async () => {
	const page = desk({ kind: "static" });
	await vi.advanceTimersByTimeAsync(0);
	expect(page.iframe.src).toBe(new URL("/app/notes/", document.baseURI).href);
	expect(page.iframe.title).toBe("Notes");

	const shown = page.navigate();
	page.iframe.dispatchEvent(new CustomEvent(WANTED));
	const bridge = shown.window.zimmo!;
	expect(bridge.self).toBe(APP);
	expect("root" in bridge).toBe(false);
	// Its state was read before its page loaded.
	expect(bridge.state.get("open")).toBe("inbox");

	page.iframe.dispatchEvent(new Event("load"));
	expect(await page.mounted.started).toEqual({ ok: true });
	expect(shown.window.zimmo).toBe(bridge);
	expect(page.iframe.style.visibility).toBe("");
});

test("a page that never loaded /zimmo.js still gets the bridge when it has loaded", async () => {
	const page = desk({ kind: "static" });
	await vi.advanceTimersByTimeAsync(0);
	const shown = page.navigate();
	page.iframe.dispatchEvent(new Event("load"));
	expect(shown.window.zimmo?.self).toBe(APP);
});

test("each page the iframe shows gets a bridge of its own, started with the state as it was", async () => {
	const page = desk({ kind: "static" });
	await vi.advanceTimersByTimeAsync(0);
	const first = page.navigate();
	page.iframe.dispatchEvent(new CustomEvent(WANTED));
	void first.window.zimmo!.state.set("open", "archive");

	const second = page.navigate();
	page.iframe.dispatchEvent(new CustomEvent(WANTED));
	expect(second.window.zimmo).not.toBe(first.window.zimmo);
	expect(first.window.zimmo!.signal.aborted).toBe(true);
	expect(second.window.zimmo!.state.get("open")).toBe("archive");
});

test("the view, state changes and controls reach the app's page", async () => {
	const page = desk({ kind: "static" });
	page.mounted.setView({ width: 420, height: 560, theme: "dark" });
	await vi.advanceTimersByTimeAsync(0);
	const shown = page.navigate();
	page.iframe.dispatchEvent(new Event("load"));
	const bridge = shown.window.zimmo!;
	expect(bridge.view).toMatchObject({ width: 420, height: 560, theme: "dark" });

	const heard: string[][] = [];
	bridge.on("state", (keys) => heard.push(keys));
	page.mounted.stateChanged(["open"], { open: "sent" }, { kind: "person" });
	expect(heard).toEqual([["open"]]);

	bridge.expose({ controls: { clear: { label: "Clear", run: () => "cleared" } } });
	expect(await page.mounted.runControl("clear", {}, () => undefined)).toBe("cleared");
	await vi.advanceTimersByTimeAsync(100);
	expect(page.log.exposed.at(-1)).toMatchObject({ title: "Notes", state: { open: "sent" }, controls: { clear: { label: "Clear" } } });

	page.mounted.dispose();
	expect(bridge.signal.aborted).toBe(true);
	expect(page.element.children).toHaveLength(0);
});

test("a server app that is not running yet shows that it is starting, is woken, and loads once the core says it runs", async () => {
	const page = desk({ kind: "server", status: "stopped" });
	await vi.advanceTimersByTimeAsync(0);
	expect(page.chrome()!.querySelector(".starting")!.textContent).toBe(WORDS.appStarting("Notes"));
	expect(page.log.woken).toEqual([new URL("/app/notes/", document.baseURI).href]);
	expect(page.iframe.src).toBeUndefined();

	page.app.status = "starting";
	await vi.advanceTimersByTimeAsync(300);
	expect(page.iframe.src).toBeUndefined();

	page.app.status = "running";
	await vi.advanceTimersByTimeAsync(450);
	expect(page.iframe.src).toContain("/app/notes/");
	page.navigate();
	page.iframe.dispatchEvent(new Event("load"));
	expect(page.chrome()).toBeNull();
	expect(await page.mounted.started).toEqual({ ok: true });
});

test("a server app that failed shows the error and a button that restarts it", async () => {
	const page = desk({ kind: "server", status: "failed", error: "Cannot find module 'express'" });
	expect(await page.mounted.started).toEqual({ ok: false, error: "Cannot find module 'express'" });
	const panel = page.chrome()!;
	expect(panel.querySelector("h2")!.textContent).toBe(WORDS.appFailed("Notes"));
	expect(panel.querySelector("pre")!.textContent).toBe("Cannot find module 'express'");
	expect(page.iframe.style.visibility).toBe("hidden");

	const button = panel.querySelector("button")!;
	expect(button.textContent).toBe(WORDS.restart);
	page.app.status = "running";
	button.click();
	await vi.advanceTimersByTimeAsync(0);
	expect(page.core.named("app.restart")[0]).toMatchObject({ args: { app: "notes" }, caller: { kind: "app", url: APP } });
	expect(page.iframe.src).toContain("/app/notes/");
});

test("a server app that never comes up is given up on, in plain words", async () => {
	const page = desk({ kind: "server", status: "starting" });
	await vi.advanceTimersByTimeAsync(10_000);
	expect(await page.mounted.started).toEqual({ ok: false, error: WORDS.appSlow });
	expect(page.chrome()!.querySelector("pre")!.textContent).toBe(WORDS.appSlow);
});

test("taken down while it waits for its server, it stops asking", async () => {
	const page = desk({ kind: "server", status: "starting" });
	await vi.advanceTimersByTimeAsync(0);
	page.mounted.dispose();
	page.app.status = "running";
	await vi.advanceTimersByTimeAsync(5000);
	expect(page.iframe.src).toBeUndefined();
	expect(await page.mounted.started).toMatchObject({ ok: false });
});
