import { expect, test } from "vitest";
import { copyWords, leftWords, originWords, people, shareWords, sizeWords, takenWords, trustWords, whoWords } from "./share-words.ts";

test("a copy says what it holds and what it leaves out (B.10)", () => {
	expect(sizeWords(900)).toBe("900 B");
	expect(sizeWords(20 * 1024)).toBe("20 KB");
	expect(sizeWords(3.5 * 1024 * 1024)).toBe("3.5 MB");
	expect(sizeWords(40 * 1024 * 1024)).toBe("40 MB");
	expect(copyWords({ items: 12, cards: 3, bytes: 20 * 1024 })).toBe("12 items, 3 cards as pictures, 20 KB");
	expect(copyWords({ items: 1, cards: 1, bytes: 10 })).toBe("1 item, 1 card as a picture, 10 B");
	expect(copyWords({ items: 4, bytes: 0 })).toBe("4 items, 0 B");
	expect(leftWords({ "links into the deck": 2, "scripts, handlers and outward links in cards": 7, nothing: 0 })).toEqual(["scripts, handlers and outward links in cards (7)", "links into the deck (2)"]);
	expect(leftWords(undefined)).toEqual([]);
});

test("the people who may look are read from what was typed (B.10)", () => {
	expect(people("Ana@Example.com, bo@example.com  ana@example.com")).toEqual(["ana@example.com", "bo@example.com"]);
	expect(people("")).toEqual([]);
	expect(people("ana@example.com, not an address")).toBeNull();
	expect(whoWords("link")).toBe("Anyone with the link");
	expect(whoWords(["a@x.io"])).toBe("a@x.io");
	expect(whoWords(["a@x.io", "b@x.io", "c@x.io"])).toBe("a@x.io and 2 more");
	expect(whoWords([])).toBe("Nobody yet");
});

test("a share says how it stands (B.10)", () => {
	expect(shareWords({ id: "a", version: 2, seen: { count: 5 } })).toBe("Version 2, looked at 5 times");
	expect(shareWords({ id: "a" })).toBe("Version 1, not looked at yet");
	expect(shareWords({ id: "a", version: 3, seen: { count: 1 }, follows: "current", fork: false, live: true, reports: 2 })).toBe("Version 3, looked at 1 time, follows the canvas, no forking, cards' code goes along, reported 2 times");
	expect(shareWords({ id: "a", down: true })).toMatch(/^Taken down/);
});

test("a fork says where it came from, what is newer and what is trusted (B.10)", () => {
	expect(originWords({ title: "Plan", owner: "Ana", version: 2 })).toEqual({ from: 'Forked from "Plan" by Ana, version 2', stands: "", newer: false });
	expect(originWords({ version: 2, latest: 4 })).toMatchObject({ stands: "Version 4 is there to take", newer: true });
	expect(originWords({ version: 4, latest: 4 })).toMatchObject({ stands: "You have the newest version", newer: false });
	expect(originWords({ version: 4, latest: null, gone: true })).toMatchObject({ newer: false, stands: "Its owner no longer shares it. The fork stays yours" });
	expect(trustWords({ live: false }).can).toBeNull();
	expect(trustWords({ live: true }).can).toBe("trust");
	expect(trustWords({ live: true, trusted: 2, version: 2 }).can).toBe("untrust");
	expect(trustWords({ live: true, trusted: 2, version: 3 })).toMatchObject({ can: "retrust" });
	expect(trustWords({ live: false, trusted: 2, version: 3 }).can).toBe("untrust");
});

test("taking a newer version says what it did (B.10)", () => {
	expect(takenWords({ changed: false })).toBe("You have the newest version");
	expect(takenWords({ changed: true, version: 3, added: 2, updated: 1, removed: 0, kept: 1 })).toBe("Version 3 taken: 2 added, 1 updated. 1 change of yours kept");
	expect(takenWords({ changed: true, version: 3, kept: 2 })).toBe("Version 3 taken: 2 changes of yours kept");
	expect(takenWords({ changed: true, version: 3 })).toBe("Version 3 taken: nothing to change");
});
