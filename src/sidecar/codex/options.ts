// From ZimmoCanvas's options to Codex's: the approval policy, the sandbox as a permission profile, the
// MCP servers, the config and parameters of a thread, and a turn's input. Small functions with nothing kept.

import type { Json } from "../contract.ts";
import { guideFor, isBare, wordsOf } from "../instructions.ts";
import { pictureFilesOf } from "../pictures.ts";
import type { Rules } from "../sandbox.ts";
import { type Allowed, ANYTHING, approvalWithin, type Reviewer, reviewerWithin, type SandboxMode, sandboxWithin } from "./rules.ts";
import { skillsConfigOf } from "./skills.ts";

/** The environment variable an API key account's key comes in (the core sets it, E.2). */
export const KEY = "OPENAI_API_KEY";

/** The name of the permission profile ZimmoCanvas's sandbox becomes; unlike any the person would name theirs. */
export const PROFILE = "zimmocanvas";

/** The model provider an API key goes through. */
const PROVIDER = "zimmocanvas_openai";

/** Codex's experimental feature that lets a running turn change its model or thinking level, on in each thread. */
const LIVE_FEATURE = "step_model_switching";

/** The rules of the sandbox when it is on, else null. */
export const rulesOf = (options: Json): Rules | null => (options?.sandbox && typeof options.sandbox === "object" ? (options.sandbox as Rules) : null);

/**
 * ZimmoCanvas's permission as Codex's approval policy. Without the sandbox: ask asks before any
 * command not known to be safe, edit runs freely inside the deck and asks to go further, auto never
 * asks. With it, nothing may ask to leave the sandbox: escalations are refused without asking, and
 * only an MCP server's own prompts still reach the person.
 */
export function approvalOf(permission: string | undefined, sandboxed: boolean, bare = false): Json {
	if (bare || permission === "auto") return "never";
	if (sandboxed) return { granular: { sandbox_approval: false, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false } };
	return permission === "ask" ? "untrusted" : "on-request";
}

/** Who decides what Codex asks leave for, for an agent's permission within the organisation's rules (rules.ts). */
export function reviewerOf(permission: string | undefined, sandboxed: boolean, bare = false, allowed: Allowed = ANYTHING): Reviewer {
	const wanted = approvalOf(permission, sandboxed, bare);
	return reviewerWithin(wanted, approvalWithin(wanted, allowed), allowed, sandboxed || bare);
}

/** Without ZimmoCanvas's sandbox, the sandbox Codex runs commands in: the deck writable, or nothing in the way for auto. */
export function sandboxModeOf(permission: string | undefined, bare = false): SandboxMode {
	if (bare) return "read-only";
	return permission === "auto" ? "danger-full-access" : "workspace-write";
}

/** The same as a turn's sandbox policy, for a permission changed between turns. */
export function sandboxPolicyOf(permission: string | undefined, bare = false, allowed: Allowed = ANYTHING): Json {
	const mode = sandboxWithin(sandboxModeOf(permission, bare), allowed);
	if (mode === "danger-full-access") return { type: "dangerFullAccess" };
	if (mode === "read-only") return { type: "readOnly", networkAccess: false };
	return { type: "workspaceWrite", writableRoots: [], networkAccess: allowed.network, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
}

/**
 * The sandbox's rules as a Codex permission profile: everything readable but the home folder, the
 * listed folders opened again inside it (read, or read and write), the deck and the temporary
 * folders writable, blocked paths denied. A more specific path wins, and deny wins at the same path,
 * so a blocked path inside an open folder stays shut. A bare agent (narrator, assistant) writes nowhere.
 */
export function profileOf(rules: Rules, bare = false): Json {
	const write = bare ? "read" : "write";
	const filesystem: Record<string, string> = { ":root": "read", ":minimal": "read" };
	if (rules.home) filesystem[rules.home] = "deny";
	filesystem[rules.deck] = write;
	filesystem[":tmpdir"] = write;
	filesystem[":slash_tmp"] = write;
	for (const path of rules.temp ?? []) filesystem[path] = write;
	for (const one of rules.folders ?? []) if (one.access !== "block") filesystem[one.path] = one.access === "write" ? write : "read";
	for (const one of rules.folders ?? []) if (one.access === "block") filesystem[one.path] = "deny";
	return { default_permissions: PROFILE, permissions: { [PROFILE]: { description: "ZimmoCanvas's sandbox", filesystem, network: { enabled: true } } } };
}

/** One of the person's MCP servers, in Claude Code's shape as the core sends it, in Codex's; null for a kind Codex cannot run. */
function serverOf(server: Json): Json | null {
	if (!server || typeof server !== "object") return null;
	if (typeof server.command === "string") return { command: server.command, args: Array.isArray(server.args) ? server.args.map(String) : [], ...(server.env && typeof server.env === "object" ? { env: server.env } : {}) };
	if (typeof server.url === "string" && server.type !== "sse") return { url: server.url, ...(server.headers && typeof server.headers === "object" ? { http_headers: server.headers } : {}) };
	return null;
}

/**
 * The MCP servers a thread has: the deck's own ("zimmo"), the person's own when allowed, and every
 * server of their Codex set-up turned off, so nothing of it comes along unasked.
 */
export function serversOf(mcp: Json, servers: Json, personal: string[], bare = false): Record<string, Json> {
	const out: Record<string, Json> = {};
	for (const name of personal) out[name] = { enabled: false };
	if (!bare && servers && typeof servers === "object") {
		for (const [name, server] of Object.entries(servers)) {
			const codex = serverOf(server);
			if (codex && name !== "zimmo") out[name] = codex;
		}
	}
	// the deck's tools, with this agent's own key: the core checks every call against it, so Codex asks leave for none of them
	const key = typeof mcp?.key === "string" && mcp.key ? mcp.key : "";
	out.zimmo = { url: String(mcp?.url ?? ""), ...(key ? { http_headers: { Authorization: `Bearer ${key}` } } : {}), required: true, default_tools_approval_mode: "approve", startup_timeout_sec: 30 };
	return out;
}

/**
 * The config a thread starts or resumes with: its servers, the sandbox's profile, an API key's
 * provider, its skills. `skills` is what Codex's `skills/list` said, or null when it could not say.
 */
export function configOf(options: Json, personal: string[], env: Record<string, string | undefined>, skills: Json[] | null = null, allowed: Allowed = ANYTHING): Json {
	const bare = isBare(options);
	const rules = rulesOf(options);
	const skillsOff = skillsConfigOf(options, skills);
	return {
		mcp_servers: serversOf(options.mcp, rules ? null : options.servers, personal, bare),
		...(skillsOff.length ? { skills: { config: skillsOff } } : {}),
		// a model or thinking level changed during a turn reaches it (turn/settings/update refuses without this)
		features: { [LIVE_FEATURE]: true },
		...(rules ? profileOf(rules, bare) : sandboxWithin(sandboxModeOf(options.permission, bare), allowed) === "workspace-write" ? { sandbox_workspace_write: { network_access: allowed.network } } : {}),
		...(env[KEY] ? { model_provider: PROVIDER, model_providers: { [PROVIDER]: { name: "OpenAI", base_url: env.OPENAI_BASE_URL || "https://api.openai.com/v1", env_key: KEY, wire_api: "responses" } } } : {}),
	};
}

/** The parameters of thread/start (or thread/resume, with the thread's id). */
export function threadParamsOf(options: Json, personal: string[], env: Record<string, string | undefined>, skills: Json[] | null = null, allowed: Allowed = ANYTHING): Json {
	const bare = isBare(options);
	const rules = rulesOf(options);
	return {
		cwd: options.cwd,
		...(options.model && options.model !== "default" ? { model: options.model } : {}),
		approvalPolicy: approvalWithin(approvalOf(options.permission, !!rules, bare), allowed),
		approvalsReviewer: reviewerOf(options.permission, !!rules, bare, allowed),
		// the profile and the older sandbox modes do not mix: with the sandbox on, the profile alone
		...(rules ? {} : { sandbox: sandboxWithin(sandboxModeOf(options.permission, bare), allowed) }),
		developerInstructions: guideFor(options, { skills: { prefix: "zimmo:" } }),
		config: configOf(options, personal, env, skills, allowed),
	};
}

/** A turn's input: its words, and the attached pictures in the deck's assets as local images. */
export function inputOf(message: string, context: Json, deck: string): Json[] {
	return [{ type: "text", text: wordsOf(message, context), text_elements: [] }, ...pictureFilesOf(context?.attachments, deck).map(({ path }) => ({ type: "localImage", path }))];
}
