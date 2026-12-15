import { expect, test } from "vitest";
import { madeBy, urlOfPath, type Said } from "./made.ts";

const event = (seq: number, kind: string, data: Record<string, unknown>): Said => ({ seq, turn: "u1", time: seq, kind, author: "agent", data });

test("a file in the deck goes by the URL of what it is part of", () => {
	expect(urlOfPath("cards/pricing/index.html")).toBe("#card/pricing");
	expect(urlOfPath("/deck/canvases/launch-plan/canvas.pen", "/deck")).toBe("#canvas/launch-plan");
	expect(urlOfPath("assets/launch/logo.png")).toBe("#asset/launch/logo.png");
	expect(urlOfPath("apps/notes/server.js")).toBe("#app/notes");
	expect(urlOfPath("deck.json")).toBeUndefined();
});

test("a turn made the files it wrote and what its making calls answered, each once", () => {
	const events = [
		event(1, "tool.call", { id: "t1", name: "mcp__zimmo__card_create", input: { title: "Pricing" } }),
		event(2, "tool.result", { use: "t1", content: JSON.stringify({ url: "#card/pricing", name: "pricing" }) }),
		event(3, "file.changed", { path: "cards/pricing/index.html" }),
		event(4, "tool.call", { id: "t2", name: "canvas.insert", input: { canvas: "launch-plan", item: { type: "note" } } }),
		event(5, "tool.result", { use: "t2", content: JSON.stringify({ item: "note-1" }) }),
		event(6, "message", { text: "Done" }),
	];
	expect(madeBy(events)).toEqual(["#card/pricing", "#item/launch-plan/note-1"]);
});

test("a call that only reads, or one that failed, made nothing", () => {
	const events = [
		event(1, "tool.call", { id: "t1", name: "canvas_read", input: { canvas: "launch-plan" } }),
		event(2, "tool.result", { use: "t1", content: "{\"url\":\"#canvas/launch-plan\"}" }),
		event(3, "tool.call", { id: "t2", name: "card_create", input: { title: "No" } }),
		event(4, "tool.result", { use: "t2", content: "#card/no could not be made", error: true }),
	];
	expect(madeBy(events)).toEqual([]);
});
