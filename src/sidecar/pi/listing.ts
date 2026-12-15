// What ZimmoCanvas says of Pi before any agent runs: what it can do on this server, the key it takes,
// and the models an account can use.

import type { Json } from "../contract.ts";
import { onPath } from "../sandbox.ts";
import { EFFORTS, KEY_VARIABLE, keyProviderOf, modelsOf } from "./events.ts";
import { piConfines } from "./sandbox.ts";
import { loadSdk, supportedOf } from "./sdk.ts";

/** What this runtime can do beyond turns (E.8), and only what this adapter does. */
const PI_CAN = {
	// a steering message enters after the current assistant step and its tool calls
	steer: "next-step",
	// its prompt templates, skills and extension commands, as a `commands` line
	commands: true,
	// pi compacts by itself, told as `compacted`; /compact as a turn's words still compacts at once.
	// `ready` says "manual" instead for a session whose settings turned compacting by itself off.
	compact: "auto",
	usage: ["tokens", "cost", "context"],
	rewind: true,
	fork: true,
	resume: true,
	models: "listed",
	effort: EFFORTS,
	images: true,
	skills: ["own", "user"],
	mcp: true,
	live: ["model", "effort", "permission"],
	context: false,
	// the reply's words as pi streams them, as `delta` events
	stream: true,
};

/** What this runtime can do on this server: PI_CAN with what its sandbox confines here. */
export function canOf(platform: NodeJS.Platform = process.platform, has: (program: string) => boolean = onPath): Json {
	return { ...PI_CAN, sandbox: piConfines(platform, has) };
}

/** The models offered before an account is asked; the account's own come in `models` at start. "default" is pi's own choice. */
const MODELS = [
	{ id: "default", title: "Default", about: "The model pi on this server picks: its default setting, else the first it can use" },
	{ id: "anthropic/claude-sonnet-5-5", title: "Claude Sonnet 5.5" },
	{ id: "anthropic/claude-haiku-5-5", title: "Claude Haiku 5.5" },
	{ id: "openai/gpt-5.5", title: "GPT-5.5" },
	{ id: "google/gemini-3.5-flash", title: "Gemini 3.5 Flash" },
];

/** What `list` says of this runtime: it runs whenever it is installed or can be, since the core installs it on first use. */
export async function piListed(): Promise<Json> {
	return {
		runtime: "pi",
		title: "Pi",
		ready: true,
		why: "Pi, the minimal coding agent, on any model provider: its own sign-in on this server, a provider key in the environment, or an API key added here.",
		models: MODELS,
		can: canOf(),
		auth: { key: KEY_VARIABLE, keyTitle: "Any provider API key" },
	};
}

/**
 * The models the account in this environment can use (pi's own sign-ins and provider keys, with an account's key
 * laid over its own provider as an agent's is), for `main.ts models`: pi's model registry, asked with no session.
 */
export async function piModels(): Promise<Json[]> {
	const loaded = await loadSdk();
	if (!loaded) return [];
	const models = await loaded.ModelRuntime.create();
	const key = process.env[KEY_VARIABLE];
	if (key) {
		const settings = loaded.SettingsManager?.create?.(process.cwd(), loaded.getAgentDir());
		const provider = keyProviderOf(key, settings?.getDefaultProvider?.());
		if (provider) await models.setRuntimeApiKey(provider, key);
	}
	const available = [...(await models.getAvailable())];
	return available.length ? modelsOf(available, await supportedOf()) : [];
}
