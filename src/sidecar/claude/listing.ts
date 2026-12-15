// What ZimmoCanvas says of Claude before any agent runs: what to install, the sign-ins and keys it
// takes, what it can do, and the models an account can use. The SDK is loaded here, once for the process.

import type { Json } from "../contract.ts";
import { type Install, isInstalled, load as loadInstalled } from "../installs.ts";
import { confines } from "./sandbox.ts";

/** Anthropic's Agent SDK, which ZimmoCanvas installs for itself (installs.ts) with the Claude Code program it runs. */
export const CLAUDE_INSTALL: Install = { npm: ["@anthropic-ai/claude-agent-sdk"] };

/** What this runtime can do beyond turns (E.8). */
export const CAN = {
	steer: "next-step",
	commands: true,
	compact: "manual",
	usage: ["tokens", "cost", "context", "limits"],
	rewind: true,
	fork: true,
	resume: true,
	models: "listed",
	effort: ["low", "medium", "high", "xhigh", "max"],
	images: true,
	skills: ["own", "user"],
	mcp: true,
	live: ["model", "effort", "permission"],
	// what fills its context window, part by part (getContextUsage)
	context: true,
	// the Agent tool's subagents and background tasks, followed past the turn that started them
	helpers: true,
	// the reply's words as they are written (includePartialMessages)
	stream: true,
	// a rewind can also put back the files Claude Code's own tools changed (enableFileCheckpointing)
	rewindFiles: true,
	// the agent's to-do list, from its TodoWrite calls: not declared, since the Claude Code this SDK runs
	// (0.3.346) offers no TodoWrite tool; a build that does still shows its list, as todo events
	todo: false,
};

/** The models offered when none is asked of the SDK; "default" is Claude Code's own choice. */
const MODELS = [
	{ id: "default", title: "Default" },
	{ id: "claude-fable-5-1", title: "Fable 5.1" },
	{ id: "claude-opus-5-5", title: "Opus 5.5" },
	{ id: "claude-sonnet-5-5", title: "Sonnet 5.5" },
	{ id: "claude-haiku-5-5", title: "Haiku 5.5" },
];

let sdk: Json | null | undefined;
export async function load(): Promise<Json | null> {
	if (sdk !== undefined) return sdk;
	try {
		sdk = process.env.ZIMMO_SIDECAR_SDK ? await import(process.env.ZIMMO_SIDECAR_SDK) : await loadInstalled("claude", "@anthropic-ai/claude-agent-sdk");
	} catch {
		sdk = null;
	}
	return sdk;
}

/** How Claude is paid for (E.2): an Anthropic API key, or a Claude login made in a folder of its own. */
const CLAUDE_AUTH = {
	key: "ANTHROPIC_API_KEY",
	keyTitle: "Claude API key",
	login: [
		{ method: "subscription", title: "Claude subscription", sub: "Pro, Max, Team or Enterprise" },
		{ method: "api", title: "Anthropic Console", sub: "Pay as you go with a Console account", api: true },
	],
	folderEnv: ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR"],
};

/** What `list` says of this runtime. */
/** The models the account in this environment (its CLAUDE_CONFIG_DIR, or a key) can use: a session that is never sent a prompt, asked supportedModels. */
export async function claudeModels(): Promise<Json[]> {
	const loaded = await load();
	if (!loaded) return [];
	let closing: () => void = () => undefined;
	const shut = new Promise<void>((resolve) => (closing = resolve));
	const silent = (async function* () {
		await shut;
	})();
	const one = loaded.query({ prompt: silent, options: { settingSources: [], strictMcpConfig: true, mcpServers: {}, tools: [], permissionMode: "default" } });
	void (async () => {
		try {
			for await (const _ of one) {}
		} catch {}
	})();
	try {
		const models = await one.supportedModels?.();
		return (Array.isArray(models) ? models : []).map((model: Json) => ({ id: String(model.value), title: model.value === "default" ? "Default" : String(model.displayName ?? model.value), about: String(model.description ?? ""), effort: Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels : [] }));
	} finally {
		closing();
		try {
			one.close();
		} catch {}
	}
}

export async function claudeListed(): Promise<Json> {
	// ready before it is installed, as every runtime ZimmoCanvas installs for itself is; a stand-in SDK must load
	const ready = process.env.ZIMMO_SIDECAR_SDK ? !!(await load()) : true;
	const why = ready ? `Anthropic's Claude Agent SDK.${process.env.ZIMMO_SIDECAR_SDK || isInstalled("claude", CLAUDE_INSTALL) ? "" : " ZimmoCanvas installs it on first use."}` : "The stand-in Claude Agent SDK did not load.";
	// what the sandbox can confine on this server (3.23), beside the rest it can do
	return { runtime: "claude", title: "Claude", ready, why, models: MODELS, can: { ...CAN, sandbox: confines() }, auth: CLAUDE_AUTH };
}
