import { expect, test } from "vitest";
import { tokensWords } from "../../api/words.ts";
import { colourOf, shareWords } from "./ContextPanel.tsx";

test("a part of the context window is said in tokens and share, and drawn in its own colour (3.22)", () => {
	expect([tokensWords(840), tokensWords(12_400), tokensWords(1_250_000)]).toEqual(["840", "12k", "1.3M"]);
	expect([shareWords(52_000, 400_000), shareWords(300, 400_000), shareWords(0, 400_000), shareWords(10, 0)]).toEqual(["13%", "<1%", "0%", ""]);
	expect(colourOf({ id: "free_space", name: "Free", tokens: 1, kind: "free" }, 0)).toBe("transparent");
	expect(colourOf({ id: "autocompact_buffer", name: "Kept for compacting", tokens: 1, kind: "reserve" }, 0)).toBe("var(--z-line-strong)");
	expect(colourOf({ id: "system_prompt", name: "System prompt", tokens: 1, kind: "used" }, 0)).toBe("#7c5cf5");
	expect(colourOf({ id: "brand_new", name: "New", tokens: 1, kind: "used" }, 1)).toBe("#a855f7");
});

test("an agent with no figures says why: none yet, or its runtime never says", async () => {
	const { noContextWords } = await import("./ContextPanel.tsx");
	const agent = (fields: object) => ({ id: "a", name: "A", runtime: "codex", status: "idle", ...fields }) as never;
	expect(noContextWords(agent({ usage: { context: { used: 10, max: 100 } } }))).toBeUndefined();
	expect(noContextWords(agent({ can: { usage: ["tokens", "context"] } }))).toMatch(/^No figures yet/);
	expect(noContextWords(agent({ can: { usage: ["tokens"] } }))).toMatch(/does not say how full/);
});
