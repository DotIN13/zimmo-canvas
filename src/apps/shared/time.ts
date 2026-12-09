// Times in words a person reads at a glance: how long ago something happened, and the exact
// moment for a hover.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago, in a few words: "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", then the date. */
export function ago(time: number, now: number = Date.now()): string {
	const passed = now - time;
	if (!Number.isFinite(time)) return "";
	if (passed < 45_000) return "just now";
	if (passed < HOUR) return `${Math.max(1, Math.round(passed / MINUTE))} min ago`;
	if (passed < DAY) return `${Math.round(passed / HOUR)} h ago`;
	if (passed < 2 * DAY) return "yesterday";
	if (passed < 7 * DAY) return `${Math.floor(passed / DAY)} days ago`;
	return day(time, now);
}

/** A date as "7 Dec", with the year when it is not this one. */
export function day(time: number, now: number = Date.now()): string {
	const date = new Date(time);
	const sameYear = date.getFullYear() === new Date(now).getFullYear();
	return date.toLocaleDateString("en-GB", sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/** The exact moment, for a title: "7 Dec 2026, 14:05:09". */
export function moment(time: number): string {
	if (!Number.isFinite(time)) return "";
	const date = new Date(time);
	return `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}, ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
}

/** The time of day, "14:05". */
export function clock(time: number): string {
	return new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/** When something happened, as a list says it: the time today, "Yesterday", else the date. */
export function shortWhen(time: number, now: number = Date.now()): string {
	if (!Number.isFinite(time)) return "";
	const start = new Date(now);
	start.setHours(0, 0, 0, 0);
	if (time >= start.getTime()) return clock(time);
	if (time >= start.getTime() - DAY) return "Yesterday";
	return day(time, now);
}

/** The same with the day named: "Today, 14:02", "Yesterday", "5 Dec". */
export function dayWhen(time: number, now: number = Date.now()): string {
	const short = shortWhen(time, now);
	return /^\d\d:\d\d$/.test(short) ? `Today, ${short}` : short;
}
