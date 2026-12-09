import { expect, test } from "vitest";
import rules from "../../rules/devices.json";
import { IDLE, needOf, refreshStep, type RefreshEffect, type RefreshEvent, type RefreshState } from "./refresh.ts";

/** Feeds events in order and answers every effect asked for, with the state at the end. */
function run(events: RefreshEvent[], start: RefreshState = IDLE, given = rules.refresh): { state: RefreshState; effects: RefreshEffect[] } {
	let state = start;
	const effects: RefreshEffect[] = [];
	for (const event of events) {
		const step = refreshStep(state, event, given);
		state = step.state;
		effects.push(...step.effects);
	}
	return { state, effects };
}

test("the wait after the last change is the one in rules/devices.json", () => {
	expect(rules.refresh).toEqual({ settle: 150, typingHold: true });
});

test("a code part changed: the card refreshes after the wait", () => {
	const { state, effects } = run([{ type: "code", version: "v2" }, { type: "settled", typing: false }]);
	expect(effects).toEqual([{ type: "wait", ms: 150 }, { type: "refresh", version: "v2" }]);
	expect(state).toEqual(IDLE);
});

test("a style part changed: the card restyles in place and nothing starts again", () => {
	const { effects } = run([{ type: "style", version: "v2" }, { type: "settled", typing: false }]);
	expect(effects).toEqual([{ type: "wait", ms: 150 }, { type: "restyle", version: "v2" }]);
});

test("many changes make one refresh, with the newest version, after the last of them", () => {
	const { effects } = run([{ type: "code", version: "v2" }, { type: "style", version: "v3" }, { type: "code", version: "v4" }, { type: "settled", typing: false }]);
	expect(effects).toEqual([{ type: "wait", ms: 150 }, { type: "wait", ms: 150 }, { type: "wait", ms: 150 }, { type: "refresh", version: "v4" }]);
});

test("a style change after a code change does not turn the refresh into a restyle", () => {
	const { effects } = run([{ type: "code", version: "v2" }, { type: "style", version: "v3" }, { type: "settled", typing: false }]);
	expect(effects.at(-1)).toEqual({ type: "refresh", version: "v3" });
});

test("while the person is typing the refresh waits and a mark offers it; it happens once they stop", () => {
	const held = run([{ type: "code", version: "v2" }, { type: "settled", typing: true }]);
	expect(held.effects).toEqual([{ type: "wait", ms: 150 }, { type: "mark", shown: true }]);
	expect(held.state.phase).toBe("held");

	const left = run([{ type: "left" }], held.state);
	expect(left.effects).toEqual([{ type: "mark", shown: false }, { type: "refresh", version: "v2" }]);
	expect(left.state).toEqual(IDLE);
});

test("pressing the mark refreshes at once", () => {
	const held = run([{ type: "code", version: "v2" }, { type: "settled", typing: true }]);
	expect(run([{ type: "accepted" }], held.state).effects).toEqual([{ type: "mark", shown: false }, { type: "refresh", version: "v2" }]);
});

test("more changes while the refresh is held only move it to the newest version", () => {
	const held = run([{ type: "code", version: "v2" }, { type: "settled", typing: true }]);
	const more = run([{ type: "style", version: "v3" }, { type: "code", version: "v4" }, { type: "state" }], held.state);
	expect(more.effects).toEqual([]);
	expect(run([{ type: "left" }], more.state).effects.at(-1)).toEqual({ type: "refresh", version: "v4" });
});

test("a restyle does not wait for typing: it starts nothing again", () => {
	const { effects } = run([{ type: "style", version: "v2" }, { type: "settled", typing: true }]);
	expect(effects.at(-1)).toEqual({ type: "restyle", version: "v2" });
});

test("where the rules say typing does not hold, the refresh goes ahead", () => {
	const { effects } = run([{ type: "code", version: "v2" }, { type: "settled", typing: true }], IDLE, { settle: 40, typingHold: false });
	expect(effects).toEqual([{ type: "wait", ms: 40 }, { type: "refresh", version: "v2" }]);
});

test("someone else changed the state of a card that never listens: it refreshes at the version it has", () => {
	const { effects } = run([{ type: "state" }, { type: "settled", typing: false }]);
	expect(effects).toEqual([{ type: "wait", ms: 150 }, { type: "refresh", version: null }]);
});

test("a state change beside a code change refreshes once, at the code's version", () => {
	const { effects } = run([{ type: "code", version: "v2" }, { type: "state" }, { type: "settled", typing: false }]);
	expect(effects.filter((effect) => effect.type === "refresh")).toEqual([{ type: "refresh", version: "v2" }]);
});

test("leaving, pressing or a timer with nothing waiting does nothing", () => {
	expect(run([{ type: "left" }, { type: "accepted" }, { type: "settled", typing: false }])).toEqual({ state: IDLE, effects: [] });
});

test("what changed decides: only stylesheets restyle, anything else refreshes", () => {
	expect(needOf(["style.css"])).toBe("restyle");
	expect(needOf(["style.css", "parts/dark.CSS"])).toBe("restyle");
	expect(needOf(["style.css", "index.html"])).toBe("refresh");
	expect(needOf(["card.json"])).toBe("refresh");
	expect(needOf(["chart.jsx"])).toBe("refresh");
	expect(needOf(["data.json"])).toBe("refresh");
	expect(needOf(["#asset/launch/logo.png"])).toBe("refresh");
	expect(needOf([])).toBe("refresh");
});
