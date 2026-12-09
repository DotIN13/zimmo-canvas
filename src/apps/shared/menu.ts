// A small menu that pops open under a button: a few things to do, each one line. It closes when
// one is pressed, when the person presses anywhere else, and on Escape.

import type { IconNode } from "lucide";
import { ICON } from "./controls.ts";
import { h, icon, type Child } from "./dom.ts";

export interface MenuItem {
	label: string;
	icon?: IconNode;
	/** Something drawn in the icon's place: an agent's face. */
	lead?: Child;
	press(): void;
}

/** Wraps a button so that pressing it opens the menu; `items` is asked each time, so the menu shows what is true now. */
export function withMenu(opener: HTMLButtonElement, items: () => MenuItem[], label: string): HTMLElement {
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
		const list = items();
		open = h(
			"div",
			{ class: "z-menu z-panel z-pop", role: "menu", "aria-label": label },
			list.length
				? list.map((item) => h("button", { class: "z-menu-item", type: "button", role: "menuitem", onclick: () => (close(), item.press()) }, item.lead ?? (item.icon ? icon(item.icon, ICON.button) : null), h("span", null, item.label)))
				: h("div", { class: "a-hint", style: "padding:8px 12px" }, "Nothing to choose from yet."),
		);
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
