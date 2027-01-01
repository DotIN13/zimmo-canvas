// Each built-in app has a colour of its own (the core's app.list answers it, with the app's icon).
// Inside the app that colour marks what is chosen or primary: the chosen row, the primary button,
// a bar that fills. This file works out, from the one colour, the four shades an app uses so that
// words on them and in them stay readable in light and in dark, and sets them on the page. When the
// person has chosen an accent colour in Settings (3.13), every app uses that one instead, and the
// kit's own accent (--z-accent, on focus rings and chosen controls) follows it, as on the page.

import type { Bridge } from "./app.ts";

/** The built-in apps as the core lists them; used until app.list has answered, and if it names no colour. */
export const APPS: Record<string, { icon: string; color: string }> = {
	progress: { icon: "activity", color: "#17a673" },
	inspector: { icon: "sliders-horizontal", color: "#7c5cf5" },
	history: { icon: "history", color: "#e59a0c" },
	agents: { icon: "users", color: "#2563eb" },
	settings: { icon: "settings", color: "#64748b" },
	documents: { icon: "notebook-pen", color: "#0891b2" },
	preview: { icon: "file-text", color: "#e0483e" },
	pictures: { icon: "image", color: "#0f8f7f" },
	code: { icon: "code", color: "#2f6fd0" },
};

type Rgb = [number, number, number];

export function rgbOf(hex: string): Rgb {
	const digits = hex.replace("#", "");
	const whole = digits.length === 3 ? digits.replace(/./g, "$&$&") : digits;
	return [0, 2, 4].map((start) => Number.parseInt(whole.slice(start, start + 2), 16)) as Rgb;
}
const hexOf = (rgb: Rgb): string => `#${rgb.map((part) => Math.round(Math.min(255, Math.max(0, part))).toString(16).padStart(2, "0")).join("")}`;
/** One colour with a share of another mixed in. */
const mixed = (color: Rgb, other: Rgb, share: number): Rgb => color.map((part, index) => part + (other[index]! - part) * share) as Rgb;

/** How light a colour is to the eye, 0 to 1 (the WCAG measure). */
function luminance(rgb: Rgb): number {
	const [red, green, blue] = rgb.map((part) => {
		const share = part / 255;
		return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
	}) as Rgb;
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
/** How well two colours read against each other, 1 to 21; body words want 4.5 or more. */
export function contrast(a: Rgb, b: Rgb): number {
	const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
	return (light + 0.05) / (dark + 0.05);
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

export interface Accent {
	/** What a primary button and a filled bar are filled with. */
	fill: string;
	/** The colour of words and icons on that fill. */
	on: string;
	/** The ground of a chosen row: the paper with a little of the colour in it. */
	soft: string;
	/** The colour as words and icons on paper. */
	ink: string;
}

/** The shades of one app colour for a theme, each readable where it is used. */
export function accentFor(color: string, theme: "light" | "dark"): Accent {
	const own = rgbOf(color);
	const paper = rgbOf(theme === "dark" ? "#222329" : "#ffffff");
	const darkInk = rgbOf(theme === "dark" ? "#101114" : "#16181d");
	// the fill: the colour itself in light, a little lighter in dark so it lifts off the dark paper
	const base = theme === "dark" ? mixed(own, WHITE, 0.16) : own;
	// white words where they read; else the fill is deepened a little; else dark words on the colour as it is
	let fill = base;
	let on = WHITE;
	if (contrast(WHITE, fill) < 4.5) {
		const deeper = mixed(base, BLACK, 0.16);
		if (contrast(WHITE, deeper) >= 4.5) fill = deeper;
		else on = darkInk;
	}
	// as words on paper: moved away from the paper until it reads
	let ink = own;
	for (let step = 0; step < 12 && contrast(ink, paper) < 4.5; step++) ink = mixed(ink, theme === "dark" ? WHITE : BLACK, 0.1);
	return { fill: hexOf(fill), on: hexOf(on), soft: hexOf(mixed(paper, own, theme === "dark" ? 0.24 : 0.12)), ink: hexOf(ink) };
}

/** The style rules that set an app's shades for both themes; `kit` sets the kit's own accent from the same colour. */
function accentRules(color: string, kit = false): string {
	const rule = (selector: string, accent: Accent) =>
		`${selector}{--a-fill:${accent.fill};--a-on:${accent.on};--a-soft:${accent.soft};--a-ink:${accent.ink}${kit ? `;--z-accent:${accent.fill};--z-accent-soft:${accent.soft};--z-on-accent:${accent.on}` : ""}}`;
	return `${rule(":root", accentFor(color, "light"))}${rule(':root[data-theme="dark"]', accentFor(color, "dark"))}`;
}

/**
 * Gives the page its colour: the accent the person chose in Settings when there is one, which
 * every app shares (3.13); else the app's own, at once from what is known here, then from what
 * the core lists. A change to the person's choice reaches the page in its view, and shows at once.
 */
export function useAccent(name: string): (zimmo: Bridge) => void {
	const style = document.createElement("style");
	let own = APPS[name]?.color ?? "#2563eb";
	style.textContent = accentRules(own);
	document.head.append(style);
	const valid = (color: unknown): color is string => typeof color === "string" && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(color);
	return (zimmo) => {
		const show = () => (style.textContent = valid(zimmo.view.accent) ? accentRules(zimmo.view.accent, true) : accentRules(own));
		show();
		zimmo.on("view", (_view, changed) => changed.includes("accent") && show());
		void zimmo.call("app.list", {}).then(
			(apps) => {
				const color = (apps.find((app) => app.name === name) as { color?: string } | undefined)?.color;
				if (valid(color)) own = color;
				show();
			},
			() => undefined,
		);
	};
}
