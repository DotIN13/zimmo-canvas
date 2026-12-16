// Making an agent (spec 3.10): one question, which runtime. Choosing one makes an agent that is
// ready to talk to, named after its runtime and paid by the account in use there; its model,
// thinking level and account are then changed where the person writes to it, in the composer. The
// same question is asked under the plus of the agents' layer and in the Agents app's window.

import type { Agent } from "../../api/gen/api.ts";
import type { Bridge } from "../shared/app.ts";
import { h } from "../shared/dom.ts";
import { freshAgent, runtimeNote, type Runtime } from "./model.ts";

/** The runtimes as rows to choose from; one that cannot run says why under the pointer. */
export function runtimeRows(runtimes: Runtime[], choose: (runtime: Runtime) => void): HTMLElement[] {
	return runtimes.map((one) => {
		const note = runtimeNote(one);
		return h(
			"button",
			{ class: "z-menu-item", type: "button", role: "menuitem", "data-runtime": one.runtime, disabled: !one.ready, title: one.ready ? "" : (one.why ?? ""), onclick: () => choose(one) },
			h("span", { class: "z-menu-words" }, one.title ?? one.runtime, note ? h("span", { class: "z-muted" }, note) : null),
		);
	});
}

/** Makes the agent, from what the deck has now. */
export async function makeAgent(zimmo: Bridge, runtime: Runtime): Promise<Agent> {
	return zimmo.call("agent.create", freshAgent(runtime, await zimmo.call("agent.list", {})));
}
