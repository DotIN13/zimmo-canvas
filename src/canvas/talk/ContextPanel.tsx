// What fills an agent's context window (spec 3.22), opened from the ring on the composer: one bar
// of the window, a row for each part (the system prompt, built-in tools, ZimmoCanvas and MCP tools,
// skills, memory files, the conversation, what is kept for compacting, what is free), each with
// its tokens and share, and for the larger ones what is inside, a press away. The runtime is asked
// each time the panel opens (agent.context); one that cannot say shows how full the window is alone.

import { createSignal, For, onSettled, Show } from "solid-js";
import { ChevronRight, Gauge } from "lucide";
import { tokensWords } from "../../api/words.ts";
import { openApp } from "../core/actions.ts";
import { call, said, type Agent } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";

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
export function noContextWords(agent: Agent): string | undefined {
	const context = agent.usage?.context;
	if (typeof context?.used === "number" && typeof context?.max === "number" && context.max > 0) return undefined;
	const usage = (agent.can as { usage?: string[] } | undefined)?.usage;
	if (Array.isArray(usage) && !usage.includes("context")) return "This agent's runtime does not say how full its conversation is.";
	return "No figures yet: how full the conversation is shows once its runtime has said, at the latest after its first answer.";
}

export function ContextPanel(props: { agent: Agent; onClose(): void }) {
	const [breakdown, setBreakdown] = createSignal<Breakdown | null>(null);
	const [failed, setFailed] = createSignal("");
	const [opened, setOpened] = createSignal<string | null>(null);
	const canSay = () => (props.agent.can as { context?: boolean } | undefined)?.context === true;
	const usage = () => props.agent.usage?.context;
	onSettled(() => {
		if (!canSay()) return;
		void call("agent.context", { agent: props.agent.id })
			.then((answer) => setBreakdown(answer as unknown as Breakdown))
			.catch((error) => setFailed(said(error)));
	});
	const used = () => breakdown()?.used ?? usage()?.used ?? 0;
	const max = () => breakdown()?.max ?? usage()?.max ?? 0;
	return (
		<div class="z-glass z-menu z-pop z-context" role="dialog" aria-label="Context window" onKeyDown={(event) => event.key === "Escape" && props.onClose()}>
			<div class="z-context-head">
				<strong>Context</strong>
				<Show when={max() > 0} fallback={<span class="z-muted">No figures</span>}>
					<span class="z-muted">{tokensWords(used())} of {tokensWords(max())} tokens, {shareWords(used(), max())}</span>
				</Show>
			</div>
			<Show when={breakdown()} fallback={
				<div class="z-context-wait">
					<Show when={canSay() && !failed()} fallback={<span class="z-muted">{failed() || noContextWords(props.agent) || "This agent's runtime does not break its context window down."}</span>}>
						<span class="z-spinner" /><span class="z-muted">Reading the context window</span>
					</Show>
				</div>
			}>
				{(shown) => (
					<>
						<div class="z-context-bar" role="img" aria-label={`${shareWords(used(), max())} of the context window in use`}>
							<For each={shown().parts.filter((part) => part.kind !== "free" && part.kind !== "deferred")}>
								{(part, at) => <span class={["z-context-slice", { "z-context-reserve": part.kind === "reserve" }]} style={{ width: `${max() ? (part.tokens / max()) * 100 : 0}%`, background: colourOf(part, at()) }} title={`${part.name}: ${tokensWords(part.tokens)}`} />}
							</For>
						</div>
						<div class="z-context-rows">
							<For each={shown().parts}>
								{(part, at) => (
									<div class="z-context-part">
										<button class="z-context-row" type="button" disabled={!part.items?.length} aria-expanded={part.items?.length ? (opened() === part.id ? "true" : "false") : undefined} onClick={() => setOpened(opened() === part.id ? null : part.id)}>
											<span class={["z-context-swatch", `z-context-${part.kind}`]} style={{ background: colourOf(part, at()) }} />
											<span class="z-context-name">{part.name}</span>
											<span class="z-context-tokens">{tokensWords(part.tokens)}</span>
											<span class="z-context-share" title={part.kind === "deferred" ? "Not in the window until used" : undefined}>{part.kind === "deferred" ? "later" : shareWords(part.tokens, max())}</span>
											<Show when={part.items?.length} fallback={<span class="z-context-turn" />}><Icon icon={ChevronRight} size={13} class="z-context-turn" /></Show>
										</button>
										<Show when={opened() === part.id && part.items}>
											{(items) => (
												<div class="z-context-items">
													<For each={items()}>{(item) => <div class="z-context-item"><span>{item.name}</span><span class="z-context-tokens">{tokensWords(item.tokens)}</span></div>}</For>
												</div>
											)}
										</Show>
									</div>
								)}
							</For>
						</div>
					</>
				)}
			</Show>
			<div class="z-context-foot">
				<button class="z-button z-button-small" type="button" onClick={() => (props.onClose(), void openApp("settings", { view: "usage" }))}><Icon icon={Gauge} size={13} />Usage and plan limits</button>
			</div>
		</div>
	);
}
