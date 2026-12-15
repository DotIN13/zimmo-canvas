// What OpenCode says, in the contract's words: tool calls and their results, questions and forms, helpers'
// results, models, the event stream cut into events, the to-do list, and attached pictures on the way in.

import { basename, isAbsolute, resolve } from "node:path";
import type { Json } from "../contract.ts";
import { picturesOf } from "../pictures.ts";
import { cut, fileName, short, todosOf } from "../words.ts";
import { WRITERS } from "./setup.ts";

/** The thinking levels OpenCode's models offer as variants, in the contract's words. */
export const LEVELS = ["low", "medium", "high", "xhigh", "max"];

/** One line that says what a tool call does, for the bubble and the conversation. */
export function titleOf(name: string, input: Json): string {
	const path = input?.path ?? input?.filePath ?? input?.file_path;
	if (name === "read") return `Reading ${fileName(path)}`;
	if (name === "write") return `Writing ${fileName(path)}`;
	if (name === "edit" || name === "multiedit" || name === "patch" || name === "apply_patch") return path ? `Editing ${fileName(path)}` : "Editing files";
	if (name === "shell" || name === "bash") return `Running ${short(input?.command)}`;
	if (name === "grep" || name === "glob") return `Searching for ${short(input?.pattern)}`;
	if (name === "list") return `Listing ${fileName(path) || "the folder"}`;
	if (name === "webfetch") return `Reading ${short(input?.url)}`;
	if (name === "websearch") return `Searching the web for ${short(input?.query)}`;
	if (name === "subagent" || name === "task") return `Handing off ${short(input?.description ?? input?.prompt)}`;
	if (name === "skill") return `Loading the ${short(input?.name ?? input?.id)} skill`;
	if (name === "execute") return "Running code with tools";
	if (name.startsWith("zimmo_")) return name.slice("zimmo_".length).replace(/_/g, " ");
	return name;
}

/** A tool's output as one piece of text, cut to what the conversation shows. */
export function contentOf(content: unknown): string {
	const text = (Array.isArray(content) ? content : [])
		.map((part: Json) => (part?.type === "text" ? String(part.text ?? "") : part?.type === "file" ? `[${part.name ?? part.mime ?? "a file"}]` : ""))
		.join("\n");
	return cut(text);
}

/** What a helper is called: the task it was handed, else the agent it runs as, in a few words. */
export function helperTitle(input: Json): string {
	const said = String(input?.description ?? input?.title ?? input?.prompt ?? "").replace(/\s+/g, " ").trim();
	if (said) return said.length > 60 ? `${said.slice(0, 59).trimEnd()}…` : said;
	return input?.agent ? `The ${String(input.agent)} helper` : "A helper";
}

/** A helper's last words as one line, trimmed to what a row shows. */
export function summaryOf(text: unknown): string {
	const line = String(text ?? "").replace(/\s+/g, " ").trim();
	return line.length > 200 ? `${line.slice(0, 199).trimEnd()}…` : line;
}

/** A <background-result> OpenCode hands a session when its background work ends: what ended and how; null for other words. */
export function backgroundOf(text: unknown): { kind: string; session: string; state: string; description: string } | null {
	const found = /^\s*<background-result\b([^>]*)>/.exec(String(text ?? ""));
	if (!found) return null;
	const field = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(found[1]!)?.[1] ?? "";
	return { kind: field("kind"), session: field("sessionID"), state: field("state"), description: field("description") };
}

/** Why the agent went on by itself, in the words the begun line carries. */
export function wokenBy(result: { kind: string; state: string; description: string } | null, title?: string): string {
	if (!result) return "The agent went on by itself";
	const what = title || result.description || (result.kind === "subagent" ? "A helper" : "Background work");
	const how = result.state === "error" || result.state === "failed" ? "failed" : result.state === "cancelled" ? "was stopped" : "finished";
	return `${what} ${how}`;
}

/** The files a finished tool call wrote, as absolute paths. */
export function writtenBy(name: string, input: Json, cwd: string): string[] {
	const fields = WRITERS[name];
	if (!fields || !input || typeof input !== "object") return [];
	const out: string[] = [];
	for (const field of fields) if (typeof input[field] === "string" && input[field]) out.push(input[field]);
	return [...new Set(out.map((path) => (isAbsolute(path) ? path : resolve(cwd, path))))];
}

/** A permission request as a question for the person: what it asks, the choices, and the tool with its input. */
export function permissionAsk(request: Json, tool?: { name?: string; input?: Json }): { question: string; choices: string[]; detail: Json } {
	const name = tool?.name ?? String(request?.action ?? "a tool");
	const input = tool?.input ?? { resources: request?.resources ?? [], ...(request?.metadata ? { metadata: request.metadata } : {}) };
	const what = request?.action === "external_directory" ? `reaching outside the deck (${(request.resources ?? []).join(", ")})` : titleOf(name, input);
	return { question: request?.message ? String(request.message) : `Allow ${what}?`, choices: ["Allow", "Always allow", "Deny"], detail: { tool: name, input } };
}

/** The person's answer to a permission ask, as OpenCode's decision. */
export function decisionOf(answer: unknown): "once" | "always" | "reject" {
	const said = String(answer ?? "");
	return said === "Allow" ? "once" : said === "Always allow" ? "always" : "reject";
}

/** One field of an OpenCode form, as a question for the person. */
export interface FormQuestion {
	key: string;
	type: string;
	question: string;
	choices: string[];
	header?: string;
}

/** The fields of a form (the agent's question tool, an MCP server's request) that the person answers, one question each. */
export function formQuestions(form: Json): FormQuestion[] {
	return (Array.isArray(form?.fields) ? form.fields : [])
		.filter((field: Json) => field && !field.hidden && field.type !== "external")
		.map((field: Json) => {
			const choices = Array.isArray(field.options) ? field.options.map((option: Json) => String(option.label ?? option.value)) : field.type === "boolean" ? ["Yes", "No"] : [];
			const question = String(field.description ?? field.title ?? form.title ?? "");
			return { key: String(field.key), type: String(field.type), question, choices, ...(field.title && field.description ? { header: String(field.title) } : {}) };
		});
}

/** The person's answer as the value a form field takes. */
export function formValue(field: FormQuestion, options: Json[] | undefined, answer: unknown): Json {
	const said = answer == null ? "" : String(answer);
	if (field.type === "boolean") return /^(yes|true|y)$/i.test(said.trim());
	if (field.type === "number" || field.type === "integer") return Number(said) || 0;
	// a choice is answered by its label; the form wants its value
	const byLabel = (label: string) => String((options ?? []).find((option: Json) => String(option.label) === label)?.value ?? label);
	if (field.type === "multiselect") return (Array.isArray(answer) ? answer.map(String) : said.split(/\s*,\s*/).filter(Boolean)).map(byLabel);
	return byLabel(said);
}

/** A turn's words as a command of OpenCode's: "/name rest" when the name is one of its commands, "/compact" for compacting. */
export function commandOf(message: string, known: string[]): { name: string; text: string } | null {
	const found = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(message.trim());
	if (!found) return null;
	const name = found[1]!;
	if (name !== "compact" && !known.includes(name)) return null;
	return { name, text: (found[2] ?? "").trim() };
}

/** OpenCode's chat models as the models line's: "provider/model", its name, its window and thinking levels. */
export function modelsOf(list: unknown): Json[] {
	const out: Json[] = [{ id: "default", title: "Default" }];
	for (const model of Array.isArray(list) ? list : []) {
		if (!model || (model.type && model.type !== "chat") || model.enabled === false || model.status === "deprecated") continue;
		const effort = (Array.isArray(model.variants) ? model.variants : []).map((variant: Json) => String(variant.id)).filter((id: string) => LEVELS.includes(id));
		out.push({
			id: `${model.providerID}/${model.modelID ?? model.id}`,
			title: String(model.name ?? model.id),
			...(typeof model.limit?.context === "number" ? { window: model.limit.context } : {}),
			...(effort.length ? { effort } : {}),
			about: String(model.providerID),
		});
	}
	return out;
}

/** The tokens of OpenCode's usage figures, as one number. */
export function tokensOf(tokens: Json): number {
	if (!tokens || typeof tokens !== "object") return 0;
	return (Number(tokens.input) || 0) + (Number(tokens.output) || 0) + (Number(tokens.reasoning) || 0) + (Number(tokens.cache?.read) || 0) + (Number(tokens.cache?.write) || 0);
}

/** Server-sent events out of what has arrived so far: the events in full, and what is left for the next chunk. */
export function takeEvents(buffer: string): { events: Json[]; rest: string } {
	const events: Json[] = [];
	let rest = buffer.replace(/\r\n/g, "\n");
	let cut: number;
	while ((cut = rest.indexOf("\n\n")) >= 0) {
		const block = rest.slice(0, cut);
		rest = rest.slice(cut + 2);
		const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
		if (!data) continue;
		try {
			events.push(JSON.parse(data));
		} catch {}
	}
	return { events, rest };
}

/** The todowrite tool's list, whole, as the items of a `todo` event; a task given up is no longer on it. */
export function todoItems(input: Json): { text: string; state: string }[] {
	const todos = Array.isArray(input?.todos) ? input.todos : [];
	return todosOf(todos.filter((one: Json) => one?.status !== "cancelled"));
}

/** The pictures attached to a turn, as the prompt's files: each a data: URL with its file's name. */
export function filesOf(attachments: unknown, deck: string): { uri: string; name: string }[] {
	const out: { uri: string; name: string }[] = [];
	for (const url of Array.isArray(attachments) ? attachments : []) {
		const part = picturesOf([url], deck)[0];
		if (!part) continue;
		out.push({ uri: `data:${part.source.media_type};base64,${part.source.data}`, name: basename(decodeURIComponent(String(url))) });
	}
	return out;
}
