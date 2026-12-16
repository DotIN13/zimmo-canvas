// The chat with one agent (spec 3.5, 3.6): its name and model, two tabs (the conversation, and its
// one task told as a story), the line of what is happening now with Stop on it, and the composer.
// The Agents app opens it beside an agent's face; any app can hold one. It talks to one agent; an
// app that lets the person change the agent (`choose`) makes another chat for the one chosen.

import { ArrowUpRight, CircleHelp, Ellipsis, ListChecks, Minus, Play, Settings2, Square, X } from "lucide";
import type { ModelChoice } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";
import { ICON } from "../../apps/shared/controls.ts";
import { h, icon, morph } from "../../apps/shared/dom.ts";
import { face } from "../../apps/shared/face.ts";
import { withMenu, type MenuItem } from "../../apps/shared/menu.ts";
import { composer, type About } from "./composer.ts";
import { modelWords } from "./composer-parts.ts";
import { conversation } from "./conversation.ts";
import type { Agents } from "./live.ts";
import { ringOf } from "./ring.ts";
import { drawPicture } from "../../apps/progress/pictures.ts";
import { taskStory } from "./story.ts";
import { talkWith } from "./talk.ts";
import { thingLists } from "./things.ts";
import { tried } from "./tried.ts";

export type ChatTab = "chat" | "progress";

export interface ChatOptions {
	agent: string;
	/** The tab it opens on; the conversation when not said. */
	tab?: ChatTab;
	/** What a message is about before the person adds or leaves out anything. */
	about?(): About[];
	/** The items selected on the canvas a message is about. */
	selection?(): string[];
	/** Given, the person can change the agent from the composer (its chip, or @name): the app then shows that agent's chat. */
	choose?(agent: string): void;
	/** Words the person marked in the app: they go under the message as a quote. */
	marked?(): string;
	/** The asset project attachments are kept in. */
	project?(): string;
	/** Follows a URL pressed in the conversation or the story. */
	open(url: string): void;
	/** Opens the Progress app on this agent's task. */
	progress(): void;
	/** Opens this agent's settings. */
	settings(): void;
	/** Opens Settings on what agents used. */
	usage(): void;
	/** Opens Settings on the accounts that pay for agents; with none, the model's menu has no way there. */
	accounts?(): void;
	/** Puts the chat away; with none, it has no way to close. */
	close?(): void;
	/** Puts the chat away to come back to, as it is: the app keeps it. With none, it has no button for it. */
	minimize?(): void;
	/** More for its menu, after its own: asked each time the menu opens. */
	menu?(): MenuItem[];
	/** The person changed the tab. */
	tabbed?(tab: ChatTab): void;
}

export interface Chat {
	readonly element: HTMLElement;
	readonly agent: string;
	focus(): void;
	show(tab: ChatTab): void;
	/** Brings a message into view by its place in the conversation (one found by search). */
	reveal(seq: number): void;
	/** Draws it again: what a message is about changed outside it. */
	draw(): void;
	dispose(): void;
}

export function chat(zimmo: Bridge, agents: Agents, options: ChatOptions): Chat {
	const talk = talkWith(zimmo, options.agent, agents);
	let tab: ChatTab = options.tab ?? "chat";
	let models: ModelChoice[] = [];
	let disposed = false;

	const thread = conversation(zimmo, agents, talk, { open: options.open, rewound: (words) => (write.write(words), write.focus()) });
	const write = composer(zimmo, agents, {
		talk: () => talk,
		...(options.about ? { about: options.about } : {}),
		...(options.selection ? { selection: options.selection } : {}),
		...(options.choose ? { choose: options.choose } : {}),
		...(options.marked ? { marked: options.marked } : {}),
		...(options.project ? { project: options.project } : {}),
		find: true,
		stop: false,
		usage: options.usage,
		...(options.accounts ? { accounts: options.accounts } : {}),
		...(options.close ? { escape: options.close } : {}),
		// a message is read where it lands: the conversation
		sent: () => show("chat"),
	});

	const things = thingLists(zimmo, agents, { open: options.open, changed: () => draw() });
	const who = h("div", { class: "z-chat-id" });
	const tabs = h("div", { class: "z-chat-tabs" });
	const story = h("div", { class: "z-chat-story", role: "tabpanel", "aria-label": "Progress" });
	const line = h("div", { class: "z-chat-line" });
	const hint = h("p", { class: "z-chat-hint" });
	const more = withMenu(
		h("button", { class: "z-icon-button z-chat-more", type: "button", title: "More", "aria-label": "More" }, icon(Ellipsis, ICON.button)),
		() => [
			{ label: "Open in Progress", icon: ListChecks, press: options.progress },
			{ label: "Agent settings", icon: Settings2, press: options.settings },
			...(options.menu?.() ?? []),
		],
		"More",
	);
	const closeButton = options.close && h("button", { class: "z-icon-button z-chat-close", type: "button", title: "Close (Escape)", "aria-label": "Close", onclick: () => options.close?.() }, icon(X, ICON.button));
	const minimizeButton = options.minimize && h("button", { class: "z-icon-button z-chat-minimize", type: "button", title: "Minimize", "aria-label": "Minimize", onclick: () => options.minimize?.() }, icon(Minus, ICON.button));
	const head = h("header", { class: "z-chat-head" }, who, more, minimizeButton, closeButton);
	const element = h("section", { class: "z-panel z-chat", "data-tab": tab, "aria-label": "Chat" }, head, tabs, h("div", { class: "z-chat-body" }, thread.element, story), line, write.element, hint);
	thread.element.setAttribute("role", "tabpanel");

	function show(next: ChatTab): void {
		if (next === tab) return;
		tab = next;
		options.tabbed?.(tab);
		draw();
	}

	function draw(): void {
		if (disposed) return;
		const agent = talk.who();
		const told = talk.story();
		const ring = agent ? ringOf(agent, told) : undefined;
		const status = talk.status();
		const asked = talk.asking();
		element.dataset.tab = tab;
		element.setAttribute("aria-label", `Chat with ${agent?.name ?? "an agent"}`);
		morph(who, face(agent, 30), h("div", { class: "z-chat-who" }, h("strong", null, agent?.name ?? "An agent that is gone"), agent && h("span", { class: "z-muted" }, modelWords(agent, models))));
		const counted = ring && ring.steps > 0 ? `${ring.done} of ${ring.steps}` : "";
		morph(
			tabs,
			h(
				"div",
				{ class: "z-chat-tablist", role: "tablist" },
				h("button", { class: "z-chat-tab", type: "button", role: "tab", "aria-selected": String(tab === "chat"), onclick: () => show("chat") }, "Chat"),
				h("button", { class: "z-chat-tab", type: "button", role: "tab", "aria-selected": String(tab === "progress"), onclick: () => show("progress") }, "Progress", counted && h("span", { class: "z-chat-count" }, counted)),
			),
			h("span", { class: "z-space" }),
			h("button", { class: "z-button z-button-small z-chat-progress", type: "button", title: told ? "Open this task in the Progress app" : "Open the Progress app", onclick: options.progress }, icon(ListChecks, 13), h("span", null, "Open in Progress"), icon(ArrowUpRight, 12)),
		);
		if (tab === "progress") morph(story, taskStory(agent, told, (url) => agents.title(url, told?.made), options.open, (picture) => drawPicture(zimmo, picture), (made) => things.list(told?.id ?? "", [...made].reverse())));
		const stopped = agent?.status === "stopped";
		morph(
			line,
			status.running ? h("span", { class: "z-spinner z-chat-line-spin" }) : status.icon ? h("span", { class: asked ? "z-chat-line-ask" : "z-chat-line-icon" }, icon(asked ? CircleHelp : status.icon, 14)) : null,
			h("span", { class: `z-chat-line-words${status.tool ? " z-muted" : ""}`, title: status.words }, stopped ? `Stopped by you${told?.steps.length ? `, ${ring?.done ?? 0} of ${told.steps.length} done` : ""}` : status.words),
			asked && asked.choices.map((choice, at) => h("button", { class: `z-button z-button-small${at === 0 ? " z-button-primary" : ""}`, type: "button", onclick: () => void tried(talk.answer(asked.ask, choice)) }, choice)),
			talk.busy() && h("button", { class: "z-button z-button-small z-chat-stop", type: "button", title: `Stop ${agent?.name ?? "the agent"}`, onclick: () => void tried(talk.stop()) }, icon(Square, 11), h("span", null, "Stop")),
			stopped && h("button", { class: "z-button z-button-small z-chat-go", type: "button", title: "Tell it to go on from where it stopped", onclick: () => void tried(talk.send("Go on from where you stopped.")) }, icon(Play, 11), h("span", null, "Go on")),
		);
		hint.textContent = talk.busy() ? (talk.steers() ? `Enter adds to its task now. ${/Mac|iPhone|iPad/.test(navigator.platform) ? "Cmd" : "Ctrl"}+Enter keeps it for after.` : "It is at work: what you send waits for this turn to end.") : "";
		hint.hidden = !hint.textContent;
	}

	// its model's name as its account lists it, read once: the id alone reads poorly
	void agents.ready.then(() => {
		const agent = talk.who();
		if (!agent) return;
		return zimmo.call("models.list", { runtime: agent.runtime, ...(agent.account ? { account: agent.account } : {}) }).then((list) => {
			models = list as ModelChoice[];
			draw();
		});
	}).catch(() => undefined);

	const stopTalk = talk.on(draw);
	draw();

	return {
		element,
		agent: options.agent,
		focus: () => write.focus(),
		show,
		reveal(seq) {
			show("chat");
			thread.reveal(seq);
		},
		draw() {
			write.draw();
			draw();
		},
		dispose() {
			disposed = true;
			stopTalk();
			thread.dispose();
			write.dispose();
			talk.close();
		},
	};
}
