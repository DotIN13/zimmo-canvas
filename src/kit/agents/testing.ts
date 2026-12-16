// What the tests of the agent kit share: a deck with agents in it that answers the kit's calls,
// and a bridge on it. Not part of the page: only `*.test.ts` files import it.

import type { Agent, Json, Story } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";
import { fakeBridges, fakeCore } from "../../bridge/testing.ts";
import type { Said } from "./made.ts";

export function agent(id: string, fields: Partial<Agent> = {}): Agent {
	return { id, name: id.charAt(0).toUpperCase() + id.slice(1), status: "idle", runtime: "echo", created: 1, ...fields } as Agent;
}

export function story(id: string, by: string, fields: Partial<Story> = {}): Story {
	return { id, agent: `#agent/${by}`, task: "Tidy the plan", status: "working", steps: [], ...fields } as Story;
}

let seq = 0;
/** One event of a conversation, as agent.events answers it. */
export function said(kind: string, data: Record<string, unknown> = {}, fields: Partial<Said> = {}): Said {
	seq += 1;
	return { seq, turn: "t1", time: seq, kind, author: kind === "message" && fields.author === undefined ? "agent" : (fields.author ?? "agent"), data, ...fields } as Said;
}

/** A deck for the kit's tests: its agents, their tasks and their conversations can be changed, and the core's events told, as a test goes. */
export function deck(start: { agents?: Agent[]; stories?: Story[]; events?: Record<string, Said[]>; answers?: Record<string, (args: never) => unknown> } = {}) {
	const held = { agents: start.agents ?? [], stories: start.stories ?? [], events: start.events ?? {} };
	const core = fakeCore({
		"agent.list": () => held.agents,
		"progress.read": () => held.stories,
		"canvas.list": () => [{ name: "plans", title: "Plans" }],
		"card.list": () => [],
		"app.list": () => [{ name: "notes", title: "Notes" }],
		"agent.events": (args: { agent: string }) => held.events[args.agent] ?? [],
		"settings.read": () => ({ deck: { folder: "/deck" } }),
		"models.list": () => [],
		"runtime.list": () => [],
		"agent.commands": () => [],
		"agent.send": () => null,
		...start.answers,
	});
	const zimmo: Bridge = fakeBridges().make("#app/notes", { width: 800, height: 600 }, core.deps, {}).bridge;
	return {
		held,
		core,
		zimmo,
		/** The core says an agent changed. */
		changed(next: Agent) {
			held.agents = held.agents.map((one) => (one.id === next.id ? next : one));
			core.tell("agent.changed", { agent: next } as unknown as Json);
		},
		/** The core says something more of a conversation. */
		hears(agentId: string, event: Said) {
			core.tell("agent.event", { agent: agentId, event } as unknown as Json);
		},
	};
}

/** Lets what was started settle: calls answered, listeners told. */
export async function settled(times = 12): Promise<void> {
	for (let index = 0; index < times; index++) await Promise.resolve();
}
