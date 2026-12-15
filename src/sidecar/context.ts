// What fills an agent's context window (spec 3.22, E.8): Claude Code's own breakdown
// (`getContextUsage`), cut down to what ZimmoCanvas shows. The parts, in the order the window holds
// them, each with its tokens and, for the larger ones, what is inside: the system prompt by section,
// the built-in tools, the MCP tools by server, memory files, skills, helper agents, and the
// conversation itself, then the reserve kept for compacting and what is still free.

import type { Json } from "./contract.ts";
import { fileName } from "./words.ts";

/** One part of the window. */
export interface Part {
	id: string;
	name: string;
	tokens: number;
	/** used: holds something; free: still empty; reserve: kept for compacting; deferred: listed, loaded only when used. */
	kind: "used" | "free" | "reserve" | "deferred";
	/** What is inside, largest first. */
	items?: { name: string; tokens: number }[];
}

export interface Breakdown {
	model: string;
	used: number;
	max: number;
	parts: Part[];
}

/** How many items a part lists; the rest are summed into one line. */
const ITEMS_MOST = 12;

/** The names ZimmoCanvas gives each of Claude Code's parts; an unknown one keeps Claude Code's own name. */
const NAMES: Record<string, string> = {
	system_prompt: "System prompt",
	system_tools: "Built-in tools",
	system_tools_deferred: "Built-in tools, loaded when used",
	mcp_tools: "ZimmoCanvas and MCP tools",
	mcp_tools_deferred: "MCP tools, loaded when used",
	mcp_instructions: "MCP instructions",
	custom_agents: "Helper agents",
	memory_files: "Memory files",
	skills: "Skills",
	messages: "Conversation",
	autocompact_buffer: "Kept for compacting",
	free_space: "Free",
};

/** An MCP tool by the name a person knows it by: ZimmoCanvas's own as its call (agent.create), another server's as "server: tool". */
export function toolName(server: string, tool: string): string {
	const bare = tool.replace(/^mcp__.+?__/, "");
	return server === "zimmo" ? bare.replace("_", ".") : `${server}: ${bare}`;
}

/** The largest items first, the rest summed into one "and N more" line. */
function itemsOf(list: { name: string; tokens: number }[] | undefined): { name: string; tokens: number }[] | undefined {
	const kept = (list ?? []).filter((one) => one.tokens > 0).sort((a, b) => b.tokens - a.tokens);
	if (!kept.length) return undefined;
	if (kept.length <= ITEMS_MOST) return kept;
	const rest = kept.slice(ITEMS_MOST - 1);
	return [...kept.slice(0, ITEMS_MOST - 1), { name: `and ${rest.length} more`, tokens: rest.reduce((sum, one) => sum + one.tokens, 0) }];
}

/** Claude Code's breakdown as ZimmoCanvas shows it. */
export function breakdownOf(said: Json): Breakdown {
	const items: Record<string, { name: string; tokens: number }[] | undefined> = {
		system_prompt: itemsOf((said.systemPromptSections ?? []).map((one: Json) => ({ name: String(one.name), tokens: Number(one.tokens) || 0 }))),
		system_tools: itemsOf((said.systemTools ?? []).map((one: Json) => ({ name: String(one.name), tokens: Number(one.tokens) || 0 }))),
		system_tools_deferred: itemsOf((said.deferredBuiltinTools ?? []).map((one: Json) => ({ name: String(one.name), tokens: Number(one.tokens) || 0 }))),
		mcp_tools: itemsOf((said.mcpTools ?? []).filter((one: Json) => one.isLoaded !== false).map((one: Json) => ({ name: toolName(String(one.serverName), String(one.name)), tokens: Number(one.tokens) || 0 }))),
		mcp_tools_deferred: itemsOf((said.mcpTools ?? []).filter((one: Json) => one.isLoaded === false).map((one: Json) => ({ name: toolName(String(one.serverName), String(one.name)), tokens: Number(one.tokens) || 0 }))),
		mcp_instructions: itemsOf((said.mcpInstructions ?? []).map((one: Json) => ({ name: String(one.serverName), tokens: Number(one.tokens) || 0 }))),
		memory_files: itemsOf((said.memoryFiles ?? []).map((one: Json) => ({ name: fileName(one.path), tokens: Number(one.tokens) || 0 }))),
		custom_agents: itemsOf((said.agents ?? []).map((one: Json) => ({ name: String(one.agentType), tokens: Number(one.tokens) || 0 }))),
		skills: itemsOf((said.skills?.skillFrontmatter ?? []).map((one: Json) => ({ name: String(one.name), tokens: Number(one.tokens) || 0 }))),
	};
	const parts: Part[] = (said.categories ?? [])
		.filter((one: Json) => Number(one.tokens) > 0)
		.map((one: Json) => {
			const id = String(one.id ?? one.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_");
			const kind = one.kind === "buffer" ? "reserve" : one.kind === "free" || one.kind === "deferred" ? one.kind : "used";
			const inside = items[id];
			return { id, name: NAMES[id] ?? String(one.name), tokens: Number(one.tokens) || 0, kind, ...(inside ? { items: inside } : {}) } satisfies Part;
		});
	return { model: String(said.model ?? ""), used: Number(said.totalTokens) || 0, max: Number(said.maxTokens) || 0, parts };
}
