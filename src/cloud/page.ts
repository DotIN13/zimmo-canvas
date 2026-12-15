// What the viewer's page keeps whatever it shows, a person's own deck or a canvas shared with
// them (spec C.9): the theme, and what was said to the person.

import { createSignal } from "solid-js";
import { QUICK } from "../look/motion.ts";
import { switchTheme } from "../look/theme.ts";

// ---- the theme: the system's, or what the person chose here

const systemDark = matchMedia("(prefers-color-scheme: dark)");
const keptTheme = (): string => {
	try {
		return localStorage.getItem("zimmo.theme") ?? "";
	} catch {
		return "";
	}
};
const themeNow = (): "light" | "dark" => {
	const kept = keptTheme();
	return kept === "dark" || (kept !== "light" && systemDark.matches) ? "dark" : "light";
};
const [theme, setThemeSignal] = createSignal<"light" | "dark">(themeNow());
export { theme };
document.documentElement.dataset.theme = theme();

export function setTheme(wanted: "light" | "dark"): void {
	try {
		localStorage.setItem("zimmo.theme", wanted === (systemDark.matches ? "dark" : "light") ? "" : wanted);
	} catch {
		// a browser that keeps nothing shows the theme for this visit
	}
	switchTheme(document, () => (document.documentElement.dataset.theme = wanted));
	setThemeSignal(wanted);
}
systemDark.addEventListener("change", () => { if (!keptTheme()) setTheme(systemDark.matches ? "dark" : "light"); });

// ---- what is said to the person

export interface Notice {
	id: number;
	text: string;
	/** Something to do about it, offered beside the words. */
	action?: { label: string; run(): void } | undefined;
	leaving?: boolean;
}
const [notices, setNotices] = createSignal<readonly Notice[]>([]);
export { notices };
let lastNotice = 0;

export function dismissNotice(id: number): void {
	setNotices((all) => all.map((one) => (one.id === id ? { ...one, leaving: true } : one)));
	setTimeout(() => setNotices((all) => all.filter((one) => one.id !== id)), QUICK);
}

/** Says a line to the person; the same line said again while it shows is said once. */
export function notice(text: string, action?: Notice["action"]): void {
	if (notices().some((one) => one.text === text && !one.leaving)) return;
	const id = ++lastNotice;
	setNotices((all) => [...all.slice(-3), { id, text, action }]);
	// one that offers something stays a little longer, to be pressed
	setTimeout(() => dismissNotice(id), action ? 9000 : 6000);
}

/** What the person is told when a call was refused: the cloud's own words. */
export function refusal(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Copies a link for the person and says so; where the browser will not, says how to copy it by hand. */
export async function copyLink(address: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(address);
		notice("The link is copied");
	} catch {
		notice("Select the link and copy it");
	}
}
