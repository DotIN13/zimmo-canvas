// An agent's one task, told as a story (spec 3.7, E.4): what was asked, the steps as a bar and as a
// list, each with what came of it, the one in hand with why it is done, and what the work made.
// The narrator writes it from what the agent does; this only draws it, its pictures first. The whole
// report, and every other agent's, is the Progress app's.

import { Check, Circle, CircleX, LoaderCircle } from "lucide";
import type { Agent, Picture, Step, Story } from "../../api/gen/api.ts";
import type { Thing } from "./made.ts";
import { stepNumber, stepTone, stepWords, taskTitle } from "../../apps/progress/story.ts";
import { h, icon, type Child } from "../../apps/shared/dom.ts";
import { ago } from "../../apps/shared/time.ts";

type Tone = ReturnType<typeof stepTone>;
const STEP_ICON = { held: Check, failed: CircleX, now: LoaderCircle, todo: Circle } as const;

/** The steps as a bar, one piece each: done, in hand, to do, or failed. */
export function stepsBar(story: Pick<Story, "steps" | "current">): Child {
	if (!story.steps.length) return null;
	return h("div", { class: "z-steps-bar", role: "img", "aria-label": stepWords({ ...story, status: "working" }) }, story.steps.map((step) => h("span", { class: "z-steps-piece", "data-tone": stepTone(step, step.id === story.current) })));
}

/** What a step says under its title: what came of it once done, else why it is done. */
const stepSays = (step: Step, tone: Tone): string | undefined => (tone === "held" || tone === "failed" ? step.result : tone === "now" ? (step.goal ?? step.method) : undefined);

/** "Step 3 of 5: Running every test", for where there is room for one line. */
export function stepLine(story: Pick<Story, "steps" | "current" | "status">): string {
	const at = stepNumber(story);
	const step = story.steps[at - 1];
	return step && story.status !== "done" ? `${stepWords(story)}: ${step.title}` : stepWords(story);
}

/** The last steps of a long task are what a chat has room for; the Progress app has them all. */
const LAST = 6;

/**
 * The story of an agent's task; with none, what will be told here, or that what it was asked has no
 * report. `open` follows what the work made. `draw` draws its pictures: without one it is told in words.
 * `made` draws the list of what it made: without one it is their names.
 */
export function taskStory(agent: Pick<Agent, "name" | "work"> | undefined, story: Story | undefined, titleOf: (url: string) => string, open: (url: string) => void, draw?: (picture: Picture | null | undefined) => HTMLElement | null, made?: (things: Thing[]) => HTMLElement | null): HTMLElement {
	if (!story && agent?.work?.asked.trim()) {
		const over = agent.work.status === "done";
		return h(
			"div",
			{ class: "z-story z-story-none" },
			h("b", null, over ? "No report on this" : "No report yet"),
			h("p", { class: "z-story-asked z-muted" }, `You asked: ${agent.work.asked}`),
			h("p", { class: "z-muted" }, over ? "The narrator reports on work with something to tell. What was said is in the chat." : "The narrator tells the work here, step by step, once there is something to tell."),
		);
	}
	if (!story) {
		return h("div", { class: "z-story z-story-none" }, h("b", null, "No task yet"), h("p", { class: "z-muted" }, `What ${agent?.name ?? "the agent"} is asked next is told here, step by step, as it works.`));
	}
	const started = (story as { started?: number }).started;
	const title = taskTitle(story);
	const earlier = Math.max(0, story.steps.length - LAST);
	const steps = story.steps.slice(earlier);
	const hero = draw?.(story.hero);
	return h(
		"div",
		{ class: "z-story", "data-status": story.status },
		h("h3", { class: "z-story-title" }, title),
		story.task && story.task.trim() !== title && h("p", { class: "z-story-asked z-muted" }, `You asked${started ? ` ${ago(started)}` : ""}: ${story.task}`),
		story.finding && story.finding.trim() !== title && h("p", { class: "z-story-finding" }, story.finding),
		hero,
		stepsBar(story),
		earlier > 0 && h("p", { class: "z-muted z-story-plan" }, `${earlier} earlier ${earlier === 1 ? "step is" : "steps are"} in Progress.`),
		story.steps.length
			? h(
					"ol",
					{ class: "z-story-steps" },
					steps.map((step) => {
						const tone = stepTone(step, step.id === story.current && story.status === "working");
						const says = stepSays(step, tone);
						return h("li", { class: "z-story-step", "data-tone": tone }, h("span", { class: "z-story-mark" }, icon(STEP_ICON[tone], 15)), h("div", { class: "z-story-words" }, h("b", null, step.title), says && h("span", { class: "z-story-says" }, says), draw?.(step.picture)));
					}),
				)
			: h("p", { class: "z-muted z-story-plan" }, story.status === "working" ? "Its steps show here once it has a plan." : "It stated no steps."),
		story.made?.length
			? [h("h4", { class: "z-story-label" }, "Made so far"), made?.(story.made) ?? story.made.map((one) => h("button", { class: "z-link", type: "button", onclick: () => open(one.url) }, one.title ?? titleOf(one.url)))]
			: null,
	);
}
