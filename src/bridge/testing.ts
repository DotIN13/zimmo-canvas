// What the tests of the bridge and the hosts share: a core that answers calls when the test says
// so, an outbox that shows what it holds, and a frame clock the test turns by hand. Not part of
// the page: only `*.test.ts` files import it.

import type { Json, Url } from "../api/gen/api.ts";
import { makeBridgeWith } from "./bridge.ts";
import type { BridgeDeps } from "./face.ts";
import { memoryOutbox, type Outbox, type WaitingChange } from "./outbox.ts";
import { makeStores } from "./state.ts";

export interface SentCall {
	name: string;
	args: unknown;
	caller: { kind: "card" | "app"; url: Url };
	answer(value?: unknown): void;
	refuse(error: unknown): void;
}

/** A core for tests. Calls are answered at once unless `hold` is set; while `down`, every call rejects as offline. */
export function fakeCore(answers: Record<string, (args: never) => unknown> = {}) {
	const calls: SentCall[] = [];
	/** Who hears the core's events: the names asked for, the listener, and the URL watched with them. */
	const hearing = new Set<{ names: string[]; fn: (name: string, data: Json) => void; about?: Url }>();
	const core = {
		calls,
		hearing,
		/** Sends an event to everything that hears its name. */
		tell(name: string, data: Json = null) {
			for (const one of [...hearing]) if (one.names.includes(name)) one.fn(name, data);
		},
		down: false,
		hold: false,
		named: (name: string) => calls.filter((call) => call.name === name),
		deps: {
			call(name, args, caller) {
				if (core.down) return Promise.reject({ code: "offline", message: "The core cannot be reached." });
				return new Promise((resolve, reject) => {
					const sent: SentCall = { name, args, caller, answer: resolve, refuse: reject };
					calls.push(sent);
					if (!core.hold) resolve(answers[name]?.(args as never));
				});
			},
			fileUrl: (self, name) => `/${self.startsWith("#app/") ? "app" : "cards"}/${self.replace(/^#\w+\//, "")}/${name}`,
			theme: () => "light",
			accent: () => null,
			hear(names, fn, about) {
				const one = { names, fn, ...(about ? { about } : {}) };
				hearing.add(one);
				return () => void hearing.delete(one);
			},
		} satisfies BridgeDeps as BridgeDeps,
	};
	return core;
}

/** An outbox that lasts as long as the test and shows what is written in it. */
export function fakeOutbox(left: WaitingChange[] = []): Outbox & { kept: Map<number, WaitingChange> } {
	const kept = new Map<number, WaitingChange>(left.map((change) => [change.id, change]));
	const memory = memoryOutbox(left);
	return { ...memory, kept, keep: (change) => void kept.set(change.id, { ...change }), forget: (id) => void kept.delete(id) };
}

/** Bridges whose frames run when the test calls `turn`. */
export function fakeBridges(outbox: Outbox = fakeOutbox()) {
	const stores = makeStores(outbox);
	const frames = new Map<number, (time: number) => void>();
	let ids = 0;
	return {
		stores,
		make: makeBridgeWith({
			stores,
			requestFrame(draw) {
				frames.set(++ids, draw);
				return ids;
			},
			cancelFrame: (id) => void frames.delete(id),
		}),
		/** How many frames are asked for now. */
		asked: () => frames.size,
		/** One animation frame. */
		turn(time = 0) {
			const due = [...frames.values()];
			frames.clear();
			for (const draw of due) draw(time);
		},
	};
}

/** Lets every promise that is ready run. */
export async function settle(times = 6): Promise<void> {
	for (let index = 0; index < times; index++) await Promise.resolve();
}

export type State = Record<string, Json>;
