// The OpenCode runtime (spec E.2): OpenCode 2 (anomalyco/opencode, npm @opencode/cli), driven for
// the core. One OpenCode server (`opencode serve`, on a free port of 127.0.0.1, behind a password
// made for it) serves every agent of the sidecar process: the module is `shared`, so the core runs
// all the OpenCode agents of one account and one set of sandbox rules in one process, and they share
// the server's memory (about 360 MB each when every agent ran its own). The server starts when the
// first agent needs it and ends with the last. Each agent has a session of its own, each turn one
// prompt into it, and the server's one event stream is routed to the agent whose session it names,
// turned into the contract's lines: message, tool.call, tool.result, file.changed, usage, done. The
// questions OpenCode asks its host (may this tool run: a permission request; the agent's own
// questions: a form) become asks the core shows the person, and their answers are replied to it.
//
// ZimmoCanvas installs OpenCode itself (installs.ts): the program from npm, into its own folder.
// The HTTP API is the one OpenCode documents at /openapi.json; it is called with fetch rather than
// through @opencode/client, which says of itself it is a private generation target.
//
// What is the same for every agent goes in OPENCODE_CONFIG_CONTENT when the server starts, laid over
// the person's own OpenCode configuration: ZimmoCanvas's skills. What is each agent's own is given
// to the server while it runs, so agents never see each other's tools or words:
//   - the deck's tools: a remote MCP server of the agent's own, zimmo_<tag> with the agent's key,
//     added in the agent's working folder (PUT /api/experimental/mcp/<name>); its tools are named
//     zimmo_<tag>_<call>, said to the core as zimmo_<call>
//   - its permission: a ruleset on its session that also denies every zimmo_ tool but its own and
//     the skills it may not use; OpenCode leaves denied tools and skills out of what the model sees.
//     A helper session its session starts (the subagent tool) is made with a copy of these rules, so
//     a helper, whatever OpenCode agent it runs as, can no more reach another agent's tools than its
//     owner can (checked against OpenCode 2.5.1). The copy is taken once, so whenever the agent's
//     rules change they are laid on its helpers too, and on each helper again as it is made
//   - its words: an instruction entry on its session (PUT …/instructions/entries/zimmocanvas)
//   - its model and thinking level: its session's model
// The person's own MCP servers, when the agent may use them, are added the same way under their own
// names, shared by the agents that have them and denied to those that do not.
//
// Sign-in is OpenCode's own: the providers the person connected with `opencode auth login` (its
// auth.json, which OpenCode 2 takes in), a provider's key in its usual variable, an OpenCode Zen key
// in OPENCODE_API_KEY, or OpenCode's free models, which need no account at all. The agents' sessions
// are kept in a database of ZimmoCanvas's own (OPENCODE_DB, beside the program), not the person's.
//
// The sandbox (E.9): OpenCode has no system sandbox of its own for its shell commands, so with the sandbox
// on the whole shared server is started inside the system's (Seatbelt on macOS, bubblewrap on Linux), and
// every tool and command it runs inherits it: writes only in the deck, the read-and-write folders, the
// temporary folders and OpenCode's own state; nothing of the home folder read but those, OpenCode's
// configuration and its program; blocked paths neither way. `can.sandbox` is declared only where that
// wrapper exists; elsewhere a turn under the sandbox is refused rather than run unconfined.
//
// Beyond turns (E.8): the reply streams as `delta`s (at most 20 a second); the todowrite tool's list is a
// `todo` event (the tool is experimental in 2.5.1, so it is turned on for the server); pictures attached to
// a turn go with the prompt as data: URLs; the context breakdown is OpenCode's own (context/usage), and the
// plan limits are its OpenCode Go allowance and Console budgets (usage/limits); a rewind can put back the
// files the agent's own tools changed since (OpenCode's revert, from its snapshots); helpers' tokens and
// cost are counted as the agent's.
//
// The server never outlives the sidecar, even one killed outright: it runs under a small watchdog
// (`sh` on macOS and Linux, Node on Windows) that holds a pipe from the sidecar and ends the server,
// and what it started, once that pipe closes, which the system does when the sidecar is gone.
//
// Helpers (`can.helpers`): OpenCode's subagent tool runs each subagent in a child session of the agent's,
// always in the background: the call returns at once and the child goes on, also after the turn that
// started it has ended. Each child is a helper: announced with a `helper` event when it is made, its steps
// said as the usual events tagged with `helper` and the turn that started it, its end said with a summary.
// When a helper finishes, OpenCode hands its last words to the agent's session as a <background-result>
// and wakes it: when no turn of the core's runs, that run is a turn the runtime begins itself (`begun`).
//
//   ZIMMO_OPENCODE_BIN   another program to run in place of OpenCode (the suite's stand-in)

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { realOf } from "./acp-map.ts";
import { confined, type Keep } from "./acp-sandbox.ts";
import { assistantGuide, picturesOf, todosOf } from "./claude.ts";
import { toolName, type Breakdown, type Part } from "./context.ts";
import { binOf, folderOf, type Install } from "./installs.ts";
import type { Json, Runtime, Wire } from "./main.ts";
import type { RuntimeModule } from "./runtimes.ts";
import { sandboxOptions, type Confines, type Rules } from "./sandbox.ts";

/** What ZimmoCanvas installs for it: the OpenCode 2 program, whose package brings the build for this system. */
export const INSTALL: Install = { npm: ["@opencode/cli"], bin: "opencode" };

/** The thinking levels OpenCode's models offer as variants, in the contract's words. */
const LEVELS = ["low", "medium", "high", "xhigh", "max"];

/** Whether a program is on the PATH. */
function onPath(program: string): boolean {
	try {
		execFileSync(process.platform === "win32" ? "where" : "which", [program], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

/**
 * What the shared server can be confined with on this system (`can.sandbox`): everything where it can be
 * started inside the system's sandbox (Seatbelt on macOS, bubblewrap on Linux when installed), else null,
 * and `can.sandbox` is left out.
 */
export function opencodeConfines(platform: NodeJS.Platform = process.platform, has: (program: string) => boolean = onPath): Confines | null {
	if (platform === "darwin") return { files: true, commands: "all" };
	if (platform === "linux" && has("bwrap")) return { files: true, commands: "all" };
	return null;
}

/** Why a sandboxed agent's turns are refused where the server cannot be confined. */
const UNCONFINED =
	"OpenCode cannot keep an agent to the sandbox's folders on this server: it has no sandbox of its own for shell commands, and ZimmoCanvas confines it with the system's sandbox on macOS, and on Linux with bubblewrap (apt install bubblewrap). Turn the sandbox off in Settings, under Agents, or give this agent a runtime that can confine it, such as Claude.";

const SANDBOX = opencodeConfines();

/** What this runtime can do beyond turns (E.8). `sandbox` only where the server can be confined. */
export const CAN = {
	// a prompt with delivery "steer" is taken by the running turn at its next step
	steer: "next-step",
	commands: true,
	compact: "manual",
	usage: ["tokens", "cost", "context", "limits"],
	rewind: true,
	// a rewind can also put back the files the agent's own tools changed (OpenCode's revert)
	rewindFiles: true,
	fork: true,
	resume: true,
	models: "listed",
	effort: LEVELS,
	// pictures attached to a turn go with the prompt as data: URLs
	images: true,
	skills: ["own", "user"],
	mcp: true,
	live: ["model", "effort", "permission"],
	// subagent sessions are told as helpers, and a run OpenCode starts by itself for their results as a begun turn
	helpers: true,
	// OpenCode's own breakdown of the window
	context: true,
	// the todowrite tool's list
	todo: true,
	// the reply's words as they are written
	stream: true,
	...(SANDBOX ? { sandbox: SANDBOX } : {}),
};

/** The models offered before an agent starts; the session lists the account's own (`models`). */
const MODELS = [{ id: "default", title: "Default" }];

/** ZimmoCanvas's own skills, each a folder OpenCode loads as one skill. */
const PLUGIN_SKILLS = fileURLToPath(new URL("../../plugin/skills", import.meta.url));

/** Tools that read and look, which run without asking in the ask and edit permissions. */
const LOOKING = ["read", "glob", "grep", "list", "skill", "question", "todowrite", "todoread", "opencode_list_mcp_resources", "opencode_read_mcp_resource"];

/** Tools that write a file, and the fields of their input that may name it. */
const WRITERS: Record<string, string[]> = { write: ["path", "filePath", "file_path"], edit: ["path", "filePath", "file_path"], multiedit: ["path", "filePath", "file_path"], patch: ["path", "filePath"], apply_patch: ["path", "filePath"] };

// ——— what OpenCode is set up with ———————————————————————————————————————————————————————————

export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" };

/**
 * ZimmoCanvas's permission as a session ruleset (the last rule that matches wins).
 *   ask:  anything that changes or reaches out asks; reading and looking do not
 *   edit: file edits go too; commands, the web and the deck's tools still ask
 *   auto: everything goes
 * The narrator and a personal assistant have the deck's tools and nothing else, whatever the permission.
 * `tools` is the name of the agent's own MCP server for the deck: when it is not plain "zimmo", every
 * other zimmo_ server on the shared server is denied, which also keeps its tools out of the model's sight.
 * `more` are rules of the agent's own laid over the permission's (the skills and servers it may not use).
 */
export function rulesOf(permission: string, bare = false, tools = "zimmo", more: Rule[] = []): Rule[] {
	const mine: Rule = { action: `${tools}_*`, resource: "*", effect: bare || permission === "auto" ? "allow" : "ask" };
	if (bare) return [{ action: "*", resource: "*", effect: "deny" }, mine];
	const rules: Rule[] = [];
	if (permission === "auto") rules.push({ action: "*", resource: "*", effect: "allow" });
	else {
		rules.push({ action: "*", resource: "*", effect: "ask" }, ...LOOKING.map((action) => ({ action, resource: "*", effect: "allow" as const })));
		if (permission === "edit") rules.push({ action: "edit", resource: "*", effect: "allow" });
		// secrets in .env files are asked for even when reading is free, as OpenCode itself does
		rules.push({ action: "read", resource: "*.env", effect: "ask" }, { action: "read", resource: "*.env.*", effect: "ask" }, { action: "read", resource: "*.env.example", effect: "allow" });
	}
	rules.push(...more);
	if (tools !== "zimmo") rules.push({ action: "zimmo_*", resource: "*", effect: "deny" }, mine);
	return rules;
}

/** The name of an agent's own MCP server for the deck: zimmo_ and a tag made from its id, the same every run. */
export function toolsOf(agent: unknown): string {
	const id = typeof agent === "string" && agent ? agent : randomBytes(8).toString("hex");
	return `zimmo_${createHash("sha256").update(id).digest("hex").slice(0, 8)}`;
}

/** A tool's name as the core knows it: the agent's own deck server's tools as zimmo_<call>. */
export function plainName(name: string, tools: string): string {
	return tools !== "zimmo" && name.startsWith(`${tools}_`) ? `zimmo_${name.slice(tools.length + 1)}` : name;
}

/** One skill as OpenCode lists it: what ZimmoCanvas gave, what OpenCode brings, or the person's own. */
export function skillKind(path: unknown, own: string[] = ownSkillRoots()): "own" | "builtin" | "user" {
	const where = String(path ?? "");
	if (!where || where.startsWith("skill://")) return "builtin";
	return own.some((root) => where.startsWith(root + sep) || where.startsWith(`${root}/`)) ? "own" : "user";
}

/** The folders ZimmoCanvas's skills are under, as given and as the system resolves it. */
function ownSkillRoots(): string[] {
	const roots = [PLUGIN_SKILLS];
	try {
		roots.push(realpathSync(PLUGIN_SKILLS));
	} catch {}
	return [...new Set(roots)];
}

/**
 * The rules that keep an agent to the skills it may use (`allowed`: "own" for ZimmoCanvas's, "user" for
 * the person's), out of the skills the server has; OpenCode's own always stay. None when it may use them all.
 */
export function skillRules(listed: { id: string; path?: string }[], allowed: unknown, own: string[] = ownSkillRoots()): Rule[] {
	const may = new Set(Array.isArray(allowed) ? allowed.map(String) : []);
	if (may.has("own") && may.has("user")) return [];
	const kept = listed.filter((skill) => {
		const kind = skillKind(skill.path, own);
		return kind === "builtin" || may.has(kind);
	});
	return [{ action: "skill", resource: "*", effect: "deny" }, ...kept.map((skill) => ({ action: "skill", resource: skill.id, effect: "allow" as const }))];
}

/** A model as ZimmoCanvas names it ("provider/model") with a thinking level, as OpenCode's model reference; null for OpenCode's own choice. */
export function modelRef(model: unknown, effort?: unknown): { providerID: string; id: string; variant?: string } | null {
	if (typeof model !== "string" || !model || model === "default") return null;
	const cut = model.indexOf("/");
	if (cut <= 0 || cut === model.length - 1) return null;
	return { providerID: model.slice(0, cut), id: model.slice(cut + 1), ...(typeof effort === "string" && effort ? { variant: effort } : {}) };
}

/** The person's own MCP servers (as Claude Code writes them, or already in OpenCode's words) as OpenCode's. */
export function serversOf(servers: unknown): Record<string, Json> {
	const out: Record<string, Json> = {};
	if (!servers || typeof servers !== "object") return out;
	for (const [name, one] of Object.entries(servers as Record<string, Json>)) {
		if (!one || typeof one !== "object" || name === "zimmo") continue;
		if (one.type === "remote" || one.type === "local") out[name] = one;
		else if (typeof one.url === "string") out[name] = { type: "remote", url: one.url, ...(one.headers ? { headers: one.headers } : {}) };
		else if (typeof one.command === "string" || Array.isArray(one.command)) {
			const command = Array.isArray(one.command) ? one.command.map(String) : [one.command, ...(Array.isArray(one.args) ? one.args.map(String) : [])];
			out[name] = { type: "local", command, ...(one.env ? { environment: one.env } : {}), ...(typeof one.cwd === "string" ? { cwd: one.cwd } : {}) };
		}
	}
	return out;
}

/** The folders of the skills given to OpenCode: each folder of `skills` that holds a SKILL.md. */
export function skillFolders(skills: string = PLUGIN_SKILLS): string[] {
	try {
		return readdirSync(skills, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && existsSync(join(skills, entry.name, "SKILL.md")))
			.map((entry) => join(skills, entry.name));
	} catch {
		return [];
	}
}

/** The narrator and a personal assistant only read and route through the deck's tools (3.21). */
function isBare(options: Json): boolean {
	return !!options?.role?.narrates || (!!options?.assistant && typeof options.assistant === "object");
}

/**
 * The configuration laid over the person's own when the shared server starts (OPENCODE_CONFIG_CONTENT): only
 * what every agent has. The todowrite tool is experimental in OpenCode 2.5.1, off unless turned on.
 */
export function serverConfigOf(skills: string[] = skillFolders()): Json {
	return { skills, experimental: { todo: true } };
}

/**
 * The MCP servers one agent is given, by name: the deck's tools under its own name (`tools`) with its own
 * key, as direct tools rather than behind Code Mode so each call is seen and asked for (and Code Mode's
 * search never finds them), and the person's own servers when it may use them.
 */
export function mcpOf(options: Json, tools: string): Record<string, Json> {
	return {
		...(isBare(options) ? {} : serversOf(options.servers)),
		[tools]: { type: "remote", url: String(options.mcp?.url ?? ""), headers: { Authorization: `Bearer ${options.mcp?.key ?? ""}` }, codemode: false },
	};
}

/** What the agent is told about where it is, beside OpenCode's own instructions; `tools` is its deck server's name. */
export function guideOf(options: Json, tools = "zimmo"): string {
	if (options.assistant && typeof options.assistant === "object") {
		const guide = assistantGuide(options);
		return tools === "zimmo" ? guide : `${guide}\n\nThe ZimmoCanvas tools are named ${tools}_<call>.`;
	}
	const lines = [
		`You are ${options.name ?? "an agent"}, working inside ZimmoCanvas for one person. ${options.brief ?? ""}`.trim(),
		"ZimmoCanvas is a deck: a folder of canvases, cards, apps and assets. A canvas is a desktop the person pans and zooms; cards are small HTML pieces placed on canvases; apps open as windows.",
		`The zimmo tools (named ${tools}_<call>, such as ${tools}_canvas_read) are the deck. Things are named by URL: #canvas/<name>, #item/<canvas>/<id>, #card/<name>, #app/<name>, #asset/<project>/<path>, #agent/<id>. A value a card exposes is #card/<name>/state/<key>.`,
		"A card's code is the files in cards/<name>/ of your working folder (index.html, css, js, jsx, json). Edit them with your own tools and the card refreshes; its state is kept. Everything that is not a card's own part goes in assets/<project>/.",
	];
	if (options.role?.narrates) {
		lines.push(
			"You are the narrator. Each turn names new events of other agents. Read them with agent_events (brief). Progress follows tasks, not agents: read the agent's task with progress_read and write its report with progress_update. Keep a report's steps few, each with goal, method, expectation and result, in plain words someone who knows nothing of the task understands. Name each task with setTitle in at most six words, and once the work has found or done something, setFinding in one short sentence. When the work is over, setStatus done (or stuck, or dropped). Write nothing else and never ask.",
		);
	} else {
		lines.push(
			"Answer on the canvas when the answer is something to look at: a card, a drawing, a note. Keep chat to a sentence or two naming what you made. To have the person look at something you made without asking anything, send one notify_send of kind info or review with where the exact item; ask questions through your own question tool, never with notify_send.",
			"Your skills say how to work here: drawing (before drawing on a canvas), card-authoring and app-authoring (before making a card or an app), and the references canvas-items, bridge and api. Load the one the job needs.",
		);
	}
	return lines.join("\n\n");
}

// ——— what OpenCode says, in the contract's words ————————————————————————————————————————————

/** One line that says what a tool call does, for the bubble and the conversation. */
export function titleOf(name: string, input: Json): string {
	const short = (text: unknown) => String(text ?? "").split("\n")[0]!.slice(0, 80);
	const file = (path: unknown) => String(path ?? "").split(/[\\/]/).slice(-2).join("/");
	const path = input?.path ?? input?.filePath ?? input?.file_path;
	if (name === "read") return `Reading ${file(path)}`;
	if (name === "write") return `Writing ${file(path)}`;
	if (name === "edit" || name === "multiedit" || name === "patch" || name === "apply_patch") return path ? `Editing ${file(path)}` : "Editing files";
	if (name === "shell" || name === "bash") return `Running ${short(input?.command)}`;
	if (name === "grep" || name === "glob") return `Searching for ${short(input?.pattern)}`;
	if (name === "list") return `Listing ${file(path) || "the folder"}`;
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
	return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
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

/** The words of a turn with what it is about, as the Claude adapter gives them. */
export function wordsOf(message: string, context: Json): string {
	const about = [
		context?.subject ? `This is about ${context.subject}.` : "",
		Array.isArray(context?.selection) && context.selection.length ? `Selected on the canvas: ${context.selection.join(", ")}.` : "",
		Array.isArray(context?.attachments) && context.attachments.length ? `Attached: ${context.attachments.join(", ")}.` : "",
		context?.exposed ? `What it exposes now: ${JSON.stringify(context.exposed).slice(0, 4000)}` : "",
		context?.events ? `Ranges of new events, by agent: ${JSON.stringify(context.events)}` : "",
	].filter(Boolean);
	return about.length ? `${message}\n\n<context>\n${about.join("\n")}\n</context>` : message;
}

/** The todowrite tool's list, whole, as the items of a `todo` event; a task given up is no longer on it. */
export function todoItems(input: Json): { text: string; state: string }[] {
	const todos = Array.isArray(input?.todos) ? input.todos : [];
	return todosOf({ todos: todos.filter((one: Json) => one?.status !== "cancelled") });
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

/** The parts of OpenCode's breakdown in the order the window holds them, with the names ZimmoCanvas gives them. */
const BUCKETS: [string, string][] = [
	["baseline", "System prompt"],
	["cm_catalog", "Built-in tools"],
	["mcp", "ZimmoCanvas and MCP tools"],
	["skills", "Skills"],
	["agents_global", "Memory files"],
	["agents_local", "Memory files of this folder"],
	["agents", "Helper agents"],
	["compaction", "Summary of the earlier conversation"],
	["chat", "Conversation"],
	["reasoning", "Thinking"],
	["codemode", "Tool calls"],
	["files", "Files read"],
	["shell", "Commands"],
	["media", "Pictures and media"],
	["notices", "Notices"],
];

/** How many items a part lists; the rest are summed into one line. */
const ITEMS_MOST = 12;

/**
 * OpenCode's context usage (GET …/context/usage) as E.8's breakdown: its buckets in the window's order,
 * each with what is inside (the deck's tools by their calls), then what is kept for compacting and what is
 * free. `tools` is the agent's own deck server's name. Null when OpenCode says no window.
 */
export function contextOf(info: Json, tools = "zimmo"): Breakdown | null {
	const window = info?.window;
	if (!window || typeof window.limit !== "number") return null;
	const max = window.limit;
	// measured is 0 until the session's first step has run; the estimate stands in for it till then
	const used = Number(window.measured || info.estimatedTotal) || 0;
	const named = (label: string) => (label.startsWith(`${tools}_`) ? toolName("zimmo", label.slice(tools.length + 1)) : label);
	const itemsOf = (list: unknown) => {
		const kept = (Array.isArray(list) ? list : [])
			.map((one: Json) => ({ name: named(String(one?.label ?? one?.id ?? "")), tokens: Number(one?.tokens) || 0 }))
			.filter((one) => one.tokens > 0)
			.sort((a, b) => b.tokens - a.tokens);
		if (kept.length <= ITEMS_MOST) return kept;
		const rest = kept.slice(ITEMS_MOST - 1);
		return [...kept.slice(0, ITEMS_MOST - 1), { name: `and ${rest.length} more`, tokens: rest.reduce((sum, one) => sum + one.tokens, 0) }];
	};
	const order = new Map(BUCKETS.map(([id], at) => [id, at]));
	const parts: Part[] = (Array.isArray(info.buckets) ? info.buckets : [])
		.filter((one: Json) => Number(one?.tokens) > 0)
		.sort((a: Json, b: Json) => (order.get(String(a.id)) ?? BUCKETS.length) - (order.get(String(b.id)) ?? BUCKETS.length))
		.map((one: Json) => {
			const id = String(one.id);
			const items = itemsOf(one.items);
			return { id, name: BUCKETS.find(([known]) => known === id)?.[1] ?? id, tokens: Number(one.tokens), kind: "used" as const, ...(items.length ? { items } : {}) };
		});
	const reserve = Math.max(0, Math.min(Number(window.reserve) || 0, max - used));
	if (reserve) parts.push({ id: "reserve", name: "Kept for compacting", tokens: reserve, kind: "reserve" });
	const free = Math.max(0, max - used - reserve);
	if (free) parts.push({ id: "free", name: "Free", tokens: free, kind: "free" });
	const model = window.model?.providerID && window.model?.id ? `${window.model.providerID}/${window.model.id}` : "default";
	return { model, used, max, parts };
}

/** OpenCode Go's meters by the window names the core knows: its rolling window is five hours. */
const METERS: [string, string][] = [
	["rolling", "five_hour"],
	["weekly", "seven_day"],
	["monthly", "monthly"],
];

/**
 * OpenCode's plan limits (GET /api/experimental/usage/limits: the OpenCode Go allowance and the Console's
 * budgets of the workspace it is signed in to) as E.8's: used from 0 to 1, resets in epoch ms. None when it
 * is signed in to no workspace.
 */
export function limitsOf(data: Json): Json[] {
	if (!data || typeof data !== "object") return [];
	const out: Json[] = [];
	const status = (used: number, limited: boolean) => (limited || used >= 1 ? "rejected" : used >= 0.8 ? "warning" : "allowed");
	for (const [key, window] of METERS) {
		const meter = data.go?.[key];
		if (!meter || typeof meter.percent !== "number") continue;
		const used = Math.max(0, meter.percent) / 100;
		out.push({ window, used, resets: typeof meter.resetsAt === "number" ? meter.resetsAt : null, status: status(used, !!meter.limited) });
	}
	for (const budget of Array.isArray(data.budgets) ? data.budgets : []) {
		if (!budget || typeof budget.limit !== "number" || budget.limit <= 0) continue;
		const used = Math.max(0, Number(budget.spent) || 0) / budget.limit;
		out.push({ window: `budget_${budget.id}`, used, resets: typeof budget.resetsAt === "number" ? budget.resetsAt : null, status: status(used, false), ...(budget.picked === false ? { picked: false } : {}) });
	}
	return out;
}

/** The limit a turn that failed ran into: an OpenCode Go meter or a budget that applies, run out. */
export function limitHit(limits: Json[]): { window: string; resets: number | null } | null {
	const out = limits.find((one) => one.status === "rejected" && one.picked !== false);
	return out ? { window: out.window, resets: out.resets } : null;
}

// ——— the sandbox ————————————————————————————————————————————————————————————————————————

/**
 * The folders OpenCode needs besides the sandbox's rules: its own state (written: its data with the
 * sign-ins, snapshots and tool output, its cache, its state, and the folder of the agents' database) and
 * what it reads (its configuration, its program, the program that runs a script in its place, ZimmoCanvas's
 * skills, and git's configuration, which the snapshots a rewind puts files back from are made with).
 */
export function keepOf(program: string, db: string, env: Record<string, string | undefined> = process.env, home: string = homedir()): Keep {
	const xdg = (name: string, fallback: string) => (env[name] && isAbsolute(env[name]!) ? env[name]! : join(home, fallback));
	return {
		state: [join(xdg("XDG_DATA_HOME", ".local/share"), "opencode"), join(xdg("XDG_CACHE_HOME", ".cache"), "opencode"), join(xdg("XDG_STATE_HOME", ".local/state"), "opencode"), dirname(db)],
		read: [join(xdg("XDG_CONFIG_HOME", ".config"), "opencode"), folderOf("opencode"), dirname(program), dirname(realOf(program)), dirname(process.execPath), PLUGIN_SKILLS, join(home, ".gitconfig"), join(xdg("XDG_CONFIG_HOME", ".config"), "git")],
	};
}

/**
 * bubblewrap's arguments for the rules on Linux: the system read-only, the home folder empty but for the
 * listed folders and OpenCode's own, writes only in the read-and-write folders, the temporary folders and
 * OpenCode's state, blocked paths hidden (a folder behind an empty one, a file behind /dev/null). Later
 * mounts lie over earlier ones, so the order is the rules' precedence. `kind` says what a path is, null
 * when there is nothing there.
 */
export function bubblewrapArgs(rules: Rules, keep: Keep, real: (path: string) => string = realOf, kind: (path: string) => "dir" | "file" | null = kindOf, temp: string = tmpdir()): string[] {
	const both = (list: string[]) => [...new Set(list.filter(Boolean).flatMap((one) => [one, real(one)]))];
	const writable = both([rules.deck, ...rules.temp, temp, ...rules.folders.filter((one) => one.access === "write").map((one) => one.path), ...keep.state]);
	const readable = both([...rules.folders.filter((one) => one.access === "read").map((one) => one.path), ...keep.read]);
	const blocked = both(rules.folders.filter((one) => one.access === "block").map((one) => one.path));
	const args = ["--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
	if (rules.home) args.push("--tmpfs", rules.home);
	for (const path of readable) args.push("--ro-bind-try", path, path);
	for (const path of writable) args.push("--bind-try", path, path);
	for (const path of blocked) {
		const what = kind(path);
		if (what === "dir") args.push("--tmpfs", path);
		else if (what === "file") args.push("--ro-bind", "/dev/null", path);
	}
	return args;
}

function kindOf(path: string): "dir" | "file" | null {
	try {
		return statSync(path).isDirectory() ? "dir" : "file";
	} catch {
		return null;
	}
}

/** The server's command inside the system's sandbox: Seatbelt on macOS, bubblewrap on Linux; null where there is none. */
export function confinedCommand(command: string[], rules: Rules, keep: Keep, platform: NodeJS.Platform = process.platform): string[] | null {
	if (platform === "darwin") {
		const wrapped = confined(command[0]!, command.slice(1), rules, keep, platform);
		return wrapped ? [wrapped.command, ...wrapped.args] : null;
	}
	if (platform === "linux") return ["bwrap", ...bubblewrapArgs(rules, keep), "--", ...command];
	return null;
}

// ——— the server, shared by every agent of the process ———————————————————————————————————————

/**
 * The watchdog OpenCode's server runs under on macOS and Linux (`sh -c WATCHDOG_SH name program args…`),
 * started as the leader of a process group of its own. It runs the server, and holds its own input, a pipe
 * from the sidecar: when that closes (the sidecar ended the server, or the sidecar is gone, however it went,
 * and the system closed its end) it asks the server to stop and, five seconds later at most, stops all that
 * is left of the group, so neither the server nor anything it started outlives the sidecar. When the server
 * ends by itself, the watchdog ends what it left behind and goes too, with the server's code.
 */
export const WATCHDOG_SH = [
	"exec 3<&0",
	'"$@" </dev/null 3<&- &',
	"server=$!",
	"(",
	"\twhile read -r _ <&3; do :; done",
	'\tkill -TERM "$server" 2>/dev/null',
	"\ti=0",
	'\twhile kill -0 "$server" 2>/dev/null && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i + 1)); done',
	"\tkill -KILL -$$ 2>/dev/null",
	") &",
	'wait "$server"',
	"code=$?",
	"trap '' TERM",
	"kill -TERM -$$ 2>/dev/null",
	'exit "$code"',
].join("\n");

/**
 * The same on Windows, where there is no sh nor process groups to signal: a small Node program
 * (`node -e WATCHDOG_JS program args…`) that runs the server and, when its input closes, ends the
 * server's whole tree of processes with taskkill.
 */
export const WATCHDOG_JS = [
	'const { spawn, execFile } = require("node:child_process");',
	"const [program, ...args] = process.argv.slice(1);",
	'const server = spawn(program, args, { stdio: ["ignore", "inherit", "inherit"], shell: /\\.(cmd|bat)$/i.test(program), windowsHide: true });',
	"let ending = false;",
	"const end = () => {",
	"\tif (ending) return;",
	"\tending = true;",
	'\texecFile("taskkill", ["/pid", String(server.pid), "/T", "/F"], () => process.exit(0));',
	"\tsetTimeout(() => process.exit(0), 5000).unref();",
	"};",
	'process.stdin.on("end", end);',
	'process.stdin.on("error", end);',
	"process.stdin.resume();",
	'server.on("exit", (code) => { if (!ending) process.exit(code ?? 1); });',
	'server.on("error", (error) => { console.error(error.message); process.exit(1); });',
].join("\n");

/** The program to run as OpenCode: the suite's stand-in when one is named, else the one ZimmoCanvas installed. */
function programOf(): string {
	const program = process.env.ZIMMO_OPENCODE_BIN ?? binOf("opencode", INSTALL);
	if (!program) throw new Error("OpenCode is not installed yet. ZimmoCanvas installs it on first use: try again in a moment, or install it from Settings, under Agents.");
	return program;
}

/**
 * Runs OpenCode's server under its watchdog in `cwd` and waits for the address it listens on. `wrap` puts the
 * server's command inside the system's sandbox; the watchdog stays outside it, so it can always end the server.
 */
async function launch(cwd: string, env: Record<string, string | undefined>, program: string, wrap?: (command: string[]) => string[]): Promise<{ url: string; child: ChildProcess }> {
	const args = ["serve", "--hostname", "127.0.0.1", "--port", "0"];
	const plain = /\.(m?js|ts)$/.test(program) ? [process.execPath, program, ...args] : [program, ...args];
	const command = wrap ? wrap(plain) : plain;
	const child = process.platform === "win32"
		? spawn(process.execPath, ["--input-type=commonjs", "-e", WATCHDOG_JS, ...command], { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
		: spawn("/bin/sh", ["-c", WATCHDOG_SH, "opencode-watchdog", ...command], { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
	// nothing is ever written to the watchdog: its input is only held open, and may break when it is gone
	child.stdin?.on("error", () => undefined);
	let said = "";
	child.stderr?.on("data", (data: Buffer) => {
		said = (said + data.toString()).slice(-4000);
		process.stderr.write(data);
	});
	return await new Promise((done, fail) => {
		const timer = setTimeout(() => {
			child.stdin?.end();
			fail(new Error("OpenCode's server did not start within 30 seconds"));
		}, 30_000);
		let out = "";
		const heard = (data: Buffer) => {
			out += data.toString();
			const found = /listening on (https?:\/\/[^\s]+)/.exec(out);
			if (!found) return;
			clearTimeout(timer);
			child.stdout?.off("data", heard);
			// what it says later is not ours to read, but must not fill the pipe
			child.stdout?.resume();
			child.off("exit", early);
			done({ url: found[1]!.replace(/\/$/, ""), child });
		};
		const early = (code: number | null) => {
			clearTimeout(timer);
			fail(new Error(`OpenCode's server stopped as it started (${code}): ${said.trim().split("\n").at(-1) ?? ""}`));
		};
		child.stdout?.on("data", heard);
		child.on("exit", early);
		child.on("error", (error) => {
			clearTimeout(timer);
			fail(new Error(`OpenCode could not be started: ${error.message}`));
		});
	});
}

/** The running server: where it listens, its password, its watchdog, and the following of its events. */
interface Server {
	base: string;
	auth: string;
	child: ChildProcess;
	listening: AbortController;
	stopping: boolean;
	/** The sandbox rules it runs under, as text; empty when it runs unconfined. */
	rules: string;
}

/** One agent as the shared server knows it. */
interface Member {
	/** Its working folder, where its MCP servers are added. */
	cwd: string;
	/** An event of one of its sessions, taken in order. */
	take(event: Json): void;
	/** The server went away under it. */
	lost(code: number | null): void;
	/** Lays its rules on its session and its helpers' again: the servers added in its folder changed. */
	refresh(): Promise<void>;
}

/** What the agents of this process share: the server (started on first need), its agents, whose each session is, and the person's servers added. */
const hub = {
	server: null as Promise<Server> | null,
	live: null as Server | null,
	members: new Set<Member>(),
	owners: new Map<string, Member>(),
	/** The person's own MCP servers added to the server, by folder and name, with the agents that have them. */
	servers: new Map<string, Map<string, Set<Member>>>(),
};

/** The query that names the folder a call is about. */
const at = (cwd: string) => `location%5Bdirectory%5D=${encodeURIComponent(cwd)}`;

/** One call to the server's HTTP API: its answer, or an error with OpenCode's message and the status. */
async function request(server: Server, method: string, path: string, body?: Json): Promise<Json> {
	const answer = await fetch(`${server.base}${path}`, {
		method,
		headers: { authorization: server.auth, ...(body === undefined ? {} : { "content-type": "application/json" }) },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await answer.text();
	let said: Json = null;
	try {
		said = text ? JSON.parse(text) : null;
	} catch {
		said = text;
	}
	if (!answer.ok) {
		const error = new Error(typeof said === "object" && said?.message ? String(said.message) : `OpenCode answered ${answer.status} to ${method} ${path}`) as Error & { status?: number };
		error.status = answer.status;
		throw error;
	}
	return said;
}

/** The shared server, started in `cwd` (under the sandbox's rules, when given) when none runs. */
function serverFor(cwd: string, rules: Rules | null): Promise<Server> {
	if (!hub.server) {
		const starting = startServer(cwd, rules);
		hub.server = starting;
		starting.catch(() => {
			if (hub.server === starting) hub.server = null;
		});
	}
	return hub.server;
}

async function startServer(cwd: string, rules: Rules | null): Promise<Server> {
	const password = randomBytes(24).toString("hex");
	const db = process.env.OPENCODE_DB || join(folderOf("opencode"), "opencode.db");
	mkdirSync(join(db, ".."), { recursive: true });
	const program = programOf();
	let wrap: ((command: string[]) => string[]) | undefined;
	if (rules) {
		const keep = keepOf(program, db);
		// made here, outside the sandbox, which lets OpenCode write inside its folders but not make their parents
		for (const folder of keep.state) mkdirSync(folder, { recursive: true });
		wrap = (command) => {
			const inside = confinedCommand(command, rules, keep);
			if (!inside) throw new Error(UNCONFINED);
			return inside;
		};
	}
	const launched = await launch(cwd, {
		...process.env,
		OPENCODE_SERVER_PASSWORD: password,
		OPENCODE_CONFIG_CONTENT: JSON.stringify(serverConfigOf()),
		// ZimmoCanvas keeps OpenCode up to date itself (installs.ts)
		OPENCODE_DISABLE_AUTOUPDATE: "1",
		// the agents' sessions in a database of ZimmoCanvas's own, so the person's OpenCode (often still 1.x on
		// the same file) is never migrated under them; their providers still come in from OpenCode's auth.json
		OPENCODE_DB: db,
	}, program, wrap);
	const server: Server = { base: launched.url, auth: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, child: launched.child, listening: new AbortController(), stopping: false, rules: rules ? JSON.stringify(rules) : "" };
	hub.live = server;
	launched.child.on("exit", (code) => {
		server.listening.abort();
		if (hub.live !== server) return;
		hub.live = null;
		hub.server = null;
		hub.owners.clear();
		hub.servers.clear();
		// the server went away under its agents: their turns fail, and each starts it again when it next needs it
		if (!server.stopping) for (const member of [...hub.members]) member.lost(code);
	});
	// follow the events before anything can happen in a session
	await new Promise<void>((ready) => void follow(server, ready));
	return server;
}

/** Ends the shared server: its watchdog's input closes, and the watchdog ends it. */
function stopServer() {
	const live = hub.live;
	const pending = hub.server;
	hub.live = null;
	hub.server = null;
	hub.owners.clear();
	hub.servers.clear();
	const end = (server: Server) => {
		server.stopping = true;
		server.listening.abort();
		try {
			server.child.stdin?.end();
		} catch {}
	};
	if (live) end(live);
	// one still starting is ended once it is up
	else pending?.then(end, () => undefined);
}

/** Follows the server's event stream while it runs, coming back when it drops; each event goes to the agent whose session it names. */
async function follow(server: Server, ready: () => void) {
	let first = true;
	const once = () => {
		if (first) ready();
		first = false;
	};
	while (!server.listening.signal.aborted) {
		try {
			const answer = await fetch(`${server.base}/api/event`, { headers: { authorization: server.auth, accept: "text/event-stream" }, signal: server.listening.signal });
			if (!answer.ok || !answer.body) throw new Error(`OpenCode's event stream answered ${answer.status}`);
			once();
			const reader = answer.body.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				const taken = takeEvents(buffer + decoder.decode(value, { stream: true }));
				buffer = taken.rest;
				for (const one of taken.events) route(one);
			}
		} catch (error) {
			if (server.listening.signal.aborted) return;
			console.error(`OpenCode's event stream dropped: ${(error as Error)?.message ?? error}`);
		}
		once();
		if (!server.listening.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 500));
	}
}

/** The session an event is about: most name it, a form names it inside, a background job names the session that started it. */
function sessionOf(data: Json): string {
	return String(data?.sessionID ?? data?.form?.sessionID ?? data?.info?.sessionID ?? "");
}

/** An event to the agent whose session it is about; a helper session started by an agent's session is that agent's too. */
function route(event: Json, owners: Map<string, Member> = hub.owners) {
	const data = event?.data ?? {};
	const from = sessionOf(data);
	if (!from) return;
	if (event.type === "session.created" && data.parentID) {
		const parent = owners.get(String(data.parentID));
		if (parent) owners.set(from, parent);
	}
	owners.get(from)?.take(event);
}

/** Adds an agent's MCP servers to the server, in its folder: its own deck server, and the person's it has. */
async function addServers(server: Server, member: Member, servers: Record<string, Json>, own: string) {
	let added = false;
	for (const [name, config] of Object.entries(servers)) {
		const path = `/api/experimental/mcp/${encodeURIComponent(name)}?${at(member.cwd)}`;
		if (name === own) {
			await request(server, "PUT", path, { config });
			continue;
		}
		try {
			await request(server, "PUT", path, { config });
		} catch (error) {
			// one of the person's servers OpenCode does not take is left out, rather than the agent
			console.error(`OpenCode did not take the MCP server ${name}: ${(error as Error)?.message ?? error}`);
			continue;
		}
		const here = hub.servers.get(member.cwd) ?? new Map<string, Set<Member>>();
		hub.servers.set(member.cwd, here);
		if (!here.has(name)) {
			here.set(name, new Set());
			added = true;
		}
		here.get(name)!.add(member);
	}
	// the other agents in the folder deny a server of the person's they were not given
	if (added) for (const other of hub.members) if (other !== member && other.cwd === member.cwd) other.refresh().catch((error) => console.error(error));
}

/** The person's servers added in an agent's folder that it was not given. */
function othersServers(member: Member): string[] {
	return [...(hub.servers.get(member.cwd) ?? new Map<string, Set<Member>>())].filter(([, users]) => !users.has(member)).map(([name]) => name);
}

/** An agent leaves: its sessions go, its servers are taken off when no other agent has them, and the server ends with the last agent. */
function leave(member: Member, server: Server | null, own: string) {
	hub.members.delete(member);
	for (const [id, owner] of hub.owners) if (owner === member) hub.owners.delete(id);
	if (!hub.members.size) return stopServer();
	if (!server || server !== hub.live) return;
	const gone = own ? [own] : [];
	const here = hub.servers.get(member.cwd);
	for (const [name, users] of here ?? []) {
		if (users.delete(member) && !users.size) {
			here!.delete(name);
			gone.push(name);
		}
	}
	for (const name of gone) request(server, "DELETE", `/api/experimental/mcp/${encodeURIComponent(name)}?${at(member.cwd)}`).catch(() => undefined);
}

// ——— one agent ——————————————————————————————————————————————————————————————————————————

/** A helper session the agent's session (or one of its helpers) started, as the core is told of it. */
interface Helper {
	/** Its session's id, which is also its id on the wire and its background job's. */
	id: string;
	title: string;
	/** The turn that started it (or last set it working again), whose conversation its steps belong to. */
	turn: string;
	state: "running" | "done" | "failed" | "stopped";
	/** Its last words, the summary when it ends. */
	last: string;
	/** Its tool calls by id, so its permission requests name the tool and its input. */
	tools: Map<string, { name: string; input?: Json }>;
	/** The files it was said to change, each said once. */
	changed: Set<string>;
	/** Says it stopped when OpenCode, asked to cancel it, did not say so itself. */
	stopTimer?: ReturnType<typeof setTimeout>;
}

/** A helper's summary when it ended without a word. */
const ENDED = { done: "Finished", failed: "Failed", stopped: "Stopped" };

/** The tools that hand work to a helper session. */
const HANDOFF = new Set(["subagent", "task"]);

/** The least time between two `delta`s of a turn's words: at most 20 a second. */
const STREAM_EVERY = 50;

export function opencode(wire: Wire): Runtime {
	let options: Json = {};
	let server: Server | null = null;
	let attaching: Promise<void> | null = null;
	let closed = false;
	let refusal = "";
	/** The sandbox's rules it runs under, when the sandbox is on and the server can be confined. */
	let sandboxRules: Rules | null = null;
	/** The name of its own MCP server for the deck, whose tools are named <deck>_<call>. */
	let deck = "";
	/** The rules that keep it to the skills it may use. */
	let skillRuleset: Rule[] = [];
	/** The agent's session; the helper sessions it starts are routed to it too, and their questions are its. */
	let session = "";
	let turn = "";
	let started = 0;
	let stopping = false;
	let compacting = false;
	let stopTimer: ReturnType<typeof setTimeout> | null = null;
	/** The session's running totals, and the tokens it had when the turn began. */
	let tokens = 0;
	let cost = 0;
	let tokensAt = 0;
	/** The running totals of each of its helper sessions, which are the agent's too. */
	const helperUsage = new Map<string, { tokens: number; cost: number }>();
	/** All its tokens (its session's and its helpers') when the last turn ended: the next turn counts from there, with what helpers used between. */
	let counted = 0;
	/** The reply's words heard as they are written and not yet said, gathered so at most 20 `delta`s a second go out. */
	const words: { text: string; timer: ReturnType<typeof setTimeout> | null } = { text: "", timer: null };
	let commands: string[] = [];
	/** The message that began each turn, by turn: where a rewind or a fork cuts; kept by the core between runs. */
	const began = new Map<string, string>();
	/** Tool calls of the turn by id: their name (said when the model starts writing the call) and input. */
	const tools = new Map<string, { name: string; input?: Json }>();
	/** The helper sessions it started, by session id, from the moment each is made; ended ones are kept, as OpenCode may wake them again. */
	const helperList = new Map<string, Helper>();
	/** The subagent calls made but whose session is not yet made, by the session that called: what each was handed. */
	const handoffs = new Map<string, Json[]>();
	/** Questions waiting for the person, by the permission request's or form's id; a helper's names it, and outlives the turn. */
	const open = new Map<string, { withdraw(): void; helper?: string }>();
	const changed = new Set<string>();
	/**
	 * The turns, in order, and those in which its tools changed files and those whose steps OpenCode took a
	 * snapshot of. OpenCode 2.5.1 keeps snapshots only in a folder under git, so a rewind can put files back
	 * only from turns it took them in; a turn that changed files without one is why none can go back.
	 */
	const turnOrder: string[] = [];
	const changedIn = new Set<string>();
	const snapshotIn = new Set<string>();
	/** Its events, taken one at a time in the order they came. */
	let queue: Promise<void> = Promise.resolve();
	/** The last turn there was, the core's or one begun: whose a helper made with none running is. */
	let lastTurn = "";
	/** The running turn is one the runtime began itself; what a turn of the core's waits on until it has ended. */
	let begun: { ended: Promise<void>; end(): void } | null = null;
	/** The <background-result>s OpenCode handed its session since its last run began: what wakes it when idle. */
	let woken: (NonNullable<ReturnType<typeof backgroundOf>> & { inbox: string })[] = [];
	/** Helpers the person stopped, whose cancelled result OpenCode still hands the session (2.5.1 does, and wakes it). */
	const stoppedHelpers = new Set<string>();
	/** A run woken only by helpers the person stopped, being interrupted unseen; a turn of the core's waits for it to end. */
	let quiet: { ended: Promise<void>; end(): void } | null = null;
	/** The prompt the running turn of the core's sent, and the prompts its session holds not yet taken into a run. */
	let prompted = "";
	const queued = new Set<string>();

	const event = (kind: string, data: Json) => wire.say({ type: "event", turn, kind, data });
	/** Every token and the cost it has used: its session's running totals and its helpers'. */
	const allTokens = () => tokens + [...helperUsage.values()].reduce((sum, one) => sum + one.tokens, 0);
	const allCost = () => cost + [...helperUsage.values()].reduce((sum, one) => sum + one.cost, 0);
	/** One step of a helper: under the turn that started it, tagged with its id, also after that turn ended. */
	const helperEvent = (helper: Helper, kind: string, data: Json) => wire.say({ type: "event", turn: helper.turn, helper: helper.id, kind, data });
	/** A question for the person, of the turn's or of a helper's (under the turn that started it, tagged with its id). */
	const askOf = (helper: Helper | undefined, question: string, choices: string[], detail?: Json) =>
		helper ? wire.ask(helper.turn, question, choices, detail, { helper: helper.id }) : wire.ask(turn, question, choices, detail);
	const cwd = () => options.cwd ?? process.cwd();
	const rules = () => rulesOf(options.permission ?? "edit", isBare(options), deck, [...skillRuleset, ...othersServers(member).map((name) => ({ action: `${name}_*`, resource: "*", effect: "deny" as const }))]);

	const member: Member = {
		cwd: "",
		take(e) {
			queue = queue.then(() => heard(e)).catch((error) => console.error(error));
		},
		lost(code) {
			server = null;
			for (const helper of helperList.values()) endHelper(helper, "failed", `OpenCode's server stopped (${code})`);
			void finish({ error: `OpenCode's server stopped (${code}) during the turn` });
		},
		async refresh() {
			await layRules();
		},
	};

	async function call(method: string, path: string, body?: Json): Promise<Json> {
		if (!server) throw new Error("OpenCode's server is not running");
		return request(server, method, path, body);
	}

	/** The helper sessions its session started, which OpenCode still routes to it. */
	function helpers(): string[] {
		return [...hub.owners].filter(([id, owner]) => owner === member && id !== session).map(([id]) => id);
	}

	/**
	 * Lays its rules on its session and on every helper session it started. OpenCode copies a session's rules
	 * into a helper when it makes it and never again, so a helper still running, or taken up again later by
	 * the subagent tool, would otherwise keep the permission and the servers it was made with.
	 */
	async function layRules() {
		if (!server || !session) return;
		const now = rules();
		await call("PATCH", `/api/session/${session}`, { permissions: now });
		await Promise.all(helpers().map((id) => layHelperRules(id, now)));
	}

	/** Lays its rules on one helper session; one already gone is let be. */
	async function layHelperRules(id: string, now: Rule[] = rules()) {
		try {
			await call("PATCH", `/api/session/${id}`, { permissions: now });
		} catch (error) {
			if ((error as { status?: number }).status !== 404) console.error(`OpenCode did not take the rules for the helper session ${id}: ${(error as Error)?.message ?? error}`);
		}
	}

	/** Joins the shared server (starting it when none runs) and sets the agent up there: its tools, its session, its words. */
	async function attach() {
		if (server || closed) return;
		attaching ??= (async () => {
			member.cwd = cwd();
			hub.members.add(member);
			const joined = await serverFor(member.cwd, sandboxRules);
			if (closed) return;
			// the core runs the agents of one set of sandbox rules in one process; never one on a server confined otherwise
			if (joined.rules !== (sandboxRules ? JSON.stringify(sandboxRules) : "")) throw new Error("OpenCode's server in this process runs under other sandbox rules than this agent's");
			server = joined;
			try {
				await addServers(joined, member, mcpOf(options, deck), deck);
				skillRuleset = await skillsFor();
				const opened = await openSession(session || options.session);
				useSession(opened.id, opened);
				await sayGuide();
			} catch (error) {
				server = null;
				throw error;
			}
		})().finally(() => {
			attaching = null;
		});
		await attaching;
	}

	/** The skills it may use: ZimmoCanvas's always, the person's when allowed (OpenCode's own are always kept). */
	async function skillsFor(): Promise<Rule[]> {
		if (isBare(options)) return [];
		const allowed = ["own", ...(Array.isArray(options.skills) && options.skills.includes("user") ? ["user"] : [])];
		// a server just started lists no skills for a folder until it has loaded it (a second or so): asked again until it does
		for (let tries = 0; tries < 40 && !closed; tries++) {
			try {
				const listed = (await call("GET", `/api/skill?${at(member.cwd)}`))?.data;
				if (Array.isArray(listed) && listed.length) return skillRules(listed.map((skill: Json) => ({ id: String(skill.id), path: skill.path })), allowed);
			} catch (error) {
				console.error(`OpenCode did not list its skills: ${(error as Error)?.message ?? error}`);
				break;
			}
			await new Promise((resolve) => setTimeout(resolve, 250));
		}
		// ZimmoCanvas's own, by their folders' names
		return skillRules(skillFolders().map((folder) => ({ id: folder.split(/[\\/]/).at(-1)!, path: join(folder, "SKILL.md") })), allowed);
	}

	/** Gives its session the words for the agent, as an instruction entry of its own. */
	async function sayGuide() {
		const value = [guideOf(options, deck), ...(sandboxRules ? [sandboxOptions(sandboxRules).guide] : [])].join("\n\n");
		await call("PUT", `/api/experimental/session/${session}/instructions/entries/zimmocanvas`, { value });
	}

	async function heard(e: Json) {
		const data = e?.data ?? {};
		const from = sessionOf(data);
		if (e.type === "permission.asked") return void askPermission(data);
		if (e.type === "permission.replied") return withdraw(String(data.requestID));
		if (e.type === "form.created") return void askForm(data.form);
		if (e.type === "form.cancelled" || e.type === "form.replied") return withdraw(String(data.id));
		if (e.type === "experimental.job.updated") return heardJob(data.info);
		if (from !== session) return heardHelper(e, from);
		if (e.type === "session.usage.updated") {
			tokens = tokensOf(data.tokens);
			cost = Number(data.cost) || 0;
			sayUsage();
			return;
		}
		if (e.type === "session.inbox.enqueued") {
			// a person's prompt waiting for a run, or the result of background work, which wakes the session when idle
			if (data.item?.type === "user") queued.add(String(data.inboxID));
			const result = data.item?.type === "synthetic" ? backgroundOf(data.item?.payload?.text) : null;
			if (result) woken.push({ ...result, inbox: String(data.inboxID) });
			return;
		}
		if (e.type === "session.inbox.delivered" || e.type === "session.inbox.cancelled") {
			// a result taken into a running turn wakes nothing; a stopped helper's taken in is done with
			const id = String(data.inboxID);
			queued.delete(id);
			for (const result of woken.filter((one) => one.inbox === id)) stoppedHelpers.delete(result.session);
			woken = woken.filter((one) => one.inbox !== id);
			return;
		}
		if (quiet) {
			if (e.type === "session.execution.succeeded" || e.type === "session.execution.failed" || e.type === "session.execution.interrupted") quiet.end();
			return;
		}
		// a run no turn of the core's asked for: OpenCode woke the session for a helper's result
		if (e.type === "session.execution.started" && !turn) return wake();
		if (!turn) return;
		if (e.type === "session.tool.input.started") tools.set(String(data.id), { name: plainName(String(data.name), deck) });
		else if (e.type === "session.tool.called") {
			const tool = tools.get(String(data.id)) ?? { name: "tool" };
			tool.input = data.input ?? {};
			tools.set(String(data.id), tool);
			if (HANDOFF.has(tool.name)) handedOff(session, tool.input);
			sayWords();
			// the to-do list is a checklist, not a tool call
			if (tool.name === "todowrite") return event("todo", { items: todoItems(tool.input) });
			// the agent's own questions are asks, not tool calls
			if (tool.name !== "question") event("tool.call", { id: String(data.id), name: tool.name, title: titleOf(tool.name, tool.input), input: tool.input });
		} else if (e.type === "session.tool.success" || e.type === "session.tool.failed") {
			const tool = tools.get(String(data.id));
			if (tool?.name === "question" || tool?.name === "todowrite") return;
			const failed = e.type === "session.tool.failed";
			event("tool.result", { use: String(data.id), content: failed ? String(data.error?.message ?? contentOf(data.content)) : contentOf(data.content), error: failed });
			if (!failed && tool) for (const path of writtenBy(tool.name, tool.input, cwd())) fileChanged(path, tool.name);
		} else if (e.type === "session.text.delta") {
			if (typeof data.delta === "string" && data.delta) heardWords(data.delta);
		} else if (e.type === "session.text.ended") {
			// the words still gathered go first; the message holds them all
			sayWords();
			if (String(data.text ?? "").trim()) event("message", { text: String(data.text) });
		} else if (e.type === "session.step.ended" || e.type === "session.step.failed") {
			if (typeof data.snapshot === "string" && data.snapshot) snapshotIn.add(turn);
			// files OpenCode saw change in a step (a patch, a command that wrote), not yet told by a tool; a step
			// that failed may still have changed some before it did
			for (const path of Array.isArray(data.files) ? data.files : []) fileChanged(isAbsolute(String(path)) ? String(path) : resolve(cwd(), String(path)), "opencode");
		} else if (e.type === "session.retry.scheduled") {
			event("status", { retry: data.attempt, message: String(data.error?.message ?? "") });
		} else if (e.type === "session.compaction.ended") {
			wire.say({ type: "compacted", turn, before: null, after: null });
			if (compacting) await finish({});
		} else if (e.type === "session.compaction.failed") {
			if (compacting) await finish({ error: String(data.error?.message ?? "The conversation could not be shortened") });
		} else if (e.type === "session.execution.succeeded" || e.type === "session.execution.failed") {
			// a run that ended while the turn's prompt still waits in the session's inbox was another's (a helper's
			// result OpenCode woke the session for just as the turn began): the turn goes on in the run that takes it
			if (prompted && queued.has(prompted)) return;
			if (e.type === "session.execution.succeeded") await finish({});
			else await finish({ error: String(data.error?.message ?? "The turn failed") });
		} else if (e.type === "session.execution.interrupted") await finish(stopping || data.reason === "user" ? { stopped: true } : { error: `OpenCode stopped the turn (${data.reason ?? "interrupted"})` });
	}

	/**
	 * A run OpenCode started by itself. Woken only by the results of helpers the person stopped, it is interrupted
	 * unseen: the person stopped that work, and the agent takes the results in at its next turn. Otherwise it is a
	 * turn of the runtime's own.
	 */
	function wake() {
		const results = woken;
		woken = [];
		if (results.length && results.every((result) => stoppedHelpers.has(result.session))) {
			for (const result of results) stoppedHelpers.delete(result.session);
			let end = () => undefined as void;
			const ended = new Promise<void>((resolve) => (end = resolve));
			const timer = setTimeout(() => quiet?.end(), 5000);
			quiet = {
				ended,
				end() {
					clearTimeout(timer);
					quiet = null;
					end();
				},
			};
			call("POST", `/api/session/${session}/interrupt`).catch(() => quiet?.end());
			return;
		}
		const first = results.find((result) => !stoppedHelpers.has(result.session)) ?? null;
		begin(wokenBy(first, first?.session ? helperList.get(first.session)?.title : undefined));
	}

	/** Begins a turn of its own for a run OpenCode started by itself, which goes on as any turn and ends with one `done`. */
	function begin(why: string) {
		const id = `r-${randomBytes(4).toString("hex")}`;
		let end = () => undefined as void;
		const ended = new Promise<void>((resolve) => (end = resolve));
		begun = { ended, end };
		turn = id;
		lastTurn = id;
		turnOrder.push(id);
		started = Date.now();
		stopping = false;
		compacting = false;
		prompted = "";
		tokensAt = counted;
		tools.clear();
		changed.clear();
		wire.say({ type: "begun", turn: id, why });
	}

	/** A subagent call: what it hands over names the helper session it is about to make. */
	function handedOff(by: string, input: Json) {
		const waiting = handoffs.get(by) ?? [];
		waiting.push(input ?? {});
		handoffs.set(by, waiting);
	}

	/** A helper session made: told to the core under the turn that started it, with what it was handed as its title. */
	function meet(id: string, parent: string, title?: string): Helper {
		const known = helperList.get(id);
		if (known) return known;
		const handed = handoffs.get(parent)?.shift();
		const helper: Helper = {
			id,
			title: title || helperTitle(handed),
			// a helper of a helper belongs to the turn its parent does, even after that turn ended
			turn: turn || helperList.get(parent)?.turn || lastTurn,
			state: "running",
			last: "",
			tools: new Map(),
			changed: new Set(),
		};
		helperList.set(id, helper);
		wire.say({ type: "event", turn: helper.turn, kind: "helper", data: { id, title: helper.title, state: "running" } });
		return helper;
	}

	/** A helper ended, once per run of it: told with its last words as the summary; its questions are taken back. */
	function endHelper(helper: Helper, state: "done" | "failed" | "stopped", summary = helper.last) {
		if (helper.stopTimer) clearTimeout(helper.stopTimer);
		helper.stopTimer = undefined;
		if (helper.state !== "running") return;
		helper.state = state;
		for (const [id, asking] of [...open]) if (asking.helper === helper.id) withdraw(id);
		helper.tools.clear();
		wire.say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state, summary: summaryOf(summary || helper.last) || ENDED[state] } });
	}

	/**
	 * OpenCode's background job for a subagent, which says what the helper was handed when it starts and how it
	 * ended (also when it was cancelled, which its session may not say). Other jobs (commands, pictures) are not helpers.
	 */
	function heardJob(info: Json) {
		if (info?.kind !== "subagent" || !info.childSessionID) return;
		const id = String(info.childSessionID);
		if (hub.owners.get(id) !== member && hub.owners.get(String(info.sessionID)) === member) hub.owners.set(id, member);
		const title = helperTitle({ description: info.description ?? info.title, agent: info.agent });
		const helper = helperList.get(id) ?? meet(id, String(info.sessionID ?? ""), title);
		if (info.status === "completed") endHelper(helper, "done");
		else if (info.status === "error") endHelper(helper, "failed");
		else if (info.status === "cancelled") endHelper(helper, "stopped");
	}

	/**
	 * An event of a helper session its session started. A new helper is given the agent's rules as they are now
	 * (OpenCode made it with a copy of its owner's, which may since have changed) and told to the core; each of
	 * its steps is said as the turn's would be, tagged with it, also after the turn that started it ended.
	 */
	function heardHelper(e: Json, from: string) {
		const data = e?.data ?? {};
		if (e.type === "session.created") {
			void layHelperRules(from);
			meet(from, String(data.parentID ?? ""));
			return;
		}
		const helper = helperList.get(from);
		if (!helper) return;
		if (e.type === "session.usage.updated") {
			// a helper's tokens and cost are the agent's
			helperUsage.set(from, { tokens: tokensOf(data.tokens), cost: Number(data.cost) || 0 });
			sayUsage();
			return;
		}
		if (e.type === "session.execution.started") {
			if (helper.state === "running") return;
			// woken again (the agent sent it more work): it works for the turn that did so, when one runs
			helper.state = "running";
			helper.turn = turn || helper.turn;
			helper.last = "";
			helper.changed.clear();
			wire.say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state: "running" } });
		} else if (e.type === "session.tool.input.started") helper.tools.set(String(data.id), { name: plainName(String(data.name), deck) });
		else if (e.type === "session.tool.called") {
			const tool = helper.tools.get(String(data.id)) ?? { name: "tool" };
			tool.input = data.input ?? {};
			helper.tools.set(String(data.id), tool);
			if (HANDOFF.has(tool.name)) handedOff(from, tool.input);
			if (tool.name !== "question") helperEvent(helper, "tool.call", { id: String(data.id), name: tool.name, title: titleOf(tool.name, tool.input), input: tool.input });
		} else if (e.type === "session.tool.success" || e.type === "session.tool.failed") {
			const tool = helper.tools.get(String(data.id));
			helper.tools.delete(String(data.id));
			if (tool?.name === "question") return;
			const failed = e.type === "session.tool.failed";
			helperEvent(helper, "tool.result", { use: String(data.id), content: failed ? String(data.error?.message ?? contentOf(data.content)) : contentOf(data.content), error: failed });
			if (!failed && tool) for (const path of writtenBy(tool.name, tool.input, cwd())) helperFileChanged(helper, path, tool.name);
		} else if (e.type === "session.text.ended") {
			const text = String(data.text ?? "");
			if (!text.trim()) return;
			helper.last = text;
			helperEvent(helper, "message", { text });
		} else if (e.type === "session.step.ended" || e.type === "session.step.failed") {
			for (const path of Array.isArray(data.files) ? data.files : []) helperFileChanged(helper, isAbsolute(String(path)) ? String(path) : resolve(cwd(), String(path)), "opencode");
		} else if (e.type === "session.retry.scheduled") {
			helperEvent(helper, "status", { retry: data.attempt, message: String(data.error?.message ?? "") });
		} else if (e.type === "session.execution.succeeded") endHelper(helper, "done");
		else if (e.type === "session.execution.failed") endHelper(helper, "failed", String(data.error?.message ?? "") || helper.last);
		else if (e.type === "session.execution.interrupted") endHelper(helper, "stopped");
	}

	/** The running turn's figures so far: what it used (with its helpers'), and the running cost. */
	function sayUsage() {
		if (turn) wire.say({ type: "usage", turn, tokens: Math.max(0, allTokens() - tokensAt), cost: allCost() });
	}

	/** Says the gathered words as one `delta`; nothing when there are none. */
	function sayWords() {
		if (words.timer) clearTimeout(words.timer);
		words.timer = null;
		if (words.text && turn) event("delta", { text: words.text });
		words.text = "";
	}

	/** New words of the reply: gathered, and said within STREAM_EVERY. */
	function heardWords(text: string) {
		words.text += text;
		words.timer ??= setTimeout(sayWords, STREAM_EVERY);
	}

	function fileChanged(path: string, tool: string) {
		changedIn.add(turn);
		if (changed.has(path)) return;
		changed.add(path);
		event("file.changed", { path, tool });
	}

	/** A file a helper changed: the agent's change, under the turn that started the helper. */
	function helperFileChanged(helper: Helper, path: string, tool: string) {
		if (helper.changed.has(path)) return;
		helper.changed.add(path);
		helperEvent(helper, "file.changed", { path, tool });
	}

	function withdraw(id: string) {
		const asking = open.get(id);
		open.delete(id);
		asking?.withdraw();
	}

	/** The helper a session is, when it is one of the agent's helpers rather than its own session. */
	const helperAt = (id: unknown) => (String(id ?? "") !== session ? helperList.get(String(id ?? "")) : undefined);

	async function askPermission(request: Json) {
		const id = String(request.id);
		const helper = helperAt(request.sessionID);
		const source = request.source?.type === "tool" ? (helper ? helper.tools : tools).get(String(request.source.id)) : undefined;
		const asked = permissionAsk({ ...request, action: plainName(String(request.action ?? ""), deck) || request.action }, source);
		const asking = askOf(helper, asked.question, asked.choices, asked.detail);
		open.set(id, { withdraw: asking.withdraw, ...(helper ? { helper: helper.id } : {}) });
		const answer = await asking.answer;
		// withdrawn: answered elsewhere, or the turn stopped
		if (!open.has(id) || answer == null) return;
		open.delete(id);
		const decision = decisionOf(answer);
		await call("POST", `/api/session/${request.sessionID}/permission/${id}/reply`, { decision, ...(decision === "reject" ? { message: "The person said no to this." } : {}) }).catch((error) => console.error(error));
	}

	async function askForm(form: Json) {
		const id = String(form?.id ?? "");
		if (!id) return;
		const helper = helperAt(form.sessionID);
		const answers: Record<string, Json> = {};
		for (const field of formQuestions(form)) {
			const asking = askOf(helper, field.question, field.choices, field.header ? { header: field.header } : undefined);
			open.set(id, { withdraw: asking.withdraw, ...(helper ? { helper: helper.id } : {}) });
			const answer = await asking.answer;
			if (!open.has(id) || answer == null) return;
			const choices = (form.fields ?? []).find((one: Json) => String(one.key) === field.key)?.options;
			answers[field.key] = formValue(field, choices, answer);
		}
		open.delete(id);
		await call("POST", `/api/session/${form.sessionID}/form/${id}/reply`, { answer: answers }).catch((error) => console.error(error));
	}

	/**
	 * Stops a running helper: its background job is cancelled (so it hands the agent no result that would wake
	 * it), or, when OpenCode does not take that, its session is interrupted. Said as stopped when OpenCode does not.
	 */
	async function stopHelper(helper: Helper) {
		if (helper.state !== "running" || !server) return;
		stoppedHelpers.add(helper.id);
		helper.stopTimer ??= setTimeout(() => endHelper(helper, "stopped"), 4000);
		try {
			await call("POST", `/api/experimental/job/${helper.id}/cancel?${at(member.cwd)}`);
		} catch {
			await call("POST", `/api/session/${helper.id}/interrupt`).catch((error) => console.error(`OpenCode did not stop the helper ${helper.id}: ${(error as Error)?.message ?? error}`));
		}
	}

	/** Ends the running turn, once: its figures, then `done`. */
	async function finish(extra: Json) {
		if (!turn) return;
		const ending = turn;
		const wasBegun = begun;
		turn = "";
		begun = null;
		prompted = "";
		compacting = false;
		if (stopTimer) clearTimeout(stopTimer);
		stopTimer = null;
		// a helper's questions outlive the turn, as the helper does
		for (const [id, asking] of [...open]) if (!asking.helper) withdraw(id);
		// words still gathered belong to this turn, said before its end
		if (words.text) {
			turn = ending;
			sayWords();
			turn = "";
		}
		const [usage, limits] = server && session ? await Promise.all([briefly(`/api/experimental/session/${session}/context/usage`), briefly(`/api/experimental/usage/limits?${at(member.cwd)}`)]) : [null, null];
		const window = usage?.data?.window;
		// measured is 0 until the session's first step has run; the estimate stands in for it till then
		const context = window && typeof window.limit === "number" ? { used: Number(window.measured || usage.data.estimatedTotal) || 0, max: window.limit } : null;
		const plan = limitsOf(limits?.data);
		const all = allTokens();
		const used = Math.max(0, all - tokensAt);
		counted = all;
		wire.say({ type: "usage", turn: ending, tokens: used, cost: allCost(), context, ...(plan.length ? { limits: plan } : {}) });
		// a turn that failed at a plan limit is told as one, so the core can offer another account (3.20)
		const hit = extra.error ? limitHit(plan) : null;
		if (hit) wire.say({ type: "limit", ...hit });
		wire.say({ type: "done", turn: ending, ...(session ? { session } : {}), ...extra, usage: { tokens: used, ms: Date.now() - started, cost: allCost(), context } });
		stopping = false;
		tools.clear();
		changed.clear();
		wasBegun?.end();
	}

	/** One GET to the server that gives up after 1.5 seconds, or on an error, with null: for figures a turn's end need not wait on. */
	async function briefly(path: string): Promise<Json> {
		try {
			return await Promise.race([call("GET", path), new Promise((resolve) => setTimeout(() => resolve(null), 1500))]);
		} catch {
			return null;
		}
	}

	/** Tells the core the models its account can use and its commands. */
	async function listAbilities() {
		try {
			// like the skills, the models of a folder still loading come as none: asked again a few times
			let models: Json = null;
			for (let tries = 0; tries < 5 && !closed; tries++) {
				models = await call("GET", `/api/model?${at(member.cwd)}`);
				if (Array.isArray(models?.data) && models.data.length) break;
				await new Promise((resolve) => setTimeout(resolve, 1000));
			}
			wire.say({ type: "models", models: modelsOf(models?.data) });
		} catch (error) {
			console.error(error);
		}
		try {
			const said = await call("GET", `/api/command?${at(member.cwd)}`);
			commands = (Array.isArray(said?.data) ? said.data : []).map((one: Json) => String(one.name));
			const theirs = commands.filter((name) => name !== "compact").map((name) => ({ name, args: "", about: "", from: "runtime" }));
			wire.say({ type: "commands", commands: [{ name: "compact", args: "", about: "Shorten the conversation", from: "runtime" }, ...theirs] });
		} catch (error) {
			console.error(error);
		}
	}

	/** The thinking level the session runs at, when the agent has one (E.8). */
	function sayEffort() {
		if (typeof options.effort === "string" && options.effort) wire.say({ type: "effort", level: options.effort, model: options.model && options.model !== "default" ? options.model : "default" });
	}

	/** Goes on in another session: the agent's own from now on, and the events about it routed here. */
	function useSession(id: string, totals: { tokens: number; cost: number } = { tokens: 0, cost: 0 }) {
		for (const [one, owner] of hub.owners) if (owner === member) hub.owners.delete(one);
		// the helpers of another session were that conversation's, and their figures with it
		if (id !== session) helperUsage.clear();
		session = id;
		hub.owners.set(id, member);
		tokens = totals.tokens;
		cost = totals.cost;
		counted = allTokens();
		wire.say({ type: "session", session });
	}

	/** A copy of the session cut at one turn (before its message, or including the turn), with the totals OpenCode gives the copy. */
	async function copyCut(cutAt: string, including: boolean, marks: Json): Promise<{ id: string; tokens: number; cost: number }> {
		for (const [one, message] of Object.entries(marks && typeof marks === "object" ? marks : {})) if (!began.has(one) && typeof message === "string") began.set(one, message);
		const cut = began.get(cutAt);
		if (!session || !cut) throw new Error(`There is no turn ${cutAt} to go back to in this session`);
		const turns = [...began.keys()].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
		const before = including ? began.get(turns[turns.indexOf(cutAt) + 1] ?? "") : cut;
		const forked = await call("POST", `/api/session/${session}/fork`, before ? { before } : {});
		const id = String(forked?.data?.id ?? "");
		if (!id) throw new Error("OpenCode did not make the copy of the conversation");
		// OpenCode 2.5.1 starts a copy's totals at nothing, though it holds the history; a server that copies them
		// says so here, and the next turn counts only from them, never the copied history as new
		return { id, tokens: tokensOf(forked.data.tokens), cost: Number(forked.data.cost) || 0 };
	}

	/**
	 * Puts back the files the agent's own tools changed in a session since one of its messages, from OpenCode's
	 * snapshots: a revert staged there with its files, then made lasting. The session it is done in is the one
	 * the conversation leaves (the copy goes on), so cutting it there loses nothing. Says what went back.
	 */
	async function putFilesBack(from: string, toTurn: string): Promise<string> {
		const message = began.get(toTurn)!;
		let staged: Json;
		try {
			staged = (await call("POST", `/api/session/${from}/revert/stage`, { messageID: message, files: true }))?.data;
		} catch (error) {
			throw new Error(`The files could not be put back (${(error as Error)?.message ?? error}), so nothing went back`);
		}
		const count = Array.isArray(staged?.files) ? staged.files.length : 0;
		if (!count) {
			await call("DELETE", `/api/session/${from}/revert`).catch(() => undefined);
			const since = turnOrder.includes(toTurn) ? turnOrder.slice(turnOrder.indexOf(toTurn)) : turnOrder;
			if (since.some((one) => changedIn.has(one) && !snapshotIn.has(one))) throw new Error("The files could not be put back: OpenCode keeps copies of the files it changes only in a folder under git, and this deck is not one, so nothing went back. Rewind without undoing the files, or make the deck a git repository");
			return "No files had changed since then, so none were put back.";
		}
		// the files are back once staged; making it lasting only cuts the session that is left behind
		await call("POST", `/api/session/${from}/revert/commit`).catch((error) => console.error(`OpenCode did not finish the revert in ${from}: ${(error as Error)?.message ?? error}`));
		return `Put back ${count} ${count === 1 ? "file" : "files"} the agent changed since then.`;
	}

	/** The model reference for a change of model or level; OpenCode's default model when none is named. */
	async function refFor(model: unknown, effort: unknown): Promise<Json> {
		const ref = modelRef(model, effort);
		if (ref) return ref;
		const fallback = await call("GET", `/api/model/default?${at(member.cwd)}`);
		const data = fallback?.data ?? {};
		return { providerID: String(data.providerID), id: String(data.modelID ?? data.id), ...(typeof effort === "string" && effort ? { variant: effort } : {}) };
	}

	/** The agent's session: the one it resumes when OpenCode still has it, else a new one; with its totals. */
	async function openSession(resume: unknown): Promise<{ id: string; tokens: number; cost: number; resumed: boolean }> {
		if (typeof resume === "string" && resume) {
			try {
				const found = (await call("GET", `/api/session/${resume}`))?.data ?? {};
				if (found.id) {
					// the permission and model may have changed while it was stopped
					await call("PATCH", `/api/session/${found.id}`, { permissions: rules() });
					const ref = modelRef(options.model, options.effort);
					if (ref) await call("POST", `/api/session/${found.id}/model`, { model: ref });
					return { id: String(found.id), tokens: tokensOf(found.tokens), cost: Number(found.cost) || 0, resumed: true };
				}
			} catch (error) {
				if ((error as { status?: number }).status !== 404) throw error;
				console.error(`OpenCode no longer has the session ${resume}: a new one starts.`);
			}
		}
		const ref = modelRef(options.model, options.effort);
		const made = await call("POST", "/api/session", { location: { directory: member.cwd }, permissions: rules(), ...(ref ? { model: ref } : {}) });
		const id = String(made?.data?.id ?? "");
		if (!id) throw new Error("OpenCode did not start a session");
		return { id, tokens: 0, cost: 0, resumed: false };
	}

	return {
		async start(given) {
			options = given ?? {};
			for (const [one, message] of Object.entries(options.marks && typeof options.marks === "object" ? options.marks : {})) if (typeof message === "string") began.set(one, message);
			if (options.sandbox && typeof options.sandbox === "object") {
				// never run unconfined: where the server cannot be started inside the system's sandbox, its turns are refused
				if (!SANDBOX) {
					refusal = UNCONFINED;
					wire.say({ type: "ready", can: CAN });
					return;
				}
				sandboxRules = options.sandbox as Rules;
			}
			deck = toolsOf(options.agent);
			await attach();
			wire.say({ type: "ready", can: CAN });
			sayEffort();
			void listAbilities();
		},
		async turn(id, message, context) {
			// a turn the runtime began itself is running: OpenCode would take these words into that run, so the
			// turn waits for it to end (the core, which takes a begun turn as the current one, normally waits too)
			while (begun || quiet) await (begun ?? quiet)!.ended;
			turn = id;
			lastTurn = id;
			turnOrder.push(id);
			prompted = "";
			started = Date.now();
			stopping = false;
			compacting = false;
			tokensAt = counted;
			tools.clear();
			changed.clear();
			if (refusal) return finish({ error: refusal });
			try {
				// the server went away since the last turn: it starts again, and the conversation goes on in the same session
				await attach();
				const command = commandOf(message, commands);
				if (command?.name === "compact") {
					compacting = true;
					await call("POST", `/api/session/${session}/compact`, {});
					return;
				}
				// pictures go with the words; other attachments are named in them by their addresses
				const files = command ? [] : filesOf(context?.attachments, cwd());
				const sent = command
					? await call("POST", `/api/session/${session}/command`, { name: command.name, text: command.text })
					: await call("POST", `/api/session/${session}/prompt`, { text: wordsOf(message, context), ...(files.length ? { files } : {}) });
				const messageID = sent?.data?.id;
				if (typeof messageID === "string" && turn === id) prompted = messageID;
				if (typeof messageID === "string") {
					began.set(id, messageID);
					wire.say({ type: "mark", turn: id, message: messageID });
				}
			} catch (error) {
				await finish({ error: `OpenCode did not take the message: ${(error as Error)?.message ?? error}` });
			}
		},
		async steer(id, message, context) {
			if (!turn || turn !== id) throw new Error("There is no turn running to add this to");
			// taken by the running turn before its next model call. The turn may have ended on the server since it
			// was last heard of: `resume: false` keeps the words for the session's next turn then, rather than
			// starting a run no turn of the core's watches
			const files = filesOf(context?.attachments, cwd());
			await call("POST", `/api/session/${session}/prompt`, { text: wordsOf(message, context), ...(files.length ? { files } : {}), delivery: "steer", resume: false });
		},
		async set(changes) {
			if ("model" in changes) options.model = changes.model;
			if ("effort" in changes) options.effort = changes.effort;
			if ("permission" in changes) options.permission = changes.permission;
			if (refusal) return;
			// not on the server now: the session takes the changes when the agent is set up there again
			if (!server || !session) {
				if ("model" in changes || "effort" in changes) sayEffort();
				return;
			}
			if ("model" in changes || "effort" in changes) {
				await call("POST", `/api/session/${session}/model`, { model: await refFor(options.model, options.effort) });
				sayEffort();
			}
			if ("permission" in changes) await layRules();
		},
		async stop() {
			// its helpers stop with it, also those working on after their turn ended
			const helpersStopped = Promise.all([...helperList.values()].map((helper) => stopHelper(helper)));
			if (!turn) return void (await helpersStopped);
			stopping = true;
			for (const id of [...open.keys()]) withdraw(id);
			const stopped = turn;
			// the turn ends when OpenCode says it was interrupted; after 4 seconds, whatever it says
			stopTimer = setTimeout(() => {
				if (turn === stopped) void finish({ stopped: true });
			}, 4000);
			try {
				await call("POST", `/api/session/${session}/interrupt`);
			} catch (error) {
				console.error(error);
				if (turn === stopped) await finish({ stopped: true });
			}
			await helpersStopped;
		},
		async context(ask) {
			await attach();
			const said = await call("GET", `/api/experimental/session/${session}/context/usage`);
			const breakdown = contextOf(said?.data, deck);
			wire.say(breakdown ? { type: "context", ask, breakdown } : { type: "context", ask, error: "OpenCode did not say what fills the window" });
		},
		async rewind(toTurn: string, marks: Json, files = false) {
			await attach();
			// back to before the turn: the conversation goes on from a copy cut there, with the agent's rules and words
			const was = session;
			const copy = await copyCut(toTurn, false, marks);
			let restored = "";
			if (files) {
				try {
					restored = await putFilesBack(was, toTurn);
				} catch (error) {
					// the files could not go back: the conversation stays as it is too, and the copy goes
					call("DELETE", `/api/session/${copy.id}`).catch(() => undefined);
					throw error;
				}
			}
			useSession(copy.id, copy);
			await call("PATCH", `/api/session/${session}`, { permissions: rules() });
			await sayGuide();
			if (restored) wire.say({ type: "event", turn: toTurn, kind: "status", data: { note: restored } });
		},
		async fork(fromTurn, agent, marks) {
			await attach();
			// a copy up to and with the turn, for another agent, which lays its own rules and words on it when it starts; this one goes on as it was
			wire.say({ type: "forked", agent, session: (await copyCut(fromTurn, true, marks)).id });
		},
		close() {
			if (closed) return;
			closed = true;
			for (const id of [...open.keys()]) withdraw(id);
			// helpers still working would go on unwatched on the shared server: they are cancelled, as far as it takes it
			for (const helper of helperList.values()) {
				void stopHelper(helper).catch(() => undefined);
				if (helper.stopTimer) clearTimeout(helper.stopTimer);
			}
			const was = server;
			server = null;
			if (hub.members.has(member)) leave(member, was, deck);
		},
	};
}

/** What `list` says of OpenCode: it can run wherever ZimmoCanvas can install it, which it does on first use. */
export async function opencodeListed(): Promise<Json> {
	return {
		runtime: "opencode",
		title: "OpenCode",
		ready: true,
		models: MODELS,
		can: CAN,
		// an OpenCode Zen key; providers connected with `opencode auth login`, and OpenCode's free models, need none
		auth: { key: "OPENCODE_API_KEY", keyTitle: "OpenCode Zen API key" },
	};
}

export const opencodeModule: RuntimeModule = {
	id: "opencode",
	title: "OpenCode",
	install: INSTALL,
	listed: opencodeListed,
	make: opencode,
	// one OpenCode server for every agent of the process, each with its own session, tools key, words and settings
	shared: true,
	closeAll: stopServer,
};
