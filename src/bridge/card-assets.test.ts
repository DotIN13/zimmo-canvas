import { expect, test } from "vitest";
import { AssetsUsed, assetIsNew, freshAddress } from "./card-assets.ts";

test("a card uses the assets it asked for, by either spelling, and everything in a folder it asked for", () => {
	const used = new AssetsUsed();
	for (const name of ["#asset/m/elf one.glb", "#asset/skin/", "data.json", "file:///tmp/a.png"]) used.add(name);
	expect(["#asset/m/elf%20one.glb", "#asset/skin/lids.jpg"].map((url) => used.has(url))).toEqual([true, true]);
	expect(["#asset/m/elf.glb", "#asset/skinny.jpg", "data.json", "file:///tmp/a.png"].map((url) => used.has(url))).toEqual([false, false, false, false]);
});

test("an asset that changed gets a new address, and no other does", () => {
	expect(freshAddress("#asset/m/a b.png", "/assets/m/a%20b.png")).toBe("/assets/m/a%20b.png");
	assetIsNew("#asset/m/a%20b.png");
	expect(freshAddress("#asset/m/a b.png", "/assets/m/a%20b.png")).toMatch(/^\/assets\/m\/a%20b\.png\?changed=\w+$/);
	expect(freshAddress("#asset/m/c.png", "/assets/m/c.png")).toBe("/assets/m/c.png");
});
