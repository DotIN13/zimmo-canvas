// Plan limits in words (spec 3.22): what each window is called, when it starts again, and whether
// the plan lasts until then at the pace it is being used. Pure, so the Usage page and the rows of
// the Accounts page say the same.

import type { Limit } from "../../api/gen/api.ts";
import { h } from "../shared/dom.ts";

export type { Limit };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long a window lasts; undefined for one that is not a stretch of time (extra usage, a budget). */
function lengthOf(window: string): number | undefined {
	if (window.startsWith("five_hour")) return 5 * HOUR;
	if (window.startsWith("seven_day") && !window.includes("overage")) return 7 * DAY;
	if (window.startsWith("monthly")) return 30 * DAY;
	const minutes = /^(\d+)_minutes/.exec(window)?.[1];
	return minutes ? Number(minutes) * MINUTE : undefined;
}

/** The model a limit of its own is for: as its runtime names it, else from its window ("seven_day_opus"). */
function modelOf(limit: Limit): string | undefined {
	if (limit.title) return limit.title;
	const named = /^seven_day_(?!overage)(.+)$/.exec(limit.window)?.[1]?.replaceAll("_", " ");
	return named && named.charAt(0).toUpperCase() + named.slice(1);
}

/** What a stretch of time is called: "5 hours", "Week", "Month", "3 days". */
function stretch(window: string): string {
	const length = lengthOf(window);
	if (length === undefined) return window.includes("overage") ? "Extra usage" : window.startsWith("budget") ? "Budget" : "Plan";
	if (length === 7 * DAY) return "Week";
	if (length === 30 * DAY) return "Month";
	const [number, unit] = length % DAY === 0 ? [length / DAY, "day"] : [Math.round((length / HOUR) * 10) / 10, "hour"];
	return `${number} ${unit}${number === 1 ? "" : "s"}`;
}

/** What a limit is called in its account's box: the model it is for, or its stretch of time. A week beside
 * a model's own week is the one for all models. */
export function limitName(limit: Limit, all: Limit[]): string {
	const model = modelOf(limit);
	if (model) return lengthOf(limit.window) === 5 * HOUR ? `${model}, 5 hours` : model;
	return limit.window === "seven_day" && all.some((one) => one.window.startsWith("seven_day") && modelOf(one)) ? "All models" : stretch(limit.window);
}

/** A limit in plain words where it stands alone: "Weekly limit", "Weekly Fable limit", "5 hours limit". */
export function windowWords(limit: Limit): string {
	const model = modelOf(limit);
	const word = ({ Week: "Weekly", Month: "Monthly", "5 hours": "Five-hour" } as Record<string, string>)[stretch(limit.window)] ?? stretch(limit.window);
	return word === "Extra usage" ? word : `${word}${model ? ` ${model}` : ""} limit`;
}

/** The plan window an account has used most of: the one that will stop it first; none when no use is known. */
export function tightest(limits: Limit[]): Limit | undefined {
	return limits.filter((limit) => typeof limit.used === "number").sort((a, b) => (b.used ?? 0) - (a.used ?? 0))[0];
}

// ---- when

const midnight = (time: number): number => new Date(time).setHours(0, 0, 0, 0);
/** How many days from now a time is, by the calendar. */
const daysTo = (time: number, now: number): number => Math.round((midnight(time) - midnight(now)) / DAY);
const hour = (time: number): string => new Date(time).toLocaleTimeString("en-US", { hour: "numeric", ...(new Date(time).getMinutes() ? { minute: "2-digit" } : {}) });
const weekday = (time: number): string => new Date(time).toLocaleDateString("en-US", { weekday: "long" });
const date = (time: number): string => new Date(time).toLocaleDateString("en-US", { month: "long", day: "numeric" });

/** A coming moment: "today, 9 PM", "tomorrow, 9 PM", "Sunday, 9 PM", "January 14". */
function dayAndHour(time: number, now: number): string {
	// runtimes give a reset a moment before or after the minute they mean
	const at = Math.round(time / MINUTE) * MINUTE;
	const days = daysTo(at, now);
	if (days > 6) return date(at);
	return `${days <= 0 ? "today" : days === 1 ? "tomorrow" : weekday(at)}, ${hour(at)}`;
}

/** A moment that is only worked out: "today, around 5 PM", "tomorrow, around 5 PM", "on Friday evening", "around January 9". */
function roughly(time: number, now: number): string {
	const at = Math.round(time / HOUR) * HOUR;
	const days = daysTo(at, now);
	if (days <= 1) return `${days <= 0 ? "today" : "tomorrow"}, around ${hour(at)}`;
	if (days > 6) return `around ${date(at)}`;
	const hours = new Date(at).getHours();
	return `on ${weekday(at)} ${hours < 12 ? "morning" : hours < 17 ? "afternoon" : "evening"}`;
}

// ---- pace

export interface Pace {
	/** How much of it is used, 0 to 1. */
	used: number;
	/** Where an even pace would be by now, 0 to 1; left out for a window with no end, or with no pace yet. */
	even?: number;
	/** When it runs out at this pace, when that is before it starts again. */
	out?: number;
	tone: "calm" | "warn" | "out";
	says?: string;
}

/** The first twentieth of a window says too little of its pace to go by. */
const TOO_EARLY = 0.05;

/** How a limit stands now; undefined when its runtime has not said how much is used, or it has started again since. */
export function paceOf(limit: Limit, now: number): Pace | undefined {
	const { used, resets } = limit;
	if (typeof used !== "number" || (typeof resets === "number" && resets <= now)) return undefined;
	if (used >= 1) {
		const until = typeof resets === "number" ? ` until ${dayAndHour(resets, now)}` : "";
		return { used, tone: "out", says: `Used up${until}${modelOf(limit) ? ". Other models still work" : ""}` };
	}
	const near = used >= 0.9;
	const length = lengthOf(limit.window);
	if (typeof resets !== "number" || length === undefined) return { used, tone: near ? "warn" : "calm" };
	const start = resets - length;
	const even = Math.min(1, Math.max(0, (now - start) / length));
	// nothing used, or only just begun: there is no pace to speak of, and no mark for it
	if (even < TOO_EARLY || used <= 0) return { used, tone: near ? "warn" : "calm" };
	const out = start + (now - start) / used;
	if (out >= resets) return { used, even, tone: near ? "warn" : "calm" };
	// soon is within two days of a week, and as much of any other window
	const soon = out - now < (length * 2) / 7;
	return { used, even, out, tone: near || soon ? "warn" : "calm", says: `At this pace it runs out ${roughly(out, now)}` };
}

/** An account's limits as they are listed: what runs out first on top, then the shortest. */
export function ordered(limits: Limit[], now: number): Limit[] {
	const out = (limit: Limit) => ((limit.used ?? 0) >= 1 ? 0 : (paceOf(limit, now)?.out ?? Infinity));
	const length = (limit: Limit) => lengthOf(limit.window) ?? Infinity;
	const sooner = (a: number, b: number) => (a === b ? 0 : a - b);
	return [...limits].sort((a, b) => sooner(out(a), out(b)) || sooner(length(a), length(b)) || Number(!!modelOf(b)) - Number(!!modelOf(a)));
}

/** When a plan starts again: that of its longest window, "Week resets Sunday, 9 PM"; empty when none is known. */
export function resetWords(limits: Limit[], now: number): string {
	const known = limits.filter((limit) => typeof limit.resets === "number" && limit.resets > now && lengthOf(limit.window) !== undefined);
	const longest = known.sort((a, b) => lengthOf(b.window)! - lengthOf(a.window)!)[0];
	return longest ? `${stretch(longest.window)} resets ${dayAndHour(longest.resets!, now)}` : "";
}

/** A bar of how much of something is used, 0 to 1, with a mark where an even pace would be. */
export function meter(used: number, { tone = "calm", even, label }: { tone?: Pace["tone"]; even?: number; label?: string } = {}): HTMLElement {
	const share = (part: number) => `${Math.round(Math.min(1, Math.max(0, part)) * 1000) / 10}%`;
	return h(
		"span",
		{ class: "s-meter", "data-tone": tone, role: "meter", "aria-label": label, "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(used * 100)) },
		h("span", { class: "s-meter-fill", style: `width:${share(used)}` }),
		even !== undefined && used < 1 && h("span", { class: "s-meter-even", title: "Where an even pace would be by now", style: `left:${share(even)}` }),
	);
}
