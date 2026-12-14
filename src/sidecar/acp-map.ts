// What an ACP agent says, in the words of ZimmoCanvas's runtime contract (spec E.2), and what the
// core asks, in ACP's. Small pure functions, each tested on its own (acp.test.ts):
//
//   start                    → session/new's (or session/load's) params: cwd, MCP servers, folders
//   session/update           → events (message, delta, todo, tool.call, tool.result, file.changed)
//                              and lines (commands, usage, models, effort, compacted)
//   session/request_permission → an ask, or an answer given at once by the permission setting
//   the person's choice      → the permission option it names
//   the sandbox's rules      → whether fs/read_text_file or fs/write_text_file may touch a path

import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Rules } from "./sandbox.ts";

type Json = any;

/** One line for the core: an event of the running turn, or a line of its own (the runtime adds the turn). */
export type Out = { event: string; data: Json } | { say: Json };

// ── session/new ────────────────────────────────────────────────────────────────────────────────

/** How a stdio MCP server is run that carries a streamable-HTTP one (acp-bridge.ts), for agents without HTTP MCP. */
export interface Bridge {
	command: string;
	args: string[];
}

const header = (name: string, value: string) => ({ name, value });
const envList = (env: Record<string, unknown> | undefined) => Object.entries(env ?? {}).map(([name, value]) => ({ name, value: String(value) }));

/** One HTTP MCP server for the agent: as HTTP when it takes HTTP, else through the stdio bridge. */
export function httpServer(name: string, url: string, headers: Record<string, string>, http: boolean, bridge: Bridge): Json {
	if (http) return { type: "http", name, url, headers: Object.entries(headers).map(([key, value]) => header(key, value)) };
	return {
		name,
		command: bridge.command,
		args: bridge.args,
		env: [{ name: "ZIMMO_MCP_URL", value: url }, { name: "ZIMMO_MCP_HEADERS", value: JSON.stringify(headers) }],
	};
}

/**
 * The MCP servers an agent is given: the deck's tools first (named "zimmo", answering only for this
 * agent's key), then the person's own servers when they allowed them (null while sandboxed). The
 * narrator and a personal assistant get the deck's tools alone, as the Claude adapter does.
 */
export function mcpServersFor(options: Json, caps: Json, bridge: Bridge): Json[] {
	const http = !!caps?.mcpCapabilities?.http;
	const sse = !!caps?.mcpCapabilities?.sse;
	const servers: Json[] = [];
	if (options?.mcp?.url) servers.push(httpServer("zimmo", String(options.mcp.url), { Authorization: `Bearer ${options.mcp.key ?? ""}` }, http, bridge));
	const bare = !!options?.role?.narrates || (!!options?.assistant && typeof options.assistant === "object");
	const own = !bare && options?.servers && typeof options.servers === "object" ? (options.servers as Record<string, Json>) : {};
	for (const [name, server] of Object.entries(own)) {
		if (name === "zimmo" || !server || typeof server !== "object") continue;
		const type = String(server.type ?? (server.url ? "http" : "stdio"));
		if (type === "stdio" && server.command) servers.push({ name, command: String(server.command), args: (server.args ?? []).map(String), env: envList(server.env) });
		else if (type === "sse" && server.url && sse) servers.push({ type: "sse", name, url: String(server.url), headers: Object.entries(server.headers ?? {}).map(([key, value]) => header(key, String(value))) });
		else if ((type === "http" || type === "sse") && server.url) servers.push(httpServer(name, String(server.url), Object.fromEntries(Object.entries(server.headers ?? {}).map(([key, value]) => [key, String(value)])), http, bridge));
	}
	return servers;
}

/** The folders besides the deck the agent may work in, for agents that take `additionalDirectories`. */
export function extraFolders(rules: Rules | null): string[] {
	if (!rules) return [];
	const listed = rules.folders.filter((one) => one.access !== "block").map((one) => one.path);
	return [...new Set([...listed, ...rules.temp])].filter((path) => path && path !== rules.deck);
}

/** session/new's params (also session/load's and session/resume's, with the session id added). */
export function sessionParams(options: Json, caps: Json, bridge: Bridge, guide: string): Json {
	const params: Json = { cwd: String(options?.cwd ?? process.cwd()), mcpServers: mcpServersFor(options, caps, bridge) };
	const rules = options?.sandbox && typeof options.sandbox === "object" ? (options.sandbox as Rules) : null;
	const extra = extraFolders(rules);
	if (extra.length && caps?.sessionCapabilities?.additionalDirectories) params.additionalDirectories = extra;
	// the words for the agent: the protocol's own system prompt when the agent takes it, else Antigravity's
	if (guide && caps?.sessionCapabilities?.systemPrompt) params.systemPrompt = { mode: "append", content: [{ type: "text", text: guide }] };
	else if (guide && caps?._meta?.antigravity?.systemPrompt?.append) params._meta = { antigravity: { systemPrompt: { append: guide } } };
	return params;
}

/** Whether the agent can be told the guide when its session starts; if not, it rides on the first prompt. */
export function takesGuide(caps: Json): boolean {
	return !!(caps?.sessionCapabilities?.systemPrompt || caps?._meta?.antigravity?.systemPrompt?.append);
}

// ── settings: models, thinking level, permission ───────────────────────────────────────────────

/** The options of a select config option, flattened out of their groups. */
export function optionValues(option: Json): { value: string; name: string; description?: string }[] {
	const out: { value: string; name: string; description?: string }[] = [];
	for (const one of Array.isArray(option?.options) ? option.options : []) {
		if (Array.isArray(one?.options)) for (const inner of one.options) out.push({ value: String(inner.value), name: String(inner.name ?? inner.value), ...(inner.description ? { description: String(inner.description) } : {}) });
		else if (one && one.value !== undefined) out.push({ value: String(one.value), name: String(one.name ?? one.value), ...(one.description ? { description: String(one.description) } : {}) });
	}
	return out;
}

/** The config option of a category (model, thought_level, mode), if the agent has one. */
export function configOf(configOptions: Json, category: string): Json | undefined {
	return (Array.isArray(configOptions) ? configOptions : []).find((one: Json) => one?.category === category || one?.id === category);
}

/** ZimmoCanvas's thinking levels, lowest first. */
const LEVELS = ["low", "medium", "high", "xhigh", "max"];

/** The agent's thinking levels in ZimmoCanvas's words (the ones it shares), lowest first. */
export function effortLevels(configOptions: Json): string[] {
	const values = optionValues(configOf(configOptions, "thought_level")).map((one) => one.value.toLowerCase());
	return LEVELS.filter((level) => values.includes(level));
}

/** The agent's value for a ZimmoCanvas thinking level: the same, or the nearest it has below (else above). */
export function pickEffort(wanted: string, configOptions: Json): string | undefined {
	const values = optionValues(configOf(configOptions, "thought_level")).map((one) => one.value);
	if (!values.length || !wanted) return undefined;
	const exact = values.find((value) => value.toLowerCase() === wanted.toLowerCase());
	if (exact) return exact;
	const at = LEVELS.indexOf(wanted.toLowerCase());
	if (at < 0) return undefined;
	for (let i = at; i >= 0; i--) {
		const found = values.find((value) => value.toLowerCase() === LEVELS[i]);
		if (found) return found;
	}
	for (let i = at; i < LEVELS.length; i++) {
		const found = values.find((value) => value.toLowerCase() === LEVELS[i]);
		if (found) return found;
	}
	return undefined;
}

/** The models the agent's account can use, from its model config option, else its session's model list. */
export function modelsOf(said: Json): { id: string; title: string; effort?: string[]; about?: string }[] {
	const option = configOf(said?.configOptions, "model");
	const effort = effortLevels(said?.configOptions);
	if (option) return optionValues(option).map((one) => ({ id: one.value, title: one.name, ...(effort.length ? { effort } : {}), ...(one.description ? { about: one.description } : {}) }));
	return (Array.isArray(said?.models?.availableModels) ? said.models.availableModels : []).map((one: Json) => ({ id: String(one.modelId), title: String(one.name ?? one.modelId), ...(one.description ? { about: String(one.description) } : {}) }));
}

/** The model the session runs on now. */
export function currentModel(said: Json): string {
	const option = configOf(said?.configOptions, "model");
	return String(option?.currentValue ?? said?.models?.currentModelId ?? "default");
}

/** The session mode ids that mean each of ZimmoCanvas's permissions, most likely first, across agents. */
const MODE_NAMES: Record<string, string[]> = {
	ask: ["default", "ask", "normal"],
	edit: ["accept-edits", "acceptEdits", "accept_edits", "autoEdit", "auto_edit", "auto-edit"],
	auto: ["auto", "bypassPermissions", "bypass-permissions", "yolo", "full-access"],
};

/** The agent's mode for a permission (ask, edit, auto), when it has one. */
export function modeFor(permission: string, modes: { id: string }[]): string | undefined {
	const ids = (modes ?? []).map((mode) => String(mode.id));
	for (const name of MODE_NAMES[permission] ?? []) {
		const found = ids.find((id) => id.toLowerCase() === name.toLowerCase());
		if (found) return found;
	}
	return undefined;
}

/** The modes an agent offers, from its mode config option or its session's mode list. */
export function modesOf(said: Json): { id: string; name: string }[] {
	const option = configOf(said?.configOptions, "mode");
	if (option) return optionValues(option).map((one) => ({ id: one.value, name: one.name }));
	return (Array.isArray(said?.modes?.availableModes) ? said.modes.availableModes : []).map((one: Json) => ({ id: String(one.id), name: String(one.name ?? one.id) }));
}

// ── session/update ─────────────────────────────────────────────────────────────────────────────

/** What a turn has heard so far: words not yet said as a message, and its tool calls. */
export interface Tracker {
	text: string;
	/** The newest of those words, not yet said as a `delta` either (takeDelta). */
	streamed: string;
	tools: Map<string, { name: string; title: string; kind: string; input: Json; said: boolean; ended: boolean }>;
	/** Files told as changed in this turn, so a write is told once. */
	changed: Set<string>;
}

export const newTracker = (): Tracker => ({ text: "", streamed: "", tools: new Map(), changed: new Set() });

/** The words said so far as one message, if there are any. Words not yet streamed are not streamed
 *  now: the message holds them whole. */
export function flushText(tracker: Tracker): Out[] {
	const text = tracker.text;
	tracker.text = "";
	tracker.streamed = "";
	return text.trim() ? [{ event: "message", data: { text } }] : [];
}

/** The words heard since the last `delta`, as one, if there are any (the runtime calls it at most ~20 times a second). */
export function takeDelta(tracker: Tracker): Out[] {
	const text = tracker.streamed;
	tracker.streamed = "";
	return text ? [{ event: "delta", data: { text } }] : [];
}

/** ACP's plan entry statuses in the contract's words. */
const TODO_STATES: Record<string, string> = { pending: "pending", in_progress: "active", completed: "done" };

/** An ACP plan (sent whole each time it changes) as the turn's to-do list. */
export function todoOf(update: Json): Out[] {
	const items = (Array.isArray(update?.entries) ? update.entries : [])
		.filter((one: Json) => one && typeof one.content === "string" && one.content.trim())
		.map((one: Json) => ({ text: String(one.content), state: TODO_STATES[String(one.status)] ?? "pending" }));
	return [{ event: "todo", data: { items } }];
}

/** Tool kinds that change files: their paths are told as file.changed when they end well. */
const WRITING = new Set(["edit", "delete", "move"]);

/** The text of a tool's content, cut to what a conversation shows. */
export function contentText(content: Json, rawOutput?: Json): string {
	const parts: string[] = [];
	for (const one of Array.isArray(content) ? content : []) {
		if (one?.type === "content" && one.content?.type === "text") parts.push(String(one.content.text));
		else if (one?.type === "content" && one.content?.type === "image") parts.push("[a picture]");
		else if (one?.type === "content" && one.content?.type === "resource_link") parts.push(String(one.content.uri ?? one.content.name ?? ""));
		else if (one?.type === "diff") parts.push(`Changed ${one.path}`);
		else if (one?.type === "terminal") parts.push("[ran in a terminal]");
	}
	let text = parts.join("\n");
	if (!text && rawOutput !== undefined && rawOutput !== null) text = typeof rawOutput === "string" ? rawOutput : JSON.stringify(rawOutput);
	return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
}

/** The paths a tool call names: its diffs' and its locations'. */
export function pathsOf(update: Json): string[] {
	const paths = [
		...(Array.isArray(update?.content) ? update.content : []).filter((one: Json) => one?.type === "diff" && one.path).map((one: Json) => String(one.path)),
		...(Array.isArray(update?.locations) ? update.locations : []).filter((one: Json) => one?.path).map((one: Json) => String(one.path)),
	];
	return [...new Set(paths)];
}

/** A tool call's input: what it was called with, else the files it names. */
function inputOf(update: Json): Json {
	if (update?.rawInput !== undefined && update.rawInput !== null) return update.rawInput;
	const paths = pathsOf(update);
	return paths.length ? { paths } : {};
}

/** One session/update in the contract's words. */
export function heardUpdate(update: Json, tracker: Tracker): Out[] {
	const kind = String(update?.sessionUpdate ?? "");
	if (kind === "agent_message_chunk") {
		if (update.content?.type === "text") {
			const text = String(update.content.text ?? "");
			tracker.text += text;
			tracker.streamed += text;
		}
		return [];
	}
	if (kind === "plan") return todoOf(update);
	if (kind === "tool_call" || kind === "tool_call_update") {
		const id = String(update.toolCallId ?? "");
		if (!id) return [];
		const out: Out[] = flushText(tracker);
		let tool = tracker.tools.get(id);
		if (!tool) {
			tool = { name: "", title: "", kind: "other", input: {}, said: false, ended: false };
			tracker.tools.set(id, tool);
		}
		if (update.kind) tool.kind = String(update.kind);
		if (update.title) tool.title = String(update.title);
		if (update.name) tool.name = String(update.name);
		if (update.rawInput !== undefined && update.rawInput !== null) tool.input = update.rawInput;
		else if (!tool.said) tool.input = inputOf(update);
		if (!tool.said && (kind === "tool_call" || tool.title)) {
			tool.said = true;
			out.push({ event: "tool.call", data: { id, name: tool.name || tool.kind, title: tool.title || tool.name || tool.kind, input: tool.input } });
		}
		const status = String(update.status ?? "");
		if ((status === "completed" || status === "failed") && !tool.ended) {
			if (!tool.said) {
				tool.said = true;
				out.push({ event: "tool.call", data: { id, name: tool.name || tool.kind, title: tool.title || tool.name || tool.kind, input: tool.input } });
			}
			tool.ended = true;
			out.push({ event: "tool.result", data: { use: id, content: contentText(update.content, update.rawOutput), error: status === "failed" } });
			if (status === "completed" && WRITING.has(tool.kind)) {
				for (const path of pathsOf(update)) {
					if (tracker.changed.has(path)) continue;
					tracker.changed.add(path);
					out.push({ event: "file.changed", data: { path, tool: tool.name || tool.title || tool.kind } });
				}
			}
		}
		return out;
	}
	if (kind === "available_commands_update") {
		const commands = (Array.isArray(update.availableCommands) ? update.availableCommands : []).map((one: Json) => ({ name: String(one.name ?? ""), args: String(one.input?.hint ?? ""), about: String(one.description ?? ""), from: "runtime" }));
		return [{ say: { type: "commands", commands } }];
	}
	if (kind === "usage_update") {
		const cost = update.cost && String(update.cost.currency ?? "").toUpperCase() === "USD" && typeof update.cost.amount === "number" ? update.cost.amount : undefined;
		return [{ say: { type: "usage", context: { used: Number(update.used) || 0, max: Number(update.size) || 0 }, ...(cost !== undefined ? { cost } : {}) } }];
	}
	if (kind === "compaction_update" && update.status === "completed") return [{ say: { type: "compacted", before: null, after: null } }];
	if (kind === "config_option_update") {
		const models = modelsOf(update);
		return models.length ? [{ say: { type: "models", models } }] : [];
	}
	// thoughts, the agent's echo of the person's words, mode changes and titles: nothing for the core
	return [];
}

// ── permissions ────────────────────────────────────────────────────────────────────────────────

/** Tool kinds that read or think and change nothing: let through in every permission. */
const HARMLESS = new Set(["read", "search", "think"]);

/** The option to pick when answering for the person: allowing once, else always; rejecting once, else always. */
export function optionOfKind(options: Json[], allow: boolean): string | undefined {
	const order = allow ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
	for (const kind of order) {
		const found = (options ?? []).find((one: Json) => one?.kind === kind);
		if (found) return String(found.optionId);
	}
	return undefined;
}

/**
 * What the permission setting answers without asking the person, or undefined to ask:
 *   auto  everything is allowed;
 *   edit  reading, and changing files inside the folders the agent may write, are allowed;
 *   ask   reading is allowed; everything else is asked.
 */
export function autoAnswer(permission: string, request: Json, writable: (path: string) => boolean): string | undefined {
	const options = Array.isArray(request?.options) ? request.options : [];
	const kind = String(request?.toolCall?.kind ?? "other");
	if (permission === "auto") return optionOfKind(options, true);
	if (HARMLESS.has(kind)) return optionOfKind(options, true);
	if (permission === "edit" && WRITING.has(kind)) {
		const paths = pathsOf(request?.toolCall);
		if (paths.length && paths.every(writable)) return optionOfKind(options, true);
	}
	return undefined;
}

/** The ask for a permission request: the question, the choices (the options' names) and the detail. */
export function permissionAsk(request: Json): { question: string; choices: string[]; detail: Json } {
	const call = request?.toolCall ?? {};
	const title = String(call.title ?? call.name ?? call.kind ?? "this");
	return {
		question: `Allow ${title}?`,
		choices: (Array.isArray(request?.options) ? request.options : []).map((one: Json) => String(one.name)),
		detail: { tool: String(call.name ?? call.kind ?? "tool"), input: inputOf(call) },
	};
}

/** The person's choice as ACP's outcome: the option of that name, or cancelled when there is none. */
export function outcomeOf(request: Json, value: Json): Json {
	const options = Array.isArray(request?.options) ? request.options : [];
	const chosen = value === null || value === undefined ? undefined : options.find((one: Json) => one.name === String(value) || one.optionId === String(value));
	return chosen ? { outcome: { outcome: "selected", optionId: String(chosen.optionId) } } : { outcome: { outcome: "cancelled" } };
}

// ── questions (elicitation/create, form mode) ─────────────────────────────────────────────────

/** The questions of a form the agent asks the person, one per field, with the choices when it has them. */
export function formQuestions(request: Json): { key: string; question: string; choices: string[]; type: string; values: string[] }[] {
	const properties = request?.requestedSchema?.properties ?? {};
	return Object.entries(properties as Record<string, Json>).map(([key, field]) => {
		const titled = Array.isArray(field?.oneOf) ? field.oneOf : [];
		const plain = Array.isArray(field?.enum) ? field.enum.map(String) : [];
		const type = String(field?.type ?? "string");
		const choices = titled.length ? titled.map((one: Json) => String(one.title ?? one.const)) : type === "boolean" ? ["Yes", "No"] : plain;
		const values = titled.length ? titled.map((one: Json) => String(one.const)) : type === "boolean" ? ["true", "false"] : plain;
		const question = [field?.title, field?.description].filter(Boolean).join(": ") || key;
		return { key, question: Object.keys(properties).length > 1 ? `${request.message ?? ""}\n${question}`.trim() : String(request.message ?? question), choices, type, values };
	});
}

/** The person's answer to one form field, in the field's type. */
export function formValue(field: { type: string; choices: string[]; values: string[] }, answer: Json): Json {
	const at = field.choices.indexOf(String(answer));
	const raw = at >= 0 ? field.values[at] : String(answer ?? "");
	if (field.type === "boolean") return raw === "true" || /^(y|yes|true)$/i.test(String(raw));
	if (field.type === "number" || field.type === "integer") return Number(raw);
	return raw;
}

// ── the sandbox's rules for fs/* ───────────────────────────────────────────────────────────────

/** A path as the system sees it: links followed; for one not made yet, its nearest existing folder's. */
export function realOf(path: string): string {
	const whole = resolve(path);
	if (existsSync(whole)) {
		try {
			return realpathSync(whole);
		} catch {
			return whole;
		}
	}
	const parent = dirname(whole);
	return parent === whole ? whole : join(realOf(parent), basename(whole));
}

const inside = (path: string, folder: string, fold: boolean) => {
	const a = fold ? path.toLowerCase() : path;
	const b = (fold ? folder.toLowerCase() : folder).replace(/[\\/]+$/, "");
	return a === b || a.startsWith(b + sep) || a.startsWith(`${b}/`);
};

/**
 * What the rules let the agent do with a path: "write" (read and write), "read", or "none". With no
 * rules (the sandbox off) everything is "write". A blocked folder wins over any folder it lies in;
 * paths are judged where their links lead, letter case ignored on macOS and Windows (E.9).
 */
export function accessOf(rules: Rules | null, path: string, platform: NodeJS.Platform = process.platform, real: (path: string) => string = realOf): "write" | "read" | "none" {
	if (!rules) return "write";
	if (!isAbsolute(path)) return "none";
	const fold = platform === "darwin" || platform === "win32";
	const target = real(path);
	const folders = (list: string[]) => list.filter(Boolean).flatMap((one) => [one, real(one)]);
	if (folders(rules.folders.filter((one) => one.access === "block").map((one) => one.path)).some((one) => inside(target, one, fold))) return "none";
	const writable = folders([rules.deck, ...rules.temp, ...rules.folders.filter((one) => one.access === "write").map((one) => one.path)]);
	if (writable.some((one) => inside(target, one, fold))) return "write";
	if (folders(rules.folders.filter((one) => one.access === "read").map((one) => one.path)).some((one) => inside(target, one, fold))) return "read";
	return "none";
}

/** The lines of a text a read asks for: from line `line` (1-based), at most `limit`. */
export function linesOf(text: string, line?: number | null, limit?: number | null): string {
	if (!line && !limit) return text;
	const lines = text.split("\n");
	const from = Math.max(0, (line ?? 1) - 1);
	return lines.slice(from, limit ? from + limit : undefined).join("\n");
}
