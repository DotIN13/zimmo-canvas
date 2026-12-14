import { describe, expect, it } from "vitest";
import { kindsOf } from "./add-account.ts";

describe("the Add account choices", () => {
	it("are Claude subscription and Claude API before the runtimes have answered", () => {
		expect(kindsOf([]).map((one) => one.title)).toEqual(["Claude subscription", "Claude API"]);
	});

	it("read \"<provider> subscription\" and \"<provider> API\", runtime by runtime, Claude's first", () => {
		const kinds = kindsOf([
			{ runtime: "codex", title: "Codex", auth: { key: "OPENAI_API_KEY", keyTitle: "OpenAI API key", login: [{ method: "chatgpt", title: "ChatGPT subscription", sub: "Plus or Pro, for Codex" }] } },
			{ runtime: "claude", title: "Claude", auth: { key: "ANTHROPIC_API_KEY", keyTitle: "Claude API key", login: [{ method: "subscription", title: "Claude subscription" }, { method: "api", title: "Anthropic Console", api: true }] } },
			{ runtime: "antigravity", title: "Antigravity", auth: { key: "GEMINI_API_KEY", keyTitle: "Gemini API key", login: [{ method: "google", title: "Google AI subscription", shared: true }] } },
			{ runtime: "opencode", title: "OpenCode", auth: { key: "OPENCODE_API_KEY", keyTitle: "OpenCode Zen API key" } },
			{ runtime: "echo", title: "Echo" },
		]);
		expect(kinds.map((one) => [one.id, one.title])).toEqual([
			["claude/subscription", "Claude subscription"],
			["claude/key", "Claude API"],
			["codex/chatgpt", "ChatGPT subscription"],
			["codex/key", "OpenAI API"],
			["antigravity/google", "Google AI subscription"],
			["antigravity/key", "Gemini API"],
			["opencode/key", "OpenCode Zen API"],
		]);
		// the Console sign-in is the API choice's way without a key, not a choice of its own
		expect(kinds[1]!.signIns).toEqual([{ method: "api", title: "Anthropic Console" }]);
		expect(kinds[3]!.sub).toBe("Pay as you go, for Codex");
	});
});
