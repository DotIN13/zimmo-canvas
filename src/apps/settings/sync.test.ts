import { expect, test } from "vitest";
import { checkedWords, lookers, megabytes, syncWords } from "./sync.ts";

test("sync says where it stands in a line (B.7)", () => {
	const at = (state: Parameters<typeof syncWords>[0]["state"], more: Partial<Parameters<typeof syncWords>[0]> = {}) => syncWords({ state, waiting: 0, problems: [], ...more });
	expect(at("signed-out")).toEqual({ says: "Not signed in", tone: "quiet" });
	expect(at("off")).toEqual({ says: "Not signed in", tone: "quiet" });
	expect(at("off", { account: { id: "a" } })).toEqual({ says: "Sync is off for this deck", tone: "quiet" });
	expect(at("in-sync")).toEqual({ says: "Everything is synced", tone: "good" });
	expect(at("sending", { waiting: 1 })).toEqual({ says: "Syncing 1 change", tone: "busy" });
	expect(at("sending", { waiting: 3 }).says).toBe("Syncing 3 changes");
	expect(at("offline", { waiting: 2 }).says).toBe("Offline. 2 changes will be sent when the cloud can be reached");
	expect(at("offline").tone).toBe("quiet");
	expect(at("problem", { problems: ["This account keeps as much as it may"] })).toEqual({ says: "This account keeps as much as it may", tone: "bad" });
	expect(at("problem").says).toBe("Something needs a look");
});

test("the last comparison with the cloud is said with what it found (B.7)", () => {
	const now = 1_800_000_000_000;
	expect(checkedWords(null, now)).toBe("Not compared yet");
	expect(checkedWords({ at: now - 5 * 60_000, compared: 12, differed: [] }, now)).toMatch(/^Compared 12 histories .+: all the same$/);
	expect(checkedWords({ at: now - 5 * 60_000, compared: 1, differed: ["canvas/a"] }, now)).toMatch(/^Compared 1 history .+: 1 copy differed and was replaced$/);
	expect(checkedWords({ at: now, compared: 4, differed: ["a", "b"] }, now)).toMatch(/2 copies differed and were replaced$/);
});

test("who may look at a share is said in words (B.10)", () => {
	expect(lookers("link")).toBe("Anyone with the link");
	expect(lookers(["a@example.com"])).toBe("1 person");
	expect(lookers(["a@example.com", "b@example.com"])).toBe("2 people");
});

test("a size a large file starts at is said in whole megabytes (B.7)", () => {
	expect(megabytes(50 * 1024 * 1024)).toBe("50 MB");
	expect(megabytes(52_000_000)).toBe("50 MB");
	expect(megabytes(1000 * 1024 * 1024)).toBe("1 GB");
	expect(megabytes(100)).toBe("1 MB");
});
