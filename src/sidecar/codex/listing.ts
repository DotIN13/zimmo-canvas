// What ZimmoCanvas says of Codex before any agent runs: what it can do, what the server can confine,
// the keys and sign-ins it takes, and the models an account can use.

import type { Json, PlanLimits } from "../contract.ts";
import type { Confines } from "../sandbox.ts";
import { open, type Peer, quit } from "./app-server.ts";
import { EFFORTS, limitsOf, modelsOf } from "./events.ts";
import { FOLDER_ENV, LOGINS } from "./login.ts";
import { KEY } from "./options.ts";

/** What this runtime can do beyond turns (E.8); the sandbox is added by what the server can confine. */
export const CAN = {
	steer: "next-step",
	// /compact, /review and the agent's skills (commandsOf)
	commands: true,
	// /compact on asking; Codex still compacts by itself near the end of its window, and the page is told either way
	compact: "manual",
	usage: ["tokens", "cost", "context", "limits"],
	rewind: true,
	fork: true,
	resume: true,
	models: "listed",
	effort: EFFORTS,
	images: true,
	// ZimmoCanvas's own skills, as an extra skill root; the person's own Codex skills only when allowed (skillsConfigOf)
	skills: ["own", "user"],
	mcp: true,
	// the running turn takes a new model or thinking level at its next step (turn/settings/update), and turn/start
	// carries them for the turns after; a permission Codex takes only at a turn's start, so it is not live
	live: ["model", "effort"],
	// sub-agents in threads of their own, followed past the turn that started them
	helpers: true,
	// the model's plan (turn/plan/updated) as the turn's to-do list
	todo: true,
	// the reply as it is written (item/agentMessage/delta)
	stream: true,
};

/** The models offered before an account is asked; the session lists the real ones (model/list). */
const MODELS = [
	{ id: "default", title: "Default" },
	{ id: "gpt-6.3-astra", title: "GPT-6.3-Astra", effort: ["low", "medium", "high", "xhigh", "max"] },
	{ id: "gpt-6.2-sol", title: "GPT-6.2-Sol", effort: ["low", "medium", "high", "xhigh", "max"] },
];

/** What the server can confine with Codex's sandbox (`can.sandbox`, E.8). */
export function confinesOf(platform: NodeJS.Platform = process.platform): Confines {
	// checked on macOS: a home file unreadable, a read folder unwritable, the deck and /tmp writable (Seatbelt)
	if (platform === "darwin") return { files: true, commands: "all" };
	if (platform === "linux") return { files: true, commands: "all", why: "Codex confines commands with its own Linux sandbox (Landlock and bubblewrap)." };
	return { files: false, commands: "none", why: "Codex's sandbox on Windows has not been checked against ZimmoCanvas's folder rules, so a sandboxed Codex agent is not started here." };
}

/** What `list` says of Codex: it can run wherever ZimmoCanvas can install it, which it does on first use. */
export async function codexListed(): Promise<Json> {
	return {
		runtime: "codex",
		title: "Codex",
		ready: true,
		models: MODELS,
		can: { ...CAN, sandbox: confinesOf() },
		auth: { key: KEY, keyTitle: "OpenAI API key", login: LOGINS, folderEnv: FOLDER_ENV },
	};
}

/** Asks Codex something as the account in this environment (its CODEX_HOME, or a key), from an app-server of its own, with no turn. */
async function silently<T>(ask: (peer: Peer) => Promise<T>): Promise<T> {
	const peer = open({ ...process.env }, async () => null, () => undefined, () => undefined);
	try {
		await peer.call("initialize", { clientInfo: { name: "zimmocanvas", title: "ZimmoCanvas", version: "0.1.0" }, capabilities: { experimentalApi: true } });
		peer.notify("initialized");
		return await ask(peer);
	} finally {
		quit(peer);
	}
}

/** The models the account in this environment can use. */
export async function codexModels(): Promise<Json[]> {
	const listed = await silently((peer) => peer.call("model/list", { limit: 100 }));
	const models = modelsOf(listed?.data);
	return models.length ? [{ id: "default", title: "Default" }, ...models] : [];
}

/** How far the plan of the account in this environment is used. */
export async function codexLimits(): Promise<PlanLimits> {
	const said = await silently((peer) => peer.call("account/rateLimits/read"));
	if (!said?.rateLimits) throw new Error("Codex did not say how much of the plan is used");
	const { planType, limitId } = said.rateLimits;
	// a model with limits of its own has them beside the plan's, under a name
	const named = Object.entries((said.rateLimitsByLimitId ?? {}) as Record<string, Json>).filter(([id, one]) => id !== limitId && one?.limitName);
	return {
		plan: typeof planType === "string" ? planType : null,
		limits: [...limitsOf(said.rateLimits), ...named.flatMap(([id, one]) => limitsOf(one).map((limit) => ({ ...limit, window: `${limit.window}_${id}`, title: String(one.limitName) })))],
	};
}
