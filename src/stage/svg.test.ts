import { expect, test } from "vitest";
import { isSvg, sizeOf } from "./svg.ts";

test("an SVG is known by its type, its address or how its text begins", () => {
	expect(isSvg("image/svg+xml", "#asset/a/b", "")).toBe(true);
	expect(isSvg("", "#asset/shared/lily.svg", "")).toBe(true);
	expect(isSvg("application/octet-stream", "/x", '<?xml version="1.0"?>\n<!-- made by hand --><svg xmlns="http://www.w3.org/2000/svg">')).toBe(true);
	expect(isSvg("image/png", "/x.png", "\u0089PNG")).toBe(false);
});

test("an SVG with only a viewBox is drawn at the viewBox's shape", () => {
	expect(sizeOf('<svg viewBox="0 0 520 400">', 0, 0)).toEqual([520, 400]);
	expect(sizeOf("<svg>", 300, 150)).toEqual([300, 150]);
	expect(sizeOf("<svg>", 0, 0)).toEqual([1024, 1024]);
});
