// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import type { Bridge } from "./face.ts";
import { fakeBridges, fakeCore } from "./testing.ts";

/** A bridge as the canvas page would make it for an app. */
const madeByPage = (): Bridge => fakeBridges().make("#app/notes", { width: 420, height: 560 }, fakeCore().deps, { open: "inbox" }).bridge;

const page = window as unknown as { zimmo?: Bridge & { ready?: Promise<Bridge> } };

/** Runs /zimmo.js in this page, as a script tag would. */
async function loadScript(): Promise<void> {
	vi.resetModules();
	await import("./app.ts");
}

/** Makes this page look like one shown in an iframe of a page of the same origin. */
function insideFrame(): HTMLElement {
	const frame = document.createElement("div");
	vi.spyOn(window, "parent", "get").mockReturnValue({} as Window);
	Object.defineProperty(window, "frameElement", { configurable: true, get: () => frame });
	return frame;
}

afterEach(() => {
	vi.restoreAllMocks();
	Reflect.deleteProperty(window, "zimmo");
	Reflect.deleteProperty(window, "frameElement");
});

test("a bridge already on the window is kept, and zimmo.ready resolves to it", async () => {
	const bridge = madeByPage();
	page.zimmo = bridge;
	await loadScript();
	expect(page.zimmo).toBe(bridge);
	expect(await page.zimmo!.ready).toBe(bridge);
});

test("in the canvas it asks the page by an event on its iframe and has the bridge before any other script runs", async () => {
	const bridge = madeByPage();
	const frame = insideFrame();
	frame.addEventListener("zimmo-wanted", () => (page.zimmo = bridge));
	await loadScript();
	expect(page.zimmo).toBe(bridge);
	expect(page.zimmo!.state.get("open")).toBe("inbox");
	expect(await page.zimmo!.ready).toBe(bridge);
});

test("a page that sets the bridge later is waited for: zimmo.ready resolves when it arrives", async () => {
	insideFrame();
	await loadScript();
	const waiting = page.zimmo!.ready!;
	let arrived: Bridge | undefined;
	void waiting.then((bridge) => (arrived = bridge));
	await Promise.resolve();
	expect(arrived).toBeUndefined();

	const bridge = madeByPage();
	page.zimmo = bridge;
	expect(await waiting).toBe(bridge);
	expect(page.zimmo).toBe(bridge);
	expect(await page.zimmo.ready).toBe(bridge);
});

test("something that is not a bridge set on the window is not taken for one", async () => {
	insideFrame();
	await loadScript();
	const before = page.zimmo;
	// Nobody gives this page a bridge, so in the end it tries alone and finds it is not an app's page.
	before!.ready!.catch(() => undefined);
	(page as { zimmo?: unknown }).zimmo = { hello: true };
	expect(page.zimmo).toBe(before);
});
