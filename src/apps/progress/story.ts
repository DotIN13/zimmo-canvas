// Reading a task and its report (spec E.4): who told it, how far it has got, where it stands, the
// group and line it gets in the list of tasks, and which task an open window should show. No page
// in it.

import type { Agent, Step, Story } from "../../api/gen/api.ts";
import { ago } from "../shared/time.ts";

/** Who told a story last, as the story itself says (`by`); one from before stories said so is the narrator's. */
export const toldBy = (story: Pick<Story, "by">): "agent" | "narrator" | "person" => story.by ?? "narrator";

export const TOLD_BY = {
	agent: "The agent's own plan",
	narrator: "Told by the narrator",
	person: "Told by you",
} as const;

/** How far the work has got, 0 to 1: the steps done out of the steps there are; a finished story is 1. */
export function fraction(story: Pick<Story, "steps" | "status">): number {
	if (story.status === "done") return 1;
	if (!story.steps.length) return 0;
	return story.steps.filter((step) => step.status === "done").length / story.steps.length;
}

/** Where the work stands, in a word or two, and the tone it is shown in. */
export function standing(story: Pick<Story, "status" | "question">, agent?: Pick<Agent, "status">): { words: string; tone: "work" | "done" | "stuck" | "ask" } {
	if (story.question || agent?.status === "asking") return { words: "Asks a question", tone: "ask" };
	if (agent?.status === "failed") return { words: "Failed", tone: "stuck" };
	if (story.status === "stuck") return { words: "Stuck", tone: "stuck" };
	if (story.status === "done") return { words: "Done", tone: "done" };
	if (story.status === "dropped") return { words: "Dropped", tone: "done" };
	if (agent?.status === "stopped") return { words: "Stopped", tone: "stuck" };
	return { words: "Working", tone: "work" };
}

/** How one step is shown: done and held, done and failed, the one in hand, or still to do. */
export function stepTone(step: Pick<Step, "status" | "verdict">, current: boolean): "held" | "failed" | "now" | "todo" {
	if (step.verdict === "failed") return "failed";
	if (step.status === "done") return "held";
	return step.status === "active" || current ? "now" : "todo";
}

/** Which step is in hand, counted from one: the current one, else the first not done; 0 when there are no steps. */
export function stepNumber(story: Pick<Story, "steps" | "current">): number {
	const current = story.steps.findIndex((step) => step.id === story.current);
	const active = current >= 0 ? current : story.steps.findIndex((step) => step.status !== "done");
	return story.steps.length ? (active >= 0 ? active : story.steps.length - 1) + 1 : 0;
}

/** "Step 3 of 5", or what stands in for it when there are no steps or the work is over. */
export function stepWords(story: Pick<Story, "steps" | "current" | "status">): string {
	const steps = story.steps.length;
	if (!steps) return "No steps yet";
	if (story.status === "done") return `${steps} of ${steps} ${steps === 1 ? "step" : "steps"} done`;
	return `Step ${stepNumber(story)} of ${steps}`;
}

/**
 * The line a story gets in the list of every agent's work. How the work connects comes first
 * ("Waits on Ada"), then what stops it, then where it is: "Step 3 of 5", "Done 1 h ago".
 */
export function listLine(story: Story, agent: Pick<Agent, "status"> | undefined, agents: Pick<Agent, "id" | "name">[], now: number = Date.now()): string {
	const stand = standing(story, agent);
	if (stand.tone === "ask" || stand.tone === "stuck") return stand.words;
	if (stand.tone === "done") return story.updated ? `${stand.words} ${ago(story.updated, now)}` : stand.words;
	const relation = story.relations?.[0];
	if (relation) return relationWords(relation, agents);
	return story.steps.length ? stepWords(story) : "Working";
}

/** How one story connects to another agent's, as a sentence starts: "Waits on Ada". */
export function relationWords(relation: { agent: string; relation: string }, agents: Pick<Agent, "id" | "name">[]): string {
	const name = agents.find((agent) => `#agent/${agent.id}` === relation.agent)?.name ?? "an agent that is gone";
	const words = relation.relation.trim() || "connects to";
	return `${words.charAt(0).toUpperCase()}${words.slice(1)} ${name}`;
}

/** Which group a task is listed under: what needs the person, what is at work, what is over. */
export function groupOf(task: Pick<Story, "status" | "question">, lead?: Pick<Agent, "status">): "needs" | "working" | "done" {
	const stand = standing(task, lead);
	if (stand.tone === "ask" || stand.tone === "stuck") return "needs";
	return stand.tone === "done" ? "done" : "working";
}

/** The task a window shows: the one asked for, else the newest of the agent asked for, else one that needs the person or is at work, else the newest. */
export function chosenTask(tasks: Story[], wantedTask: string, wantedAgent = ""): Story | undefined {
	const newest = [...tasks].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
	return (
		tasks.find((task) => task.id === wantedTask) ??
		(wantedAgent ? newest.find((task) => task.agent === wantedAgent) ?? newest.find((task) => task.agents?.includes(wantedAgent)) : undefined) ??
		newest.find((task) => task.question || task.status === "stuck") ??
		newest.find((task) => task.status === "working") ??
		newest[0]
	);
}

/** How long the work has taken, in a few words. */
export function took(task: Pick<Story, "started" | "updated">): string {
	if (task.started == null || task.updated == null) return "";
	const minutes = Math.round((task.updated - task.started) / 60_000);
	if (minutes < 1) return "under a minute";
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.floor(minutes / 60);
	return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

/** How a task's work looks, for where one small picture stands for it: the task's own, else its newest step's, else the last thing made. */
export function coverOf(story: Pick<Story, "hero" | "steps" | "made">): string {
	type Kept = { still?: string; after?: Kept; items?: Kept[] } | null | undefined;
	const still = (picture: Kept): string => picture?.still ?? picture?.after?.still ?? picture?.items?.findLast((one) => one?.still)?.still ?? "";
	return still(story.hero as Kept) || [...story.steps].reverse().map((step) => still(step.picture as Kept)).find(Boolean) || (story.made?.findLast((one) => one.still)?.still ?? "");
}

/** A task's name: its title (what it is for), else its finding, else what was asked. */
export function taskTitle(story: Pick<Story, "title" | "finding" | "task">): string {
	return story.title?.trim() || story.finding?.trim() || story.task?.trim() || "No task named";
}

/** A question as a story holds it: its words and the id to answer it by. */
export function questionOf(story: Pick<Story, "question">): { text: string; ask: string } | undefined {
	// the narrator may write a question as plain words, with no ask behind it: answered as a message
	if (typeof story.question === "string") return story.question.trim() ? { text: story.question.trim(), ask: "" } : undefined;
	const question = story.question as { text?: unknown; ask?: unknown } | null | undefined;
	if (!question || typeof question.text !== "string" || !question.text) return undefined;
	return { text: question.text, ask: typeof question.ask === "string" ? question.ask : "" };
}
