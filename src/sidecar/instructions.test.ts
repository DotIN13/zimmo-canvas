import { expect, test } from "vitest";
import { exposedWords, wordsOf } from "./instructions.ts";

test("what a card exposes goes along as an index: short values, longer ones by size, controls by name", () => {
	const words = exposedWords({ url: "#card/pricing", title: "Pricing", values: { seats: 12 }, larger: { notes: 502 }, controls: ["reset"] });
	expect(words).toBe('It is Pricing (#card/pricing). Its values: seats: 12. Longer values, read with state.read { url: "#card/pricing", pointer }: notes (502 characters). Its controls, run with control.run: reset.');
	expect(wordsOf("Tidy it", { subject: "#card/pricing", exposed: { url: "#card/pricing", values: {}, larger: {}, controls: [] } })).toContain("It is #card/pricing.");
});
