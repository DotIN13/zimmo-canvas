// An app opened on something (spec D.10, D.12): the bridge's instance, its own state beside the
// app's, which change each hears, and quiet sets.
import { describe, expect, test } from "vitest";
import { instanceOpen, instanceSelf, instanceUrl } from "./bridge.ts";
import { fakeBridges, fakeCore } from "./testing.ts";

const APP = "#app/preview";
const A = "#app/preview?open=%23asset/papers/a.pdf";
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("an instance", () => {
	test("its URL names the app and what it is opened on, with #, ?, & and % escaped", () => {
		expect(instanceUrl(APP, "#asset/papers/a.pdf")).toBe(A);
		expect(instanceOpen(A)).toBe("#asset/papers/a.pdf");
		expect(instanceSelf(A)).toBe(APP);
		expect(instanceUrl(APP, "file:///Users/me/a&b?.pdf")).toBe("#app/preview?open=file:///Users/me/a%26b%3F.pdf");
		expect(instanceOpen(instanceUrl(APP, "file:///Users/me/a&b?.pdf"))).toBe("file:///Users/me/a&b?.pdf");
		expect(instanceOpen(APP)).toBeNull();
		expect(instanceUrl(APP, null)).toBe(APP);
	});

	test("opened on a file, the bridge holds the instance's own state beside the app's", async () => {
		const core = fakeCore();
		const { bridge, control } = fakeBridges().make(APP, { width: 400, height: 300 }, core.deps, { tools: { pen: "#000" } }, { url: A, state: { page: 3 } });
		expect(bridge.self).toBe(APP);
		expect([bridge.instance.url, bridge.instance.open]).toEqual([A, "#asset/papers/a.pdf"]);
		expect(bridge.instance.state.get("page")).toBe(3);
		expect(bridge.state.get("page")).toBeUndefined();
		await bridge.instance.state.set("zoom", "width");
		await bridge.state.set("size", 18);
		const sets = core.named("state.set").map((c) => c.args as { url: string; key: string });
		expect(sets.map((s) => [s.url, s.key])).toEqual([
			[A, "zoom"],
			[APP, "size"],
		]);
		// each hears its own changes
		const heard: string[] = [];
		bridge.on("state", (keys) => heard.push(`app ${keys.join()}`));
		bridge.on("instance", (keys) => heard.push(`instance ${keys.join()}`));
		control.instanceChanged(["page"], { page: 4, zoom: "width" }, { kind: "person" });
		control.stateChanged(["size"], { size: 20, tools: { pen: "#000" } }, { kind: "person" });
		expect(heard).toEqual(["instance page", "app size"]);
		expect(bridge.instance.state.get("page")).toBe(4);
		expect(bridge.state.get("size")).toBe(20);
	});

	test("a quiet set says so to the core, and only that one", async () => {
		const core = fakeCore();
		const { bridge } = fakeBridges().make(APP, { width: 400, height: 300 }, core.deps, {}, { url: A, state: {} });
		await bridge.instance.state.set("page", 2, { quiet: true });
		await bridge.instance.state.set("side", "pages");
		await settle();
		const sets = core.named("state.set").map((c) => c.args as { key: string; quiet?: boolean });
		expect(sets.map((s) => [s.key, s.quiet === true])).toEqual([
			["page", true],
			["side", false],
		]);
	});

	test("opened on nothing, the instance's state is the app's own", async () => {
		const core = fakeCore();
		const { bridge, control } = fakeBridges().make(APP, { width: 400, height: 300 }, core.deps, { size: 14 });
		expect([bridge.instance.url, bridge.instance.open]).toEqual([APP, null]);
		expect(bridge.instance.state).toBe(bridge.state);
		const heard: string[] = [];
		bridge.on("instance", (keys) => heard.push(keys.join()));
		control.stateChanged(["size"], { size: 16 }, { kind: "person" });
		expect(heard).toEqual(["size"]);
	});

	test("a control is told who asked", async () => {
		const { bridge, control } = fakeBridges().make(APP, { width: 400, height: 300 }, fakeCore().deps, {}, { url: A, state: {} });
		let asker: unknown;
		bridge.expose({ controls: { info: { label: "Info", run: (_args, _report, caller) => void (asker = caller) } } });
		await control.runControl("info", {}, () => undefined, { kind: "agent", id: "ada" });
		expect(asker).toEqual({ kind: "agent", id: "ada" });
	});
});

describe("a list argument (D.7)", () => {
	test("takes a list of its kind, and one value as a list of one", async () => {
		const { checkArgs } = await import("./bridge.ts");
		const args = { pages: { type: "list" as const, of: "number" as const } };
		expect(checkArgs(args, { pages: [2, 3] })).toEqual({ pages: [2, 3] });
		expect(checkArgs(args, { pages: 4 })).toEqual({ pages: [4] });
		expect(() => checkArgs(args, { pages: ["two"] })).toThrow(/list of numbers/);
	});
});

describe("hearing what it is opened on change (D.10)", () => {
	test("on(\"open\") hears each change to the file; opened on nothing it hears none", () => {
		const { bridge, control } = fakeBridges().make(APP, { width: 400, height: 300 }, fakeCore().deps, {}, { url: A, state: {} });
		const heard: string[] = [];
		const stop = bridge.on("open", (version, caller) => heard.push(`${version} ${caller.kind}`));
		control.openChanged("v2", { kind: "agent", id: "ada" });
		stop();
		control.openChanged("v3", { kind: "person" });
		expect(heard).toEqual(["v2 agent"]);
		const plain = fakeBridges().make(APP, { width: 400, height: 300 }, fakeCore().deps, {});
		const none: string[] = [];
		plain.bridge.on("open", (v) => none.push(v));
		plain.control.openChanged("v9", { kind: "person" });
		expect(none).toEqual([]);
	});
});
