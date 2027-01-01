// From Codex's items and figures to E.2's lines: tool calls and their results, helpers, plan limits,
// models, cost, the to-do list, approvals, and failures in words a person can act on.

import { isAbsolute, join } from "node:path";
import type { Json } from "../contract.ts";
import { cut, fileName, short } from "../words.ts";

/** The thinking levels E.8 names, all of which Codex has. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** A command as the agent wrote it: Codex runs each through the login shell (`/bin/zsh -lc '…'`), which says nothing. */
export function commandOf(command: unknown): string {
	const text = String(command ?? "");
	const wrapped = /^\S*\/?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(text);
	return wrapped ? wrapped[2]!.replace(wrapped[1] === "'" ? /'\\''/g : /\\"/g, wrapped[1]!) : text;
}

/** What a tool call is called and its one-line title, for an item that is one; null for any other. MCP tools keep Claude Code's names (mcp__<server>__<tool>), which the page knows. */
export function callOf(item: Json): { id: string; name: string; title: string; input: Json } | null {
	switch (item?.type) {
		case "commandExecution":
			return { id: item.id, name: "Bash", title: `Running ${short(commandOf(item.command))}`, input: { command: commandOf(item.command), cwd: item.cwd } };
		case "fileChange": {
			const changes = (item.changes ?? []).map((one: Json) => ({ path: one.path, kind: one.kind?.type ?? "update", ...(one.diff ? { diff: cut(String(one.diff)) } : {}) }));
			const adds = changes.length > 0 && changes.every((one: Json) => one.kind === "add");
			const title = changes.length === 1 ? `${adds ? "Writing" : "Editing"} ${fileName(changes[0].path)}` : `Editing ${changes.length} files`;
			return { id: item.id, name: adds ? "Write" : "Edit", title, input: { changes } };
		}
		case "mcpToolCall":
			return { id: item.id, name: `mcp__${item.server}__${item.tool}`, title: item.server === "zimmo" ? String(item.tool).replace(/_/g, " ") : `${item.server}: ${item.tool}`, input: item.arguments ?? {} };
		case "dynamicToolCall":
			return { id: item.id, name: String(item.tool), title: String(item.tool), input: item.arguments ?? {} };
		case "webSearch": {
			const query = String(item.query ?? item.action?.query ?? "");
			return { id: item.id, name: "WebSearch", title: `Searching the web for ${short(query)}`, input: { query } };
		}
		case "imageView":
			return { id: item.id, name: "Read", title: `Looking at ${fileName(item.path)}`, input: { file_path: item.path } };
		default:
			return null;
	}
}

/** What an MCP result says, as text. */
function mcpText(result: Json): string {
	return (result?.content ?? []).map((part: Json) => (part?.type === "text" ? String(part.text ?? "") : part?.type === "image" ? "[a picture]" : "")).filter(Boolean).join("\n");
}

/** A finished tool call's result; null for an item that is no tool call. */
function resultOf(item: Json): { use: string; content: string; error: boolean } | null {
	switch (item?.type) {
		case "commandExecution":
			return { use: item.id, content: cut(String(item.aggregatedOutput ?? "")), error: item.status !== "completed" || (typeof item.exitCode === "number" && item.exitCode !== 0) };
		case "fileChange":
			return { use: item.id, content: item.status === "completed" ? (item.changes ?? []).map((one: Json) => `${one.kind?.type ?? "update"} ${one.path}`).join("\n") : String(item.status ?? ""), error: item.status !== "completed" };
		case "mcpToolCall":
			return { use: item.id, content: cut(item.error ? String(item.error.message ?? "") : mcpText(item.result)), error: !!item.error || item.status === "failed" };
		case "dynamicToolCall":
			return { use: item.id, content: cut((item.contentItems ?? []).map((one: Json) => one?.text ?? "").join("\n")), error: item.success === false };
		case "webSearch":
		case "imageView":
			return { use: item.id, content: "", error: false };
		default:
			return null;
	}
}

/** What an item says when it starts or ends: events as `{ kind, data }`, any other line as `{ line }`. */
export function linesOf(phase: "started" | "completed", item: Json, cwd: string): Json[] {
	if (phase === "started") {
		const call = callOf(item);
		return call ? [{ kind: "tool.call", data: call }] : [];
	}
	if (item?.type === "agentMessage") return String(item.text ?? "").trim() ? [{ kind: "message", data: { text: item.text } }] : [];
	if (item?.type === "contextCompaction") return [{ line: { type: "compacted", before: null, after: null } }];
	// a review's findings, as Codex wrote them up when it left review mode
	if (item?.type === "exitedReviewMode") return String(item.review ?? "").trim() ? [{ kind: "message", data: { text: item.review } }] : [];
	const result = resultOf(item);
	const lines: Json[] = result ? [{ kind: "tool.result", data: result }] : [];
	// what Codex's own edits wrote is told at once, so the change is kept under this agent's turn (B.5)
	if (item?.type === "fileChange" && item.status === "completed") {
		for (const one of item.changes ?? []) {
			for (const path of [one.path, one.kind?.move_path].filter(Boolean)) lines.push({ kind: "file.changed", data: { path: isAbsolute(path) ? path : join(cwd, path), tool: "Edit" } });
		}
	}
	return lines;
}

/** A helper's state, as E.2 says it. */
export type HelperState = "running" | "done" | "failed" | "stopped";

/** A helper's one-line summary: its first line that says something, within 200 characters. */
export function summaryOf(text: unknown): string {
	const line = String(text ?? "").split("\n").map((one) => one.trim()).find(Boolean) ?? "";
	return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** What a helper is called, from the thread Codex spawned for it: its nickname, its role, or the last part of its path. */
export function helperNameOf(thread: Json): string {
	const path = String(thread?.agentPath ?? "").split("/").filter(Boolean).at(-1) ?? "";
	return summaryOf(thread?.agentNickname || thread?.agentRole || path).slice(0, 80);
}

/** How a helper's thread's turn ended, as the helper's state; null for one still going. */
export function helperEndOf(status: unknown): Exclude<HelperState, "running"> | null {
	if (status === "completed") return "done";
	if (status === "failed") return "failed";
	if (status === "interrupted") return "stopped";
	return null;
}

/** A helper's state as the parent last heard it (a collabAgentToolCall's `agentsStates`); null when it cannot say. */
export function collabStateOf(status: unknown): HelperState | null {
	if (status === "pendingInit" || status === "running") return "running";
	if (status === "completed") return "done";
	if (status === "errored") return "failed";
	if (status === "interrupted" || status === "shutdown") return "stopped";
	return null;
}

/** Plan limits as Codex tells them, in E.8's words: used from 0 to 1, resets in epoch ms. */
export function limitsOf(snapshot: Json): Json[] {
	const out: Json[] = [];
	for (const window of [snapshot?.primary, snapshot?.secondary]) {
		if (!window || typeof window.usedPercent !== "number") continue;
		const minutes = window.windowDurationMins;
		const name = minutes === 300 ? "five_hour" : minutes === 10080 ? "seven_day" : minutes === 43200 ? "monthly" : typeof minutes === "number" ? `${minutes}_minutes` : "window";
		const used = Math.max(0, window.usedPercent) / 100;
		out.push({ window: name, used, resets: typeof window.resetsAt === "number" ? (window.resetsAt < 1e12 ? window.resetsAt * 1000 : window.resetsAt) : null, status: used >= 1 ? "rejected" : used >= 0.8 ? "warning" : "allowed" });
	}
	return out;
}

/** The models Codex's account can use, as E.2's `models` line lists them. */
export function modelsOf(data: Json): Json[] {
	return (Array.isArray(data) ? data : [])
		.filter((model: Json) => !model.hidden)
		.map((model: Json) => ({
			id: String(model.id ?? model.model),
			title: String(model.displayName ?? model.id),
			about: String(model.description ?? ""),
			effort: (model.supportedReasoningEfforts ?? []).map((one: Json) => String(one.reasoningEffort)).filter((level: string) => EFFORTS.includes(level)),
		}));
}

/**
 * What a thread has cost so far, in dollars, from account/usage/read: OpenAI's own figure when it
 * has one, else Codex's estimate; null when it says neither (a plan paid in credits, say).
 */
export function costOf(read: Json): number | null {
	const usage = read?.threadUsage;
	const micros = typeof usage?.nativeUsageUsdMicros === "number" ? usage.nativeUsageUsdMicros : typeof usage?.estimatedUsageUsdMicros === "number" ? usage.estimatedUsageUsdMicros : null;
	return micros === null || micros < 0 ? null : micros / 1_000_000;
}

/** A to-do item's state, as E.2 says it. */
type TodoState = "pending" | "active" | "done";

/** The model's plan (turn/plan/updated's steps) as E.2's to-do list. */
export function todoOf(plan: unknown): { text: string; state: TodoState }[] {
	const states: Record<string, TodoState> = { pending: "pending", inProgress: "active", completed: "done" };
	return (Array.isArray(plan) ? plan : [])
		.filter((one: Json) => one && String(one.step ?? "").trim())
		.map((one: Json) => ({ text: String(one.step).trim(), state: states[String(one.status)] ?? "pending" }));
}

/**
 * A plan Codex wrote out as an item (its plan mode's proposal, in Markdown) as a to-do list: its list
 * lines, a ticked box done; nothing when it has no list.
 */
export function todoOfText(text: unknown): { text: string; state: TodoState }[] {
	const items: { text: string; state: TodoState }[] = [];
	for (const line of String(text ?? "").split("\n")) {
		const found = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[( |x|X)\]\s+)?(.+?)\s*$/.exec(line);
		if (found) items.push({ text: found[2]!, state: found[1] && found[1] !== " " ? "done" : "pending" });
	}
	return items;
}

type Decision = "accept" | "acceptForSession" | "decline" | "cancel";

/** The plain decisions ZimmoCanvas offers, as the words on the ask's buttons. */
const CHOICES: [Decision, string][] = [
	["accept", "Allow"],
	["acceptForSession", "Always allow"],
	["decline", "Deny"],
];

/** The decisions Codex allows for an approval, of those ZimmoCanvas offers; all of them when it does not say. */
function offeredOf(available: unknown): Set<Decision> {
	if (!Array.isArray(available)) return new Set(["accept", "acceptForSession", "decline", "cancel"]);
	// an amendment to Codex's rules is an object, and would be written to the person's Codex files: never offered
	return new Set(available.filter((one): one is Decision => typeof one === "string" && ["accept", "acceptForSession", "decline", "cancel"].includes(one)));
}

/** An approval's choices, from the decisions Codex allows (`availableDecisions`): Deny stands for cancel when decline is not allowed. */
export function choicesOf(available?: unknown): string[] {
	const offered = offeredOf(available);
	const choices = CHOICES.filter(([decision]) => offered.has(decision)).map(([, words]) => words);
	if (!offered.has("decline") && offered.has("cancel")) choices.push("Deny");
	return choices.length ? choices : ["Deny"];
}

/** The person's answer to a permission ask, as Codex's decision, one Codex allows; a withdrawn ask (null) cancels. */
export function decisionOf(answer: unknown, available?: unknown): Decision {
	const offered = offeredOf(available);
	const said = answer === null || answer === undefined ? "" : String(answer).toLowerCase();
	const wanted: Decision = said === "allow" || said === "yes" ? "accept" : said === "always allow" ? "acceptForSession" : answer === null || answer === undefined ? "cancel" : "decline";
	if (offered.has(wanted)) return wanted;
	// a session-wide yes Codex does not allow is a yes for this once; any other yes it does not allow is a refusal
	if (wanted === "acceptForSession" && offered.has("accept")) return "accept";
	// a refusal goes as whichever refusal Codex allows
	if (wanted === "cancel") return offered.has("decline") ? "decline" : "cancel";
	return offered.has("decline") ? "decline" : "cancel";
}

/** What Codex's Auto review stopped (`item/autoApprovalReview/completed`), in words; null when it let the step through. */
export function reviewStopped(params: Json): string | null {
	const status = params?.review?.status;
	if (status !== "denied" && status !== "timedOut") return null;
	const action = params.action ?? {};
	const what: Record<string, string> = {
		command: `the command ${String(action.command ?? "").slice(0, 120)}`,
		execve: `the program ${action.program}`,
		writeStdin: "what it typed into a running command",
		applyPatch: "a change to files",
		networkAccess: `a connection to ${action.host}`,
		mcpToolCall: `the tool ${action.toolTitle ?? action.toolName}`,
		requestPermissions: "its request to go further",
	};
	const why = status === "timedOut" ? "it could not decide in time" : String(params.review?.rationale ?? "").trim();
	return `Codex's Auto review stopped ${what[String(action.type)] ?? "a step"}${why ? `: ${why}` : "."}`;
}

/** The model a thread runs when the person picked Default, and the thinking level a model runs at when they picked none. */
export function defaultsOf(listed: Json[] | null, model: unknown, effort: unknown): { model: string | null; effort: string | null } {
	const models = Array.isArray(listed) ? listed : [];
	const chosen = typeof model === "string" && model && model !== "default" ? model : (models.find((one: Json) => one?.isDefault)?.id ?? null);
	const level = typeof effort === "string" && effort && effort !== "default" ? effort : (models.find((one: Json) => (one?.id ?? one?.model) === chosen)?.defaultReasoningEffort ?? null);
	return { model: chosen ? String(chosen) : null, effort: level ? String(level) : null };
}

/** Words for a turn that failed, a person can act on. */
export function failureOf(error: Json): string {
	const info = error?.codexErrorInfo;
	const status = info && typeof info === "object" ? (Object.values(info)[0] as Json)?.httpStatusCode : null;
	if (info === "unauthorized" || status === 401) return `OpenAI refused Codex: the API key or the Codex sign-in is not valid. ${short(error?.message)}`;
	if (info === "modelNotFound") return `Codex does not know that model for this account. ${short(error?.message)}`;
	return String(error?.message ?? "The turn failed");
}
