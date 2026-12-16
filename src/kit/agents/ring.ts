// What an agent's face says before it is touched (spec 3.6): the line round it and the dot on it.
// One of seven states, read from the agent's status and its work; how far the line goes is the steps done
// out of the steps planned. Its work is the narrator's report of its task, and where there is no
// report, what the agent was asked, as its record says it. Nothing here touches the page.

import type { Agent, Story, Work } from "../../api/gen/api.ts";
import { taskTitle } from "../../apps/progress/story.ts";
import rules from "../../../rules/agents.json";

/** What a face says: no task, at work with a plan, at work before a plan, asking, finished and not yet read, failed, stopped by the person. */
export type RingState = "none" | "working" | "planning" | "asking" | "finished" | "failed" | "stopped";

export interface Ring {
	state: RingState;
	/** How far round the ring is drawn, 0 to 1. */
	share: number;
	/** Steps done, and steps planned; both 0 before a plan. */
	done: number;
	steps: number;
}

/** What an agent is on or did last, reported or not: its task by its title, else the words it was asked. */
export function workOf(agent: Pick<Agent, "work">, story: Story | undefined): (Omit<Work, "asked"> & { title: string }) | undefined {
	if (story) return { id: story.id, title: taskTitle(story), status: story.status, started: story.started, updated: story.updated };
	const { work } = agent;
	return work && { id: work.id, title: work.asked.trim(), status: work.status, started: work.started, updated: work.updated };
}

/** How far a task has got: its steps done out of its steps planned; done with no steps is whole. */
export function progressOf(story: Pick<Story, "status" | "steps"> | undefined): number {
	if (!story || story.steps.length === 0) return story?.status === "done" ? 1 : 0;
	return story.steps.filter((step) => step.status === "done").length / story.steps.length;
}

/**
 * The ring of one agent. `read` is the id of the last finished work whose chat the person opened:
 * finished work keeps its dot until then.
 */
export function ringOf(agent: Pick<Agent, "status" | "work"> & { helpers?: unknown[] }, story: Pick<Story, "id" | "status" | "steps"> | undefined, read?: string): Ring {
	const steps = story?.steps.length ?? 0;
	const done = story?.steps.filter((step) => step.status === "done").length ?? 0;
	const counted = { done, steps };
	if (agent.status === "failed") return { state: "failed", share: 1, ...counted };
	// it keeps the line it had, as far as it got
	if (agent.status === "asking") return { state: "asking", share: story?.status === "done" ? 0 : progressOf(story), ...counted };
	if (agent.status === "stopped") return { state: "stopped", share: Math.max(rules.ring.least, progressOf(story)), ...counted };
	// resting itself with helpers still at work is at work
	if (agent.status === "working" || (agent.helpers?.length ?? 0) > 0) {
		const planned = story?.status === "working" && steps > 0;
		return planned ? { state: "working", share: Math.max(rules.ring.least, done / steps), ...counted } : { state: "planning", share: rules.ring.planning, done: 0, steps: 0 };
	}
	const last = story ?? agent.work;
	if (last?.status === "done" && last.id !== read) return { state: "finished", share: 1, ...counted };
	return { state: "none", share: 0, ...counted };
}

/** A ring in a few words, for a title and a screen reader: "Working, 2 of 5", "Asks you". */
export function ringWords(ring: Ring): string {
	const counted = ring.steps > 0 ? `, ${ring.done} of ${ring.steps}` : "";
	return { none: "No task", working: `Working${counted}`, planning: "Working", asking: "Asks you", finished: "Finished", failed: "Failed", stopped: `Stopped${counted}` }[ring.state];
}

/** What an agent is doing, in a word, where there is room for no more. */
export function statusWord(status: Agent["status"]): string {
	return { idle: "Idle", working: "Working", asking: "Asks a question", stopped: "Stopped", failed: "Failed" }[status] ?? status;
}
