import { expect, test } from "vitest";
import { drawnFace, photoFace } from "./face-drawing.ts";

test("a colour cannot carry anything else into the SVG", () => {
	expect(drawnFace([[[1, 1]]], '#fff"/><script>x</script>')).not.toContain("<script");
});

test("a photo is set inside an SVG only when it is a picture's data", () => {
	expect(photoFace("data:image/webp;base64,AAAA")).toContain('href="data:image/webp;base64,AAAA"');
	expect(photoFace("data:text/html;base64,AAAA")).toBe("");
	expect(photoFace('data:image/png;base64,AA"><script>')).toBe("");
	expect(photoFace("https://example.com/a.png")).toBe("");
});
