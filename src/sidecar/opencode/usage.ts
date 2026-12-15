// How full an OpenCode agent's window is, part by part, and how far its plan's limits are used.

import { type Breakdown, type Part, toolName } from "../context.ts";
import type { Json } from "../contract.ts";

/** The parts of OpenCode's breakdown in the order the window holds them, with the names ZimmoCanvas gives them. */
const BUCKETS: [string, string][] = [
	["baseline", "System prompt"],
	["cm_catalog", "Built-in tools"],
	["mcp", "ZimmoCanvas and MCP tools"],
	["skills", "Skills"],
	["agents_global", "Memory files"],
	["agents_local", "Memory files of this folder"],
	["agents", "Helper agents"],
	["compaction", "Summary of the earlier conversation"],
	["chat", "Conversation"],
	["reasoning", "Thinking"],
	["codemode", "Tool calls"],
	["files", "Files read"],
	["shell", "Commands"],
	["media", "Pictures and media"],
	["notices", "Notices"],
];

/** How many items a part lists; the rest are summed into one line. */
const ITEMS_MOST = 12;

/**
 * OpenCode's context usage (GET …/context/usage) as E.8's breakdown: its buckets in the window's order,
 * each with what is inside (the deck's tools by their calls), then what is kept for compacting and what is
 * free. `tools` is the agent's own deck server's name. Null when OpenCode says no window.
 */
export function contextOf(info: Json, tools = "zimmo"): Breakdown | null {
	const window = info?.window;
	if (!window || typeof window.limit !== "number") return null;
	const max = window.limit;
	// measured is 0 until the session's first step has run; the estimate stands in for it till then
	const used = Number(window.measured || info.estimatedTotal) || 0;
	const named = (label: string) => (label.startsWith(`${tools}_`) ? toolName("zimmo", label.slice(tools.length + 1)) : label);
	const itemsOf = (list: unknown) => {
		const kept = (Array.isArray(list) ? list : [])
			.map((one: Json) => ({ name: named(String(one?.label ?? one?.id ?? "")), tokens: Number(one?.tokens) || 0 }))
			.filter((one) => one.tokens > 0)
			.sort((a, b) => b.tokens - a.tokens);
		if (kept.length <= ITEMS_MOST) return kept;
		const rest = kept.slice(ITEMS_MOST - 1);
		return [...kept.slice(0, ITEMS_MOST - 1), { name: `and ${rest.length} more`, tokens: rest.reduce((sum, one) => sum + one.tokens, 0) }];
	};
	const order = new Map(BUCKETS.map(([id], at) => [id, at]));
	const parts: Part[] = (Array.isArray(info.buckets) ? info.buckets : [])
		.filter((one: Json) => Number(one?.tokens) > 0)
		.sort((a: Json, b: Json) => (order.get(String(a.id)) ?? BUCKETS.length) - (order.get(String(b.id)) ?? BUCKETS.length))
		.map((one: Json) => {
			const id = String(one.id);
			const items = itemsOf(one.items);
			return { id, name: BUCKETS.find(([known]) => known === id)?.[1] ?? id, tokens: Number(one.tokens), kind: "used" as const, ...(items.length ? { items } : {}) };
		});
	const reserve = Math.max(0, Math.min(Number(window.reserve) || 0, max - used));
	if (reserve) parts.push({ id: "reserve", name: "Kept for compacting", tokens: reserve, kind: "reserve" });
	const free = Math.max(0, max - used - reserve);
	if (free) parts.push({ id: "free", name: "Free", tokens: free, kind: "free" });
	const model = window.model?.providerID && window.model?.id ? `${window.model.providerID}/${window.model.id}` : "default";
	return { model, used, max, parts };
}

/** OpenCode Go's meters by the window names the core knows: its rolling window is five hours. */
const METERS: [string, string][] = [
	["rolling", "five_hour"],
	["weekly", "seven_day"],
	["monthly", "monthly"],
];

/**
 * OpenCode's plan limits (GET /api/experimental/usage/limits: the OpenCode Go allowance and the Console's
 * budgets of the workspace it is signed in to) as E.8's: used from 0 to 1, resets in epoch ms. None when it
 * is signed in to no workspace.
 */
export function limitsOf(data: Json): Json[] {
	if (!data || typeof data !== "object") return [];
	const out: Json[] = [];
	const status = (used: number, limited: boolean) => (limited || used >= 1 ? "rejected" : used >= 0.8 ? "warning" : "allowed");
	for (const [key, window] of METERS) {
		const meter = data.go?.[key];
		if (!meter || typeof meter.percent !== "number") continue;
		const used = Math.max(0, meter.percent) / 100;
		out.push({ window, used, resets: typeof meter.resetsAt === "number" ? meter.resetsAt : null, status: status(used, !!meter.limited) });
	}
	for (const budget of Array.isArray(data.budgets) ? data.budgets : []) {
		if (!budget || typeof budget.limit !== "number" || budget.limit <= 0) continue;
		const used = Math.max(0, Number(budget.spent) || 0) / budget.limit;
		out.push({ window: `budget_${budget.id}`, used, resets: typeof budget.resetsAt === "number" ? budget.resetsAt : null, status: status(used, false), ...(budget.picked === false ? { picked: false } : {}) });
	}
	return out;
}

/** The limit a turn that failed ran into: an OpenCode Go meter or a budget that applies, run out. */
export function limitHit(limits: Json[]): { window: string; resets: number | null } | null {
	const out = limits.find((one) => one.status === "rejected" && one.picked !== false);
	return out ? { window: out.window, resets: out.resets } : null;
}
