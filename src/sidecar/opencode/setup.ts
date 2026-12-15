// What OpenCode is set up with: the permission rules of a session, the skills it may use, the model, and
// the MCP servers, each in OpenCode's own shape. Small functions with nothing kept.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Json } from "../contract.ts";
import { isBare } from "../instructions.ts";

/** ZimmoCanvas's own skills, each a folder OpenCode loads as one skill. */
export const PLUGIN_SKILLS = fileURLToPath(new URL("../../../plugin/skills", import.meta.url));

/** Tools that read and look, which run without asking in the ask and edit permissions. */
const LOOKING = ["read", "glob", "grep", "list", "skill", "question", "todowrite", "todoread", "opencode_list_mcp_resources", "opencode_read_mcp_resource"];

/** Tools that write a file, and the fields of their input that may name it. */
export const WRITERS: Record<string, string[]> = { write: ["path", "filePath", "file_path"], edit: ["path", "filePath", "file_path"], multiedit: ["path", "filePath", "file_path"], patch: ["path", "filePath"], apply_patch: ["path", "filePath"] };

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
