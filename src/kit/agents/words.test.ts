// The words of a message (spec 3.5): marked words go under it as a quote and come apart again,
// and a tool's answer is cut to its first line.

import { expect, test } from "vitest";
import { firstLine, quoteOf, quoteUnder } from "./words.ts";

test("marked words go under a message as a quote, line by line, and come apart again as they were", () => {
	const marked = "# Plan\n\nTwelve seats for now.";
	expect(quoteOf(marked)).toBe("> # Plan\n> \n> Twelve seats for now.");
	expect(quoteUnder(`What is this about?\n\n${quoteOf(marked)}`)).toEqual({ said: "What is this about?", quote: marked });
});

test("a message with no quote under it, or that is a quote from its first line, is the person's own words", () => {
	expect(quoteUnder("Hello\nthere")).toEqual({ said: "Hello\nthere", quote: "" });
	expect(quoteUnder("> quoted from the start")).toEqual({ said: "> quoted from the start", quote: "" });
	// a line that starts with ">" straight under the words, with no empty line between, is part of them
	expect(quoteUnder("Compare\n> this")).toEqual({ said: "Compare\n> this", quote: "" });
});

test("a long marked passage is cut, and says it was", () => {
	const quote = quoteOf("a".repeat(7000));
	expect(quote.endsWith("\n> …")).toBe(true);
	expect(quote.length).toBeLessThan(6100);
});

test("a tool's answer shows as its first line; data shows as nothing", () => {
	expect(firstLine("Done\nand more")).toBe("Done");
	expect(firstLine('{"ok":true}')).toBe("");
	expect(firstLine("x".repeat(60))).toHaveLength(48);
});
