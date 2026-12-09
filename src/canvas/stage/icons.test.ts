import { expect, test } from "vitest";
import { pathsIn } from "./icons.ts";
import notice from "./icons/LUCIDE-LICENSE?raw";
import data from "./icons/lucide.json";

/** The data file as it is kept in the repository. */
const file = data as unknown as { about: string; icons: Record<string, string[]>; aliases: Record<string, string> };

test("the file holds lucide's icons as path data, and its notice is beside it", () => {
	expect(Object.keys(file.icons).length).toBeGreaterThan(1500);
	expect(file.about).toContain("ISC");
	expect(notice).toContain("ISC License");
	// every icon is paths alone: circles, lines and rectangles were turned into paths
	for (const paths of Object.values(file.icons)) for (const d of paths) expect(d).toMatch(/^[Mm]/);
});

test("an icon is found by the name a canvas gives it", () => {
	expect(pathsIn(file, "house")).toHaveLength(2);
	expect(pathsIn(file, " House ")).toEqual(pathsIn(file, "house"));
	expect(pathsIn(file, "circleCheck")).toEqual(pathsIn(file, "circle-check"));
	expect(pathsIn(file, "arrow_right")).toEqual(pathsIn(file, "arrow-right"));
});

test("lucide's older names still find their icon", () => {
	expect(pathsIn(file, "home")).toEqual(pathsIn(file, "house"));
	expect(pathsIn(file, "check-circle")).toEqual(pathsIn(file, "circle-check-big"));
	expect(pathsIn(file, "edit")).toEqual(pathsIn(file, "square-pen"));
});

test("a name the file does not have has no paths", () => {
	expect(pathsIn(file, "no-such-icon")).toEqual([]);
	expect(pathsIn(file, "")).toEqual([]);
});
