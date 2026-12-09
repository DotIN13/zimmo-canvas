import { expect, test } from "vitest";
import { drawnFace, photoFace, strokePath } from "./face-drawing.ts";

test("a stroke is a path through its points, and a single point is a dot", () => {
	expect(strokePath([[10, 20], [30.26, 40.04], [50, 60]])).toBe("M10 20L30.3 40L50 60");
	expect(strokePath([[48, 48]])).toBe("M48 48h0.01");
	expect(strokePath([])).toBe("");
});

test("a drawn face is its strokes in white on the face's colour", () => {
	const svg = drawnFace([[[30, 40], [30, 44]], [[66, 40], [66, 44]], [[30, 64], [48, 72], [66, 64]]], "#17a673");
	expect(svg).toContain('viewBox="0 0 96 96"');
	expect(svg).toContain('<rect width="96" height="96" fill="#17a673"/>');
	expect(svg).toContain('d="M30 40L30 44M66 40L66 44M30 64L48 72L66 64"');
	expect(svg).toContain('stroke="#fff"');
	expect(drawnFace([], "#17a673")).toBe("");
});

test("a colour cannot carry anything else into the SVG", () => {
	expect(drawnFace([[[1, 1]]], '#fff"/><script>x</script>')).not.toContain("<script");
});

test("a photo is set inside an SVG only when it is a picture's data", () => {
	expect(photoFace("data:image/webp;base64,AAAA")).toContain('href="data:image/webp;base64,AAAA"');
	expect(photoFace("data:text/html;base64,AAAA")).toBe("");
	expect(photoFace('data:image/png;base64,AA"><script>')).toBe("");
	expect(photoFace("https://example.com/a.png")).toBe("");
});
