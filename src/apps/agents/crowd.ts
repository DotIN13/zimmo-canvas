// Which agents float on the canvas when there are more than fit (spec 3.6). Faces are for the few
// that matter now: whoever needs the person, whoever is kept on screen, whoever is at work. The
// rest are one press away in the list of every agent (roster.ts), which is put in the same groups.
// Only choosing is here, so it can be tried without a page (crowd.test.ts).

import type { Agent, Story } from "../../api/gen/api.ts";
import { workOf, type Ring, type RingState } from "../../kit/agents/ring.ts";
import { questionOf } from "../progress/story.ts";
import { ago } from "../shared/time.ts";

/** How an agent is, as the list groups it, in the order the groups are read. */
export type Group = "needs" | "working" | "finished" | "rest";
export const GROUPS: { group: Group; label: string }[] = [
	{ group: "needs", label: "Needs you" },
	{ group: "working", label: "Working" },
	{ group: "finished", label: "Finished" },
	{ group: "rest", label: "At rest" },
];

const GROUP_OF: Record<RingState, Group> = { asking: "needs", failed: "needs", working: "working", planning: "working", finished: "finished", stopped: "rest", none: "rest" };
export const groupOf = (state: RingState): Group => GROUP_OF[state];

/** One agent, as far as choosing goes. */
export interface Standing {
	id: string;
	state: RingState;
	/** Its chat is open: it stands whatever else happens. */
	open?: boolean;
	/** The person keeps it on screen, or spoke to it last. */
	kept?: boolean;
}

/** Who comes first when there are not seats for all. */
function rank({ state, open, kept }: Standing): number {
	if (open) return 0;
	const group = groupOf(state);
	if (group === "needs") return 1;
	if (kept) return 2;
	if (group === "working") return 3;
	if (group === "finished") return 4;
	return state === "stopped" ? 5 : 6;
}

/**
 * The agents whose faces stand in the row, which has `seats` places. With a seat for everyone,
 * everyone stands. With fewer, an agent at rest has no face unless it is kept, and among equals one
 * already standing (`before`) keeps its seat, so the row does not shuffle as a hundred agents go
 * about their work. The answer is a set: where each stands in the row is the order they were made.
 */
export function seated(agents: Standing[], seats: number, before: ReadonlySet<string>): Set<string> {
	if (agents.length <= seats) return new Set(agents.map((agent) => agent.id));
	const wanting = agents.map((agent, at) => ({ id: agent.id, at, rank: rank(agent), new: before.has(agent.id) ? 0 : 1 })).filter((one) => one.rank < 6);
	wanting.sort((a, b) => a.rank - b.rank || a.new - b.new || a.at - b.at);
	return new Set(wanting.slice(0, Math.max(0, seats)).map((one) => one.id));
}

/** What the agents out of sight amount to, for the mark on the button that opens the list: the ones that need the person, else the ones with something finished to read. */
export function unseen(states: RingState[]): { group: "needs" | "finished"; count: number } | null {
	for (const group of ["needs", "finished"] as const) {
		const count = states.filter((state) => groupOf(state) === group).length;
		if (count > 0) return { group, count };
	}
	return null;
}

/** An agent's line in the list: what it asks, what it does now, what it found, or what it did last. */
export function lineOf(agent: Pick<Agent, "brief" | "line" | "work">, story: Story | undefined, ring: Ring): string {
	const title = workOf(agent, story)?.title ?? "";
	switch (ring.state) {
		case "asking":
			return (story && questionOf(story)?.text) || agent.line || "Asks a question";
		case "failed":
			return agent.line ? `Failed: ${agent.line}` : "Its turn did not end";
		case "working":
		case "planning":
			return title || agent.line || "Working on what you asked";
		case "finished":
			return story?.finding?.trim() || title || "Finished what you asked";
		case "stopped":
			return title ? `Stopped: ${title}` : "Stopped by you";
		default:
			return title ? `Last: ${title}` : agent.brief || "Nothing asked of it yet";
	}
}

/** The few words at the end of its row: how far it is, or how long ago it ended. */
export function endOf(agent: Pick<Agent, "work">, story: Story | undefined, ring: Ring): string {
	if (ring.state === "working") return `${ring.done} of ${ring.steps}`;
	const ended = ring.state === "finished" || ring.state === "none" ? workOf(agent, story)?.updated : undefined;
	return ended ? ago(ended) : "";
}

/** Whether an agent is one of those looked for: every word typed is in its name, its brief or its line. */
export function matches(agent: Pick<Agent, "name" | "brief">, line: string, query: string): boolean {
	const words = `${agent.name} ${agent.brief ?? ""} ${line}`.toLowerCase();
	return query.toLowerCase().split(/\s+/).every((word) => words.includes(word));
}
