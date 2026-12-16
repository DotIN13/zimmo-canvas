// The plus over the row of faces (spec 3.6): at rest only a faint plus, where a new agent comes
// from. Approached, by the pointer or by the keys, it stretches open to Progress, Find and Tuck; on
// a touch screen the first press opens it. With the faces tucked away, a few small faces stand in
// the plus's place and bring them back.

import { ChevronsRight, ListChecks, Plus, Search } from "lucide";
import type { IconNode } from "lucide";
import type { Agent } from "../../api/gen/api.ts";
import { agentFace, type Ring } from "../../kit/agents/index.ts";
import { ICON } from "../shared/controls.ts";
import { h, icon, morph } from "../shared/dom.ts";
import { groupOf, unseen } from "./crowd.ts";

/** How long the plus is held to tuck the faces away, in milliseconds. */
const HOLD = 500;

export interface BarDoes {
	progress(): void;
	find(): void;
	add(): void;
	/** Tucks the faces away, or brings them back. */
	tuck(away: boolean): void;
	ring(agent: Agent): Ring;
}

export interface Bar {
	element: HTMLElement;
	plus: HTMLButtonElement;
	draw(shown: { agents: Agent[]; tucked: boolean; narrow: boolean; working: number }): void;
	/** An agent came out of the plus: it gives a quarter turn. */
	turn(): void;
}

export function bar(does: BarDoes): Bar {
	const touch = matchMedia("(hover: none)");
	const element = h("div", { class: "l-bar", "data-solid": "14", role: "toolbar", "aria-label": "Agents" });
	let tucked = false;
	const open = (on: boolean) => void element.toggleAttribute("data-open", on);
	document.addEventListener("pointerdown", (event) => element.contains(event.target as Node) || open(false), true);
	window.addEventListener("blur", () => open(false));

	// made once, so a hold is not lost to a redraw and a turn plays to its end
	let held = 0;
	let tuckedByHold = false;
	const plus = h("button", { class: "l-plus", type: "button", "aria-label": "New agent", title: "New agent" }, icon(Plus, 18));
	plus.addEventListener("pointerdown", (event) => {
		tuckedByHold = false;
		if (event.button !== 0 || tucked) return;
		held = window.setTimeout(() => {
			tuckedByHold = true;
			does.tuck(true);
		}, HOLD);
	});
	for (const name of ["pointerup", "pointerleave", "pointercancel"]) plus.addEventListener(name, () => clearTimeout(held));
	plus.addEventListener("click", () => {
		if (tuckedByHold) return void (tuckedByHold = false);
		// a finger has no way to come near: its first press does
		if (touch.matches && !element.hasAttribute("data-open")) return open(true);
		open(false);
		does.add();
	});

	// what is drawn again stands beside the plus, which stays
	const drawn = h("div", { class: "l-bar-drawn" });
	element.append(drawn, plus);

	const item = (name: string, label: string, shape: IconNode, title: string, press: () => void) =>
		h("button", { class: `l-bar-item l-${name}`, type: "button", title, onclick: () => (open(false), press()) }, icon(shape, ICON.button), h("span", null, label));

	return {
		element,
		plus,
		draw({ agents, tucked: away, narrow, working }) {
			tucked = away;
			const some = agents.length > 0;
			const back = away && some;
			const news = back ? unseen(agents.map((agent) => does.ring(agent).state)) : null;
			const words = `${agents.length} ${agents.length === 1 ? "agent" : "agents"}${news ? `, ${news.count} ${news.group === "needs" ? (news.count === 1 ? "needs you" : "need you") : "finished"}` : ""}`;
			element.toggleAttribute("data-tucked", back);
			morph(
				drawn,
				h(
					"div",
					{ class: "l-bar-more" },
					h(
						"div",
						{ class: "l-bar-items" },
						item("progress", "Progress", ListChecks, working ? `Progress: ${working} at work` : "Progress: every task", does.progress),
						some && !away && item("find", "Find", Search, "Find an agent", does.find),
						some && !away && item("tuck", "Tuck", ChevronsRight, "Tuck the agents away", () => does.tuck(true)),
						back && h("span", { class: "l-bar-count" }, words),
					),
				),
				back &&
					h(
						"button",
						{ class: "l-tucked", type: "button", title: "Show the agents", "aria-label": `Show the agents: ${words}`, onclick: () => does.tuck(false) },
						// those that need the person are the faces it shows first
						[...agents].sort((a, b) => Number(groupOf(does.ring(b).state) === "needs") - Number(groupOf(does.ring(a).state) === "needs")).slice(0, narrow ? 2 : 3).map((agent) => agentFace(agent, does.ring(agent), 32)),
					),
			);
			plus.hidden = back;
		},
		turn() {
			plus.firstElementChild?.animate([{ transform: "none" }, { transform: "rotate(90deg)" }], { duration: 450, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
		},
	};
}
