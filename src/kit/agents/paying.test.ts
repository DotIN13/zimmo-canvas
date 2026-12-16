import { expect, test } from "vitest";
import { accountTag, payerOf, payersOf } from "./paying.ts";

test("an account's tag is one word: API, its plan, or Subscription", () => {
	expect([
		accountTag({ kind: "api" }),
		accountTag({ kind: "login", method: "api", plan: "max" }),
		accountTag({ kind: "login", method: "subscription", plan: "max" }),
		accountTag({ kind: "login", method: "subscription", plan: "Edu_plus" }),
		accountTag({ kind: "login", method: "subscription" }),
		accountTag({ kind: "machine", plan: "pro" }),
		accountTag({ kind: "machine" }),
	]).toEqual(["API", "API", "Max", "Edu plus", "Subscription", "Pro", undefined]);
});

test("an agent can be paid by its runtime's own login on the server first, then by each account added", () => {
	const codex = { runtime: "codex", title: "Codex", ready: true, accounts: [{ id: "c1", title: "ada@example.com", kind: "login", plan: "Free" }] };
	expect(payersOf(codex)).toEqual([{ id: "", title: "Server's Codex login" }, { id: "c1", title: "ada@example.com", tag: "Free" }]);
	// the server's own login goes by who signed in to it from here, once
	const signed = { runtime: "antigravity", title: "Antigravity", ready: true, accounts: [{ id: "server-antigravity", title: "ada@example.com", kind: "machine" }] };
	expect(payersOf(signed)).toEqual([{ id: "", title: "ada@example.com" }]);
	expect(payersOf(undefined)).toHaveLength(1);
	const payers = payersOf(codex);
	expect([payerOf({ account: "c1" }, payers), payerOf({ account: "machine" }, payers), payerOf({}, payers)]).toEqual(["c1", "", ""]);
});
