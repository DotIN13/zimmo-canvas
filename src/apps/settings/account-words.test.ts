import { expect, test } from "vitest";
import { accountGroups, accountTag, accountWords } from "./account-words.ts";

test("how an account pays is said in words", () => {
	expect([accountWords({ kind: "machine" }), accountWords({ kind: "api" }), accountWords({ kind: "folder" }), accountWords({})]).toEqual(["Signed in on the server", "API key", "Claude login", ""]);
	// a Claude sign-in says its way; the plan is its tag
	expect([accountWords({ kind: "login", method: "subscription" }), accountWords({ kind: "login", method: "api" })]).toEqual(["Claude subscription", "Anthropic Console"]);
	// another runtime's sign-in or key says its own way, never Claude's
	const codex = { auth: { keyTitle: "OpenAI API key", login: [{ method: "chatgpt", title: "ChatGPT subscription" }] } };
	expect([accountWords({ kind: "login", runtime: "codex", method: "subscription" }, codex), accountWords({ kind: "api", runtime: "codex" }, codex)]).toEqual(["ChatGPT subscription", "OpenAI API key"]);
});

test("an account's tag is one word: API, its plan, or Subscription", () => {
	expect([
		accountTag({ kind: "api" }),
		accountTag({ kind: "login", method: "api", plan: "max" }),
		accountTag({ kind: "login", method: "subscription", plan: "max" }),
		accountTag({ kind: "login", method: "subscription", plan: "Plus" }),
		accountTag({ kind: "login", method: "subscription" }),
		accountTag({ kind: "machine", plan: "pro" }),
		accountTag({ kind: "machine" }),
	]).toEqual(["API", "API", "Max", "Plus", "Subscription", "Pro", undefined]);
});

test("accounts are grouped by runtime, in the runtimes' order, and a runtime with none is left out", () => {
	const listed = [{ id: "machine", runtime: "claude" }, { id: "c1", runtime: "codex" }, { id: "server-antigravity", runtime: "antigravity" }, { id: "k1", runtime: "claude" }];
	const groups = accountGroups(listed, [{ runtime: "claude", title: "Claude" }, { runtime: "codex", title: "Codex" }, { runtime: "pi", title: "Pi" }, { runtime: "antigravity", title: "Antigravity" }]);
	expect(groups.map((group) => [group.title, group.accounts.map((one) => one.id)])).toEqual([["Claude", ["machine", "k1"]], ["Codex", ["c1"]], ["Antigravity", ["server-antigravity"]]]);
});
