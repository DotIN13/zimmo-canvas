// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { playsAloud } from "./playing.ts";

/** A page with one sound or video in the state given. */
function page(kind: "video" | "audio", state: Partial<HTMLMediaElement>): HTMLElement {
	const root = document.createElement("div");
	const media = document.createElement(kind);
	const all = { paused: false, ended: false, muted: false, volume: 1, ...state };
	for (const [name, value] of Object.entries(all)) Object.defineProperty(media, name, { value });
	root.append(media);
	return root;
}

test("only what the person hears counts as playing", () => {
	expect(playsAloud(page("video", {}))).toBe(true);
	expect(playsAloud(page("audio", {}))).toBe(true);
	expect(playsAloud(page("video", { muted: true }))).toBe(false);
	expect(playsAloud(page("video", { volume: 0 }))).toBe(false);
	expect(playsAloud(page("audio", { paused: true }))).toBe(false);
	expect(playsAloud(page("audio", { ended: true }))).toBe(false);
	expect(playsAloud(document.createElement("div"))).toBe(false);
	expect(playsAloud(null)).toBe(false);
});
