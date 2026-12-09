import { expect, test } from "vitest";
import { changeDetail, changeTitle, kindWord, linesChanged, shown, subjectOf, turnOf, undoSaid, versionBefore, whatChanged } from "./revisions.ts";

test("the subject is a canvas, a card or an app by its URL", () => {
	expect(subjectOf("#canvas/launch-plan")).toEqual({ kind: "canvas", name: "launch-plan", url: "#canvas/launch-plan" });
	expect(subjectOf(" #card/team%20pricing ")).toEqual({ kind: "card", name: "team pricing", url: "#card/team%20pricing" });
	expect(subjectOf("#app/notes")).toMatchObject({ kind: "app", name: "notes" });
	expect(subjectOf("")).toEqual({ kind: "none" });
	expect(subjectOf("#item/launch-plan/note")).toEqual({ kind: "none" });
	expect(subjectOf("#card/pricing/state/plan")).toEqual({ kind: "none" });
});

test("what a change did is its summary, else its files or its keys", () => {
	expect(whatChanged({ kind: "canvas", summary: "1 item added" })).toBe("1 item added");
	expect(whatChanged({ kind: "code", files: [{ path: "index.html" }, { path: "style.css" }] })).toBe("Changed index.html, style.css");
	expect(whatChanged({ kind: "state", keys: ["plan", "seats"] })).toBe("Set plan, seats");
	expect(whatChanged({ kind: "state" })).toBe("Changed its state");
	expect(whatChanged({ kind: "canvas" })).toBe("Changed the canvas");
	expect(whatChanged({ kind: "code" })).toBe("Changed its code");
});

test("lines added and removed are summed over the files", () => {
	expect(linesChanged({ files: [{ path: "index.html", added: 12, removed: 3 }, { path: "style.css", added: 1 }] })).toBe("+13 −3");
	expect(linesChanged({ files: [] })).toBe("");
	expect(linesChanged({})).toBe("");
});

test("the kind of a change is a word", () => {
	expect(["canvas", "state", "code", "created", "other"].map(kindWord)).toEqual(["Canvas", "State", "Code", "Made", "other"]);
});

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

test("the list shows a card's code, its state or both; the change that made it shows in each", () => {
	const revisions = [{ kind: "state" as const }, { kind: "code" as const }, { kind: "state" as const }, { kind: "created" as const }];
	expect(shown(revisions, "both")).toHaveLength(4);
	expect(shown(revisions, "code").map((revision) => revision.kind)).toEqual(["code", "created"]);
	expect(shown(revisions, "state").map((revision) => revision.kind)).toEqual(["state", "state", "created"]);
});

test("the version before a change is the one the change before it made", () => {
	const revisions = [{ version: "v3" }, { version: "v2" }, { version: "v1" }];
	expect(versionBefore(revisions, "v3")).toBe("v2");
	expect(versionBefore(revisions, "v2")).toBe("v1");
	expect(versionBefore(revisions, "v1")).toBeUndefined();
	expect(versionBefore(revisions, "gone")).toBeUndefined();
});

test("a change's line: what it set from and to once known, and how much code it changed", () => {
	expect(changeTitle({ kind: "state", summary: "seats set", keys: ["seats"] }, [{ key: "seats", before: 12, after: 15 }], "card")).toBe("Set seats from 12 to 15");
	expect(changeTitle({ kind: "state", summary: "seats set", keys: ["plan", "seats"] }, undefined, "card")).toBe("Set plan and seats");
	expect(changeTitle({ kind: "state", summary: "State restored", keys: ["seats"] }, [{ key: "seats", before: 15, after: 12 }], "card")).toBe("State restored");
	expect(changeTitle({ kind: "code", summary: "Changed index.html" }, undefined, "card")).toBe("Changed index.html");
	expect(changeTitle({ kind: "created", summary: "Made" }, undefined, "card")).toBe("Made the card");
	expect(changeTitle({ kind: "created" }, undefined, "canvas")).toBe("Made the canvas");
	expect(changeTitle({ kind: "canvas", summary: "1 item added" }, undefined, "canvas")).toBe("1 item added");

	expect(changeDetail({ kind: "code", files: [{ path: "a", added: 24, removed: 6 }] })).toBe("24 lines added, 6 removed");
	expect(changeDetail({ kind: "code", files: [{ path: "a", added: 1 }] })).toBe("1 line added");
	expect(changeDetail({ kind: "code", files: [{ path: "a" }, { path: "b" }] })).toBe("2 files");
	expect(changeDetail({ kind: "state" })).toBe("State");
	expect(changeDetail({ kind: "canvas" })).toBe("Canvas");
	expect(changeDetail({ kind: "created" })).toBe("Code and state");
});
