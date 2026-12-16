import { expect, test } from "vitest";
import { gathered, madeBy, urlOfPath, type Said } from "./made.ts";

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
	expect(madeBy(events)).toEqual([{ url: "#card/pricing", title: "Pricing" }, { url: "#item/launch-plan/note-1" }]);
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

test("what is drawn inside a frame is the frame, and a card put on a canvas is the card", () => {
	const insert = (seq: number, id: string, item: Record<string, unknown>, parent?: string) => [
		event(seq, "tool.call", { id: `t${seq}`, name: "canvas_insert", input: { canvas: "plan", item: { id, ...item }, ...(parent ? { parent } : {}) } }),
		event(seq + 1, "tool.result", { use: `t${seq}`, content: JSON.stringify({ id }) }),
	];
	const events = [
		event(1, "file.changed", { path: "cards/seats/index.html" }),
		...insert(2, "board", { type: "frame", name: "The board" }),
		...insert(4, "row", { type: "frame", name: "A row" }, "board"),
		...insert(6, "words", { type: "text", name: "Words" }, "row"),
		...insert(8, "seats", { type: "card", name: "Seats card", url: "#card/seats" }),
		...insert(10, "late", { type: "text" }, "older-board"),
	];
	expect(madeBy(events)).toEqual([{ url: "#card/seats" }, { url: "#item/plan/board", title: "The board" }, { url: "#item/plan/older-board" }]);
});

test("a long turn keeps what it made last", () => {
	const events = Array.from({ length: 5 }, (_, at) => event(at + 1, "file.changed", { path: `cards/c${at + 1}/index.html` }));
	expect(madeBy(events, "", 2).map((one) => one.url)).toEqual(["#card/c4", "#card/c5"]);
});

test("three or more pictures of one folder are listed as one, where the first of them stood", () => {
	const things = ["#asset/p/shots/a.png", "#card/seats", "#asset/p/shots/b.png", "#asset/p/plan.pdf", "#asset/p/shots/c.webp", "#asset/p/one.png"].map((url) => ({ url }));
	expect(gathered(things).map((one) => (one.pictures ? one.pictures.map((picture) => picture.url.slice(-5)) : one.thing.url))).toEqual([["a.png", "b.png", ".webp"], "#card/seats", "#asset/p/plan.pdf", "#asset/p/one.png"]);
});
