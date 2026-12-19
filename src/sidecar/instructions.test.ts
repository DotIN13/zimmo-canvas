import { expect, test } from "vitest";
import { exposedWords, guideFor, wordsOf } from "./instructions.ts";

test("what a card exposes goes along as an index: short values, longer ones by size, controls by name", () => {
	const words = exposedWords({ url: "#card/pricing", title: "Pricing", values: { seats: 12 }, larger: { notes: 502 }, controls: ["reset"] });
	expect(words).toBe('It is Pricing (#card/pricing). Its values: seats: 12. Longer values, read with state.read { url: "#card/pricing", pointer }: notes (502 characters). Its controls, run with control.run: reset.');
	expect(wordsOf("Tidy it", { subject: "#card/pricing", exposed: { url: "#card/pricing", values: {}, larger: {}, controls: [] } })).toContain("It is #card/pricing.");
});

test("an agent still called after its runtime is told to give itself a name and a face, with its own id and the names taken", () => {
	const guide = guideFor({ agent: "ab12cd34", name: "Claude 2", namesItself: { taken: ["Ada", "Narrator"] } });
	expect(guide).toContain('"Claude 2" is only what you are called until you choose');
	expect(guide).toContain('zimmo_call { call: "agent.update", args: { agent: "ab12cd34", set: { name: "…", face: { color: "#rrggbb", emoji: "…" } } } }');
	expect(guide).toContain("none of these, which are taken: Ada, Narrator.");
	// the first agent of a deck has no names to keep clear of
	expect(guideFor({ agent: "ab12cd34", name: "Claude", namesItself: { taken: [] } })).toContain("The name is one short word that suits you.");
	// a runtime that names the deck's tools its own way is told the tool by that name
	expect(guideFor({ agent: "a", name: "pi", namesItself: { taken: [] } }, { toolPrefix: "mcp__zimmo__" })).toContain("mcp__zimmo__zimmo_call { call:");
});

test("an agent with a name of its own, the narrator and an assistant are not told to name themselves", () => {
	for (const options of [{ name: "Ada" }, { name: "Ada", namesItself: null }, { name: "Narrator", role: { narrates: "deck" }, namesItself: { taken: [] } }, { name: "Pat", assistant: { send: "ask" }, namesItself: { taken: [] } }]) {
		expect(guideFor(options)).not.toContain("no name or face of your own");
	}
});
