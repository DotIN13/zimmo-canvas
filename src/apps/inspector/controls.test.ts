import { expect, test } from "vitest";
import { controlsOf, readArg, startValue } from "./controls.ts";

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
