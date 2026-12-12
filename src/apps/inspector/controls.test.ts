import { expect, test } from "vitest";
import { controlsOf, entries, exportJson, exportPath, readArg, rowKind, startValue, stateUrl } from "./controls.ts";

test("controls are read with each argument as the kind of input it needs", () => {
	const controls = controlsOf({
		controls: {
			setPlan: { label: "Set plan", args: { plan: { type: "choice", values: ["Solo", "Team"] }, seats: { type: "number", min: 1, max: 50, step: 1, default: 5 } }, progress: false },
			rebuild: { label: "Rebuild", args: {}, progress: true },
			quick: { args: { size: ["S", "M"], odd: { type: "colour" }, broken: 7 } },
			nothing: null,
		},
	});
	expect(controls.map((control) => [control.name, control.label, control.progress, control.args.map((one) => `${one.name}:${one.arg.type}`)])).toEqual([
		["setPlan", "Set plan", false, ["plan:choice", "seats:number"]],
		["rebuild", "Rebuild", true, []],
		["quick", "quick", false, ["size:choice"]],
	]);
	expect(controlsOf(undefined)).toEqual([]);
	expect(controlsOf({})).toEqual([]);
});

test("a field starts with the default, else the plainest value of its kind", () => {
	expect(startValue({ type: "choice", values: ["Solo", "Team"] })).toBe("Solo");
	expect(startValue({ type: "choice", values: ["Solo", "Team"], default: "Team" })).toBe("Team");
	expect(startValue({ type: "number", default: 5 })).toBe("5");
	expect(startValue({ type: "number" })).toBe("");
	expect(startValue({ type: "text" })).toBe("");
	expect(startValue({ type: "switch" })).toBe(false);
	expect(startValue({ type: "switch", default: true })).toBe(true);
});

test("a field's words become the argument, or say why they cannot", () => {
	expect(readArg("seats", { type: "number", min: 1, max: 50 }, "12")).toEqual({ value: 12 });
	expect(readArg("seats", { type: "number", min: 1 }, "0")).toEqual({ error: "seats must be at least 1." });
	expect(readArg("seats", { type: "number", max: 50, label: "Seats" }, "51")).toEqual({ error: "Seats must be at most 50." });
	expect(readArg("seats", { type: "number" }, "many")).toEqual({ error: "seats must be a number." });
	expect(readArg("note", { type: "text" }, "")).toEqual({ error: "note is needed." });
	expect(readArg("note", { type: "text", required: false }, " ")).toEqual({});
	expect(readArg("note", { type: "text" }, "hello")).toEqual({ value: "hello" });
	expect(readArg("yearly", { type: "switch" }, true)).toEqual({ value: true });
	expect(readArg("yearly", { type: "switch" }, false)).toEqual({ value: false });
	expect(readArg("plan", { type: "choice", values: ["Solo"] }, "Solo")).toEqual({ value: "Solo" });
	expect(readArg("logo", { type: "file" }, "#asset/launch/logo.png")).toEqual({ value: "#asset/launch/logo.png" });
});

test("a state value has a URL, and a card's export has a place beside it", () => {
	expect(stateUrl("#card/pricing", "plan")).toBe("#card/pricing/state/plan");
	expect(stateUrl("#app/notes", "open tab")).toBe("#app/notes/state/open%20tab");
	expect(exportPath("#card/pricing")).toBe("cards/pricing/state-export.json");
	expect(exportPath("#app/notes")).toBeNull();
});

test("the export holds the saved state, and the computed values when there are any", () => {
	expect(JSON.parse(exportJson({ state: { plan: "Team" }, computed: { total: 120 } }))).toEqual({ state: { plan: "Team" }, computed: { total: 120 } });
	expect(JSON.parse(exportJson({ state: { plan: "Team" }, computed: {} }))).toEqual({ state: { plan: "Team" } });
	expect(JSON.parse(exportJson({}))).toEqual({ state: {} });
});

test("only a record has entries", () => {
	expect(entries({ plan: "Team", seats: 12 })).toEqual([["plan", "Team"], ["seats", 12]]);
	expect(entries([1, 2])).toEqual([]);
	expect(entries(null)).toEqual([]);
	expect(entries(undefined)).toEqual([]);
});

test("how a control sits in its row: a button, a few words to press, or fields under it", () => {
	const control = (args: Record<string, unknown>) => controlsOf({ controls: { one: { label: "One", args } } })[0]!;
	expect(rowKind(control({}))).toEqual({ kind: "run" });
	expect(rowKind(control({ plan: ["Solo", "Team", "Business"] }))).toEqual({ kind: "choice", name: "plan", values: ["Solo", "Team", "Business"] });
	expect(rowKind(control({ plan: ["A", "B", "C", "D", "E"] }))).toEqual({ kind: "fields" });
	expect(rowKind(control({ plan: ["A very long name for a plan", "Another long one"] }))).toEqual({ kind: "fields" });
	expect(rowKind(control({ plan: ["Solo", "Team"], seats: { type: "number" } }))).toEqual({ kind: "fields" });
	expect(rowKind(control({ seats: { type: "number" } }))).toEqual({ kind: "fields" });
});

test("a list argument is typed as values with commas between (D.7)", () => {
	const pages = { type: "list" as const, of: "number" as const, label: "Pages" };
	expect(controlsOf({ controls: { turn: { label: "Turn", args: { pages } } } })[0]!.args[0]!.arg).toEqual(pages);
	expect(readArg("pages", pages, "2, 3,5")).toEqual({ value: [2, 3, 5] });
	expect(readArg("pages", pages, "2, x").error).toMatch(/numbers with commas/);
	expect(readArg("tags", { type: "list", of: "text" }, "a, b")).toEqual({ value: ["a", "b"] });
	expect(startValue({ ...pages, default: [1, 2] })).toBe("1, 2");
});
