// From what the Agent SDK says to E.2's lines: a tool call in one line, a plan's limits, and what a
// turn used. Small functions with nothing kept.

import type { Json } from "../contract.ts";
import { fileName, short } from "../words.ts";

/** One line that says what a tool call does, for the bubble and the conversation. */
export function titleOf(name: string, input: Json): string {
	if (name === "Read") return `Reading ${fileName(input?.file_path)}`;
	if (name === "Write") return `Writing ${fileName(input?.file_path)}`;
	if (name === "Edit" || name === "MultiEdit") return `Editing ${fileName(input?.file_path)}`;
	if (name === "Bash") return `Running ${short(input?.command)}`;
	if (name === "Grep" || name === "Glob") return `Searching for ${short(input?.pattern)}`;
	if (name === "WebFetch") return `Reading ${short(input?.url)}`;
	if (name === "WebSearch") return `Searching the web for ${short(input?.query)}`;
	if (name.startsWith("mcp__zimmo__")) return name.slice("mcp__zimmo__".length).replace(/_/g, " ");
	return name;
}

/** The SDK's models as a menu of them. */
export function modelsOf(models: unknown): { id: string; title: string; about: string; effort: string[] }[] {
	return (Array.isArray(models) ? (models as Json[]) : []).map((model) => ({
		id: String(model.value),
		title: model.value === "default" ? "Default" : String(model.displayName ?? model.value),
		about: String(model.description ?? ""),
		effort: Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels : [],
	}));
}

/** A plan limit as the SDK tells it, in E.8's words: used from 0 to 1, resets in epoch ms. Claude Code
 *  documents `utilization` as the fraction of the window used (above 1 when usage runs past the cap),
 *  and `resetsAt` in Unix seconds. */
export function limitOf(info: Json): Json | null {
	if (!info || typeof info !== "object") return null;
	const used = typeof info.utilization === "number" ? info.utilization : null;
	const resets = typeof info.resetsAt === "number" ? info.resetsAt * 1000 : null;
	const status = info.status === "rejected" ? "rejected" : info.status === "allowed_warning" ? "warning" : "allowed";
	return { window: String(info.rateLimitType ?? "five_hour"), used, resets, status };
}

/** Every token a query has used so far, by the result's `modelUsage`: all models (helpers and subagents
 *  too), input, output, and the cache read and written. The SDK keeps it as a running total per query. */
export function totalOf(modelUsage: Json): number | null {
	if (!modelUsage || typeof modelUsage !== "object") return null;
	let total = 0;
	for (const one of Object.values(modelUsage) as Json[]) {
		for (const key of ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"]) total += typeof one?.[key] === "number" ? one[key] : 0;
	}
	return total;
}

/** The tokens of the main loop's own calls in one turn, input, output and cache: what a result says
 *  when the running total cannot be told apart from what came before. */
export function mainLoopOf(usage: Json): number {
	let total = 0;
	for (const key of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]) total += typeof usage?.[key] === "number" ? usage[key] : 0;
	return total;
}

/** One line of a helper's words, for its row: the first line that says something, without markdown's stars, at most 160 characters. */
export function oneLine(text: unknown): string {
	const line = String(text ?? "").split("\n").map((one) => one.replace(/\*\*|__|`/g, "").replace(/^[#>\-*\s]+/, "").trim()).find(Boolean) ?? "";
	return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}
