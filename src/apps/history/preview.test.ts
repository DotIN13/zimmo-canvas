import { expect, test } from "vitest";
import { keptHere, onlyReads } from "./preview.ts";

test("a card as it was may read, and may change nothing", () => {
	for (const name of ["state.read", "card.read", "canvas.list", "card.history", "card.diff", "link.resolve", "search.find", "picture.get", "agent.events", "app.logs"]) expect(onlyReads(name), name).toBe(true);
	for (const name of ["state.set", "state.delete", "file.write", "file.move", "file.remove", "card.restore", "canvas.insert", "agent.send", "control.run", "window.open", "workspace.update", "exposure.report", "turn.undo"]) expect(onlyReads(name), name).toBe(false);
});

test("a change to its own state is kept on the page only; nothing else that changes is let through", () => {
	expect(keptHere("state.set")).toBe(true);
	expect(keptHere("state.delete")).toBe(true);
	for (const name of ["file.write", "card.restore", "canvas.insert", "agent.send", "state.read"]) expect(keptHere(name), name).toBe(false);
});
