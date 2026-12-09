// A card's or app's saved state as the page holds it. One store per URL, shared by every bridge
// made for that URL on this page (two placements of a card, or a placement and a window), so they
// read the same values the moment one of them sets a key.
//
// A change shows at once and then goes to the core as a `state.set` or `state.delete` call, one at
// a time and in the order made. When a call cannot be made (it rejects with code "offline") the
// changes not yet sent wait in the outbox and are tried again until the core answers. A change the
// core refuses is taken back, and every bridge of that URL is told.

import type { Caller, Json, Url } from "../api/gen/api.ts";
import type { Outbox } from "./outbox.ts";

/** A bridge, as its store sees it. */
export interface StateMember {
	/** Keys changed by someone other than this member: another placement, another device, an agent, or the core taking a change back. */
	changed(keys: string[], caller: Caller): void;
}

/** Makes one API call as the card or app the store belongs to. */
export type StateCall = (name: "state.set" | "state.delete", args: { url: Url; key: string; value?: Json }) => Promise<unknown>;

export interface StateStore {
	get(key: string): Json | undefined;
	keys(): string[];
	all(): Record<string, Json>;
	/** Shows at once; resolves when the core has it. */
	set(member: StateMember, key: string, value: Json): Promise<void>;
	remove(member: StateMember, key: string): Promise<void>;
	/** The core says these keys changed; `state` is the state after. Keys with a change of this page still on its way are left as they are. */
	taken(keys: string[], state: Record<string, Json>, caller: Caller): void;
	leave(member: StateMember): void;
}

export interface Stores {
	/** Resolves once changes left by an earlier visit are read; a host waits for it before a card's code runs. */
	readonly ready: Promise<void>;
	/** The store of a URL, with this member in it. `state` is used when no other bridge of the URL is alive. */
	join(url: Url, member: StateMember, call: StateCall, state: Record<string, Json>): StateStore;
	/** Tries the waiting changes again now: called when the WebSocket is back, or when any call got through. */
	retry(): void;
	/** True while changes wait for the core to be reachable. */
	waiting(): boolean;
}

/** How long before waiting changes are tried again: doubling from the first to the longest. */
const FIRST_WAIT = 1000;
const LONGEST_WAIT = 30000;

interface Entry {
	id: number;
	key: string;
	/** Left out for a removal. */
	value?: Json;
	remove: boolean;
	/** What the key held before, to take the change back if the core refuses it. */
	before: Json | undefined;
	/** True once it is written to the outbox. */
	kept: boolean;
	settle: { resolve(): void; reject(error: unknown): void }[];
}

export function makeStores(outbox: Outbox): Stores {
	const stores = new Map<Url, Store>();
	const stuck = new Set<Store>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let wait = FIRST_WAIT;
	let leftRead = false;

	const retry = () => {
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
		for (const store of [...stuck]) void store.send(true);
	};
	const retryLater = () => {
		if (timer !== undefined || !stuck.size) return;
		timer = setTimeout(() => {
			timer = undefined;
			wait = Math.min(wait * 2, LONGEST_WAIT);
			retry();
		}, wait);
	};

	class Store implements StateStore {
		private values = new Map<string, Json>();
		private readonly members = new Set<StateMember>();
		private readonly queue: Entry[] = [];
		private sending = false;
		/** Asked to try again while a call was on its way: if that call finds the core out of reach, one more is made at once. */
		private again = false;
		private call: StateCall | undefined;
		private readonly url: Url;

		constructor(url: Url, state: Record<string, Json>) {
			this.url = url;
			this.reset(state);
		}

		join(member: StateMember, call: StateCall, state: Record<string, Json>): void {
			if (!this.members.size) this.reset(state);
			this.members.add(member);
			this.call = call;
			if (this.queue.length) void this.send();
		}

		leave(member: StateMember): void {
			this.members.delete(member);
			this.forgetIfDone();
		}

		get(key: string): Json | undefined {
			return this.values.get(key);
		}
		keys(): string[] {
			return [...this.values.keys()];
		}
		all(): Record<string, Json> {
			return Object.fromEntries(this.values);
		}

		set(member: StateMember, key: string, value: Json): Promise<void> {
			return this.change(member, key, value, false);
		}
		remove(member: StateMember, key: string): Promise<void> {
			return this.change(member, key, undefined, true);
		}

		taken(keys: string[], state: Record<string, Json>, caller: Caller): void {
			const changed: string[] = [];
			for (const key of keys) {
				// A change of this page for the key is still on its way: it is the newer one, and its own echo follows.
				if (this.queue.some((entry) => entry.key === key)) continue;
				const value = Object.hasOwn(state, key) ? state[key] : undefined;
				if (sameJson(this.values.get(key), value)) continue;
				this.put(key, value);
				changed.push(key);
			}
			if (changed.length) this.tell(changed, caller);
		}

		/** Takes in what an earlier visit left for this URL: shown, and sent before this visit's changes. One whose key this visit has already changed is dropped, since the newer change stands. */
		adopt(left: { id: number; key: string; value?: Json }[]): void {
			if (!left.length) return;
			const changed: string[] = [];
			const entries: Entry[] = [];
			for (const change of left) {
				if (this.queue.some((entry) => entry.key === change.key)) {
					outbox.forget(change.id);
					continue;
				}
				const remove = change.value === undefined;
				this.put(change.key, change.value);
				if (!changed.includes(change.key)) changed.push(change.key);
				entries.push({ id: change.id, key: change.key, value: change.value, remove, before: undefined, kept: true, settle: [] });
			}
			// After the one being sent now, before everything else: they are older.
			this.queue.splice(this.sending ? 1 : 0, 0, ...entries);
			if (changed.length) this.tell(changed, this.self());
			if (this.call) void this.send();
		}

		/** Sends the queue's changes one at a time, oldest first, until it is empty or the core cannot be reached. */
		async send(asked = false): Promise<void> {
			if (this.sending) {
				if (asked) this.again = true;
				return;
			}
			if (!this.call) return;
			this.sending = true;
			this.again = false;
			let reached = false;
			while (this.queue.length) {
				const entry = this.queue[0]!;
				try {
					await this.call(entry.remove ? "state.delete" : "state.set", entry.remove ? { url: this.url, key: entry.key } : { url: this.url, key: entry.key, value: entry.value as Json });
				} catch (error) {
					if (isOffline(error)) {
						for (const waiting of this.queue) this.keep(waiting);
						this.sending = false;
						if (this.again) return this.send();
						stuck.add(this);
						retryLater();
						return;
					}
					this.queue.shift();
					this.refused(entry, error);
					reached = true;
					continue;
				}
				this.queue.shift();
				if (entry.kept) outbox.forget(entry.id);
				for (const settle of entry.settle) settle.resolve();
				reached = true;
			}
			this.sending = false;
			stuck.delete(this);
			this.forgetIfDone();
			if (reached) {
				wait = FIRST_WAIT;
				// The core answered this store, so it will answer the others that wait.
				if (stuck.size) retry();
			}
		}

		private change(member: StateMember, key: string, value: Json | undefined, remove: boolean): Promise<void> {
			const before = this.values.get(key);
			this.put(key, value);
			for (const other of this.members) if (other !== member) notify(other, [key], this.self());
			return new Promise<void>((resolve, reject) => {
				const last = this.queue[this.queue.length - 1];
				// Two changes to one key with nothing between them and neither sent yet: only the later one needs to travel.
				if (last && last.key === key && !(this.sending && this.queue.length === 1)) {
					last.value = value;
					last.remove = remove;
					last.settle.push({ resolve, reject });
					if (last.kept) outbox.keep(waitingChange(this.url, last));
				} else {
					const entry: Entry = { id: outbox.nextId(), key, value, remove, before, kept: false, settle: [{ resolve, reject }] };
					this.queue.push(entry);
					// While the core is out of reach, a new change is written down as it is made.
					if (stuck.has(this)) this.keep(entry);
				}
				if (!stuck.has(this)) void this.send();
			});
		}

		/** The core would not take a change: the key goes back to what it held, unless a later change to it still waits. */
		private refused(entry: Entry, error: unknown): void {
			if (entry.kept) outbox.forget(entry.id);
			if (!this.queue.some((later) => later.key === entry.key)) {
				this.put(entry.key, entry.before);
				this.tell([entry.key], { kind: "core" });
			}
			for (const settle of entry.settle) settle.reject(error);
		}

		private keep(entry: Entry): void {
			if (entry.kept) return;
			entry.kept = true;
			outbox.keep(waitingChange(this.url, entry));
		}

		private reset(state: Record<string, Json>): void {
			this.values = new Map(Object.entries(state));
			for (const entry of this.queue) this.put(entry.key, entry.remove ? undefined : entry.value);
		}

		private put(key: string, value: Json | undefined): void {
			if (value === undefined) this.values.delete(key);
			else this.values.set(key, value);
		}

		private tell(keys: string[], caller: Caller): void {
			for (const member of this.members) notify(member, keys, caller);
		}

		private self(): Caller {
			return { kind: this.url.startsWith("#app/") ? "app" : "card", url: this.url };
		}

		private forgetIfDone(): void {
			if (!this.members.size && !this.queue.length && stores.get(this.url) === this) stores.delete(this.url);
		}
	}

	const ready = outbox.ready.then(() => {
		leftRead = true;
		for (const [url, store] of stores) store.adopt(outbox.take(url));
	});

	return {
		ready,
		join(url, member, call, state) {
			let store = stores.get(url);
			if (!store) {
				store = new Store(url, state);
				stores.set(url, store);
				store.join(member, call, state);
				if (leftRead) store.adopt(outbox.take(url));
			} else store.join(member, call, state);
			return store;
		},
		retry,
		waiting: () => stuck.size > 0,
	};
}

/** An app's saved state as the core has it: what `exposure.read` lists as state, else `state.read`. */
export async function readState(call: (name: string, args: unknown) => Promise<unknown>, url: Url): Promise<Record<string, Json>> {
	const plain = (value: unknown): Record<string, Json> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, Json>) : undefined);
	const exposure = plain(await call("exposure.read", { url }).catch(() => undefined));
	return plain(exposure?.state) ?? plain(await call("state.read", { url }).catch(() => undefined)) ?? {};
}

/** True for the failure a call gives when the WebSocket is down. */
export function isOffline(error: unknown): boolean {
	return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "offline";
}

/** Whether two JSON values hold the same thing. */
export function sameJson(a: Json | undefined, b: Json | undefined): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
	const left = a as Record<string, Json>;
	const right = b as Record<string, Json>;
	const keys = Object.keys(left);
	return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}

function waitingChange(url: Url, entry: Entry): { id: number; url: Url; key: string; value?: Json } {
	return entry.remove ? { id: entry.id, url, key: entry.key } : { id: entry.id, url, key: entry.key, value: entry.value as Json };
}

/** One member's listeners failing must not stop the others hearing. */
function notify(member: StateMember, keys: string[], caller: Caller): void {
	try {
		member.changed(keys, caller);
	} catch (error) {
		console.error(error);
	}
}
