// The Progress app (spec 3.7): every agent's work in a list, the chosen story beside it. It is
// told which agent to show through its own state (`agent`, an #agent/ URL), and it stays current
// by reading the stories again every 1.5 seconds while it is awake.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./progress.css";

import { Activity, ArrowUpRight, Circle, CircleCheck, CircleHelp, CircleX, Feather, Loader, MessageCircle, Pin, ScrollText, Square } from "lucide";
import type { Agent, AgentEvent, Step, Story } from "../../api/gen/api.ts";
import { useAccent } from "../shared/accent.ts";
import { agentId, openUrl, said, startApp, stateText } from "../shared/app.ts";
import { button, ICON } from "../shared/controls.ts";
import { h, icon, part, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { attempt, notice } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList } from "../shared/rows.ts";
import { ago, moment } from "../shared/time.ts";
import { progressCardHtml, progressCardName } from "./card.ts";
import { chosenStory, listLine, questionOf, relationWords, standing, stepTone, stepWords, TOLD_BY, toldBy } from "./story.ts";

const accent = useAccent("progress");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;
const rows = h("div", { class: "p-rows" });
const side = h("nav", { class: "a-side p-side", "aria-label": "Every agent's work" }, h("div", { class: "a-side-head" }, "Every agent's work"), rows);
const page = h("div", { class: "a-page" });
const foot = h("div", { class: "a-foot" });
const main = h("main", { class: "a-main" }, page, foot);
root.append(h("div", { class: "a-split p-split" }, side, main));

let stories: Story[] = [];
let agents: Agent[] = [];
/** The choices of the question in hand, by its ask id: read from the agent's own events, where the story does not carry them. */
const choices = new Map<string, string[]>();
/** The steps the person opened or closed, by story and step; the step in hand is open unless closed. */
const opened = new Map<string, boolean>();
/** True once the person asked to answer a question in their own words. */
let writing = false;
let failure = "";

const agentOf = (story: Story) => agents.find((agent) => `#agent/${agent.id}` === story.agent);
const STEP_ICON = { held: CircleCheck, failed: CircleX, now: Loader, todo: Circle } as const;

const showRows = glideList(rows);

function stepRow(story: Story, step: Step, busy: boolean): HTMLElement {
	const tone = stepTone(step, step.id === story.current);
	const key = `${story.agent} ${step.id}`;
	const lines: [string, string | undefined][] = [
		["Goal", step.goal],
		["How", step.method],
		[tone === "held" || tone === "failed" ? "Result" : "So far", step.result],
		["Hoped", step.result ? undefined : step.expect],
	];
	const any = lines.some(([, words]) => words);
	const open = opened.get(key) ?? tone === "now";
	return h(
		"li",
		{ class: `p-step p-${tone}`, "aria-current": tone === "now" ? "step" : null },
		h(
			"button",
			{ class: "p-step-head", type: "button", disabled: !any, "aria-expanded": any ? String(open) : null, onclick: () => (opened.set(key, !open), draw()) },
			h("span", { class: `p-step-icon ${tone === "now" && busy ? "p-turning" : ""}` }, icon(STEP_ICON[tone], ICON.row)),
			h("span", { class: "p-step-title" }, step.title),
			step.verdict === "failed" && h("span", { class: "z-chip z-chip-bad" }, "Did not hold"),
		),
		any && open && h("dl", { class: "p-step-lines" }, lines.map(([label, words]) => words && [h("dt", null, label), h("dd", null, words)])),
	);
}

// kept in place as it changes, which is often while the agent works: its status line, the time
// since, the narrator's steps. Drawn afresh, its face would blink and its spinning step start over.
const drawPage = part(page, (shown: { story: Story | undefined; agent: Agent | undefined; choices: string[]; fresh: string; failure: string; anyAgents: boolean; opened: [string, boolean][]; writing: boolean }): Child => {
	if (shown.failure) return h("div", { class: "a-empty" }, h("b", null, "The stories could not be read"), shown.failure);
	const story = shown.story;
	if (!story) {
		return h(
			"div",
			{ class: "a-empty" },
			h("span", { class: "a-mark" }, icon(Activity, 22)),
			h("b", null, "No agent has a story yet"),
			"When an agent starts a task, its steps and what it makes show here.",
			button(shown.anyAgents ? "Talk to an agent" : "Open the composer", () => void attempt(zimmo.call("workspace.update", { set: { composer: { open: true } } })), { icon: MessageCircle, primary: true }),
		);
	}
	const agent = shown.agent;
	const stand = standing(story, agent);
	const question = questionOf(story);
	const busy = agent?.status === "working" || agent?.status === "asking";
	const name = agent?.name ?? "An agent that is gone";
	const answerField = h("input", { class: "z-input", name: "answer", placeholder: "Your answer", "aria-label": "Your answer" });
	return [
		h(
			"header",
			{ class: "a-title" },
			h("div", { class: "p-who" }, face(agent, 20), h("span", null, name), h("span", { class: `p-tone p-tone-${stand.tone}` }, stand.words)),
			h("h1", null, story.task || "No task named"),
			h("div", { class: "a-sub", title: story.updated ? moment(story.updated) : "" }, icon(Feather, 13), h("span", null, `${TOLD_BY[toldBy(story)]}${shown.fresh ? `, ${shown.fresh}` : ""}`)),
		),
		h(
			"section",
			{ class: "p-progress" },
			h("div", { class: "p-bar", role: "img", "aria-label": stepWords(story) }, story.steps.map((step) => h("i", { class: `p-${stepTone(step, step.id === story.current)}`, title: step.title }))),
			h("span", { class: "z-label" }, stepWords(story)),
		),
		story.steps.length > 0 && h("ol", { class: "p-steps" }, story.steps.map((step) => stepRow(story, step, busy))),
		(story.made?.length ?? 0) > 0 &&
			h(
				"section",
				{ class: "a-section" },
				h("h2", null, "Made so far"),
				h("div", { class: "a-actions" }, story.made!.map((made) => h("button", { class: "z-chip p-made", type: "button", title: made.url, onclick: () => void attempt(openUrl(zimmo, made.url)) }, icon(ArrowUpRight, 13), h("span", null, made.title || made.url)))),
			),
		(story.relations?.length ?? 0) > 0 &&
			h(
				"section",
				{ class: "a-section" },
				h("h2", null, "How it connects"),
				h(
					"div",
					{ class: "a-actions" },
					story.relations!.map((relation) => {
						const other = agents.find((one) => `#agent/${one.id}` === relation.agent);
						return h("button", { class: "z-chip p-made", type: "button", onclick: () => choose(relation.agent) }, face(other, 18), h("span", null, relationWords(relation, agents)));
					}),
				),
			),
		question &&
			h(
				"section",
				{ class: "p-ask z-rise" },
				h("div", { class: "p-ask-row" }, h("span", { class: "p-ask-icon" }, icon(CircleHelp, ICON.row)), h("b", null, `${name} asks: ${question.text}`)),
				h(
					"div",
					{ class: "a-actions" },
					shown.choices.map((choice) => button(choice, () => answer(story, question.ask, choice), { small: true })),
					!shown.writing && button("Answer in words", () => ((writing = true), draw(), (page.querySelector("input[name=answer]") as HTMLInputElement | null)?.focus()), { small: true }),
				),
				shown.writing &&
					h(
						"form",
						{ class: "p-ask-form z-rise", onsubmit: (event: SubmitEvent) => {
							event.preventDefault();
							// the field on the page, which a drawing kept in place may not be the one made just above
							const field = (event.currentTarget as HTMLFormElement).elements.namedItem("answer") as HTMLInputElement | null;
							const words = field?.value.trim() ?? "";
							if (words) answer(story, question.ask, words);
						} },
						answerField,
						button("Answer", null, { small: true, primary: true, type: "submit" }),
					),
			),
	];
}, { keep: true });

const drawFoot = part(foot, (shown: { agent: string; busy: boolean }): Child => {
	foot.hidden = !shown.agent;
	const story = stories.find((one) => one.agent === shown.agent);
	if (!story) return null;
	return [
		button("Place on canvas", () => void place(story, agentOf(story)), { icon: Pin, small: true, title: "Keep this story on the canvas in front, as a card that stays current" }),
		button("Talk", () => void talk(story), { icon: MessageCircle, small: true, title: "Point the composer at this agent" }),
		button("Conversation", () => void talk(story, true), { icon: ScrollText, small: true, title: "Open the whole conversation with this agent" }),
		h("span", { class: "z-space" }),
		shown.busy && button("Stop", () => void attempt(zimmo.call("agent.stop", { agent: agentId(story.agent) }), "Stopped"), { icon: Square, small: true, danger: true }),
	];
}, { keep: true });

function draw(): void {
	const story = chosenStory(stories, stateText(zimmo, "agent"));
	const question = story && questionOf(story);
	const agent = story && agentOf(story);
	if (!question) writing = false;
	side.hidden = stories.length === 0;
	showRows(
		stories.map((one) => {
			const who = agentOf(one);
			const line = listLine(one, who, agents);
			return {
				key: one.agent,
				shown: [one.task, line, who?.name, who?.face],
				draw: () => h("button", { class: "a-item", type: "button", title: `${who?.name ?? "An agent"}: ${one.task}`, onclick: () => choose(one.agent) }, face(who, 28), h("span", { class: "a-item-words" }, h("b", null, one.task || "No task named"), h("span", null, line))),
			};
		}),
		story?.agent,
	);
	drawPage({
		story,
		agent,
		choices: question ? (choices.get(question.ask) ?? ["Yes", "No"]) : [],
		fresh: story?.updated ? ago(story.updated) : "",
		failure,
		anyAgents: agents.length > 0,
		opened: [...opened],
		writing,
	});
	drawFoot({ agent: failure ? "" : (story?.agent ?? ""), busy: agent?.status === "working" || agent?.status === "asking" });
}

/** Shows one agent's story, and keeps the choice in the app's state, where the shell sets it too. */
function choose(agent: string): void {
	writing = false;
	void zimmo.state.set("agent", agent);
	draw();
}

/** The story says what is asked; the choices are in the agent's own events, under the same ask id. */
async function readChoices(): Promise<void> {
	for (const story of stories) {
		const question = questionOf(story);
		if (!question || choices.has(question.ask)) continue;
		const events = (await zimmo.call("agent.events", { agent: agentId(story.agent) })) as AgentEvent[];
		const asked = events.findLast((event) => event.kind === "ask" && (event.data as { ask?: string } | undefined)?.ask === question.ask);
		const given = (asked?.data as { choices?: unknown } | undefined)?.choices;
		choices.set(question.ask, Array.isArray(given) && given.length ? given.map(String) : ["Yes", "No"]);
	}
}

function answer(story: Story, ask: string, value: string): void {
	void attempt(zimmo.call("agent.answer", { agent: agentId(story.agent), ask, value }), "Answered").then(() => reading.now());
}

/** Points the composer at this agent and opens it; with `whole`, the whole conversation with it is opened above the composer, its status line shown again if it was hidden. */
async function talk(story: Story, whole = false): Promise<void> {
	await attempt(zimmo.call("workspace.update", { set: { composer: { agent: story.agent, open: true, ...(whole ? { line: true, thread: true } : {}) } } }));
}

/** Makes the agent's progress card, or brings it up to date, and puts it on the canvas in front, where the person is looking. */
async function place(story: Story, agent: Agent | undefined): Promise<void> {
	try {
		const workspace = (await zimmo.call("workspace.read", {})) as { desktop?: string; desktops?: Record<string, { camera?: { x: number; y: number; zoom: number } }> };
		const desktop = workspace.desktop ?? "";
		if (!desktop.startsWith("#canvas/")) return notice("Go to a canvas first: a progress card is placed on the canvas in front.", true);
		const name = progressCardName(story.agent);
		const html = progressCardHtml(story.agent, agent?.name ?? "This agent");
		const size = { width: 560, height: 380 };
		const there = (await zimmo.call("card.list", {})).find((card) => card.name === name);
		let url = there?.url;
		if (!url) url = (await zimmo.call("card.create", { title: `${agent?.name ?? "Agent"}'s progress`, name, html, size })).url;
		// a card made by an earlier build of this app is given what the card is now
		else if ((await zimmo.call("file.read", { url: `cards/${name}/index.html` })).content !== html) await zimmo.call("file.write", { url: `cards/${name}/index.html`, content: html });
		// a little in from the corner of what the person sees, and a step further for each placement there already is
		const camera = workspace.desktops?.[desktop]?.camera ?? { x: 0, y: 0, zoom: 1 };
		const step = 96 + 28 * (there?.placements ?? 0);
		const item = { type: "card", url, x: Math.round(camera.x + step / camera.zoom), y: Math.round(camera.y + step / camera.zoom), ...size };
		await zimmo.call("canvas.insert", { canvas: decodeURIComponent(desktop.slice("#canvas/".length)), item });
		notice("Placed on the canvas in front");
	} catch (error) {
		notice(said(error), true);
	}
}

const reading = whileAwake(zimmo, 1500, async () => {
	try {
		[stories, agents] = await Promise.all([zimmo.call("progress.read", {}), zimmo.call("agent.list", {})]);
		failure = "";
		await readChoices();
	} catch (error) {
		failure = said(error);
	}
	draw();
});
zimmo.on("state", () => draw());
