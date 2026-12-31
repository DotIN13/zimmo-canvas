// A small menu that pops open under a button: a few things to do, each one line. It closes when
// one is pressed, when the person presses anywhere else, and on Escape.

import { Check, type IconNode } from "lucide";
import { ICON } from "./controls.ts";
import { h, icon, morph, type Child } from "./dom.ts";

export interface MenuItem {
	label: string;
	icon?: IconNode;
	/** Something drawn in the icon's place: an agent's face. */
	lead?: Child;
	/** One of several to choose from: whether it is the one chosen now. */
	chosen?: boolean;
	/** A word at its end, in a chip. */
	tag?: string;
	press(): void;
}

/** What the items after it are: a line over them, set off from those before. */
export interface MenuHeading {
	heading: string;
}

/** Wraps a button so that pressing it opens the menu; `items` is asked each time, so the menu shows what is true now. It may keep `again`, which draws the open menu once more when what it asked for has come. */
export function withMenu(opener: HTMLButtonElement, items: (again: () => void) => (MenuItem | MenuHeading)[], label: string): HTMLElement {
	const holder = h("span", { class: "a-menu-holder" }, opener);
	let open: HTMLElement | undefined;
	const close = () => {
		open?.remove();
		open = undefined;
		opener.setAttribute("aria-expanded", "false");
		document.removeEventListener("pointerdown", outside, true);
		document.removeEventListener("keydown", onKey, true);
	};
	const outside = (event: Event) => {
		if (!holder.contains(event.target as Node)) close();
	};
	const onKey = (event: KeyboardEvent) => {
		if (event.key !== "Escape") return;
		event.stopPropagation();
		close();
		opener.focus();
	};
	opener.setAttribute("aria-haspopup", "menu");
	opener.setAttribute("aria-expanded", "false");
	opener.addEventListener("click", () => {
		if (open) return close();
		const lines = (list: (MenuItem | MenuHeading)[]): Child => (list.length ? list.map(line) : h("div", { class: "a-hint", style: "padding:8px 12px" }, "No options"));
		const line = (item: MenuItem | MenuHeading): Child => {
			if ("heading" in item) return h("div", { class: "a-menu-heading" }, item.heading);
			const choice = item.chosen !== undefined;
			return h(
				"button",
				{ class: "z-menu-item", type: "button", role: choice ? "menuitemradio" : "menuitem", ...(choice ? { "aria-checked": String(item.chosen) } : {}), onclick: () => (close(), item.press()) },
				item.lead ?? (choice ? h("span", { class: "a-menu-check" }, item.chosen && icon(Check, 14)) : item.icon ? icon(item.icon, ICON.button) : null),
				h("span", { class: "a-menu-label", title: choice ? item.label : null }, item.label),
				item.tag && h("span", { class: "z-chip a-menu-tag" }, item.tag),
			);
		};
		const menu: HTMLElement = h("div", { class: "z-menu z-panel z-pop", role: "menu", "aria-label": label });
		const again = () => void (open === menu && morph(menu, lines(items(() => undefined))));
		morph(menu, lines(items(again)));
		open = menu;
		holder.append(open);
		// a menu that would run off the right edge opens leftwards instead; one that would run off the foot opens upwards
		const box = open.getBoundingClientRect();
		if (box.right > window.innerWidth - 8) Object.assign(open.style, { left: "auto", right: "0" });
		if (box.bottom > window.innerHeight - 8) Object.assign(open.style, { top: "auto", bottom: "calc(100% + 4px)" });
		opener.setAttribute("aria-expanded", "true");
		document.addEventListener("pointerdown", outside, true);
		document.addEventListener("keydown", onKey, true);
	});
	return holder;
}
