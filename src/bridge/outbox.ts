// The outbox: state changes that could not reach the core because the WebSocket was down. They
// are kept in IndexedDB, so closing the page loses none of them, and `state.ts` sends them in
// order once the core answers again. Nothing is written here while the core is reachable.

import type { Json, Url } from "../api/gen/api.ts";

/** One change to one key of a card's or app's state, waiting to reach the core. */
export interface WaitingChange {
	/** Grows with every change, across visits: the order the changes go in. */
	id: number;
	url: Url;
	key: string;
	/** The value to set; left out when the key is to be removed. */
	value?: Json;
}

export interface Outbox {
	/** Resolves once the changes an earlier visit left behind are read. */
	readonly ready: Promise<void>;
	/** The changes an earlier visit left for this card or app, oldest first. Given once: whoever takes them sends them. */
	take(url: Url): WaitingChange[];
	/** An id later than every id given before, in this visit and in earlier ones. */
	nextId(): number;
	keep(change: WaitingChange): void;
	forget(id: number): void;
}

/** An outbox that lasts as long as the page: for tests, and for a browser that gives a page no IndexedDB. */
export function memoryOutbox(left: WaitingChange[] = []): Outbox {
	const groups = grouped(left);
	const ids = idMaker();
	return {
		ready: Promise.resolve(),
		take: (url) => taken(groups, url),
		nextId: ids,
		keep: () => undefined,
		forget: () => undefined,
	};
}

const DATABASE = "zimmo-state-outbox";
const CHANGES = "changes";

/**
 * The outbox in IndexedDB. Two pages of one deck share the database, so only the page that holds
 * the lock named after it reads what an earlier visit left: the same change is never sent twice.
 * A failure to open or write is said once in the console and the outbox goes on in memory.
 */
export function indexedDbOutbox(factory: IDBFactory, locks: LockManager | null = globalThis.navigator?.locks ?? null): Outbox {
	let groups = new Map<Url, WaitingChange[]>();
	const ids = idMaker();
	let warned = false;
	const failed = (error: unknown) => {
		if (warned) return;
		warned = true;
		console.warn("State changes made while the core is out of reach will not outlast this page:", error);
	};

	const database = new Promise<IDBDatabase>((resolve, reject) => {
		const request = factory.open(DATABASE, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(CHANGES, { keyPath: "id" });
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	database.catch(failed);

	const write = (work: (store: IDBObjectStore) => void) => {
		database.then((db) => work(db.transaction(CHANGES, "readwrite").objectStore(CHANGES))).catch(failed);
	};

	const readAll = () =>
		database.then(
			(db) =>
				new Promise<void>((resolve) => {
					const request = db.transaction(CHANGES, "readonly").objectStore(CHANGES).getAll();
					request.onsuccess = () => {
						groups = grouped(request.result as WaitingChange[]);
						resolve();
					};
					request.onerror = () => resolve();
				}),
		);

	const ready = new Promise<void>((resolve) => {
		if (!locks) return void readAll().then(resolve, resolve);
		locks
			.request(DATABASE, { ifAvailable: true }, (lock) => {
				if (!lock) return resolve();
				readAll().then(resolve, resolve);
				// Held for as long as the page lives: what it leaves behind is the next page's to send.
				return new Promise<void>(() => undefined);
			})
			.catch(() => resolve());
	});

	return {
		ready,
		take: (url) => taken(groups, url),
		nextId: ids,
		keep: (change) => write((store) => store.put(change)),
		forget: (id) => write((store) => store.delete(id)),
	};
}

/** The outbox of this page: in IndexedDB where the browser has it. */
export function browserOutbox(): Outbox {
	try {
		if (typeof indexedDB !== "undefined") return indexedDbOutbox(indexedDB);
	} catch {
		// A page that may not touch storage: the changes wait in memory.
	}
	return memoryOutbox();
}

function grouped(changes: WaitingChange[]): Map<Url, WaitingChange[]> {
	const groups = new Map<Url, WaitingChange[]>();
	for (const change of [...changes].sort((a, b) => a.id - b.id)) {
		const group = groups.get(change.url);
		if (group) group.push(change);
		else groups.set(change.url, [change]);
	}
	return groups;
}

function taken(groups: Map<Url, WaitingChange[]>, url: Url): WaitingChange[] {
	const group = groups.get(url) ?? [];
	groups.delete(url);
	return group;
}

/** Ids that follow the clock, so a later visit's ids come after an earlier one's, and never repeat within a visit. */
function idMaker(): () => number {
	let last = 0;
	return () => (last = Math.max(last + 1, Date.now() * 1024));
}
