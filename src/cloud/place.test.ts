import { expect, test } from "vitest";
import { placeIn, shareIn } from "./place.ts";

test("the address says which canvas is shown", () => {
	expect(placeIn("")).toEqual({ canvas: null });
	expect(placeIn("#")).toEqual({ canvas: null });
	expect(placeIn("#canvas/launch-plan")).toEqual({ canvas: "launch-plan" });
	expect(placeIn("#canvas/launch%20plan")).toEqual({ canvas: "launch plan" });
	expect(placeIn("#item/launch-plan/title")).toEqual({ canvas: "launch-plan", item: "title" });
	expect(placeIn("#item/launch-plan/group/child")).toEqual({ canvas: "launch-plan", item: "group/child" });
});

test("what is not a canvas of the deck is the list", () => {
	for (const other of ["#card/pricing", "#app/files", "#canvas/", "#canvas/a/b", "#item/only", "#agent/a1", "#anything"]) expect(placeIn(other)).toEqual({ canvas: null });
	// a part that does not read as an escape stays as written
	expect(placeIn("#canvas/100%")).toEqual({ canvas: "100%" });
});

test("a share's link is told from the deck's own address", () => {
	expect(shareIn("/s/k3v9x2m7q4w8z1n5b6c0aa")).toBe("k3v9x2m7q4w8z1n5b6c0aa");
	expect(shareIn("/s/k3v9x2m7q4w8z1n5b6c0aa/")).toBe("k3v9x2m7q4w8z1n5b6c0aa");
	for (const other of ["/", "/account", "/s/", "/s/short", "/s/K3V9X2M7Q4W8", "/s/k3v9x2m7q4w8z1n5b6c0aa/canvas.pen", "/view/s/k3v9x2m7q4w8z1n5b6c0aa"]) expect(shareIn(other)).toBeNull();
});
