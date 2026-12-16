// Choosing among the deck's things from a composer (spec 3.5): which agent to talk to, and what
// else a message is about, found by name. Both are small menus over the field, drawn from what the
// composer holds, chosen with the arrows and Enter or a press.

import { SlidersHorizontal } from "lucide";
import type { IconNode } from "lucide";
import type { Agent, Found } from "../../api/gen/api.ts";
import { h, icon, type Child } from "../../apps/shared/dom.ts";
import { face } from "../../apps/shared/face.ts";
import { KINDS, kindOf } from "../../look/kinds.ts";
import { statusWord } from "./ring.ts";

/** The icon a deck URL is shown with: an app is talked about by its state and controls. */
export const iconOf = (url: string): IconNode => (kindOf(url) === "app" ? SlidersHorizontal : KINDS[kindOf(url)].icon);

/** The agents to choose from, the chosen one marked: each with its face and what it is for. */
export function agentMenu(agents: Agent[], chosen: number, pick: (agent: Agent) => void, label = "Agents"): Child {
	if (!agents.length) return null;
	const marked = Math.min(chosen, agents.length - 1);
	return h(
		"div",
		{ class: "z-glass z-menu z-pop z-mentions", role: "listbox", "aria-label": label },
		agents.map((one, at) =>
			h(
				"button",
				// the press must not take the keys from the field
				{ class: `z-menu-item${at === marked ? " z-on" : ""}`, type: "button", role: "option", "aria-selected": String(at === marked), onpointerdown: (event: Event) => event.preventDefault(), onclick: () => pick(one) },
				face(one, 22),
				h("span", { class: "z-menu-words" }, one.name, h("span", { class: "z-muted" }, one.brief || statusWord(one.status))),
			),
		),
	);
}

/** What finding something to talk about holds: what was typed, what was found, and which is marked. */
export interface FindHeld {
	query: string;
	found: Found[];
	chosen: number;
	/** True until the first answer came. */
	reading: boolean;
}
export const newFindHeld = (): FindHeld => ({ query: "", found: [], chosen: 0, reading: true });

/** A field to type a name in, and what the deck found for it: canvases, cards, apps and items. */
export function findMenu(held: FindHeld, does: { typed(query: string): void; pick(found: Found): void; move(by: number): void; close(): void }): HTMLElement {
	const marked = Math.min(held.chosen, Math.max(0, held.found.length - 1));
	const key = (event: KeyboardEvent) => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			does.move(event.key === "ArrowDown" ? 1 : -1);
		} else if (event.key === "Enter") {
			event.preventDefault();
			const one = held.found[marked];
			if (one) does.pick(one);
		} else if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			does.close();
		}
	};
	return h(
		"div",
		{ class: "z-glass z-menu z-pop z-mentions z-find", role: "dialog", "aria-label": "Talk about what?" },
		h("input", { class: "z-input z-find-field", type: "text", placeholder: "Talk about what? A canvas, a card, an app", "aria-label": "Find something to talk about", value: held.query, oninput: (event: Event) => does.typed((event.currentTarget as HTMLInputElement).value), onkeydown: key }),
		h(
			"div",
			{ class: "z-find-list", role: "listbox" },
			held.found.length
				? held.found.map((one, at) => h("button", { class: `z-menu-item${at === marked ? " z-on" : ""}`, type: "button", role: "option", "aria-selected": String(at === marked), onclick: () => does.pick(one) }, icon(iconOf(one.url), 15), h("span", { class: "z-menu-words" }, one.title, one.where ? h("span", { class: "z-muted" }, one.where) : null)))
				: h("p", { class: "z-find-none z-muted" }, held.reading ? "Looking" : held.query ? "Nothing by that name" : "Nothing to choose from yet"),
		),
	);
}
