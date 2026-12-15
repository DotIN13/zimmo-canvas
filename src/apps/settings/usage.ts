// Usage in Settings (spec 3.22): each account's plan limits as its runtime last told them, and what
// agents' turns used, by day and by agent, from usage.read. Days are this page's own: it tells the
// core how far its time zone is from UTC.

import { tokensWords } from "../../api/words.ts";
import type { Bridge } from "../shared/app.ts";
import { said } from "../shared/app.ts";
import { fieldRow } from "../shared/controls.ts";
import { fill, h } from "../shared/dom.ts";

interface Day { day: string; agent: string; turns: number; tokens: number; cost?: number | null }
export interface Limit { window: string; used?: number | null; resets?: number | null; status?: string }
interface Account { account: string; limits: Limit[]; at: number }

/** A plan window in plain words. */
export function windowWords(window: string): string {
	return ({ five_hour: "Five-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly Opus limit", seven_day_sonnet: "Weekly Sonnet limit", overage: "Extra usage", seven_day_overage_included: "Extra usage" } as Record<string, string>)[window] ?? "Plan limit";
}

/** How long until a time, in plain words. */
export function untilWords(time: number | null | undefined, now = Date.now()): string {
	if (typeof time !== "number") return "";
	const minutes = Math.max(0, Math.round((time - now) / 60_000));
	if (minutes < 1) return "resets now";
	if (minutes < 60) return `resets in ${minutes} min`;
	const hours = Math.floor(minutes / 60);
	if (hours < 48) return `resets in ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
	return `resets in ${Math.round(hours / 24)} days`;
}

/** The days' totals over every agent, newest first, and each agent's totals, most costly first. */
export function summarize(days: Day[]): { byDay: Omit<Day, "agent">[]; byAgent: Omit<Day, "day">[] } {
	const byDay = new Map<string, Omit<Day, "agent">>();
	const byAgent = new Map<string, Omit<Day, "day">>();
	const add = (into: { turns: number; tokens: number; cost?: number | null }, one: Day) => {
		into.turns += one.turns;
		into.tokens += one.tokens;
		if (typeof one.cost === "number") into.cost = (into.cost ?? 0) + one.cost;
	};
	for (const one of days) {
		add(byDay.get(one.day) ?? byDay.set(one.day, { day: one.day, turns: 0, tokens: 0, cost: null }).get(one.day)!, one);
		add(byAgent.get(one.agent) ?? byAgent.set(one.agent, { agent: one.agent, turns: 0, tokens: 0, cost: null }).get(one.agent)!, one);
	}
	return {
		byDay: [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day)),
		byAgent: [...byAgent.values()].sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.tokens - a.tokens),
	};
}

const money = (cost: number | null | undefined) => (typeof cost === "number" ? `$${cost.toFixed(cost < 10 ? 2 : 0)}` : "");
const tokensCount = (tokens: number) => `${tokensWords(tokens)} tokens`;

/** The plan window an account has used most of: the one that will stop it first; none when no use is known. */
export function tightest(limits: Limit[]): Limit | undefined {
	return limits.filter((limit) => typeof limit.used === "number").sort((a, b) => (b.used ?? 0) - (a.used ?? 0))[0];
}

/** A bar of how much of something is used, 0 to 1. */
export function meter(used: number, warn = false): HTMLElement {
	const bar = h("span", { class: `s-meter${warn ? " s-meter-warn" : ""}`, role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(used * 100)) }, h("span", { class: "s-meter-fill" }));
	(bar.firstChild as HTMLElement).style.width = `${Math.min(100, Math.max(0, used * 100))}%`;
	return bar;
}

/** The section's body, filled by `read`. */
export function usagePane(): { element: HTMLElement; read(zimmo: Bridge): Promise<void> } {
	const limits = h("div", { class: "a-fields" });
	const days = h("div", { class: "a-fields" });
	const agents = h("div", { class: "a-fields" });
	const failed = h("p", { class: "a-error", hidden: true });
	const element = h(
		"div",
		null,
		failed,
		h("h2", { class: "z-label s-group" }, "Plan limits"),
		limits,
		h("h2", { class: "z-label s-group" }, "Last 30 days"),
		days,
		h("h2", { class: "z-label s-group" }, "By agent"),
		agents,
	);
	async function read(zimmo: Bridge): Promise<void> {
		try {
			const [used, accounts, everyone] = await Promise.all([
				zimmo.call("usage.read", { days: 30, offset: new Date().getTimezoneOffset() }) as Promise<{ days: Day[]; accounts: Account[] }>,
				zimmo.call("account.list", {}) as Promise<{ id: string; title?: string }[]>,
				zimmo.call("agent.list", {}) as Promise<{ id: string; name: string }[]>,
			]);
			failed.hidden = true;
			const accountName = (id: string) => accounts.find((one) => one.id === id)?.title ?? id;
			const agentName = (id: string) => everyone.find((one) => one.id === id)?.name ?? "An agent that is gone";
			const known = used.accounts.filter((one) => one.limits.length > 0);
			fill(
				limits,
				known.length
					? known.flatMap((account) =>
							account.limits.map((limit) =>
								fieldRow(
									`${accountName(account.account)}: ${windowWords(limit.window)}`,
									meter(typeof limit.used === "number" ? limit.used : 0, limit.status !== "allowed" || (limit.used ?? 0) >= 0.8),
									`${typeof limit.used === "number" ? `${Math.round(limit.used * 100)}% used` : "Use unknown"}${limit.resets ? `, ${untilWords(limit.resets)}` : ""}`,
								),
							),
						)
					: h("p", { class: "a-hint" }, "Plan limits appear after an agent on a Claude subscription runs. API keys have no plan limits."),
			);
			const { byDay, byAgent } = summarize(used.days);
			const most = Math.max(1e-9, ...byDay.map((one) => one.cost ?? 0));
			fill(
				days,
				byDay.length
					? byDay.map((one) => fieldRow(new Date(`${one.day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }), meter((one.cost ?? 0) / most), `${money(one.cost) || tokensCount(one.tokens)}, ${one.turns} turn${one.turns === 1 ? "" : "s"}`))
					: h("p", { class: "a-hint" }, "No activity in the last 30 days"),
			);
			fill(agents, byAgent.length ? byAgent.map((one) => fieldRow(agentName(one.agent), h("span", null, tokensCount(one.tokens)), `${money(one.cost) || "cost unknown"}, ${one.turns} turn${one.turns === 1 ? "" : "s"}`)) : h("p", { class: "a-hint" }, "No activity yet"));
		} catch (error) {
			failed.textContent = said(error);
			failed.hidden = false;
		}
	}
	return { element, read };
}
