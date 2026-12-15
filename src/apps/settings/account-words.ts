// What Settings says about an account without a page (spec 3.10): the accounts grouped by the
// runtime they sign in to, how one pays in words, and the one word of its tag.

import type { Answer } from "../../api/gen/api.ts";

export type Runtime = Answer<"runtime.list">[number];
export type Account = Answer<"account.list">[number];

/** The accounts by runtime, in the order the runtimes are listed, each group under its runtime's
 * name: a Codex sign-in is never shown among Claude's. A runtime with no account is left out. */
export function accountGroups<A extends { runtime?: string }>(accounts: A[], runtimes: { runtime: string; title?: string }[]): { runtime: string; title: string; accounts: A[] }[] {
	const order = [...runtimes.map((one) => one.runtime), ...accounts.map((one) => one.runtime ?? "claude")];
	const ids = order.filter((id, at) => order.indexOf(id) === at);
	return ids
		.map((id) => ({ runtime: id, title: runtimes.find((one) => one.runtime === id)?.title ?? id, accounts: accounts.filter((one) => (one.runtime ?? "claude") === id) }))
		.filter((group) => group.accounts.length > 0);
}

/** How an account pays, in words: a Claude plan by its name, a Console account, a key or a login folder. */
export function accountWords(account: { kind?: string; method?: string; runtime?: string }, runtime?: { auth?: { keyTitle?: string; login?: { method: string; title: string; api?: boolean }[] } }): string {
	if (account.kind === "login" && (account.runtime ?? "claude") === "claude") return account.method === "api" ? "Anthropic Console" : "Claude subscription";
	if (account.kind === "login") {
		// another runtime's sign-in says its own way ("ChatGPT subscription"), never Claude's
		const ways = runtime?.auth?.login ?? [];
		return (ways.find((one) => one.method === account.method) ?? ways.find((one) => !one.api))?.title ?? "Signed in";
	}
	if (account.kind === "api") return runtime?.auth?.keyTitle ?? "API key";
	return account.kind === "machine" ? "Signed in on the server" : account.kind === "folder" ? "Claude login" : (account.kind ?? "");
}

/** How an account pays, in one word for its tag, as Decks shows it: "API" for a key or a Console
 * sign-in, else its plan ("Max", "Plus", "Pro"), else "Subscription" for a sign-in whose plan is not known. */
export function accountTag(account: { kind?: string; method?: string; plan?: string }): string | undefined {
	if (account.kind === "api" || (account.kind === "login" && account.method === "api")) return "API";
	if (account.plan) return account.plan.charAt(0).toUpperCase() + account.plan.slice(1);
	if (account.kind === "login") return "Subscription";
	return undefined;
}
