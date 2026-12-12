// Finding words (D.13): spaces run together, case and curly quotes do not matter, and each match
// says where it is in the words, so an agent's quote is found however the lines broke.
import { describe, expect, test } from "vitest";
import { matches, normalize } from "./find.ts";

describe("finding words", () => {
	test("spaces, case and quotes do not matter", () => {
		const words = "The fee is 84,000 US  dollars,\npaid in four parts. 30 days’ notice";
		expect(matches(words, "84,000 us dollars")).toEqual([[11, 28]]);
		expect(words.slice(11, 29)).toBe("84,000 US  dollars");
		expect(matches(words, "dollars, paid")).toHaveLength(1);
		expect(matches(words, "30 days' notice")).toHaveLength(1);
		expect(matches(words, "not there")).toEqual([]);
		expect(matches(words, "  ")).toEqual([]);
	});
	test("every match is found", () => {
		expect(matches("a b a b a", "a b")).toHaveLength(2);
		expect(normalize("  A\t B ").out).toBe("a b ");
	});
});
