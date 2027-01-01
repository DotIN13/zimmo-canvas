import { describe, expect, it, vi } from "vitest";
import { createHeld } from "./held.ts";

interface Win { id: string; x: number; z: number }

describe("what the page holds of a window", () => {
	const came = () => [{ id: "a", x: 10, z: 1 }, { id: "b", x: 50, z: 2 }];

	it("is laid over every workspace that comes until one read after the core took it", () => {
		const again = vi.fn();
		const held = createHeld<Win>(again);
		const early = held.begin();
		const letGo = held.hold("a", { x: 200 });
		held.more("a", { x: 220 });
		const during = held.begin();
		for (const read of [undefined, early, during]) {
			const windows = came();
			held.lay(windows, read);
			expect(windows).toEqual([{ id: "a", x: 220, z: 1 }, { id: "b", x: 50, z: 2 }]);
		}
		letGo();
		expect(again).toHaveBeenCalledTimes(1);
		// one that was on its way when the core took it may still have the old place
		let windows = came();
		held.lay(windows, during);
		expect(windows[0]!.x).toBe(220);
		// one read after has what the core has, whatever that is
		windows = came();
		held.lay(windows, held.begin());
		expect(windows[0]!.x).toBe(10);
	});

	it("stays as long as anything holds the window, and lets go once for each hold", () => {
		const again = vi.fn();
		const held = createHeld<Win>(again);
		const focus = held.hold("a", { z: 9 });
		const drag = held.hold("a", { x: 300 });
		focus();
		focus();
		const windows = came();
		held.lay(windows, held.begin());
		expect(windows[0]).toEqual({ id: "a", x: 300, z: 9 });
		expect(again).not.toHaveBeenCalled();
		drag();
		expect(again).toHaveBeenCalledTimes(1);
	});
});
