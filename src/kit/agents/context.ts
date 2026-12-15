// What fills an agent's context window (spec 3.22), opened from the ring on the composer: one bar
// of the window, a row for each part (the system prompt, built-in tools, ZimmoCanvas and MCP tools,
// skills, memory files, the conversation, what is kept for compacting, what is free), each with
// its tokens and share, and for the larger ones what is inside, a press away. The runtime is asked
// each time the panel opens (agent.context); one that cannot say shows how full the window is alone.

import { ChevronRight, Gauge } from "lucide";
import type { Agent } from "../../api/gen/api.ts";
import { tokensWords } from "../../api/words.ts";
import { h, icon, type Child } from "../../apps/shared/dom.ts";

/** One part of the window, as agent.context answers it. */
export interface Part {
	id: string;
	name: string;
	tokens: number;
	kind: "used" | "free" | "reserve" | "deferred";
	items?: { name: string; tokens: number }[];
}
export interface Breakdown {
	model?: string;
	used: number;
	max: number;
	parts: Part[];
}

/** What the open panel holds: the breakdown once the runtime answered, why it could not, and the part opened to what is inside. */
export interface ContextHeld {
	open: boolean;
	breakdown: Breakdown | null;
	failed: string;
	opened: string | null;
}
export const newContextHeld = (): ContextHeld => ({ open: false, breakdown: null, failed: "", opened: null });

/** Each part's colour, fixed (as the runtime's own breakdown colours its parts), the same in light and dark; a part not named here takes the next of the rest. */
const COLOURS: Record<string, string> = {
	system_prompt: "#7c5cf5",
	system_tools: "#2563eb",
	system_tools_deferred: "#2563eb",
	mcp_tools: "#0ea5a8",
	mcp_tools_deferred: "#0ea5a8",
	mcp_instructions: "#17a673",
	skills: "#e59a0c",
	memory_files: "#d6409f",
	custom_agents: "#e5484d",
	messages: "#6b7280",
};
const SPARE = ["#3b82f6", "#a855f7", "#14b8a6", "#f97316"];

/** A part's share of the window, as a whole percent; under one percent says so. */
export function shareWords(tokens: number, max: number): string {
	if (max <= 0) return "";
	const share = (tokens / max) * 100;
	return share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`;
}

/** The colour each part is drawn in. */
export function colourOf(part: Part, at: number): string {
	if (part.kind === "free") return "transparent";
	if (part.kind === "reserve") return "var(--z-line-strong)";
	return COLOURS[part.id] ?? SPARE[at % SPARE.length]!;
}

/** Why an agent's ring has no figures, in words; undefined when it has them. */
export function noContextWords(agent: Pick<Agent, "usage" | "can">): string | undefined {
	const context = agent.usage?.context;
	if (typeof context?.used === "number" && typeof context?.max === "number" && context.max > 0) return undefined;
	const usage = (agent.can as { usage?: string[] } | undefined)?.usage;
	if (Array.isArray(usage) && !usage.includes("context")) return "This agent's runtime does not say how full its conversation is.";
	return "No figures yet: how full the conversation is shows once its runtime has said, at the latest after its first answer.";
}

/** Whether the agent's runtime breaks its context window down. */
export const saysContext = (agent: Pick<Agent, "can">): boolean => (agent.can as { context?: boolean } | undefined)?.context === true;

/** The panel as it now stands. `changed` is asked for when a part is opened; `usage` opens Settings on what agents used. */
export function contextPanel(agent: Agent, held: ContextHeld, does: { changed(): void; close(): void; usage(): void }): HTMLElement {
	const figures = agent.usage?.context;
	const used = held.breakdown?.used ?? figures?.used ?? 0;
	const max = held.breakdown?.max ?? figures?.max ?? 0;
	const waiting: Child = h(
		"div",
		{ class: "z-context-wait" },
		saysContext(agent) && !held.failed ? [h("span", { class: "z-spinner" }), h("span", { class: "z-muted" }, "Reading the context window")] : h("span", { class: "z-muted" }, held.failed || noContextWords(agent) || "This agent's runtime does not break its context window down."),
	);
	const broken = (shown: Breakdown): Child => [
		h(
			"div",
			{ class: "z-context-bar", role: "img", "aria-label": `${shareWords(used, max)} of the context window in use` },
			shown.parts.filter((part) => part.kind !== "free" && part.kind !== "deferred").map((part, at) => h("span", { class: `z-context-slice${part.kind === "reserve" ? " z-context-reserve" : ""}`, style: `width:${max ? (part.tokens / max) * 100 : 0}%;background:${colourOf(part, at)}`, title: `${part.name}: ${tokensWords(part.tokens)}` })),
		),
		h(
			"div",
			{ class: "z-context-rows" },
			shown.parts.map((part, at) => {
				const inside = part.items?.length ? part.items : undefined;
				const open = held.opened === part.id;
				return h(
					"div",
					{ class: "z-context-part" },
					h(
						"button",
						{ class: "z-context-row", type: "button", disabled: !inside, "aria-expanded": inside ? String(open) : undefined, onclick: () => ((held.opened = open ? null : part.id), does.changed()) },
						h("span", { class: `z-context-swatch z-context-${part.kind}`, style: `background:${colourOf(part, at)}` }),
						h("span", { class: "z-context-name" }, part.name),
						h("span", { class: "z-context-tokens" }, tokensWords(part.tokens)),
						h("span", { class: "z-context-share", title: part.kind === "deferred" ? "Not in the window until used" : undefined }, part.kind === "deferred" ? "later" : shareWords(part.tokens, max)),
						h("span", { class: "z-context-turn" }, inside && icon(ChevronRight, 13)),
					),
					open && inside && h("div", { class: "z-context-items" }, inside.map((item) => h("div", { class: "z-context-item" }, h("span", null, item.name), h("span", { class: "z-context-tokens" }, tokensWords(item.tokens))))),
				);
			}),
		),
	];
	return h(
		"div",
		{ class: "z-glass z-menu z-pop z-context", role: "dialog", "aria-label": "Context window", onkeydown: (event: KeyboardEvent) => event.key === "Escape" && (event.stopPropagation(), does.close()) },
		h("div", { class: "z-context-head" }, h("strong", null, "Context"), max > 0 ? h("span", { class: "z-muted" }, `${tokensWords(used)} of ${tokensWords(max)} tokens, ${shareWords(used, max)}`) : h("span", { class: "z-muted" }, "No figures")),
		held.breakdown ? broken(held.breakdown) : waiting,
		h("div", { class: "z-context-foot" }, h("button", { class: "z-button z-button-small", type: "button", onclick: () => (does.close(), does.usage()) }, icon(Gauge, 13), "Usage and plan limits")),
	);
}
