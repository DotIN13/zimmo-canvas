import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Json, Url } from "../api/gen/api.ts";
import { makeStores, readState, sameJson, type StateCall, type StateMember } from "./state.ts";
import { fakeOutbox, settle } from "./testing.ts";

const CARD: Url = "#card/pricing";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A core for a store: every call is kept, answered at once unless `hold`, refused as offline while `down`. */
function core() {
	const sent: { name: string; key: string; value?: Json; answer(): void; refuse(error: unknown): void }[] = [];
	const made = {
		sent,
		down: false,
		hold: false,
		call: ((name, args) => {
			if (made.down) return Promise.reject({ code: "offline", message: "down" });
			return new Promise<void>((resolve, reject) => {
				sent.push({ name, key: args.key, value: args.value, answer: resolve, refuse: reject });
				if (!made.hold) resolve();
			});
		}) as StateCall,
	};
	return made;
}

const member = (): StateMember & { heard: string[][] } => {
	const heard: string[][] = [];
	return { heard, changed: (keys) => void heard.push(keys) };
};

test("changes to one key made before either is sent travel as the last one, and both promises settle", async () => {
	const wire = core();
	wire.hold = true;
	const store = makeStores(fakeOutbox()).join(CARD, member(), wire.call, {});
	const me = member();
	const done: string[] = [];
	void store.set(me, "seats", 1).then(() => done.push("a"));
	// The first is on its way; the next two have not left yet, so only the later of them needs to.
	void store.set(me, "seats", 2).then(() => done.push("b"));
	void store.set(me, "seats", 3).then(() => done.push("c"));
	await settle();
	wire.sent[0]!.answer();
	await settle();
	wire.sent[1]!.answer();
	await settle();
	expect(wire.sent.map((call) => call.value)).toEqual([1, 3]);
	expect(done).toEqual(["a", "b", "c"]);
});

test("changes to different keys are never merged, so their order holds", async () => {
	const wire = core();
	const store = makeStores(fakeOutbox()).join(CARD, member(), wire.call, {});
	const me = member();
	wire.down = true;
	void store.set(me, "plan", "Solo");
	void store.set(me, "seats", 1);
	void store.set(me, "plan", "Team");
	wire.down = false;
	await vi.advanceTimersByTimeAsync(1000);
	expect(wire.sent.map((call) => [call.key, call.value])).toEqual([
		["plan", "Solo"],
		["seats", 1],
		["plan", "Team"],
	]);
});

test("waiting changes are tried again a little later each time, up to half a minute", async () => {
	const wire = core();
	const stores = makeStores(fakeOutbox());
	const store = stores.join(CARD, member(), wire.call, {});
	let tries = 0;
	const counting: StateCall = (name, args) => {
		tries++;
		return wire.call(name, args);
	};
	stores.join(CARD, member(), counting, {});
	wire.down = true;
	void store.set(member(), "plan", "Solo");
	await settle();
	expect(tries).toBe(1);
	await vi.advanceTimersByTimeAsync(1000);
	expect(tries).toBe(2);
	await vi.advanceTimersByTimeAsync(1999);
	expect(tries).toBe(2);
	await vi.advanceTimersByTimeAsync(1);
	expect(tries).toBe(3);
	await vi.advanceTimersByTimeAsync(4000 + 8000 + 16000 + 30000 + 30000);
	expect(tries).toBe(8);
});

test("when one card's waiting change gets through, the other cards' go at once", async () => {
	const wire = core();
	const stores = makeStores(fakeOutbox());
	const pricing = stores.join(CARD, member(), wire.call, {});
	const notes = stores.join("#app/notes", member(), wire.call, {});
	wire.down = true;
	void pricing.set(member(), "plan", "Solo");
	void notes.set(member(), "open", true);
	await settle();
	wire.down = false;
	stores.retry();
	await settle();
	expect(wire.sent.map((call) => call.key).sort()).toEqual(["open", "plan"]);
	expect(stores.waiting()).toBe(false);
});

test("a change made while offline is written down as it is made, and a later change to the same key replaces what is written", async () => {
	const wire = core();
	const outbox = fakeOutbox();
	const store = makeStores(outbox).join(CARD, member(), wire.call, {});
	const me = member();
	wire.down = true;
	void store.set(me, "plan", "Solo");
	await settle();
	void store.set(me, "plan", "Team");
	expect([...outbox.kept.values()].map((change) => change.value)).toEqual(["Team"]);
	void store.remove(me, "plan");
	expect([...outbox.kept.values()].map((change) => "value" in change)).toEqual([false]);
});

test("changes left by an earlier visit and read late are shown and sent, except for a key this visit has already changed", async () => {
	const wire = core();
	wire.hold = true;
	let read!: () => void;
	const left = fakeOutbox([
		{ id: 1, url: CARD, key: "plan", value: "Left" },
		{ id: 2, url: CARD, key: "seats", value: 7 },
	]);
	const outbox = { ...left, ready: new Promise<void>((resolve) => (read = resolve)) };
	const stores = makeStores(outbox);
	const me = member();
	const other = member();
	const store = stores.join(CARD, me, wire.call, { plan: "Team" });
	stores.join(CARD, other, wire.call, {});
	void store.set(me, "plan", "Mine");
	read();
	await stores.ready;
	expect(store.all()).toEqual({ plan: "Mine", seats: 7 });
	expect(other.heard).toEqual([["plan"], ["seats"]]);
	for (let index = 0; index < 2; index++) {
		await settle();
		wire.sent[index]?.answer();
	}
	await settle();
	// The older change to plan is dropped: this visit's stands, on the page and at the core.
	expect(wire.sent.map((call) => [call.key, call.value])).toEqual([
		["plan", "Mine"],
		["seats", 7],
	]);
	expect(left.kept.size).toBe(0);
});

test("a store with no bridge left and nothing waiting is let go; one with changes waiting stays to send them", async () => {
	const wire = core();
	const stores = makeStores(fakeOutbox());
	const me = member();
	const first = stores.join(CARD, me, wire.call, { plan: "Team" });
	wire.down = true;
	void first.set(me, "plan", "Solo");
	await settle();
	first.leave(me);
	// The card is mounted again while its change still waits: the change shows over what the core said.
	const again = stores.join(CARD, member(), wire.call, { plan: "Team" });
	expect(again).toBe(first);
	expect(again.get("plan")).toBe("Solo");
	wire.down = false;
	stores.retry();
	await settle();
	expect(wire.sent).toHaveLength(1);
});

test("sameJson compares values, not objects", () => {
	expect(sameJson({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
	expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
	expect(sameJson([1, 2], [2, 1])).toBe(false);
	expect(sameJson([], {})).toBe(false);
	expect(sameJson(undefined, null)).toBe(false);
	expect(sameJson("a", "a")).toBe(true);
});

test("an app's state is read from what it exposes, or from state.read when the core has no report of it", async () => {
	expect(await readState(async (name) => (name === "exposure.read" ? { state: { plan: "Team" }, computed: { total: 1 } } : { plan: "Team", total: 1 }), "#app/notes")).toEqual({ plan: "Team" });
	expect(await readState(async (name) => (name === "exposure.read" ? {} : { open: true }), "#app/notes")).toEqual({ open: true });
	expect(await readState(() => Promise.reject(new Error("no")), "#app/notes")).toEqual({});
});
