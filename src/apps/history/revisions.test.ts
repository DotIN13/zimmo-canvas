import { expect, test } from "vitest";
import { turnOf, undoSaid, versionBefore } from "./revisions.ts";

test("only a change an agent made in a turn can be undone as a turn", () => {
	expect(turnOf({ caller: { kind: "agent", id: "a1", turn: "u3" }, turn: "u3" })).toEqual({ agent: "a1", turn: "u3" });
	expect(turnOf({ caller: { kind: "agent", id: "a1", turn: "u3" } })).toEqual({ agent: "a1", turn: "u3" });
	expect(turnOf({ caller: { kind: "agent", id: "a1" } })).toBeUndefined();
	expect(turnOf({ caller: { kind: "person", id: "p" }, turn: "u3" })).toBeUndefined();
});

test("what an undo reached is said, with what clashed", () => {
	expect(undoSaid({ canvases: ["launch-plan"], cards: ["pricing", "sales"], clashes: ["#card/pricing: seats was changed later"] })).toEqual({
		reached: "Taken back on 1 canvas (launch-plan) and 2 cards (pricing, sales).",
		clashes: ["#card/pricing: seats was changed later"],
	});
	expect(undoSaid({})).toEqual({ reached: "That turn had changed nothing that could be taken back.", clashes: [] });
});

test("the version before a change is the one the change before it made", () => {
	const revisions = [{ version: "v3" }, { version: "v2" }, { version: "v1" }];
	expect(versionBefore(revisions, "v3")).toBe("v2");
	expect(versionBefore(revisions, "v2")).toBe("v1");
	expect(versionBefore(revisions, "v1")).toBeUndefined();
	expect(versionBefore(revisions, "gone")).toBeUndefined();
});
