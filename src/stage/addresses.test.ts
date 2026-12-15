import { expect, test } from "vitest";
import { addressOf } from "./addresses.ts";

test("an asset is served under /assets/", () => {
	expect(addressOf("#asset/launch/logo.png", "plan")).toBe("/assets/launch/logo.png");
	expect(addressOf("#asset/shared/photos/team one.jpg", "plan")).toBe("/assets/shared/photos/team one.jpg");
});

test("a path is read against the canvas's own file in the deck", () => {
	expect(addressOf("../../assets/launch/logo.png", "plan")).toBe("/assets/launch/logo.png");
	expect(addressOf("sketch.png", "launch-plan")).toBe("/canvases/launch-plan/sketch.png");
});

test("a full address is itself", () => {
	for (const url of ["https://example.com/a.png", "data:image/png;base64,AAAA", "blob:http://localhost/1", "/assets/launch/logo.png"]) expect(addressOf(url, "plan")).toBe(url);
});
