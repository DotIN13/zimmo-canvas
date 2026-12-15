// Pi's SDK, installed by ZimmoCanvas and loaded once for the process, and one session of it ended.

import type { Json } from "../contract.ts";
import { type Install, load } from "../installs.ts";

/** What ZimmoCanvas installs for this runtime: the SDK, which carries the pi program too. */
export const PI_INSTALL: Install = { npm: ["@earendil-works/pi-coding-agent"] };

// Loaded once for every agent of the process: agents starting at the same time wait on one load.
let sdkLoading: Promise<Json | null> | undefined;
/** Pi's SDK, from ZimmoCanvas's own runtimes folder, or the stand-in the suite names; null when it is not there. */
export function loadSdk(): Promise<Json | null> {
	sdkLoading ??= (async () => {
		try {
			return process.env.ZIMMO_PI_SDK ? await import(process.env.ZIMMO_PI_SDK) : await load<Json>("pi", PI_INSTALL.npm[0]!);
		} catch (error) {
			console.error(`Pi's SDK could not be loaded: ${(error as Error)?.message ?? error}`);
			return null;
		}
	})();
	return sdkLoading;
}

let supportedLoading: Promise<(model: Json) => unknown> | undefined;
/** The levels pi supports for a model, from pi-ai beside the SDK; none when it cannot be read. Read once for every agent. */
export function supportedOf(): Promise<(model: Json) => unknown> {
	supportedLoading ??= (async () => {
		try {
			const ai = (process.env.ZIMMO_PI_SDK ? await import(process.env.ZIMMO_PI_SDK) : await load("pi", "@earendil-works/pi-ai")) as Json;
			if (typeof ai.getSupportedThinkingLevels === "function") return (model: Json) => ai.getSupportedThinkingLevels(model);
		} catch {}
		return () => [];
	})();
	return supportedLoading;
}

/** Ends a session the way pi's own runtime does when it quits: the run aborted, extensions told, the session let go,
 *  and a sign-in token being refreshed written before the end. Never throws: one agent's ending is its own. */
export async function shutdown(session: Json, models: Json): Promise<void> {
	if (session) {
		try {
			await session.abort?.();
		} catch {}
		try {
			const runner = session.extensionRunner;
			if (runner?.hasHandlers?.("session_shutdown")) await runner.emit({ type: "session_shutdown", reason: "quit" });
		} catch (error) {
			console.error(`An extension failed as its session ended: ${(error as Error)?.message ?? error}`);
		}
		try {
			session.dispose?.();
		} catch {}
	}
	try {
		await models?.settleCredentialWrites?.();
	} catch {}
}
