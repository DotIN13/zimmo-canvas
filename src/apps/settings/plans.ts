// The boxes at the top of the Usage page (spec 3.22): one for each account agents can be paid by,
// with its limits, or why it has none to show.

import type { AccountLimits, Answer } from "../../api/gen/api.ts";
import { accountTag } from "../../kit/agents/paying.ts";
import { h } from "../shared/dom.ts";
import { ago } from "../shared/time.ts";
import type { Account, Runtime } from "./account-words.ts";
import { money, sumOf, type Row } from "./activity.ts";
import { limitName, meter, ordered, paceOf, resetWords, tightest, type Limit } from "./limits.ts";

export interface Plans {
	accounts: Account[];
	runtimes: Runtime[];
	/** What is known of each account's limits. */
	known: AccountLimits[];
	/** This month's turns, for what an account with no plan is billed. */
	month: Row[];
	now: number;
}

/** A box, before it is drawn. */
export interface Box {
	id: string;
	title: string;
	tag?: string;
	who?: string;
	resets?: string;
	limits: Limit[];
	/** Said in place of limits. */
	words?: string;
	/** Its runtime gave no answer: it can be asked again. */
	again?: boolean;
}

type Told = Runtime & { limits?: string; can?: { usage?: string[] } };

/** The boxes, in the order of the runtimes, and the runtimes in use that never say how far a plan is used. */
export function boxesOf({ accounts, runtimes, known, month, now }: Plans): { boxes: Box[]; silent: string[] } {
	const order = new Map(runtimes.map((one, at) => [one.runtime, at]));
	const boxes: (Box & { at: number })[] = [];
	const silent = new Set<string>();
	for (const account of accounts) {
		const runtime = runtimes.find((one) => one.runtime === account.runtime) as Told | undefined;
		const title = runtime?.title ?? account.runtime ?? "Claude";
		const said = known.find((one) => one.account === account.id);
		const used = (account.agents ?? []).length > 0;
		const tag = accountTag({ ...account, plan: (account as { plan?: string }).plan ?? said?.plan });
		const box = { id: account.id ?? "", at: order.get(account.runtime ?? "") ?? order.size, title, ...(tag ? { tag } : {}), ...(account.title ? { who: account.title } : {}), limits: [] };
		if (tag === "API") {
			const { cost, turns } = sumOf(month.filter((row) => row.account === account.id));
			if (used || turns) boxes.push({ ...box, words: `${cost !== null ? `${money(cost)} billed this month. ` : turns ? "" : "Nothing billed this month. "}It is paid by use, so it has no plan to run out.` });
			continue;
		}
		const limits = (said?.limits ?? []).filter((limit) => paceOf(limit, now));
		if (said?.failed) {
			const last = tightest(limits);
			const when = last && said.at ? ` Last known ${ago(said.at, now)}: ${Math.round(last.used! * 100)}% of ${lastWords(last, limits)}.` : "";
			const unsure = !last && account.kind === "machine" ? " This login may not be signed in." : "";
			boxes.push({ ...box, words: `${title} didn't answer.${when}${unsure}`, again: true });
		} else if (limits.length) boxes.push({ ...box, limits: ordered(limits, now), resets: resetWords(limits, now) });
		else if (runtime && !runtime.can?.usage?.includes("limits")) {
			if (used) silent.add(title);
		} else if (said && !said.limits.length) boxes.push({ ...box, words: "This sign-in has no plan with limits." });
		else if (used) boxes.push({ ...box, words: said || runtime?.limits !== "asked" ? `${title} says how much is used while an agent works.` : `Asking ${title}…` });
	}
	return { boxes: boxes.sort((a, b) => a.at - b.at).map(({ at: _, ...box }) => box), silent: [...silent] };
}

/** "the week", "5 hours", "Fable's limit". */
function lastWords(limit: Limit, all: Limit[]): string {
	const name = limitName(limit, all);
	if (name === "All models" || name === "Week") return "the week";
	if (name === "Month") return "the month";
	return /^\d/.test(name) ? `the ${name}` : `${name}'s limit`;
}

export function drawBox(box: Box, now: number, again: () => void): HTMLElement {
	const row = (limit: Limit) => {
		const pace = paceOf(limit, now)!;
		const name = limitName(limit, box.limits);
		return h(
			"div",
			{ class: "s-limit", "data-tone": pace.tone },
			h("span", { class: "s-limit-name", title: name }, name),
			meter(pace.used, { tone: pace.tone, label: `${box.title}, ${name}`, ...(pace.even === undefined ? {} : { even: pace.even }) }),
			h("span", { class: "s-limit-used" }, `${Math.round(pace.used * 100)}%`),
			pace.says && h("span", { class: "s-limit-says" }, pace.says),
		);
	};
	return h(
		"section",
		{ class: "s-plan", "data-account": box.id },
		h("header", { class: "s-plan-head" }, h("b", null, box.title), box.tag && h("span", { class: "s-tag" }, box.tag), box.who && h("span", { class: "s-plan-who" }, box.who), box.resets && h("span", { class: "s-plan-resets" }, box.resets)),
		box.limits.map(row),
		box.words && h("p", { class: "s-quiet-words" }, box.words, box.again && [" ", h("button", { class: "s-link", type: "button", onclick: again }, "Ask again")]),
	);
}

/** "Antigravity doesn't say …", "Antigravity and Pi don't say …"; empty when every runtime in use says. */
export function silentWords(titles: string[]): string {
	if (!titles.length) return "";
	const named = titles.length === 1 ? titles[0] : `${titles.slice(0, -1).join(", ")} and ${titles.at(-1)}`;
	return `${named} ${titles.length === 1 ? "doesn't" : "don't"} say how much of a plan is used.`;
}

/** The accounts as the page shows them: those listed, and a runtime's login on the server that was signed in elsewhere but pays for agents here. */
export function payingAccounts(accounts: Account[], agents: Answer<"agent.list">, runtimes: Runtime[]): Account[] {
	const elsewhere = agents.filter((agent) => agent.runtime && (!agent.account || agent.account === "machine") && !accounts.some((one) => one.runtime === agent.runtime && one.kind === "machine"));
	return [
		...accounts,
		...[...new Set(elsewhere.map((agent) => agent.runtime!))].map((runtime) => ({ id: `server-${runtime}`, runtime, kind: "machine", title: `Server's ${runtimes.find((one) => one.runtime === runtime)?.title ?? runtime} login`, agents: elsewhere.filter((agent) => agent.runtime === runtime).map((agent) => agent.id) })),
	];
}
