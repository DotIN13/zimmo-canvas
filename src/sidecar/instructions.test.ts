import { expect, test } from "vitest";
import { exposedWords, guideFor, wordsOf } from "./instructions.ts";

test("what a card exposes goes along as an index: short values, longer ones by size, controls by name", () => {
	const words = exposedWords({ url: "#card/pricing", title: "Pricing", values: { seats: 12 }, larger: { notes: 502 }, controls: ["reset"] });
	expect(words).toBe('It is Pricing (#card/pricing). Its values: seats: 12. Longer values, read with state.read { url: "#card/pricing", pointer }: notes (502 characters). Its controls, run with control.run: reset.');
	expect(wordsOf("Tidy it", { subject: "#card/pricing", exposed: { url: "#card/pricing", values: {}, larger: {}, controls: [] } })).toContain("It is #card/pricing.");
});

test("the guides are short and name the skill that holds the rest", () => {
	const worker = guideFor({ name: "Ada" });
	const narrator = guideFor({ name: "Narrator", role: { narrates: true } });
	const assistant = guideFor({ name: "Pat", assistant: { send: "ask" } });
	expect(worker).toContain("zimmo_call");
	expect(narrator).toContain('skill_read { name: "narrating" }');
	expect(assistant).toContain('skill_read { name: "assisting" }');
	expect(assistant).toContain("Every plan waits for the person's yes");
	for (const guide of [worker, narrator, assistant]) expect(guide.length).toBeLessThan(1600);
});
