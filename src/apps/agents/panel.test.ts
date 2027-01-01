import { describe, expect, it } from "vitest";
import rules from "../../../rules/agents.json";
import { fitted, freeBox, overlap } from "./panel.ts";
import { FOOT, SLOT, TOP } from "./spots.ts";

const screen = { width: 1440, height: 900 };
const row = { x: screen.width - rules.face.edge - SLOT, y: TOP, width: SLOT, height: screen.height - TOP };
const home = { x: row.x - 12 - 420, y: 120, width: 420, height: 600 };

describe("where a chat's window first opens (3.5, rules/agents.json)", () => {
	it("is its place beside the face, or beside the chats already there", () => {
		expect(freeBox(home, [], row, screen)).toBe(home);
		const second = freeBox(home, [home], row, screen);
		expect(second).toEqual({ ...home, x: home.x - rules.chat.gap - home.width });
		const third = freeBox(home, [home, second], row, screen);
		expect([home, second].some((other) => overlap(third, other))).toBe(false);
	});

	it("with no room beside them leaves the name of the one it lies over clear", () => {
		const narrow = { width: 700, height: 900 };
		const first = { ...home, x: 200 };
		const over = freeBox(first, [first], { ...row, x: 640 }, narrow);
		expect(over.y).toBeGreaterThan(first.y);
		expect(over.height).toBeGreaterThanOrEqual(rules.chat.smallest.height);
	});

	it("is wholly on the screen", () => {
		const small = { width: 700, height: 600 };
		const box = fitted({ x: 900, y: 700, width: 800, height: 900 }, small);
		expect(box.y).toBe(TOP);
		expect(box.y + box.height).toBeLessThanOrEqual(small.height - FOOT);
	});
});
