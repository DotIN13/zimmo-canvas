// How far a Claude plan is used (spec 3.22). After a turn Claude Code names the limit that applies but,
// until it is nearly reached, not how much of it is used; asked for its usage it says every limit the
// plan has, one model's own among them. The question is answered without a prompt, so it costs nothing.
// The SDK marks it as experimental: when it is gone or answers otherwise, that is an error here, and
// Settings says that Claude gave no answer.

import type { Json, PlanLimits } from "../contract.ts";
import { silently } from "./listing.ts";

/** The SDK's name for the question. */
const QUESTION = "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET";

/** The windows every plan may have, by the names the core knows. */
const WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];

/** Claude's answer as E.8's limits. */
export function planOf(said: Json): PlanLimits {
	const plan = typeof said?.subscription_type === "string" ? said.subscription_type : null;
	const told = said?.rate_limits;
	if (!told || typeof told !== "object") {
		if (said?.rate_limits_available === true) throw new Error("Claude did not say how much of the plan is used");
		return { plan, limits: [] };
	}
	const limits = new Map<string, Json>();
	const add = (window: string, one: Json, title?: string) => {
		if (typeof one?.utilization !== "number") return;
		const resets = Date.parse(one.resets_at ?? "");
		limits.set(window, {
			window,
			...(title ? { title } : {}),
			used: Math.max(0, one.utilization) / 100,
			resets: Number.isNaN(resets) ? null : resets,
			status: one.utilization >= 100 ? "rejected" : one.utilization >= 80 ? "warning" : "allowed",
		});
	};
	for (const window of WINDOWS) add(window, told[window]);
	// a model with a week of its own, named as Claude names it
	for (const one of Array.isArray(told.model_scoped) ? told.model_scoped : []) {
		const title = String(one?.display_name ?? "").trim();
		if (title) add(`seven_day_${title.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, one, title);
	}
	return { plan, limits: [...limits.values()] };
}

/** Asks a session that is already open. */
export async function limitsOfQuery(query: Json): Promise<PlanLimits> {
	if (typeof query?.[QUESTION] !== "function") throw new Error("This version of Claude Code does not say how much of the plan is used");
	// the rest of its answer is worked out from every conversation on disk, which nothing here reads
	return planOf(await query[QUESTION]({ skipBehaviors: true }));
}

/** The limits of the account in this process's environment. */
export const claudeLimits = (): Promise<PlanLimits> => silently(limitsOfQuery);
