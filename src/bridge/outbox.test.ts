import { expect, test } from "vitest";
import { indexedDbOutbox, memoryOutbox, type WaitingChange } from "./outbox.ts";

test("what an earlier visit left is given oldest first, by card, and only once", () => {
	const outbox = memoryOutbox([
		{ id: 30, url: "#card/pricing", key: "seats", value: 3 },
		{ id: 10, url: "#card/pricing", key: "plan", value: "Solo" },
		{ id: 20, url: "#app/notes", key: "open", value: true },
	]);
	expect(outbox.take("#card/pricing").map((change) => change.key)).toEqual(["plan", "seats"]);
	expect(outbox.take("#card/pricing")).toEqual([]);
	expect(outbox.take("#app/notes")).toHaveLength(1);
});

test("ids grow, and follow the clock so a later visit's come after an earlier one's", () => {
	const outbox = memoryOutbox();
	const first = outbox.nextId();
	const second = outbox.nextId();
	expect(second).toBeGreaterThan(first);
	expect(first).toBeGreaterThanOrEqual((Date.now() - 1000) * 1024);
	expect(Number.isSafeInteger(second)).toBe(true);
});

/** The little of IndexedDB the outbox uses: one store of records by id. */
function fakeIndexedDb(records = new Map<number, WaitingChange>()) {
	const request = <T>(result: T) => {
		const made = { result, error: null, onsuccess: null as null | (() => void), onerror: null as null | (() => void), onupgradeneeded: null as null | (() => void) };
		queueMicrotask(() => {
			made.onupgradeneeded?.();
			made.onsuccess?.();
		});
		return made;
	};
	const store = {
		put: (change: WaitingChange) => void records.set(change.id, change),
		delete: (id: number) => void records.delete(id),
		getAll: () => request([...records.values()]),
	};
	const database = { createObjectStore: () => store, transaction: () => ({ objectStore: () => store }) };
	return { records, factory: { open: () => request(database) } as unknown as IDBFactory };
}

test("in IndexedDB: what was kept is there for the next visit, and what was sent is not", async () => {
	const { records, factory } = fakeIndexedDb();
	const first = indexedDbOutbox(factory, null);
	await first.ready;
	first.keep({ id: 1, url: "#card/pricing", key: "plan", value: "Solo" });
	first.keep({ id: 2, url: "#card/pricing", key: "seats", value: 3 });
	first.forget(1);
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect([...records.keys()]).toEqual([2]);

	const next = indexedDbOutbox(factory, null);
	await next.ready;
	expect(next.take("#card/pricing")).toEqual([{ id: 2, url: "#card/pricing", key: "seats", value: 3 }]);
});

test("in IndexedDB: only the page that holds the lock reads what was left, so two pages never send it twice", async () => {
	const { factory } = fakeIndexedDb(new Map([[1, { id: 1, url: "#card/pricing", key: "plan", value: "Solo" }]]));
	let held = false;
	const locks = {
		request: async (_name: string, _options: unknown, run: (lock: object | null) => unknown) => {
			const lock = held ? null : {};
			held = true;
			await run(lock);
		},
	} as unknown as LockManager;
	const first = indexedDbOutbox(factory, locks);
	const second = indexedDbOutbox(factory, locks);
	await Promise.all([first.ready, second.ready]);
	expect(first.take("#card/pricing")).toHaveLength(1);
	expect(second.take("#card/pricing")).toHaveLength(0);
});
