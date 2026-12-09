import { expect, test } from "vitest";
import { SHORTCUTS, shortcutsWith } from "./shortcuts.ts";

test("every shortcut has an id of its own, keys and what it does", () => {
	const all = SHORTCUTS.flatMap((group) => group.shortcuts);
	expect(new Set(all.map((shortcut) => shortcut.id)).size).toBe(all.length);
	for (const shortcut of all) {
		expect(shortcut.keys.length).toBeGreaterThan(0);
		expect(shortcut.keys.every((keys) => keys.trim() !== "")).toBe(true);
		expect(shortcut.does).not.toBe("");
	}
});

test("the person's own keys take the place of ours, and are marked", () => {
	const shown = shortcutsWith({ launcher: "Command P", find: "  ", nothing: "X" }).flatMap((group) => group.shortcuts);
	expect(shown.find((shortcut) => shortcut.id === "launcher")).toMatchObject({ keys: ["Command P"], changed: true });
	expect(shown.find((shortcut) => shortcut.id === "find")).toMatchObject({ keys: ["Command F"], changed: false });
	expect(shown).toHaveLength(SHORTCUTS.flatMap((group) => group.shortcuts).length);
});

test("settings with no shortcuts of their own, or none that make sense, change nothing", () => {
	for (const own of [{}, null, undefined, [], "keys"]) expect(shortcutsWith(own).every((group) => group.shortcuts.every((shortcut) => !shortcut.changed))).toBe(true);
});
