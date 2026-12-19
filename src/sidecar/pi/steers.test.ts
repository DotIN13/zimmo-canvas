// @vitest-environment node
// Words added to a turn, followed in a queue that behaves as pi's does: told whole when it changes,
// a message leaving it as pi starts reading it, and cleared whole or not at all.

import { expect, test } from "vitest";
import type { Json } from "../contract.ts";
import { steersOf } from "./steers.ts";

function pi() {
	const queue: string[] = [];
	const listeners: ((event: Json) => void)[] = [];
	const tell = () => {
		for (const listener of listeners) listener({ type: "queue_update", steering: [...queue], followUp: [] });
	};
	const said: string[] = [];
	const session = {
		async steer(text: string) {
			await Promise.resolve();
			if (text.startsWith("/refused")) throw new Error("an extension command cannot be queued");
			if (text.startsWith("/mine")) return "handled";
			queue.push(text);
			tell();
			return "queued";
		},
		followUp: async () => "queued",
		getSteeringMessages: () => queue,
		clearQueue() {
			const steering = queue.splice(0);
			tell();
			return { steering, followUp: [] };
		},
	};
	const steers = steersOf({ session: () => session, read: (steer) => said.push(`read ${steer}`), lost: (steer) => said.push(`lost ${steer}`) });
	listeners.push(steers.heard);
	/** Pi starts reading the first message that waits. */
	const reads = () => {
		queue.shift();
		tell();
	};
	return { queue, session, steers, said, reads };
}

test("a message is read when it leaves pi's queue, and two with the same words are told apart", async () => {
	const { queue, steers, said, reads } = pi();
	await steers.add("s1", "same words", []);
	await steers.add("s2", "same words", []);
	expect(said).toEqual([]);
	reads();
	expect(said).toEqual(["read s1"]);
	expect(await steers.back("s1")).toBe(false);
	// taken back from among others with its words, each of those is still followed
	await steers.add("s3", "same words", []);
	await steers.add("s4", "same words", []);
	expect(await steers.back("s3")).toBe(true);
	expect(queue).toEqual(["same words", "same words"]);
	reads();
	reads();
	expect(said).toEqual(["read s1", "read s2", "read s4"]);
});

test("taking one back leaves the others in their order, a message an extension queued among them", async () => {
	const { queue, session, steers, said, reads } = pi();
	await steers.add("s1", "first", []);
	await session.steer("an extension's own");
	await steers.add("s2", "second", []);
	await steers.add("s3", "third", []);
	expect(await steers.back("s2")).toBe(true);
	expect(queue).toEqual(["first", "an extension's own", "third"]);
	expect(said).toEqual([]);
	reads();
	reads();
	reads();
	expect(said).toEqual(["read s1", "read s3"]);
});

test("words an extension took itself are read at once, and words pi refuses are given back", async () => {
	const { queue, steers, said } = pi();
	await steers.add("s1", "/mine do it", []);
	expect(said).toEqual(["read s1"]);
	await expect(steers.add("s2", "/refused", [])).rejects.toThrow("cannot be queued");
	expect(said).toEqual(["read s1", "lost s2"]);
	expect(queue).toEqual([]);
	expect(steers.left()).toEqual([]);
});

test("at the turn's end what was never read is named and taken out of pi's queue, without reading as read", async () => {
	const { queue, steers, said } = pi();
	await steers.add("s1", "first", []);
	await steers.add("s2", "second", []);
	expect(steers.left()).toEqual(["s1", "s2"]);
	expect(queue).toEqual([]);
	expect(said).toEqual([]);
	expect(steers.left()).toEqual([]);
});
