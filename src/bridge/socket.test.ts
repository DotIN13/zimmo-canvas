// The page's socket (A.4): calls answered by id, events by name, opening again by itself; and its canvas side, a
// canvas followed as binary Loro updates, sent again on every reconnect, the page's own changes kept while it is down.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { frame, openSocket, unframe, type SocketLike } from "./socket.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** WebSockets a test drives: each one made is kept, with what the page sent on it, text as objects and binary as bytes. */
function wires() {
	const made: (SocketLike & { sent: { type: string; [key: string]: unknown }[]; binaries: Uint8Array[]; open(): void; say(message: object): void; bytes(data: Uint8Array): void; drop(): void })[] = [];
	const connect = (): SocketLike => {
		const wire = {
			sent: [] as { type: string; [key: string]: unknown }[],
			binaries: [] as Uint8Array[],
			onopen: null as SocketLike["onopen"],
			onmessage: null as SocketLike["onmessage"],
			onclose: null as SocketLike["onclose"],
			send: (data: string | Uint8Array) => void (typeof data === "string" ? wire.sent.push(JSON.parse(data)) : wire.binaries.push(data)),
			close: () => wire.onclose?.({}),
			open: () => wire.onopen?.({}),
			say: (message: object) => wire.onmessage?.({ data: JSON.stringify(message) }),
			bytes: (data: Uint8Array) => wire.onmessage?.({ data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) }),
			drop: () => wire.onclose?.({}),
		};
		made.push(wire);
		return wire;
	};
	return { made, connect };
}

test("it says hello, and a call is answered by its id", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	const wire = made[0]!;
	wire.open();
	expect(wire.sent[0]).toMatchObject({ type: "hello", version: 1, lastSeq: 0 });
	wire.say({ type: "welcome", seq: 0, apiVersion: 1 });
	await socket.up;

	const asked = socket.call("state.read", { url: "#app/notes" }, { kind: "app", url: "#app/notes" });
	const call = wire.sent[1]!;
	expect(call).toMatchObject({ type: "call", name: "state.read", args: { url: "#app/notes" }, caller: { kind: "app", url: "#app/notes" } });
	wire.say({ type: "answer", id: call.id, ok: true, value: { open: true } });
	expect(await asked).toEqual({ open: true });
});

test("a refused call rejects with the core's code and words", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	made[0]!.open();
	made[0]!.say({ type: "welcome" });
	const asked = socket.call("canvas.read", { canvas: "none" });
	made[0]!.say({ type: "answer", id: made[0]!.sent[1]!.id, ok: false, error: { code: "not-found", message: "There is no canvas called none." } });
	await expect(asked).rejects.toMatchObject({ code: "not-found", message: "There is no canvas called none." });
});

test("a call made while the socket is down rejects as offline at once", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	await expect(socket.call("canvas.list", {})).rejects.toMatchObject({ code: "offline" });
	made[0]!.open();
	made[0]!.say({ type: "welcome" });
	made[0]!.drop();
	await expect(socket.call("canvas.list", {})).rejects.toMatchObject({ code: "offline" });
});

test("it opens again by itself, resumes from the last event seen, and sends unanswered calls again", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	let back = 0;
	socket.onBack(() => back++);
	made[0]!.open();
	made[0]!.say({ type: "welcome" });
	made[0]!.say({ type: "event", seq: 41, name: "state.changed", data: {} });
	const asked = socket.call("canvas.list", {});
	const id = made[0]!.sent[1]!.id;
	made[0]!.drop();

	await vi.advanceTimersByTimeAsync(500);
	expect(made).toHaveLength(2);
	made[1]!.open();
	expect(made[1]!.sent[0]).toMatchObject({ type: "hello", lastSeq: 41 });
	made[1]!.say({ type: "welcome" });
	// The same call with the same id: the core answers it once.
	expect(made[1]!.sent[1]).toMatchObject({ type: "call", id, name: "canvas.list" });
	expect(back).toBe(1);
	made[1]!.say({ type: "answer", id, ok: true, value: [] });
	expect(await asked).toEqual([]);
});

test("a call left unanswered longer than the core keeps answers is not sent again", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	made[0]!.open();
	made[0]!.say({ type: "welcome" });
	const asked = socket.call("canvas.create", { title: "Plan" });
	asked.catch(() => undefined);
	made[0]!.drop();
	await vi.advanceTimersByTimeAsync(500);
	await vi.advanceTimersByTimeAsync(60_000);
	made[1]!.open();
	made[1]!.say({ type: "welcome" });
	expect(made[1]!.sent).toHaveLength(1);
	await expect(asked).rejects.toMatchObject({ code: "lost" });
});

test("events are heard by name until the listener stops", () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	made[0]!.open();
	made[0]!.say({ type: "welcome" });
	const heard: unknown[] = [];
	const stop = socket.on("state.changed", (data) => heard.push(data));
	made[0]!.say({ type: "event", seq: 1, name: "state.changed", data: { url: "#app/notes" } });
	made[0]!.say({ type: "event", seq: 2, name: "card.changed", data: {} });
	stop();
	made[0]!.say({ type: "event", seq: 3, name: "state.changed", data: {} });
	expect(heard).toEqual([{ url: "#app/notes" }]);
});

test("closed by the page, it does not open again and what was unanswered rejects", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	made[0]!.open();
	made[0]!.say({ type: "welcome" });
	const asked = socket.call("canvas.list", {});
	socket.close();
	await expect(asked).rejects.toMatchObject({ code: "offline" });
	await vi.advanceTimersByTimeAsync(20_000);
	expect(made).toHaveLength(1);
});

// ---- the canvas side

test("a frame carries the canvas's name before the update, and reads back", () => {
	const framed = frame("launch-plan", new Uint8Array([7, 8, 9]));
	expect([framed[0], framed[1], framed[2]]).toEqual([1, 0, 11]);
	expect(unframe(framed)).toEqual({ canvas: "launch-plan", update: new Uint8Array([7, 8, 9]) });
	expect(unframe(new Uint8Array([2, 0, 0]))).toBeNull();
	expect(unframe(new Uint8Array([1, 0, 9, 1]))).toBeNull();
});

test("a watched canvas gets its updates, and is asked for again when the socket is back", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	const got: Uint8Array[] = [];
	const stop = socket.watch("#canvas/plan", { version: () => "djE=", update: (bytes) => got.push(bytes) });
	made[0]!.open();
	made[0]!.say({ type: "welcome", seq: 0, apiVersion: 1, page: 4 });
	await socket.up;
	expect(socket.page()).toBe(4);
	expect(made[0]!.sent.at(-1)).toMatchObject({ type: "watch", url: "#canvas/plan", version: "djE=" });
	made[0]!.bytes(frame("plan", new Uint8Array([1, 2])));
	made[0]!.bytes(frame("another", new Uint8Array([9])));
	expect(got).toEqual([new Uint8Array([1, 2])]);

	made[0]!.drop();
	vi.advanceTimersByTime(600);
	made[1]!.open();
	made[1]!.say({ type: "welcome", seq: 0, apiVersion: 1, page: 5, resumed: false });
	expect(made[1]!.sent.at(-1)).toMatchObject({ type: "watch", url: "#canvas/plan" });
	stop();
	expect(made[1]!.sent.at(-1)).toMatchObject({ type: "unwatch", url: "#canvas/plan" });
});

test("the page's own changes made while the socket is down go when it is back", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	socket.sendUpdate("plan", new Uint8Array([5]));
	expect(made[0]!.binaries).toEqual([]);
	made[0]!.open();
	made[0]!.say({ type: "welcome", seq: 0, apiVersion: 1 });
	await socket.up;
	expect(made[0]!.binaries.map((bytes) => unframe(bytes))).toEqual([{ canvas: "plan", update: new Uint8Array([5]) }]);
	socket.sendUpdate("plan", new Uint8Array([6]));
	expect(made[0]!.binaries).toHaveLength(2);
});

test("coming back says whether the core still had what was missed", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	const heard: boolean[] = [];
	const status: boolean[] = [];
	socket.onBack((resumed) => heard.push(resumed));
	socket.onStatus((up) => status.push(up));
	made[0]!.open();
	made[0]!.say({ type: "welcome", seq: 3, apiVersion: 1 });
	await socket.up;
	made[0]!.drop();
	vi.advanceTimersByTime(600);
	made[1]!.open();
	made[1]!.say({ type: "welcome", seq: 9, apiVersion: 1, resumed: false });
	expect(heard).toEqual([false]);
	expect(status).toEqual([true, false, true]);
});

test("a canvas replaced under the page is said to whoever listens, by its name (B.7)", async () => {
	const { made, connect } = wires();
	const socket = openSocket("ws://deck.test/ws", connect);
	const replaced: unknown[] = [];
	socket.on("canvas.replaced", (data) => replaced.push(data));
	made[0]!.open();
	made[0]!.say({ type: "welcome", seq: 0, apiVersion: 1 });
	await socket.up;
	// the core says so when another history takes the canvas's name
	made[0]!.say({ type: "replaced", canvas: "home" });
	// and an update sent from the copy that left is refused for the same reason
	made[0]!.say({ type: "refused", canvas: "launch-plan", error: { code: "replaced", message: "open it again" } });
	// an update refused for another reason is not a replaced canvas
	made[0]!.say({ type: "refused", canvas: "notes", error: { code: "bad-args", message: "not for this canvas" } });
	expect(replaced).toEqual([{ canvas: "home" }, { canvas: "launch-plan" }]);
});
