// The list of every agent (spec 3.6), opened from the end of the row of faces when there are more
// agents than it has seats for: found by name or by what they are doing, in groups by how they
// are, those that need the person first. Pressing one opens its chat; its pin keeps its face on
// screen. What was typed, the group chosen and the place scrolled to are kept while the page is.

import { Pin, PinOff, Search, X } from "lucide";
import type { Agent, Story } from "../../api/gen/api.ts";
import { agentFace, type Agents, type Ring } from "../../kit/agents/index.ts";
import { workOf } from "../../kit/agents/ring.ts";
import { ICON, iconButton } from "../shared/controls.ts";
import { h, icon, morph } from "../shared/dom.ts";
import { glideList, type Row } from "../shared/rows.ts";
import { count } from "../shared/values.ts";
import { GROUPS, endOf, groupOf, lineOf, matches, type Group } from "./crowd.ts";

export interface RosterOptions {
	ring(agent: Agent): Ring;
	pinned(id: string): boolean;
	pin(id: string, on: boolean): void;
	/** An agent was chosen: its chat opens. */
	choose(id: string): void;
	close(): void;
}

export interface Roster {
	readonly element: HTMLElement;
	/** Draws it again from the agents as they are. */
	draw(): void;
	focus(): void;
}

/** One agent as the list holds it while drawing. */
interface Listed {
	agent: Agent;
	story: Story | undefined;
	ring: Ring;
	line: string;
	group: Group;
}

export function roster(agents: Agents, options: RosterOptions): Roster {
	let query = "";
	let only: Group | null = null;
	/** The row the arrows are on. */
	let marked: string | null = null;
	/** The agents in the list now, in its order. */
	let order: string[] = [];

	const field = h("input", {
		class: "z-input l-roster-field",
		type: "text",
		"aria-label": "Find an agent",
		autocomplete: "off",
		spellcheck: "false",
		oninput: () => {
			query = field.value.trim();
			marked = query ? "" : null;
			draw();
			scroller.scrollTop = 0;
		},
	});
	const chips = h("div", { class: "l-roster-groups", role: "group", "aria-label": "Show only" });
	const list = h("div", { class: "l-roster-list" });
	const none = h("p", { class: "l-roster-none z-muted", hidden: true });
	const scroller = h("div", { class: "l-roster-scroll" }, list, none);
	const element = h(
		"section",
		{ class: "z-panel l-roster", "aria-label": "All agents" },
		h("header", { class: "l-roster-head" }, icon(Search, ICON.button), field, iconButton(X, "Close (Escape)", options.close)),
		chips,
		scroller,
	);
	const show = glideList(list);

	const row = ({ agent, story, ring, line }: Listed): Row => {
		const kept = options.pinned(agent.id);
		const end = endOf(agent, story, ring);
		return {
			key: agent.id,
			shown: [agent.name, agent.face, ring, line, end, kept],
			draw: () =>
				h(
					"div",
					{ class: "a-item l-roster-row", "data-agent": agent.id, "data-state": ring.state },
					h(
						"button",
						{ class: "l-roster-open", type: "button", title: line, onclick: () => options.choose(agent.id) },
						agentFace(agent, ring, 38),
						h("span", { class: "a-item-words" }, h("b", null, agent.name), h("span", null, line)),
						end && h("span", { class: "a-item-end" }, end),
					),
					h(
						"button",
						{ class: `z-icon-button l-roster-pin${kept ? " l-roster-pinned" : ""}`, type: "button", title: kept ? "Kept on screen. Press to let it go" : "Keep on screen", "aria-label": `Keep ${agent.name} on screen`, "aria-pressed": String(kept), onclick: () => options.pin(agent.id, !kept) },
						icon(kept ? PinOff : Pin, ICON.small),
					),
				),
		};
	};

	function draw(): void {
		const all = agents.all().map((agent): Listed => {
			const story = agents.story(agent.id);
			const ring = options.ring(agent);
			return { agent, story, ring, line: lineOf(agent, story, ring), group: groupOf(ring.state) };
		});
		field.placeholder = `Find among ${count(all.length, "agent")}`;
		const sizes = new Map(GROUPS.map(({ group }) => [group, all.filter((one) => one.group === group).length]));
		// a group that emptied while it alone was shown lets the others back
		if (only && !sizes.get(only)) only = null;
		morph(
			chips,
			GROUPS.filter(({ group }) => sizes.get(group)).map(({ group, label }) =>
				h("button", { class: "l-roster-chip", type: "button", "data-group": group, "aria-pressed": String(only === group), onclick: () => ((only = only === group ? null : group), draw(), void (scroller.scrollTop = 0)) }, label, h("b", null, String(sizes.get(group)))),
			),
		);

		const found = all.filter((one) => (!only || one.group === only) && matches(one.agent, one.line, query));
		// the newest to end comes first where ending is what matters; the rest stay in the order they were made
		const ended = ({ agent, story }: Listed) => workOf(agent, story)?.updated ?? 0;
		const latest = (a: Listed, b: Listed) => ended(b) - ended(a);
		const groups = GROUPS.map(({ group, label }) => {
			const of = found.filter((one) => one.group === group);
			return { group, label, of: group === "finished" || group === "rest" ? of.sort(latest) : of };
		}).filter(({ of }) => of.length > 0);
		order = groups.flatMap(({ of }) => of.map((one) => one.agent.id));
		// what is typed marks the first found, so Enter opens it
		if (marked !== null && !order.includes(marked)) marked = query ? (order[0] ?? null) : null;
		show(
			groups.flatMap(({ group, label, of }) => [{ key: `head ${group}`, shown: label, draw: () => h("div", { class: "a-side-head l-roster-group" }, label) }, ...of.map(row)]),
			marked ?? undefined,
		);
		none.hidden = order.length > 0;
		if (!order.length) none.textContent = `No agent matches "${query}"`;
	}

	element.addEventListener("keydown", (event) => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			if (!order.length) return;
			const at = marked === null ? -1 : order.indexOf(marked);
			const next = event.key === "ArrowDown" ? at + 1 : at < 0 ? order.length - 1 : at - 1;
			marked = order[(next + order.length) % order.length]!;
			draw();
			list.querySelector(`[data-agent="${CSS.escape(marked)}"]`)?.scrollIntoView({ block: "nearest" });
		} else if (event.key === "Enter" && event.target === field && marked) {
			event.preventDefault();
			options.choose(marked);
		} else if (event.key === "Escape" && query) {
			// the first Escape takes back what was typed, the next closes the list
			event.preventDefault();
			field.value = query = "";
			marked = null;
			draw();
		}
	});

	return {
		element,
		draw,
		focus() {
			field.focus({ preventScroll: true });
			field.select();
		},
	};
}
