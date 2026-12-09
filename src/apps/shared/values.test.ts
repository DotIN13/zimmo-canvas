import { expect, test } from "vitest";
import { count, cut, kindOf, lowerFirst, showValue, size, stateWords, who } from "./values.ts";

test("a value is shown on one line, in words where it has them", () => {
	expect(showValue("Team")).toBe("Team");
	expect(showValue("")).toBe("empty");
	expect(showValue(12)).toBe("12");
	expect(showValue(0.1 + 0.2)).toBe("0.3");
	expect(showValue(true)).toBe("on");
	expect(showValue(false)).toBe("off");
	expect(showValue(null)).toBe("nothing");
	expect(showValue(undefined)).toBe("not set");
	expect(showValue({ seats: 12, plans: ["Solo", "Team"] })).toBe('{"seats":12,"plans":["Solo","Team"]}');
	expect(showValue("x".repeat(300))).toHaveLength(160);
});

test("the kind of a value is one word", () => {
	expect([kindOf("a"), kindOf(1), kindOf(false), kindOf([1]), kindOf({}), kindOf(null)]).toEqual(["text", "number", "switch", "list", "record", "nothing"]);
});

test("who made a change reads as a person would say it", () => {
	const agents = [{ id: "a1", name: "Ada" }];
	expect(who({ kind: "person", id: "dotin13" }, agents)).toBe("You");
	expect(who({ kind: "agent", id: "a1", turn: "u2" }, agents)).toBe("Ada");
	expect(who({ kind: "agent", id: "gone" }, agents)).toBe("An agent that is gone");
	expect(who({ kind: "card", url: "#card/pricing" }, agents)).toBe("The card itself");
	expect(who({ kind: "app", url: "#app/inspector" }, agents)).toBe("The app inspector");
	expect(who({ kind: "file", path: "cards/pricing/index.html" }, agents)).toBe("A hand edit of cards/pricing/index.html");
	expect(who({ kind: "core" }, agents)).toBe("ZimmoCanvas");
	expect(who(undefined, agents)).toBe("Someone");
});

test("sizes and counts", () => {
	expect([size(812), size(4200), size(52_000), size(1_300_000)]).toEqual(["812 B", "4.2 kB", "52 kB", "1.3 MB"]);
	expect([count(1, "step"), count(3, "step"), count(2, "reply", "replies")]).toEqual(["1 step", "3 steps", "2 replies"]);
	expect(cut("a long line of words", 10)).toBe("a long li…");
});

test("what a change to a state did, as a sentence starts", () => {
	expect(stateWords([{ key: "seats", before: 12, after: 15 }])).toBe("Set seats from 12 to 15");
	expect(stateWords([{ key: "plan", before: null, after: "Team" }])).toBe("Set plan to Team");
	expect(stateWords([{ key: "plan", after: "Team" }])).toBe("Set plan to Team");
	expect(stateWords([{ key: "yearly", before: true }])).toBe("Removed yearly");
	expect(stateWords([{ key: "yearly", before: false, after: true }])).toBe("Set yearly from off to on");
	expect(stateWords([{ key: "plan", after: "Team" }, { key: "seats", after: 12 }])).toBe("Set plan and seats");
	expect(stateWords([{ key: "a", after: 1 }, { key: "b", after: 2 }, { key: "c", after: 3 }])).toBe("Set 3 values");
	expect(stateWords([], ["plan"])).toBe("Set plan");
	expect(stateWords([])).toBe("Changed its state");
	expect(lowerFirst("Set plan to Team")).toBe("set plan to Team");
});
