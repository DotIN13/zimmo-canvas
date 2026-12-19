// What ZimmoCanvas says of OpenCode before any agent runs: what it can do, the key it takes, and the
// models an account can use.

import type { Json } from "../contract.ts";
import { LEVELS, modelsOf } from "./events.ts";
import { SANDBOX } from "./sandbox.ts";
import { at, request, serverFor, stopServer } from "./server.ts";

/** What this runtime can do beyond turns (E.8). `sandbox` only where the server can be confined. */
export const CAN = {
	// a prompt with delivery "steer" is taken by the running turn at its next step
	steer: "next-step",
	// such a prompt waits in the session's inbox until a run takes it, and can be cancelled there until then
	recall: true,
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

/**
 * The models the account in this environment can use (OpenCode's own providers, or the key in OPENCODE_API_KEY),
 * for `main.ts models`: its server started on its own, asked GET /api/model, and ended. No session, no turn.
 */
export async function opencodeModels(): Promise<Json[]> {
	const cwd = process.cwd();
	const server = await serverFor(cwd, null);
	try {
		// like a session's, the models of a folder still loading come as none: asked again a few times
		let models: Json = null;
		for (let tries = 0; tries < 5; tries++) {
			models = await request(server, "GET", `/api/model?${at(cwd)}`);
			if (Array.isArray(models?.data) && models.data.length) break;
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		const listed = modelsOf(models?.data);
		return listed.length > 1 ? listed : [];
	} finally {
		stopServer();
	}
}
