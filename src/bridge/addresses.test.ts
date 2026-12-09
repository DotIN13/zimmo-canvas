import { expect, test } from "vitest";
import { fileAddress, selfOfLocation } from "./addresses.ts";

test("a card's or app's own file is served from its folder", () => {
	expect(fileAddress("#card/pricing", "data.json")).toBe("/cards/pricing/data.json");
	expect(fileAddress("#card/pricing", "index.html")).toBe("/cards/pricing/index.html");
	expect(fileAddress("#card/pricing", "parts/chart.js?x=1")).toBe("/cards/pricing/parts/chart.js?x=1");
	expect(fileAddress("#app/notes", "icon.svg")).toBe("/app/notes/icon.svg");
	expect(fileAddress("#app/notes", "")).toBe("/app/notes/");
	expect(fileAddress("#card/team pricing", "a b.json")).toBe("/cards/team%20pricing/a%20b.json");
});

test("an asset, a file outside the deck and a web address each go where the core serves them", () => {
	expect(fileAddress("#card/pricing", "#asset/launch/logo.png")).toBe("/assets/launch/logo.png");
	expect(fileAddress("#card/pricing", "#asset/shared/fonts/Inter Var.woff2")).toBe("/assets/shared/fonts/Inter%20Var.woff2");
	expect(fileAddress("#card/pricing", "file:///Volumes/Media/launch%20cut.mp4")).toBe("/outside?path=%2FVolumes%2FMedia%2Flaunch%20cut.mp4");
	expect(fileAddress("#card/pricing", "https://example.com/a.png")).toBe("https://example.com/a.png");
	expect(fileAddress("#card/pricing", "data:text/plain,hi")).toBe("data:text/plain,hi");
});

test("a page's address says which app or card it is", () => {
	expect(selfOfLocation("/app/notes/")).toBe("#app/notes");
	expect(selfOfLocation("/app/notes/pages/list.html")).toBe("#app/notes");
	expect(selfOfLocation("/app/team%20notes/")).toBe("#app/team notes");
	expect(selfOfLocation("/cards/pricing/index.html")).toBe("#card/pricing");
	expect(selfOfLocation("/")).toBeNull();
	expect(selfOfLocation("/shell/index.html")).toBeNull();
});
