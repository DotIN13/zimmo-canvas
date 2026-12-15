// The places a canvas opens in (rules/places.json, spec C.9), a test from each row, and the holder
// a test makes in memory.

import { describe, expect, it } from "vitest";
import rules from "../../rules/places.json";
import { placeOf, type PlaceName } from "./holder.ts";
import { memoryHolder } from "./testing.ts";

describe("what each place may do", () => {
	it("a machine may do everything", () => {
		expect(placeOf("machine")).toEqual({ edit: true, home: true, makeCanvases: true, cards: "live", apps: "live", agents: true, share: true, fork: true });
	});

	it("the person's own deck on the cloud is edited, with cards live, apps as tiles and no agents", () => {
		const own = placeOf("cloud-own");
		expect([own.edit, own.home, own.makeCanvases, own.cards, own.apps, own.agents]).toEqual([true, true, true, "live", "tile", false]);
	});

	it("a canvas shared to look at is not edited and runs no code, and may be forked", () => {
		const look = placeOf("cloud-look");
		expect([look.edit, look.makeCanvases, look.cards, look.apps, look.fork]).toEqual([false, false, "still", "picture", true]);
	});

	it("a canvas shared to edit is edited, runs no code, and is not forked or left for Home", () => {
		const edit = placeOf("cloud-edit");
		expect([edit.edit, edit.home, edit.makeCanvases, edit.cards, edit.fork]).toEqual([true, false, false, "still", false]);
	});

	it("trust has two states: a trusted canvas runs its cards and gains nothing else", () => {
		for (const name of Object.keys(rules.places) as PlaceName[]) {
			const [plain, trusted] = [placeOf(name), placeOf(name, true)];
			expect(trusted).toEqual({ ...plain, cards: "live" });
		}
	});

	it("no place but a machine has agents, and none on the cloud runs an app", () => {
		for (const name of Object.keys(rules.places) as PlaceName[]) {
			if (name === "machine") continue;
			expect(placeOf(name).agents).toBe(false);
			expect(placeOf(name, true).apps).not.toBe("live");
		}
	});
});

describe("a holder made in memory", () => {
	it("gives a follower the canvas whole first, then each change, and stops when asked", () => {
		const holder = memoryHolder();
		holder.give("plan", new Uint8Array([1]));
		const got: number[] = [];
		const stop = holder.watch("plan", (bytes) => got.push(bytes[0]!));
		holder.give("plan", new Uint8Array([2]));
		stop();
		holder.give("plan", new Uint8Array([3]));
		expect(got).toEqual([1, 2]);
	});

	it("keeps what a stage sends, and refuses a change from a place that may not edit", () => {
		const own = memoryHolder({ place: "cloud-own" });
		own.send("plan", new Uint8Array([7]));
		expect(own.sent).toEqual([{ canvas: "plan", bytes: new Uint8Array([7]) }]);
		expect(() => memoryHolder({ place: "cloud-look" }).send("plan", new Uint8Array([7]))).toThrow();
	});

	it("says events to whoever listens, and rejects a call it does not serve", async () => {
		const holder = memoryHolder({ answers: { "canvas.list": () => [] } });
		const heard: unknown[] = [];
		const stop = holder.on("canvas.changed", (data) => heard.push(data));
		holder.say("canvas.changed", { canvas: "plan" });
		stop();
		holder.say("canvas.changed", { canvas: "plan" });
		expect(heard).toEqual([{ canvas: "plan" }]);
		await expect(holder.call("canvas.list", {})).resolves.toEqual([]);
		await expect(holder.call("agent.list", {})).rejects.toThrow("not served");
	});
});
