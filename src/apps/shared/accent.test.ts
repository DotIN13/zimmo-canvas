import { expect, test } from "vitest";
import { accentFor, APPS, contrast, rgbOf } from "./accent.ts";

test("for every app, in light and in dark, words read on its fill and in its colour on paper", () => {
	for (const [name, app] of Object.entries(APPS)) {
		for (const theme of ["light", "dark"] as const) {
			const accent = accentFor(app.color, theme);
			const paper = rgbOf(theme === "dark" ? "#222329" : "#ffffff");
			expect(contrast(rgbOf(accent.on), rgbOf(accent.fill)), `${name} ${theme}: words on the fill`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(rgbOf(accent.ink), paper), `${name} ${theme}: the colour as words`).toBeGreaterThanOrEqual(4.5);
			// a chosen row is close to the paper, and the page's own ink still reads on it
			expect(contrast(rgbOf(theme === "dark" ? "#ececf0" : "#16181d"), rgbOf(accent.soft)), `${name} ${theme}: ink on a chosen row`).toBeGreaterThanOrEqual(7);
		}
	}
});

test("a colour too light for white words gets dark ones, and keeps its own look", () => {
	const amber = accentFor("#e59a0c", "light");
	expect(amber.fill).toBe("#e59a0c");
	expect(amber.on).toBe("#16181d");
	// blue takes white words as it is
	expect(accentFor("#2563eb", "light")).toMatchObject({ fill: "#2563eb", on: "#ffffff" });
});
