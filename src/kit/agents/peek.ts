// What an agent is doing now, shown when the pointer rests on its face (spec 3.6): who, its task,
// the steps as a bar, the step in hand and the one thing running this second. A question can be
// answered right here; a face with no task says what it did last. One press away from here: the
// agent's chat (press the face) and its task in the Progress app.

import { ListChecks } from "lucide";
import type { Agent, Story } from "../../api/gen/api.ts";
import { coverOf, questionOf, took } from "../../apps/progress/story.ts";
import { h, icon, type Child } from "../../apps/shared/dom.ts";
import { ago } from "../../apps/shared/time.ts";
import { ringWords, workOf, type Ring } from "./ring.ts";
import { stepLine, stepsBar } from "./story.ts";

/** A question an agent waits on, with the answers it offers. */
export interface OpenAsk {
	ask: string;
	question: string;
	choices: string[];
}

export interface PeekDoes {
	/** Answers the question the agent waits on. */
	answer(ask: string, value: string): void;
	/** Opens the Progress app on this agent's task. */
	progress(): void;
}

/** The chip beside the name: the ring in words, with how long the task has taken while it works. */
function chipWords(ring: Ring, work: ReturnType<typeof workOf>): string {
	if (ring.state === "working" || ring.state === "planning") {
		const long = work?.status === "working" ? took({ started: work.started, updated: Date.now() }) : "";
		return long ? `Working, ${long}` : "Working";
	}
	return ring.state === "stopped" ? "Stopped" : ringWords(ring).replace(/,.*$/, "");
}

/** The peek of one agent. `asked` is its open question with its answers, once read; `touch` drops the hints a pointer needs. */
export function peek(agent: Agent, story: Story | undefined, ring: Ring, asked: OpenAsk | undefined, does: PeekDoes, hints = true): HTMLElement {
	const work = workOf(agent, story);
	const title = work?.title ?? "";
	const question = asked?.question ?? (story ? questionOf(story)?.text : undefined);
	let body: Child;
	let hint = "Click to talk. Drag to move.";
	if (ring.state === "asking") {
		body = [
			title && h("p", { class: "z-peek-task z-muted" }, title),
			h("b", { class: "z-peek-question" }, question ?? "Asks a question"),
			asked && h("div", { class: "z-peek-answers" }, asked.choices.map((choice, at) => h("button", { class: `z-button z-button-small${at === 0 ? " z-button-primary" : ""}`, type: "button", onclick: () => does.answer(asked.ask, choice) }, choice))),
		];
		hint = "Answer here, or click the face to say more.";
	} else if (ring.state === "working" || ring.state === "planning") {
		body = [
			h("b", { class: "z-peek-task" }, title || "Working on what you asked"),
			story?.status === "working" && stepsBar(story),
			story?.status === "working" && story.steps.length > 0 && h("p", { class: "z-peek-step z-muted" }, stepLine(story)),
			agent.line && h("p", { class: "z-peek-now" }, h("span", { class: "z-spinner" }), h("span", null, `Now: ${agent.line}`)),
		];
	} else if (ring.state === "failed") {
		body = [title && h("p", { class: "z-peek-task z-muted" }, title), h("b", { class: "z-peek-bad" }, `Failed: ${agent.line || "its turn did not end"}`)];
		hint = "Click to see what happened.";
	} else if (ring.state === "stopped") {
		body = [h("b", { class: "z-peek-task" }, title || "Stopped by you"), story && stepsBar(story), story && story.steps.length > 0 && h("p", { class: "z-peek-step z-muted" }, `Stopped at ${stepLine(story).toLowerCase()}`)];
		hint = "Click to tell it to go on.";
	} else if (ring.state === "finished") {
		body = [h("b", { class: "z-peek-task" }, title || "Finished what you asked"), story?.finding && story.finding.trim() !== title && h("p", { class: "z-peek-step" }, story.finding)];
		hint = "Click to read what it did.";
	} else {
		body = h("p", { class: "z-peek-step z-muted" }, title ? `Last: ${title}${work?.updated ? `, ${ago(work.updated)}` : ""}` : agent.brief || "Nothing asked of it yet");
		hint = "Click to give it a task.";
	}
	return h(
		"div",
		{ class: "z-glass z-peek", "data-state": ring.state, role: "status" },
		h("div", { class: "z-peek-head" }, h("strong", null, agent.name), h("span", { class: "z-peek-chip", "data-state": ring.state }, chipWords(ring, work))),
		ring.state !== "asking" && story && coverOf(story) && h("img", { class: "z-peek-cover", src: coverOf(story), alt: "", loading: "lazy" }),
		body,
		story && h("button", { class: "z-peek-progress", type: "button", onclick: does.progress }, icon(ListChecks, 13), "Open in Progress"),
		hints && h("p", { class: "z-peek-hint" }, hint),
	);
}
