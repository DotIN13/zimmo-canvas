import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openSocket, type SocketLike } from "./socket.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** WebSockets a test drives: each one made is kept, with what the page sent on it. */
function wires() {
	const made: (SocketLike & { sent: { type: string; [key: string]: unknown }[]; open(): void; say(message: object): void; drop(): void })[] = [];
	const connect = (): SocketLike => {
		const wire = {
			sent: [] as { type: string; [key: string]: unknown }[],
			onopen: null as SocketLike["onopen"],
			onmessage: null as SocketLike["onmessage"],
			onclose: null as SocketLike["onclose"],
			send: (text: string) => void wire.sent.push(JSON.parse(text)),
			close: () => wire.onclose?.({}),
			open: () => wire.onopen?.({}),
			say: (message: object) => wire.onmessage?.({ data: JSON.stringify(message) }),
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
