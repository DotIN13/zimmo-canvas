// The plus over the row of faces (spec 3.6): at rest only a faint plus, where a new agent comes
// from. Approached, by the pointer or by the keys, it stretches open to Progress, Find and Tuck; on
// a touch screen the first press opens it. It opens on a spring, as the faces move: the ground goes
// a hair past its width and settles, and uncovers the words from the plus outward, which stand
// still. With the faces tucked away, a few small faces stand in the plus's place and bring them back.

import { ChevronsRight, ListChecks, Plus, Search } from "lucide";
import type { IconNode } from "lucide";
import type { Agent } from "../../api/gen/api.ts";
import rules from "../../../rules/agents.json";
import { agentFace, type Ring } from "../../kit/agents/index.ts";
import { ICON } from "../shared/controls.ts";
import { h, icon, morph } from "../shared/dom.ts";
import { groupOf, unseen } from "./crowd.ts";
import { Spring } from "./springs.ts";

/** How long the plus is held to tuck the faces away, in milliseconds. */
const HOLD = 500;
/** How wide the plus is by itself. */
const PLUS = 36;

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
	/** Moves on by some seconds and answers whether it still moves. */
	step(seconds: number): boolean;
}

export function bar(wake: () => void, does: BarDoes): Bar {
	const touch = matchMedia("(hover: none)");
	// the words keep to the plus and are uncovered as the bar grows over them
	const items = h("div", { class: "l-bar-items" });
	const cover = h("div", { class: "l-bar-cover" }, items);
	const ends = h("div", { class: "l-bar-ends" });
	const element = h("div", { class: "l-bar", "data-solid": "14", role: "toolbar", "aria-label": "Agents" }, cover, ends);
	let tucked = false;
	/** On a phone with the faces tucked, the way into Progress stays out beside them. */
	let out = false;

	// ---- open while the pointer or the keys are on it, or once a finger pressed it

	const wide = new Spring(PLUS);
	const ground = new Spring(0, 0.005, rules.fade);
	const turned = new Spring(0);
	const on = { pointer: false, keys: false, press: false };
	const isOpen = () => on.pointer || on.keys || on.press;
	const set = (what: keyof typeof on, is: boolean) => {
		if (on[what] === is) return;
		on[what] = is;
		wake();
	};
	const open = (is: boolean) => set("press", is);
	element.addEventListener("pointerenter", (event) => event.pointerType === "mouse" && set("pointer", true));
	element.addEventListener("pointerleave", () => set("pointer", false));
	// a pointer that leaves what is solid leaves the whole page at once
	document.documentElement.addEventListener("pointerleave", () => set("pointer", false));
	element.addEventListener("focusin", () => set("keys", element.querySelector(":focus-visible") !== null));
	element.addEventListener("focusout", () => set("keys", false));
	document.addEventListener("pointerdown", (event) => element.contains(event.target as Node) || open(false), true);
	window.addEventListener("blur", () => open(false));
	// its words may change, and its font arrive
	const sizes = new ResizeObserver(wake);
	for (const part of [items, ends]) sizes.observe(part);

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
		if (touch.matches && !on.press) return open(true);
		open(false);
		does.add();
	});

	const back = h("div", { class: "l-bar-back" });
	ends.append(back, plus);

	const item = (name: string, label: string, shape: IconNode, title: string, press: () => void) =>
		h("button", { class: `l-bar-item l-${name}`, type: "button", title, onclick: () => (open(false), press()) }, icon(shape, ICON.button), h("span", null, label));

	return {
		element,
		plus,
		draw({ agents, tucked: away, narrow, working }) {
			tucked = away;
			const some = agents.length > 0;
			const few = away && some;
			out = few && narrow;
			const news = few ? unseen(agents.map((agent) => does.ring(agent).state)) : null;
			const words = `${agents.length} ${agents.length === 1 ? "agent" : "agents"}${news ? `, ${news.count} ${news.group === "needs" ? (news.count === 1 ? "needs you" : "need you") : "finished"}` : ""}`;
			element.toggleAttribute("data-tucked", few);
			morph(
				items,
				item("progress", "Progress", ListChecks, working ? `Progress: ${working} at work` : "Progress: every task", does.progress),
				some && !away && item("find", "Find", Search, "Find an agent", does.find),
				some && !away && item("tuck", "Tuck", ChevronsRight, "Tuck the agents away", () => does.tuck(true)),
				few && h("span", { class: "l-bar-count" }, words),
			);
			morph(
				back,
				few &&
					h(
						"button",
						{ class: "l-tucked", type: "button", title: "Show the agents", "aria-label": `Show the agents: ${words}`, onclick: () => does.tuck(false) },
						// those that need the person are the faces it shows first
						[...agents].sort((a, b) => Number(groupOf(does.ring(b).state) === "needs") - Number(groupOf(does.ring(a).state) === "needs")).slice(0, narrow ? 2 : 3).map((agent) => agentFace(agent, does.ring(agent), 32)),
					),
			);
			plus.hidden = few;
			wake();
		},
		turn() {
			turned.goal += 90;
			wake();
		},
		step(seconds) {
			const [end, room] = [ends.offsetWidth || PLUS, items.offsetWidth];
			wide.goal = end + (isOpen() || out ? room : 0);
			// a phone's is quieter: it is out without being asked for
			ground.goal = isOpen() ? 1 : out ? 0.9 : 0;
			const moving = [wide, ground, turned].map((spring) => spring.step(seconds));
			const shown = Math.max(0, Math.min(1, ground.value));
			const width = Math.max(end, wide.value);
			element.style.width = `${width.toFixed(1)}px`;
			element.style.setProperty("--l-ground", shown.toFixed(3));
			cover.style.right = `${end}px`;
			items.style.opacity = Math.max(0, Math.min(1, (width - end) / Math.max(1, room))).toFixed(3);
			plus.style.opacity = (0.5 + 0.5 * shown).toFixed(3);
			(plus.firstElementChild as SVGElement).style.transform = `rotate(${turned.value.toFixed(1)}deg)`;
			return moving.includes(true);
		},
	};
}
