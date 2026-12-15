// Doing what the person asked for and saying so when it fails, for the parts of the agent kit
// that need what the call answered.

import { said } from "../../apps/shared/app.ts";
import { notice } from "../../apps/shared/panels.ts";

/** What the call answered; undefined when it failed, and the person was told why. */
export async function tried<T>(doing: Promise<T>): Promise<T | undefined> {
	try {
		return await doing;
	} catch (error) {
		notice(said(error), true);
		return undefined;
	}
}
