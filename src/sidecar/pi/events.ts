// Between Pi's words and the runtime contract's: models and thinking levels, tool calls and their
// results, what needs the person's leave, usage, the / menu, and where in Pi's session a turn begins and
// ends. Small functions with nothing kept.

import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Json } from "../contract.ts";
import { picturesOf } from "../pictures.ts";
import { cut, fileName, short } from "../words.ts";

/** The environment variable an API-key account's key goes in; handed to the model's provider. */
export const KEY_VARIABLE = "PI_API_KEY";

/** The thinking levels E.8 names, all of which pi has (it also has off and minimal). */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** Pi's built-in tools that only read: never asked for. */
const READERS = new Set(["read", "grep", "find", "ls"]);

/** Pi's built-in tools that write a file, all with a `path` argument. */
const WRITERS = new Set(["edit", "write"]);

/** The prefix the deck's tools carry, as pi names MCP tools and as Claude Code does. */
export const PREFIX = "mcp__zimmo__";

/** ZimmoCanvas's own skills, the same the Claude agents are given. */
export const SKILLS = fileURLToPath(new URL("../../../plugin/skills", import.meta.url));

/** A model id as ZimmoCanvas names it ("anthropic/claude-haiku-5-5") split into pi's provider and id; null for pi's default. */
export function modelOf(id: unknown): { provider: string; id: string } | null {
	if (typeof id !== "string" || !id.trim() || id === "default") return null;
	const at = id.indexOf("/");
	return at > 0 ? { provider: id.slice(0, at), id: id.slice(at + 1) } : { provider: "", id };
}

/** The provider a key is for, from the shape providers give their keys; null for a key of no known shape. */
export function providerOfKey(key: string): string | null {
	if (key.startsWith("sk-ant-")) return "anthropic";
	if (key.startsWith("sk-or-")) return "openrouter";
	if (key.startsWith("AIza")) return "google";
	if (key.startsWith("xai-")) return "xai";
	if (key.startsWith("gsk_")) return "groq";
	if (key.startsWith("sk-")) return "openai";
	return null;
}

/** The one provider an account's key is handed to: its shape's, else the provider of the model the agent starts on. */
export function keyProviderOf(key: string, starting: string | undefined): string | null {
	return providerOfKey(key) ?? (starting || null);
}

/** ZimmoCanvas's thinking level as pi's: the same words; anything else leaves pi's own. */
export function levelOf(effort: unknown): string | undefined {
	return typeof effort === "string" && EFFORTS.includes(effort) ? effort : undefined;
}

/** Pi's thinking level as one E.8 names, or null when it is off (no chip to show). */
export function effortOf(level: unknown): string | null {
	if (level === "minimal") return "low";
	return typeof level === "string" && EFFORTS.includes(level) ? level : null;
}

/** The pictures attached to a turn as pi's image parts (pictures.ts reads them from the deck's assets). */
export function imagesOf(attachments: unknown, deck: string): { type: "image"; data: string; mimeType: string }[] {
	return picturesOf(attachments, deck).map((part) => ({ type: "image", data: String(part.source.data), mimeType: String(part.source.media_type) }));
}

/** One line that says what a tool call does, for the bubble and the conversation. */
export function titleOf(name: string, input: Json): string {
	if (name === "read") return `Reading ${fileName(input?.path)}`;
	if (name === "write") return `Writing ${fileName(input?.path)}`;
	if (name === "edit") return `Editing ${fileName(input?.path)}`;
	if (name === "bash" || name === "powershell") return `Running ${short(input?.command)}`;
	if (name === "grep" || name === "find") return `Searching for ${short(input?.pattern)}`;
	if (name === "ls") return `Listing ${fileName(input?.path ?? ".")}`;
	if (name.startsWith(PREFIX)) return name.slice(PREFIX.length).replace(/_/g, " ");
	return name;
}

/** Whether a tool needs the person's leave under a permission. The deck's tools (named in `deck`) and pi's reading
 *  ones never do; under edit pi's file writers do not either; under ask everything else does, under edit everything
 *  else too (bash, and any tool an extension adds, which may do anything); under auto nothing. */
export function needsLeave(permission: unknown, tool: string, deck: ReadonlySet<string> = new Set()): boolean {
	const mode = typeof permission === "string" ? permission : "edit";
	if (mode === "auto" || READERS.has(tool) || deck.has(tool)) return false;
	if (mode === "edit" && WRITERS.has(tool)) return false;
	return true;
}

/** The context files an agent without the person's own set-up reads: its working folder's AGENTS.md, the deck's. */
export function deckContextOf(cwd: string): { path: string; content: string }[] {
	const path = join(cwd, "AGENTS.md");
	try {
		return [{ path, content: readFileSync(path, "utf8").replace(/^\uFEFF/, "") }];
	} catch {
		return [];
	}
}

/** The text of a tool's result, as the conversation shows it: pictures named, long results cut. */
export function contentOf(result: Json): string {
	const parts = Array.isArray(result?.content) ? result.content : [];
	const text = parts.map((part: Json) => (part?.type === "text" ? String(part.text ?? "") : part?.type === "image" ? "[a picture]" : "")).filter(Boolean).join("\n");
	return cut(text);
}

/** The file a tool call wrote, as an absolute path, or null when it wrote none. */
export function changedOf(tool: string, input: Json, cwd: string): string | null {
	if (!WRITERS.has(tool) || typeof input?.path !== "string" || !input.path) return null;
	const path = input.path.startsWith("~/") ? join(process.env.HOME ?? "", input.path.slice(2)) : input.path;
	return isAbsolute(path) ? path : resolve(cwd, path);
}

/** The levels E.8 names that a model of pi's takes, from the levels pi says it supports. */
function effortsOf(supported: unknown): string[] {
	return Array.isArray(supported) ? EFFORTS.filter((level) => supported.includes(level)) : [];
}

/** The models an account can use, as the `models` line says them. */
export function modelsOf(models: Json[], supported: (model: Json) => unknown = () => []): Json[] {
	return [
		{ id: "default", title: "Default" },
		...models.map((model) => ({
			id: `${model.provider}/${model.id}`,
			title: String(model.name ?? model.id),
			...(typeof model.contextWindow === "number" ? { window: model.contextWindow } : {}),
			effort: model.reasoning ? effortsOf(supported(model)) : [],
		})),
	];
}

/** The figures of a turn: the tokens it added, the session's running cost, and how full its window is. */
export function usageOf(before: Json, after: Json, window: Json): { tokens: number; cost: number | null; context: Json } {
	const total = (stats: Json) => Number(stats?.tokens?.total ?? 0) || 0;
	return {
		tokens: Math.max(0, total(after) - total(before)),
		cost: typeof after?.cost === "number" ? after.cost : null,
		context: window && typeof window.contextWindow === "number" ? { used: typeof window.tokens === "number" ? window.tokens : null, max: window.contextWindow } : null,
	};
}

/** Words a person can act on, for a turn that could not start in pi. */
export function failureOf(error: unknown): string {
	const said = String((error as Error)?.message ?? error);
	if (/no model|api key|no.*auth|credential|not authenticated|login/i.test(said)) {
		return `${said}. Add an API key for the model's provider in Accounts (it goes to pi as ${KEY_VARIABLE}), or sign pi in once on this server with its own /login.`;
	}
	return said;
}

/** The / menu: /compact, then pi's prompt templates, skills and extension commands. ZimmoCanvas's own skills are
 *  "skill"; everything else is of the person's own set-up ("user"). Commands of ZimmoCanvas's own extensions
 *  (the MCP extension's /mcp, which needs pi's terminal) are left out. */
export function commandsOf(templates: Json[], skills: Json[], extension: Json[], ours: string = SKILLS): Json[] {
	const listed = [
		{ name: "compact", args: "[instructions]", about: "Compact the conversation into a summary", from: "runtime" },
		...extension
			.filter((command) => !String(command?.sourceInfo?.path ?? "").startsWith("<inline:zimmocanvas"))
			.map((command) => ({ name: String(command.invocationName ?? command.name ?? ""), args: "", about: String(command.description ?? ""), from: "user" })),
		...templates.map((template) => ({ name: String(template?.name ?? ""), args: String(template?.argumentHint ?? ""), about: String(template?.description ?? ""), from: "user" })),
		...skills.map((skill) => ({ name: `skill:${skill?.name ?? ""}`, args: "", about: String(skill?.description ?? ""), from: String(skill?.filePath ?? "").startsWith(ours) ? "skill" : "user" })),
	];
	const seen = new Set<string>();
	return listed.filter((command) => command.name && !command.name.endsWith(":") && !seen.has(command.name) && !!seen.add(command.name));
}

/** The command a turn's words start with ("/name args"), or null for words that are not a command. */
export function commandNameOf(message: string): string | null {
	const found = /^\/(\S+)/.exec(message.trim());
	return found ? found[1]! : null;
}

/** Whether an entry of pi's session is words a turn began with, which navigateTree takes back with everything after. */
function begins(entry: Json): boolean {
	return (entry?.type === "message" && entry.message?.role === "user") || entry?.type === "custom_message";
}

/** The mark of a turn: on the session's branch (root first), the first entry after the one the turn began on that
 *  holds words it began with; null when the turn added none (a /compact, or a prompt that never reached pi). */
export function startOf(branch: Json[], before: string | null): string | null {
	const at = before ? branch.findIndex((entry) => entry?.id === before) : -1;
	if (before && at < 0) return null;
	return branch.slice(at + 1).find(begins)?.id ?? null;
}

/** The last entry of a turn on the session's branch: the one before the next turn's mark, else the branch's end
 *  (labels left out, as a branched session drops them). Null when the turn is not on the branch. */
export function endOf(branch: Json[], start: string | undefined, marked: ReadonlySet<string>): string | null {
	const at = start ? branch.findIndex((entry) => entry?.id === start) : -1;
	if (at < 0) return null;
	let end: string | null = null;
	for (const entry of branch.slice(at)) {
		if (entry?.id !== start && marked.has(entry?.id)) break;
		if (entry?.type !== "label") end = entry.id;
	}
	return end;
}
