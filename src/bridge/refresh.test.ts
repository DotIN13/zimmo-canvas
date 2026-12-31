import { expect, test } from "vitest";
import rules from "../../rules/devices.json";
import { IDLE, refreshStep, type RefreshEffect, type RefreshEvent, type RefreshState } from "./refresh.ts";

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

test("a restyle does not wait for typing: it starts nothing again", () => {
	const { effects } = run([{ type: "style", version: "v2" }, { type: "settled", typing: true }]);
	expect(effects.at(-1)).toEqual({ type: "restyle", version: "v2" });
});

test("someone else changed the state of a card that never listens: it refreshes at the version it has", () => {
	const { effects } = run([{ type: "state" }, { type: "settled", typing: false }]);
	expect(effects).toEqual([{ type: "wait", ms: 150 }, { type: "refresh", version: null }]);
});

test("a state change beside a code change refreshes once, at the code's version", () => {
	const { effects } = run([{ type: "code", version: "v2" }, { type: "state" }, { type: "settled", typing: false }]);
	expect(effects.filter((effect) => effect.type === "refresh")).toEqual([{ type: "refresh", version: "v2" }]);
});

test("an asset it loads changed: the card refreshes at the version it has, after the longer wait", () => {
	const { effects } = run([{ type: "asset" }, { type: "asset" }, { type: "settled", typing: false }]);
	expect(effects).toEqual([{ type: "wait", ms: 600 }, { type: "wait", ms: 600 }, { type: "refresh", version: null }]);
});
