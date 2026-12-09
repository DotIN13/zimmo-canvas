// The controls the six apps are made of, each in one size and one manner, so buttons in a row are
// the same height, icons the same weight, and every app feels like the next: a button, an icon
// button, a choice among a few (with a thumb that slides to the chosen one), a switch, a row of a
// label and its control, and keystroke hints.

import type { IconNode } from "lucide";
import { h, icon, type Child } from "./dom.ts";

/** Icon sizes by where the icon sits: one size a context. */
export const ICON = { button: 16, small: 14, row: 16, head: 18 } as const;

export interface ButtonOptions {
	icon?: IconNode;
	/** The one button that goes ahead: filled with the app's colour. */
	primary?: boolean;
	danger?: boolean;
	/** The smaller of the two sizes, for a row of actions. */
	small?: boolean;
	title?: string;
	type?: "button" | "submit";
	disabled?: boolean;
}

export function button(label: string, press: (() => void) | null, options: ButtonOptions = {}): HTMLButtonElement {
	const classes = ["z-button", options.small && "z-button-small", options.primary && "z-button-primary", options.danger && "z-button-danger"].filter(Boolean).join(" ");
	return h("button", { class: classes, type: options.type ?? "button", title: options.title, disabled: options.disabled === true, onclick: press ?? undefined }, options.icon && icon(options.icon, options.small ? ICON.small : ICON.button), h("span", null, label));
}

/** A button that is only an icon; `label` is what it does, for a hover and for a screen reader. */
export function iconButton(drawing: IconNode, label: string, press: () => void, options: { danger?: boolean; className?: string } = {}): HTMLButtonElement {
	return h("button", { class: `z-icon-button ${options.danger ? "z-bad" : ""} ${options.className ?? ""}`.trim(), type: "button", title: label, "aria-label": label, onclick: press }, icon(drawing, ICON.button));
}

export interface Choice<T extends string> {
	element: HTMLElement;
	/** Marks another option as the chosen one; the thumb slides to it. */
	set(value: T | undefined): void;
}

/** A choice among a few: the chosen one sits on a thumb that slides when the choice changes. */
export function choice<T extends string>(options: { value: T; label: string }[], current: T | undefined, pick: (value: T) => void, label: string): Choice<T> {
	const thumb = h("span", { class: "z-choice-thumb", "aria-hidden": "true" });
	const buttons = options.map((option) =>
		h("button", { type: "button", role: "radio", "data-label": option.label, onclick: () => (set(option.value), pick(option.value)) }, option.label),
	);
	const element = h("div", { class: "z-choice", role: "radiogroup", "aria-label": label }, thumb, buttons);
	let chosen = current;
	let placed = false;
	const place = () => {
		const index = options.findIndex((option) => option.value === chosen);
		buttons.forEach((one, order) => one.setAttribute("aria-checked", String(order === index)));
		const on = buttons[index];
		if (!on || !on.offsetWidth) {
			thumb.style.opacity = "0";
			placed = false;
			return;
		}
		// the first time it simply is there; after that it slides
		thumb.style.transitionProperty = placed ? "" : "none";
		thumb.style.width = `${on.offsetWidth}px`;
		thumb.style.transform = `translateX(${on.offsetLeft - thumb.offsetLeft}px)`;
		thumb.style.opacity = "1";
		placed = true;
	};
	const set = (value: T | undefined) => {
		chosen = value;
		place();
	};
	// placed once it is on the page and has a size, and again whenever that size changes
	if (typeof ResizeObserver !== "undefined") new ResizeObserver(place).observe(element);
	place();
	return { element, set };
}

export interface Toggle {
	element: HTMLButtonElement;
	set(on: boolean): void;
}

/** A switch. It moves at once when pressed; `change` is told, and `set` puts it where the core says it is. */
export function toggle(label: string, on: boolean, change: (next: boolean) => void, disabled = false): Toggle {
	const element = h("button", {
		class: "z-switch",
		type: "button",
		role: "switch",
		"aria-checked": String(on),
		"aria-label": label,
		disabled,
		onclick: () => {
			const next = element.getAttribute("aria-checked") !== "true";
			element.setAttribute("aria-checked", String(next));
			change(next);
		},
	});
	return { element, set: (next) => element.setAttribute("aria-checked", String(next)) };
}

/** A row of a label, its control or value, and whatever follows at the right: rows sit under each other with a hairline between. */
export function fieldRow(label: string, control: Child, extra?: Child): HTMLElement {
	return h("div", { class: "a-field-row" }, h("span", { class: "a-field-name" }, label), h("div", { class: "a-field-value" }, control), extra ? h("div", { class: "a-field-extra" }, extra) : null);
}

const ON_A_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const SIGNS: Record<string, string> = { Command: "⌘", Shift: "⇧", Option: "⌥", Control: "⌃", Enter: "↵", Escape: "esc", Backspace: "⌫", Delete: "del", Arrows: "← ↑ ↓ →", Space: "space" };
const WORDS: Record<string, string> = { Command: "Ctrl", Option: "Alt", Control: "Ctrl", Escape: "Esc" };

/** The keys of one shortcut as they are written on a hint: "Shift Command G" is ⇧⌘G on a Mac and Shift Ctrl G elsewhere. */
export function keyWords(shortcut: string, mac: boolean = ON_A_MAC): string {
	const parts = shortcut.trim().split(/\s+/);
	if (mac) return parts.map((part) => SIGNS[part] ?? part).join(parts.every((part) => (SIGNS[part] ?? part).length === 1) ? "" : " ");
	return parts.map((part) => WORDS[part] ?? part).join(" ");
}

/** A keystroke hint: the interface's own font at one size, centred in its box; the signs are sized to sit with the letters. */
export function keys(shortcut: string): HTMLElement {
	const words = keyWords(shortcut);
	return h("kbd", { class: "a-kbd" }, [...words].map((character) => (/[⌘⇧⌥⌃↵⌫←↑↓→]/.test(character) ? h("span", { class: "a-kbd-sign" }, character) : character)));
}
