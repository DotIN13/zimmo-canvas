// The Progress app (spec 3.7, E.4): every task in a list, grouped by what needs the person, what is
// at work and what is over, and the chosen task's report beside it: what it found, the question it
// waits on, how the work looks, what it made, and its steps as a storyboard, each with its picture.
// Words are kept to a line or two; a step pressed says the rest.
// Progress follows tasks, not agents: a task names every agent that worked on it.
//
// It is told which task to show through its own state: `task` (a task's id), or `agent` (an
// #agent/ URL, for that agent's newest task), whichever was set last. It stays current by reading
// the tasks again every 1.5 seconds while it is awake.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./progress.css";
import "./pictures.css";

import { Activity, Ban, ChevronDown, Circle, CircleCheck, CircleHelp, CircleX, Feather, Loader, MessageCircle, Pin, Square } from "lucide";
import type { Agent, AgentEvent, Step, Story } from "../../api/gen/api.ts";
import { useAccent } from "../shared/accent.ts";
import { agentId, openApp, openUrl, said, startApp, stateText } from "../shared/app.ts";
import { button, ICON } from "../shared/controls.ts";
import { h, icon, part, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { attempt, notice } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList } from "../shared/rows.ts";
import { ago, moment } from "../shared/time.ts";
import { progressCardHtml, progressCardName } from "./card.ts";
import { drawPicture, piece } from "./pictures.ts";
import { chosenTask, groupOf, taskTitle, listLine, questionOf, relationWords, standing, stepTone, stepWords, TOLD_BY, toldBy, took } from "./story.ts";

const accent = useAccent("progress");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;
const rows = h("div", { class: "p-rows" });
const side = h("nav", { class: "a-side p-side", "aria-label": "Tasks" }, rows);
const page = h("div", { class: "a-page p-report" });
const foot = h("div", { class: "a-foot" });
const main = h("main", { class: "a-main" }, page, foot);
root.append(h("div", { class: "a-split p-split" }, side, main));

let tasks: Story[] = [];
let agents: Agent[] = [];
/** The choices of the question in hand, by its ask id: read from the agent's own events, where the task does not carry them. */
const choices = new Map<string, string[]>();
/** The steps the person opened or closed, by task and step. */
const opened = new Map<string, boolean>();
/** The tasks whose earlier steps the person unfolded. */
const unfolded = new Set<string>();
/** Past this many steps, the earlier ones fold away but for the last few. */
const [FOLDS_PAST, LEFT_OUT] = [8, 6];
/** True once the person asked to answer a question in their own words. */
let writing = false;
let failure = "";
/** What the window was asked to show: a task, or an agent's newest task; the newer of the two wins. */
let wantedTask = stateText(zimmo, "task");
let wantedAgent = wantedTask ? "" : stateText(zimmo, "agent");

const agentOf = (url: string | undefined) => agents.find((agent) => `#agent/${agent.id}` === url);
const STEP_ICON = { held: CircleCheck, failed: CircleX, now: Loader, todo: Circle } as const;
const GROUPS = [["needs", "Needs you"], ["working", "Working"], ["done", "Done"]] as const;

const showRows = glideList(rows);

/** The faces of the agents on a task, the lead last and in front. */
function faces(task: Story, size: number): HTMLElement {
	const on = (task.agents?.length ? task.agents : [task.agent]).slice(-3);
	return h("span", { class: "p-faces" }, on.map((url) => face(agentOf(url), size)));
}

/** "Ada", "Ada, then Bo": who worked on it, in order. */
function whoWorked(task: Story): string {
	const names = (task.agents?.length ? task.agents : [task.agent]).map((url) => agentOf(url)?.name ?? "An agent that is gone");
	return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")}, then ${names.at(-1)}`;
}

function stepRow(task: Story, step: Step, busy: boolean, several: boolean): HTMLElement {
	const tone = stepTone(step, step.id === task.current);
	const key = `${task.id} ${step.id}`;
	const lines: [string, string | undefined][] = [
		["Goal", step.goal],
		["How", step.method],
		[tone === "held" || tone === "failed" ? "Result" : "So far", step.result],
		["Hoped", step.result ? undefined : step.expect],
	];
	const any = lines.some(([, words]) => words);
	const open = opened.get(key) ?? false;
	const by = several && step.agent ? agentOf(step.agent)?.name : undefined;
	const picture = drawPicture(zimmo, step.picture);
	const says = step.result ?? (tone === "now" ? step.goal : undefined);
	return h(
		"li",
		{ class: `p-step p-${tone}${picture ? "" : " p-step-plain"}${open ? " p-step-open" : ""}`, "aria-current": tone === "now" ? "step" : null },
		picture,
		h(
			"button",
			{ class: "p-step-head", type: "button", disabled: !any, "aria-expanded": any ? String(open) : null, onclick: () => (opened.set(key, !open), draw()) },
			h("span", { class: `p-step-icon ${tone === "now" && busy ? "p-turning" : ""}` }, icon(STEP_ICON[tone], ICON.row)),
			h("span", { class: "p-step-title" }, step.title, by && h("span", { class: "p-step-by" }, by)),
			step.verdict === "failed" && h("span", { class: "z-chip z-chip-bad" }, "Did not hold"),
			says && h("span", { class: "p-step-says" }, says),
		),
		any && open && h("dl", { class: "p-step-lines" }, lines.map(([label, words]) => words && [h("dt", null, label), h("dd", null, words)])),
	);
}

/** The steps as a storyboard, the earlier ones of a long task folded into one row. */
function steps(task: Story, busy: boolean, several: boolean): Child {
	const over = task.steps.length > FOLDS_PAST && !unfolded.has(task.id) ? task.steps.length - LEFT_OUT : 0;
	return [
		over > 0 && button(`${over} earlier steps`, () => (unfolded.add(task.id), draw()), { icon: ChevronDown, small: true }),
		h("ol", { class: "p-steps" }, task.steps.slice(over).map((step) => stepRow(task, step, busy, several))),
	];
}

// kept in place as it changes, which is often while agents work: drawn afresh, a face would blink
// and the spinning step start over
const drawPage = part(page, (shown: { task: Story | undefined; lead: Agent | undefined; choices: string[]; fresh: string; failure: string; anyAgents: boolean; opened: [string, boolean][]; unfolded: boolean; writing: boolean; agentsKey: string }): Child => {
	if (shown.failure) return h("div", { class: "a-empty" }, h("b", null, "The tasks could not be read"), shown.failure);
	const task = shown.task;
	if (!task) {
		return h(
			"div",
			{ class: "a-empty" },
			h("span", { class: "a-mark" }, icon(Activity, 22)),
			h("b", null, "No tasks yet"),
			"When an agent works on something, the narrator adds the task here and tells what it finds.",
			button(shown.anyAgents ? "Talk to an agent" : "Make an agent", () => void attempt(openApp(zimmo, "agents", { view: shown.anyAgents ? "" : "new" })), { icon: MessageCircle, primary: true }),
		);
	}
	const lead = shown.lead;
	const stand = standing(task, lead);
	const question = questionOf(task);
	const busy = lead?.status === "working" || lead?.status === "asking";
	const asker = agentOf((task.question as { agent?: string } | null)?.agent ?? task.agent)?.name ?? lead?.name ?? "The agent";
	const several = (task.agents?.length ?? 1) > 1;
	const answerField = h("input", { class: "z-input", name: "answer", placeholder: "Your answer", "aria-label": "Your answer" });
	const time = took(task);
	// the latest first, and not again what the picture above already shows
	const made = (task.made ?? []).filter((one) => one.url !== (task.hero as { url?: string } | null)?.url).reverse();
	return [
		h(
			"header",
			{ class: "a-title p-head" },
			h("h1", { class: "p-title" }, taskTitle(task)),
			task.title && task.finding && h("p", { class: "p-finding" }, task.finding),
			task.task && task.task !== taskTitle(task) && h("div", { class: "p-asked", title: task.task }, "Asked: ", task.task),
			h(
				"div",
				{ class: "p-meta" },
				faces(task, 22),
				h("span", { class: "p-meta-who" }, whoWorked(task)),
				h("span", { class: `z-chip p-tone p-tone-${stand.tone}` }, stand.words),
				task.steps.length > 0 && h("span", { class: "z-chip" }, stepWords(task)),
				time && h("span", { class: "z-chip" }, time),
			),
			h("div", { class: "a-sub", title: task.updated ? moment(task.updated) : "" }, icon(Feather, 13), h("span", null, `${TOLD_BY[toldBy(task)]}${shown.fresh ? `, ${shown.fresh}` : ""}`)),
		),
		question &&
			h(
				"section",
				{ class: "p-ask z-rise" },
				h("div", { class: "p-ask-row" }, h("span", { class: "p-ask-icon" }, icon(CircleHelp, ICON.row)), h("b", null, `${asker} asks: ${question.text}`)),
				h(
					"div",
					{ class: "a-actions" },
					shown.choices.map((choice, at) => button(choice, () => answer(task, question.ask, choice), { small: true, primary: at === 0 })),
					!shown.writing && button("Answer in words", () => ((writing = true), draw(), (page.querySelector("input[name=answer]") as HTMLInputElement | null)?.focus()), { small: true }),
				),
				shown.writing &&
					h(
						"form",
						{ class: "p-ask-form z-rise", onsubmit: (event: SubmitEvent) => {
							event.preventDefault();
							const field = (event.currentTarget as HTMLFormElement).elements.namedItem("answer") as HTMLInputElement | null;
							const words = field?.value.trim() ?? "";
							if (words) answer(task, question.ask, words);
						} },
						answerField,
						button("Answer", null, { small: true, primary: true, type: "submit" }),
					),
			),
		drawPicture(zimmo, task.hero, true),
		made.length > 0 &&
			h(
				"section",
				{ class: "a-section" },
				h("h2", null, "Made"),
				h("div", { class: "p-strip" }, made.map((one) => piece(zimmo, one))),
			),
		task.steps.length > 0 &&
			h(
				"section",
				{ class: "p-progress" },
				h("div", { class: "p-bar", role: "img", "aria-label": stepWords(task) }, task.steps.map((step) => h("i", { class: `p-${stepTone(step, step.id === task.current)}`, title: step.title }))),
			),
		task.steps.length > 0 && steps(task, busy, several),
		(task.relations?.length ?? 0) > 0 &&
			h(
				"section",
				{ class: "a-section" },
				h("h2", null, "How it connects"),
				h("div", { class: "a-actions" }, task.relations!.map((relation) => h("span", { class: "z-chip p-made" }, face(agentOf(relation.agent), 18), h("span", null, relationWords(relation, agents))))),
			),
	];
}, { keep: true });

const drawFoot = part(foot, (shown: { task: string; lead: string; busy: boolean; open: boolean }): Child => {
	foot.hidden = !shown.task;
	const task = tasks.find((one) => one.id === shown.task);
	if (!task) return null;
	return [
		button("Place on canvas", () => void place(task), { icon: Pin, small: true, title: "Keep the lead agent's progress on the canvas in front, as a card that stays current" }),
		button("Chat", () => void talk(task), { icon: MessageCircle, small: true, title: "Open the chat with the agent on it now" }),
		h("span", { class: "z-space" }),
		shown.open && !shown.busy && button("Drop", () => void drop(task), { icon: Ban, small: true, title: "Drop this task: it leaves what is at work" }),
		shown.busy && button("Stop", () => void attempt(zimmo.call("agent.stop", { agent: agentId(task.agent) }), "Stopped"), { icon: Square, small: true, danger: true }),
	];
}, { keep: true });

function draw(): void {
	const task = chosenTask(tasks, wantedTask, wantedAgent);
	const question = task && questionOf(task);
	const lead = task && agentOf(task.agent);
	if (!question) writing = false;
	side.hidden = tasks.length === 0;
	const items: { key: string; shown: unknown[]; draw: () => HTMLElement }[] = [];
	for (const [group, title] of GROUPS) {
		const these = tasks.filter((one) => groupOf(one, agentOf(one.agent)) === group);
		if (!these.length) continue;
		items.push({ key: `group ${group}`, shown: [title], draw: () => h("div", { class: "a-side-head p-group" }, title) });
		for (const one of these) {
			const line = listLine(one, agentOf(one.agent), agents);
			items.push({
				key: one.id,
				shown: [one.task, one.title, one.finding, line, one.agents, agents.map((a) => a.face?.color).join()],
				draw: () => h("button", { class: `a-item p-item p-item-${group}`, type: "button", title: one.task, onclick: () => choose(one.id) }, h("span", { class: "a-item-words" }, h("b", null, taskTitle(one)), h("span", null, line)), faces(one, 22)),
			});
		}
	}
	showRows(items, task?.id);
	drawPage({
		task,
		lead,
		// a question in the narrator's own words has no choices: it is answered in words
		choices: question?.ask ? (choices.get(question.ask) ?? ["Yes", "No"]) : [],
		fresh: task?.updated ? ago(task.updated) : "",
		failure,
		anyAgents: agents.length > 0,
		opened: [...opened],
		unfolded: task ? unfolded.has(task.id) : false,
		writing,
		agentsKey: agents.map((a) => `${a.id}${a.name}${a.status}${a.face?.color ?? ""}`).join(),
	});
	drawFoot({ task: failure ? "" : (task?.id ?? ""), lead: task?.agent ?? "", busy: lead?.status === "working" || lead?.status === "asking", open: task?.status === "working" || task?.status === "stuck" });
}

/** Shows one task, and keeps the choice in the app's state, where the shell sets it too. */
function choose(id: string): void {
	writing = false;
	wantedTask = id;
	wantedAgent = "";
	void zimmo.state.set("task", id);
	if (stateText(zimmo, "agent")) void zimmo.state.delete("agent");
	draw();
}

/** The task says what is asked; the choices are in the agent's own events, under the same ask id. */
async function readChoices(): Promise<void> {
	for (const task of tasks) {
		const question = questionOf(task);
		if (!question?.ask || choices.has(question.ask)) continue;
		const asker = (task.question as { agent?: string } | null)?.agent ?? task.agent;
		const events = (await zimmo.call("agent.events", { agent: agentId(asker) })) as AgentEvent[];
		const asked = events.findLast((event) => event.kind === "ask" && (event.data as { ask?: string } | undefined)?.ask === question.ask);
		const given = (asked?.data as { choices?: unknown } | undefined)?.choices;
		choices.set(question.ask, Array.isArray(given) && given.length ? given.map(String) : ["Yes", "No"]);
	}
}

function answer(task: Story, ask: string, value: string): void {
	const asker = (typeof task.question === "object" ? (task.question as { agent?: string } | null)?.agent : undefined) ?? task.agent;
	// a question with no ask behind it (the narrator's words) is answered as a message to the agent
	const sent = ask ? zimmo.call("agent.answer", { agent: agentId(asker), ask, value }) : zimmo.call("agent.send", { agent: agentId(asker), message: value });
	void attempt(sent, ask ? "Answered" : "Sent").then(() => {
		writing = false;
		reading.now();
	});
}

async function drop(task: Story): Promise<void> {
	await attempt(zimmo.call("progress.update", { task: task.id, changes: [{ setStatus: "dropped" }] }), "Dropped");
	reading.now();
}

/** Opens the chat with the agent on the task now. */
async function talk(task: Story): Promise<void> {
	await attempt(openUrl(zimmo, task.agent));
}

/** Makes the lead agent's progress card, or brings it up to date, and puts it on the canvas in front. */
async function place(task: Story): Promise<void> {
	try {
		const agent = agentOf(task.agent);
		const workspace = (await zimmo.call("workspace.read", {})) as { desktop?: string; desktops?: Record<string, { camera?: { x: number; y: number; zoom: number } }> };
		const desktop = workspace.desktop ?? "";
		if (!desktop.startsWith("#canvas/")) return notice("Go to a canvas first: a progress card is placed on the canvas in front.", true);
		const name = progressCardName(task.agent);
		const html = progressCardHtml(task.agent, agent?.name ?? "This agent");
		const size = { width: 560, height: 380 };
		const there = (await zimmo.call("card.list", {})).find((card) => card.name === name);
		let url = there?.url;
		if (!url) url = (await zimmo.call("card.create", { title: `${agent?.name ?? "Agent"}'s progress`, name, html, size })).url;
		else if ((await zimmo.call("file.read", { url: `cards/${name}/index.html` })).content !== html) await zimmo.call("file.write", { url: `cards/${name}/index.html`, content: html });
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
		[tasks, agents] = await Promise.all([zimmo.call("progress.read", {}), zimmo.call("agent.list", {})]);
		failure = "";
		await readChoices();
	} catch (error) {
		failure = said(error);
	}
	draw();
});
// what opens it (an agent's face or chat, a notification) asks for a task or an agent: the newer ask wins
zimmo.on("state", (keys) => {
	if (keys.includes("task") && stateText(zimmo, "task")) {
		wantedTask = stateText(zimmo, "task");
		wantedAgent = "";
	} else if (keys.includes("agent") && stateText(zimmo, "agent")) {
		wantedAgent = stateText(zimmo, "agent");
		wantedTask = "";
	}
	writing = false;
	draw();
});
