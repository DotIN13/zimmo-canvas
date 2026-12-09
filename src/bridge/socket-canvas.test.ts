// The socket's canvas side (A.4): a canvas followed as binary Loro updates, sent again on every
// reconnect, and the page's own changes kept while the socket is down.

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { frame, openSocket, unframe, type SocketLike } from "./socket.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A WebSocket a test drives, keeping what the page sent on it: text as objects, binary as bytes. */
function wires() {
	const made: (SocketLike & { texts: { type: string; [key: string]: unknown }[]; binaries: Uint8Array[]; open(): void; say(message: object): void; bytes(data: Uint8Array): void; drop(): void })[] = [];
	const connect = (): SocketLike => {
		const wire = {
			texts: [] as { type: string; [key: string]: unknown }[],
			binaries: [] as Uint8Array[],
			onopen: null as SocketLike["onopen"],
			onmessage: null as SocketLike["onmessage"],
			onclose: null as SocketLike["onclose"],
			send: (data: string | Uint8Array) => void (typeof data === "string" ? wire.texts.push(JSON.parse(data)) : wire.binaries.push(data)),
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
	expect(made[0]!.texts.at(-1)).toMatchObject({ type: "watch", url: "#canvas/plan", version: "djE=" });
	made[0]!.bytes(frame("plan", new Uint8Array([1, 2])));
	made[0]!.bytes(frame("another", new Uint8Array([9])));
	expect(got).toEqual([new Uint8Array([1, 2])]);

	made[0]!.drop();
	vi.advanceTimersByTime(600);
	made[1]!.open();
	made[1]!.say({ type: "welcome", seq: 0, apiVersion: 1, page: 5, resumed: false });
	expect(made[1]!.texts.at(-1)).toMatchObject({ type: "watch", url: "#canvas/plan" });
	stop();
	expect(made[1]!.texts.at(-1)).toMatchObject({ type: "unwatch", url: "#canvas/plan" });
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
