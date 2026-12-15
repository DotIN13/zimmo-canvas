import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BridgeError, checkArgs, describeControl } from "./bridge.ts";
import type { View } from "./face.ts";
import { fakeBridges, fakeCore, fakeOutbox, settle } from "./testing.ts";

const CARD = "#card/pricing";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("what a bridge is", () => {
	test("a card's bridge has exactly the members of spec D.1", () => {
		const root = {} as ShadowRoot;
		const { bridge } = fakeBridges().make(CARD, { root, width: 400, height: 300 }, fakeCore().deps, {});
		expect(Object.keys(bridge).sort()).toEqual(["call", "desk", "expose", "file", "frame", "hear", "instance", "on", "root", "self", "signal", "state", "view"]);
		expect(bridge.self).toBe(CARD);
		expect(bridge.root).toBe(root);
		expect(bridge.view).toEqual({ theme: "light", accent: null, scale: 1, width: 400, height: 300, active: false, awake: true });
	});

	test("an app's bridge has no root", () => {
		const { bridge } = fakeBridges().make("#app/notes", { width: 1, height: 1 }, fakeCore().deps, {});
		expect("root" in bridge).toBe(false);
	});

	test("call goes out as this card, and file asks the page where a name is served", async () => {
		const core = fakeCore({ "canvas.list": () => [{ name: "plan", title: "Plan" }] });
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, core.deps, {});
		expect(await bridge.call("canvas.list", {})).toEqual([{ name: "plan", title: "Plan" }]);
		expect(core.calls[0]!.caller).toEqual({ kind: "card", url: CARD });
		expect(bridge.file("data.json")).toBe("/cards/pricing/data.json");
	});

	test("a call's failure reaches the card as the core gave it", async () => {
		const core = fakeCore();
		core.hold = true;
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, core.deps, {});
		const asked = bridge.call("canvas.read", { canvas: "none" });
		core.calls[0]!.refuse({ code: "not-found", message: "There is no canvas called none." });
		await expect(asked).rejects.toEqual({ code: "not-found", message: "There is no canvas called none." });
	});
});

describe("state", () => {
	test("it is loaded before any code runs", () => {
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, { plan: "Team", seats: 12 });
		expect(bridge.state.get("plan")).toBe("Team");
		expect(bridge.state.keys()).toEqual(["plan", "seats"]);
		expect(bridge.state.all()).toEqual({ plan: "Team", seats: 12 });
	});

	test("set changes the value at once and resolves when the core answers", async () => {
		const core = fakeCore();
		core.hold = true;
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, core.deps, { plan: "Team" });
		let saved = false;
		void bridge.state.set("plan", "Business").then(() => (saved = true));
		expect(bridge.state.get("plan")).toBe("Business");
		await settle();
		expect(saved).toBe(false);
		expect(core.calls[0]).toMatchObject({ name: "state.set", args: { url: CARD, key: "plan", value: "Business" }, caller: { kind: "card", url: CARD } });
		core.calls[0]!.answer({ version: "v2" });
		await settle();
		expect(saved).toBe(true);
	});

	test("delete removes the key at once and goes out as state.delete", async () => {
		const core = fakeCore();
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, core.deps, { plan: "Team" });
		await bridge.state.delete("plan");
		expect(bridge.state.get("plan")).toBeUndefined();
		expect(core.calls[0]).toMatchObject({ name: "state.delete", args: { url: CARD, key: "plan" } });
	});

	test("what was saved is a copy: changing the object given later changes nothing", async () => {
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		const seats = { count: 12 };
		await bridge.state.set("seats", seats);
		seats.count = 99;
		expect(bridge.state.get("seats")).toEqual({ count: 12 });
	});

	test("a value that is not JSON is refused in plain words", async () => {
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		await expect(bridge.state.set("plan", undefined as never)).rejects.toMatchObject({ code: "bad-args" });
	});

	test("changes go to the core one at a time, in the order made", async () => {
		const core = fakeCore();
		core.hold = true;
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, core.deps, {});
		void bridge.state.set("plan", "Solo");
		void bridge.state.set("seats", 3);
		void bridge.state.delete("plan");
		await settle();
		expect(core.calls.map((call) => call.name)).toEqual(["state.set"]);
		core.calls[0]!.answer();
		await settle();
		core.calls[1]!.answer();
		await settle();
		expect(core.calls.map((call) => [call.name, (call.args as { key: string }).key])).toEqual([
			["state.set", "plan"],
			["state.set", "seats"],
			["state.delete", "plan"],
		]);
	});

	test("while the core cannot be reached changes wait in the outbox, and go in order when it is back", async () => {
		const core = fakeCore();
		const outbox = fakeOutbox();
		const bridges = fakeBridges(outbox);
		const { bridge } = bridges.make(CARD, { width: 1, height: 1 }, core.deps, {});
		core.down = true;
		const done: string[] = [];
		void bridge.state.set("plan", "Solo").then(() => done.push("plan"));
		void bridge.state.set("seats", 3).then(() => done.push("seats"));
		await settle();
		expect(bridge.state.all()).toEqual({ plan: "Solo", seats: 3 });
		expect([...outbox.kept.values()].map((change) => [change.key, change.value])).toEqual([
			["plan", "Solo"],
			["seats", 3],
		]);
		expect(done).toEqual([]);
		expect(bridges.stores.waiting()).toBe(true);

		// Still down a second later: nothing is lost and it is tried again later still.
		await vi.advanceTimersByTimeAsync(1000);
		expect(outbox.kept.size).toBe(2);

		core.down = false;
		await vi.advanceTimersByTimeAsync(2000);
		expect(core.calls.map((call) => (call.args as { key: string }).key)).toEqual(["plan", "seats"]);
		expect(done).toEqual(["plan", "seats"]);
		expect(outbox.kept.size).toBe(0);
		expect(bridges.stores.waiting()).toBe(false);
	});

	test("any call that gets through sends the waiting changes at once", async () => {
		const core = fakeCore();
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, core.deps, {});
		core.down = true;
		void bridge.state.set("plan", "Solo");
		await settle();
		core.down = false;
		await bridge.call("canvas.list", {});
		await settle();
		expect(core.named("state.set")).toHaveLength(1);
	});

	test("changes an earlier visit left waiting are shown and sent first", async () => {
		const core = fakeCore();
		const outbox = fakeOutbox([
			{ id: 1, url: CARD, key: "plan", value: "Business" },
			{ id: 2, url: CARD, key: "old" },
			{ id: 3, url: "#card/other", key: "plan", value: "Solo" },
		]);
		const bridges = fakeBridges(outbox);
		await bridges.stores.ready;
		const { bridge } = bridges.make(CARD, { width: 1, height: 1 }, core.deps, { plan: "Team", old: 1 });
		expect(bridge.state.all()).toEqual({ plan: "Business" });
		await settle();
		expect(core.calls.map((call) => call.name)).toEqual(["state.set", "state.delete"]);
		expect([...outbox.kept.keys()]).toEqual([3]);
	});

	test("a change the core refuses is taken back, and the card is told", async () => {
		const core = fakeCore();
		core.hold = true;
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, core.deps, { plan: "Team" });
		const heard: unknown[] = [];
		bridge.on("state", (keys, caller) => heard.push([keys, caller.kind]));
		const saved = bridge.state.set("plan", "x".repeat(10));
		await settle();
		core.calls[0]!.refuse({ code: "too-big", message: "A card's state holds up to 1 MB." });
		await expect(saved).rejects.toMatchObject({ code: "too-big" });
		expect(bridge.state.get("plan")).toBe("Team");
		expect(heard).toEqual([[["plan"], "core"]]);
	});

	test("a change from elsewhere changes the value and tells the listeners which keys", () => {
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, { plan: "Team", seats: 12 });
		const heard: unknown[] = [];
		const stop = bridge.on("state", (keys, caller) => heard.push([keys, caller]));
		control.stateChanged(["plan", "seats"], { plan: "Business", seats: 12 }, { kind: "agent", id: "a1" });
		expect(bridge.state.get("plan")).toBe("Business");
		// seats was named but holds what it held: only plan is told.
		expect(heard).toEqual([[["plan"], { kind: "agent", id: "a1" }]]);
		stop();
		control.stateChanged(["plan"], { plan: "Solo", seats: 12 }, { kind: "person" });
		expect(heard).toHaveLength(1);
	});

	test("the echo of the card's own change tells nobody, even when it arrives before the answer", async () => {
		const core = fakeCore();
		core.hold = true;
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1 }, core.deps, { plan: "Team" });
		const heard: unknown[] = [];
		bridge.on("state", (keys) => heard.push(keys));
		void bridge.state.set("plan", "Solo");
		void bridge.state.set("plan", "Business");
		await settle();
		// The first change comes back while the second is still on its way: the newer value stays.
		control.stateChanged(["plan"], { plan: "Solo" }, { kind: "card", url: CARD });
		expect(bridge.state.get("plan")).toBe("Business");
		core.calls[0]!.answer();
		await settle();
		core.calls[1]!.answer();
		await settle();
		control.stateChanged(["plan"], { plan: "Business" }, { kind: "card", url: CARD });
		expect(heard).toEqual([]);
	});

	test("two placements of one card share its state: a change in one shows in the other at once", () => {
		const core = fakeCore();
		const bridges = fakeBridges();
		const first = bridges.make(CARD, { width: 1, height: 1 }, core.deps, { plan: "Team" });
		const second = bridges.make(CARD, { width: 1, height: 1 }, core.deps, { plan: "Team" });
		const heard: unknown[] = [];
		const own: unknown[] = [];
		first.bridge.on("state", (keys) => own.push(keys));
		second.bridge.on("state", (keys, caller) => heard.push([keys, caller]));
		void first.bridge.state.set("plan", "Solo");
		expect(second.bridge.state.get("plan")).toBe("Solo");
		expect(heard).toEqual([[["plan"], { kind: "card", url: CARD }]]);
		expect(own).toEqual([]);
	});

	test("a card that never listens for state has its host told instead", () => {
		const unheard: unknown[] = [];
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1, stateUnheard: (keys, caller) => unheard.push([keys, caller.kind]) }, fakeCore().deps, { plan: "Team" });
		expect(control.listensForState()).toBe(false);
		control.stateChanged(["plan"], { plan: "Solo" }, { kind: "person" });
		expect(unheard).toEqual([[["plan"], "person"]]);
		bridge.on("state", () => undefined);
		expect(control.listensForState()).toBe(true);
		control.stateChanged(["plan"], { plan: "Team" }, { kind: "person" });
		expect(unheard).toHaveLength(1);
	});
});

describe("expose and controls", () => {
	test("what it exposes is its title, state, computed values and controls as plain JSON", () => {
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, { plan: "Team", seats: 12 });
		bridge.expose({
			title: "Pricing",
			computed: () => ({ total: (bridge.state.get<number>("seats") ?? 0) * 10 }),
			controls: {
				setPlan: { label: "Set plan", args: { plan: ["Solo", "Team", "Business"] }, run: () => undefined },
				rebuild: { label: "Rebuild", progress: true, run: () => undefined },
			},
		});
		expect(control.exposure()).toEqual({
			title: "Pricing",
			state: { plan: "Team", seats: 12 },
			computed: { total: 120 },
			controls: {
				setPlan: { label: "Set plan", args: { plan: { type: "choice", values: ["Solo", "Team", "Business"] } }, progress: false },
				rebuild: { label: "Rebuild", args: {}, progress: true },
			},
		});
	});

	test("a card that exposes nothing still shows its state", () => {
		const { control } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, { plan: "Team" });
		expect(control.exposure()).toEqual({ state: { plan: "Team" }, computed: {}, controls: {} });
	});

	test("an argument given as a list of words becomes a choice among them", () => {
		expect(describeControl({ label: "Set plan", args: { plan: ["Solo", "Team"], seats: { type: "number", min: 1 } }, run: () => undefined })).toEqual({
			label: "Set plan",
			args: { plan: { type: "choice", values: ["Solo", "Team"] }, seats: { type: "number", min: 1 } },
			progress: false,
		});
	});

	test("the host hears when what is exposed may have changed", async () => {
		let told = 0;
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1, exposureChanged: () => told++ }, fakeCore().deps, {});
		const exposure = bridge.expose({ title: "Pricing", controls: { add: { label: "Add a seat", run: () => undefined } } });
		expect(told).toBe(1);
		exposure.changed(["total"]);
		expect(told).toBe(2);
		void bridge.state.set("seats", 3);
		expect(told).toBe(3);
		await settle();
		control.stateChanged(["seats"], { seats: 4 }, { kind: "person" });
		expect(told).toBe(4);
		await control.runControl("add", {}, () => undefined);
		expect(told).toBe(5);
	});

	test("running a control gives it its arguments and answers what it answers", async () => {
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		const reports: unknown[] = [];
		bridge.expose({
			controls: {
				setPlan: { label: "Set plan", args: { plan: ["Solo", "Team"] }, run: ({ plan }) => `chose ${String(plan)}` },
				rebuild: {
					label: "Rebuild",
					progress: true,
					run: async (_args, report) => {
						report(0.5, "halfway");
					},
				},
			},
		});
		expect(await control.runControl("setPlan", { plan: "Team" }, () => undefined)).toBe("chose Team");
		expect(await control.runControl("rebuild", {}, (fraction, message) => reports.push([fraction, message]))).toBeNull();
		expect(reports).toEqual([[0.5, "halfway"]]);
	});

	test("a control that is not there, a wrong argument and a control that throws each reject with a code", async () => {
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		bridge.expose({
			controls: {
				setPlan: { label: "Set plan", args: { plan: ["Solo", "Team"] }, run: () => undefined },
				fail: {
					label: "Fail",
					run: () => {
						throw new Error("No data yet.");
					},
				},
			},
		});
		await expect(control.runControl("nothing", {}, () => undefined)).rejects.toMatchObject({ code: "not-found" });
		await expect(control.runControl("setPlan", { plan: "Huge" }, () => undefined)).rejects.toMatchObject({ code: "bad-args", message: '"plan" must be one of: Solo, Team.' });
		await expect(control.runControl("setPlan", {}, () => undefined)).rejects.toMatchObject({ code: "bad-args", message: '"plan" is needed.' });
		await expect(control.runControl("fail", {}, () => undefined)).rejects.toMatchObject({ code: "control-failed", message: "No data yet." });
	});

	test("a control asked for before the page offers any waits for them, then runs", async () => {
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		const asked = control.runControl("note", { text: "Hi" }, () => undefined);
		// the page offers its controls a moment later, as Preview does once its PDF is open
		await vi.advanceTimersByTimeAsync(20);
		bridge.expose({ controls: { note: { label: "Note", args: { text: { type: "text" } }, run: ({ text }) => `noted ${text}` } } });
		await expect(asked).resolves.toBe("noted Hi");
	});

	test("arguments are filled from their defaults and checked by their kind", () => {
		const described = {
			seats: { type: "number", min: 1, max: 100, default: 5 },
			note: { type: "text", required: false },
			yearly: { type: "switch", label: "Yearly" },
		} as const;
		expect(checkArgs(described, { yearly: true })).toEqual({ seats: 5, yearly: true });
		expect(() => checkArgs(described, { yearly: true, seats: 0 })).toThrow('"seats" must be at least 1.');
		expect(() => checkArgs(described, { yearly: true, seats: 101 })).toThrow('"seats" must be at most 100.');
		expect(() => checkArgs(described, { yearly: "yes" })).toThrow('"Yearly" must be true or false.');
		expect(() => checkArgs(described, { yearly: true, note: 4 })).toThrow(BridgeError);
	});
});

describe("the view", () => {
	test("one view event says what changed, and the view object itself is current", () => {
		const { bridge, control } = fakeBridges().make(CARD, { width: 400, height: 300 }, fakeCore().deps, {});
		const heard: (keyof View)[][] = [];
		const stop = bridge.on("view", (view, changed) => {
			expect(view).toBe(bridge.view);
			heard.push(changed);
		});
		control.setView({ theme: "dark", width: 400, active: true });
		expect(bridge.view).toEqual({ theme: "dark", accent: null, scale: 1, width: 400, height: 300, active: true, awake: true });
		expect(heard).toEqual([["theme", "active"]]);
		// Nothing differs: nobody is told.
		control.setView({ theme: "dark" });
		expect(heard).toHaveLength(1);
		stop();
		control.setView({ height: 500 });
		expect(heard).toHaveLength(1);
		expect(bridge.view.height).toBe(500);
	});

	test("one listener that throws does not stop the others", () => {
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		let heard = 0;
		bridge.on("view", () => {
			throw new Error("broken");
		});
		bridge.on("view", () => heard++);
		control.setView({ active: true });
		expect(heard).toBe(1);
		error.mockRestore();
	});

	test("only view and state can be listened for", () => {
		const { bridge } = fakeBridges().make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		expect(() => bridge.on("theme" as "view", () => undefined)).toThrow(TypeError);
	});
});

describe("frame", () => {
	test("a loop draws once per frame while awake and not at all while asleep", () => {
		const bridges = fakeBridges();
		const { bridge, control } = bridges.make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		const times: number[] = [];
		bridge.frame((time) => times.push(time));
		bridges.turn(16);
		bridges.turn(32);
		expect(times).toEqual([16, 32]);

		control.setView({ awake: false });
		expect(bridges.asked()).toBe(0);
		bridges.turn(48);
		expect(times).toHaveLength(2);

		control.setView({ awake: true });
		bridges.turn(64);
		expect(times).toEqual([16, 32, 64]);
	});

	test("a loop started while asleep waits for the card to wake", () => {
		const bridges = fakeBridges();
		const { bridge, control } = bridges.make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		control.setView({ awake: false });
		let drawn = 0;
		bridge.frame(() => drawn++);
		expect(bridges.asked()).toBe(0);
		control.setView({ awake: true });
		bridges.turn();
		expect(drawn).toBe(1);
	});

	test("many loops share one frame request, and each stops by its own answer", () => {
		const bridges = fakeBridges();
		const { bridge } = bridges.make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		let first = 0;
		let second = 0;
		const stopFirst = bridge.frame(() => first++);
		const stopSecond = bridge.frame(() => second++);
		expect(bridges.asked()).toBe(1);
		bridges.turn();
		stopFirst();
		bridges.turn();
		expect([first, second]).toEqual([1, 2]);
		stopSecond();
		expect(bridges.asked()).toBe(0);
	});

	test("a loop that throws is stopped and the others go on", () => {
		const bridges = fakeBridges();
		const { bridge } = bridges.make(CARD, { width: 1, height: 1 }, fakeCore().deps, {});
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		let bad = 0;
		let good = 0;
		bridge.frame(() => {
			bad++;
			throw new Error("broken");
		});
		bridge.frame(() => good++);
		bridges.turn();
		bridges.turn();
		expect([bad, good]).toEqual([1, 2]);
		error.mockRestore();
	});
});

describe("hearing the core, and the desk (D.16)", () => {
	test("hear gives the events named with their names, and stops when asked", () => {
		const core = fakeCore();
		const { bridge } = fakeBridges().make("#app/notes", { width: 1, height: 1 }, core.deps, {});
		const heard: [string, unknown][] = [];
		const stop = bridge.hear(["agent.changed", "queue.changed"], (name, data) => heard.push([name, data]));
		core.tell("agent.changed", { agent: { id: "ada" } });
		core.tell("progress.changed", {});
		core.tell("queue.changed", { agent: "ada" });
		expect(heard).toEqual([["agent.changed", { agent: { id: "ada" } }], ["queue.changed", { agent: "ada" }]]);
		stop();
		core.tell("agent.changed", {});
		expect(heard).toHaveLength(2);
		expect(core.hearing.size).toBe(0);
	});

	test("hear with a URL watches it, for what only its watchers are told", () => {
		const core = fakeCore();
		const { bridge } = fakeBridges().make("#app/notes", { width: 1, height: 1 }, core.deps, {});
		bridge.hear(["agent.event"], () => undefined, "#agent/ada");
		expect([...core.hearing][0]!.about).toBe("#agent/ada");
	});

	test("a listener that throws does not stop the others, and taking the bridge down ends every hearing", () => {
		const core = fakeCore();
		const { bridge, control } = fakeBridges().make("#app/notes", { width: 1, height: 1 }, core.deps, {});
		const failed = vi.spyOn(console, "error").mockImplementation(() => undefined);
		let heard = 0;
		bridge.hear(["agent.changed"], () => { throw new Error("no"); });
		bridge.hear(["agent.changed"], () => void heard++);
		core.tell("agent.changed");
		expect(heard).toBe(1);
		control.dispose();
		expect(core.hearing.size).toBe(0);
		core.tell("agent.changed");
		expect(heard).toBe(1);
		failed.mockRestore();
	});

	test("hear refuses what is not a list of names or not a listener, and hears nothing on a page that cannot tell", () => {
		const core = fakeCore();
		const { bridge } = fakeBridges().make("#app/notes", { width: 1, height: 1 }, core.deps, {});
		expect(() => bridge.hear("agent.changed" as never, () => undefined)).toThrow(TypeError);
		expect(() => bridge.hear(["agent.changed"], "no" as never)).toThrow(TypeError);
		const { hear: _left, ...deaf } = core.deps;
		const alone = fakeBridges().make("#app/notes", { width: 1, height: 1 }, deaf, {}).bridge;
		expect(alone.hear(["agent.changed"], () => undefined)).toBeTypeOf("function");
	});

	test("the desk is what the page says is in front, told while something listens; with no page to say, the canvas is Home and nothing is selected", () => {
		const core = fakeCore();
		let now = { canvas: "plan", camera: { x: 10, y: 20, zoom: 2 }, selection: ["a"], window: null as string | null };
		const told = new Set<(desk: typeof now) => void>();
		const deps = { ...core.deps, desk: { now: () => now, on: (fn: (desk: typeof now) => void) => (told.add(fn), () => void told.delete(fn)) } };
		const { bridge, control } = fakeBridges().make("#app/notes", { width: 1, height: 1 }, deps, {});
		expect(bridge.desk).toEqual(now);
		expect(told.size).toBe(0);
		const seen: string[] = [];
		const stop = bridge.on("desk", (desk) => seen.push(desk.canvas));
		expect(told.size).toBe(1);
		now = { ...now, canvas: "launch" };
		for (const fn of told) fn(now);
		expect(seen).toEqual(["launch"]);
		expect(bridge.desk.canvas).toBe("launch");
		stop();
		expect(told.size).toBe(0);
		bridge.on("desk", () => undefined);
		control.dispose();
		expect(told.size).toBe(0);
		const alone = fakeBridges().make("#app/notes", { width: 1, height: 1 }, core.deps, {}).bridge;
		expect(alone.desk).toEqual({ canvas: "home", camera: null, selection: [], window: null });
	});

	test("only a layer is given the way to say where it is solid, and to cover the page's controls", () => {
		const boxes: unknown[] = [];
		const covers: boolean[] = [];
		const layer = fakeBridges().make("#app/agents", { width: 1, height: 1, layer: { solid: (list) => void boxes.push(list), cover: (on) => void covers.push(on) } }, fakeCore().deps, {}).bridge;
		layer.layer!.solid([{ x: 1, y: 2, width: 3, height: 4 }]);
		layer.layer!.cover(true);
		expect(boxes).toEqual([[{ x: 1, y: 2, width: 3, height: 4 }]]);
		expect(covers).toEqual([true]);
		expect("layer" in fakeBridges().make("#app/agents", { width: 1, height: 1 }, fakeCore().deps, {}).bridge).toBe(false);
	});
});

describe("taking it down", () => {
	test("the signal aborts, and listeners and loops stop by themselves", () => {
		const bridges = fakeBridges();
		const { bridge, control } = bridges.make(CARD, { width: 1, height: 1 }, fakeCore().deps, { plan: "Team" });
		let views = 0;
		let states = 0;
		let drawn = 0;
		let aborted = false;
		bridge.on("view", () => views++);
		bridge.on("state", () => states++);
		bridge.frame(() => drawn++);
		bridge.signal.addEventListener("abort", () => (aborted = true));

		control.dispose();
		expect(aborted).toBe(true);
		expect(bridge.signal.aborted).toBe(true);
		expect(bridges.asked()).toBe(0);
		control.setView({ active: true });
		control.stateChanged(["plan"], { plan: "Solo" }, { kind: "person" });
		bridges.turn();
		expect([views, states, drawn]).toEqual([0, 0, 0]);
		// Asked for after it is down: nothing starts, and the answers are still functions.
		expect(bridge.frame(() => drawn++)).toBeTypeOf("function");
		expect(bridge.on("view", () => views++)).toBeTypeOf("function");
		expect(bridges.asked()).toBe(0);
		control.dispose();
	});

	test("a card may still save while it is being taken down", async () => {
		const core = fakeCore();
		const { bridge, control } = fakeBridges().make(CARD, { width: 1, height: 1 }, core.deps, {});
		bridge.signal.addEventListener("abort", () => void bridge.state.set("last", "closed"));
		control.dispose();
		await settle();
		expect(core.named("state.set")).toHaveLength(1);
	});

	test("the next bridge of the card starts from the state it is given", () => {
		const bridges = fakeBridges();
		const core = fakeCore();
		const first = bridges.make(CARD, { width: 1, height: 1 }, core.deps, { plan: "Team" });
		first.control.dispose();
		const second = bridges.make(CARD, { width: 1, height: 1 }, core.deps, { plan: "Business" });
		expect(second.bridge.state.get("plan")).toBe("Business");
	});
});
