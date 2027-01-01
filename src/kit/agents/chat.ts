// The chat with one agent (spec 3.5, 3.6): its name and model, three tabs (the conversation, its
// work as a feed, and its one task told as a story), and the composer, whose one button sends and stops.
// The Agents app opens each in a window of its own (`framed`); any app can hold one. It talks to one agent; an
// app that lets the person change the agent (`choose`) makes another chat for the one chosen.

import { ArrowUpRight, Ellipsis, KeyRound, ListChecks, Minus, Settings2, X } from "lucide";
import type { ModelChoice } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";
import { ICON } from "../../apps/shared/controls.ts";
import { fileName } from "../../look/kinds.ts";
import { h, icon, morph } from "../../apps/shared/dom.ts";
import { face } from "../../apps/shared/face.ts";
import { withMenu, type MenuHeading, type MenuItem } from "../../apps/shared/menu.ts";
import { composer, type About } from "./composer.ts";
import { modelWords } from "./composer-parts.ts";
import { conversation } from "./conversation.ts";
import { feedView } from "./feed-view.ts";
import type { Agents } from "./live.ts";
import { ringOf } from "./ring.ts";
import { drawPicture } from "../../apps/progress/pictures.ts";
import { taskStory } from "./story.ts";
import { talkWith } from "./talk.ts";
import { thingLists } from "./things.ts";

export type ChatTab = "chat" | "feed" | "progress";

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
	/** Opens Settings on the accounts that pay for agents; with none, neither its menu nor the model's has a way there. */
	accounts?(): void;
	/** Puts the chat away; with none, it has no way to close. */
	close?(): void;
	/** Puts the chat away to come back to, as it is: the app keeps it. With none, it has no button for it. */
	minimize?(): void;
	/** In a window of its own, which has the agent's face and name and the ways to put it away: the chat has no head, and its menu stands by the tabs. */
	framed?: boolean;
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
	/** Puts a file with the message being written, by its URL. */
	attach(url: string, name?: string): void;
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
		usage: options.usage,
		...(options.accounts ? { accounts: options.accounts } : {}),
		...(options.close ? { escape: options.close } : {}),
		// a message is read where it lands: the conversation
		sent: () => show("chat"),
	});

	/** Who pays for the agent, to choose in its menu: as the model's menu has it. */
	const paidBy = (again: () => void): (MenuItem | MenuHeading)[] => {
		const { list, now, pay } = write.payers(again);
		if (!list.length && !options.accounts) return [];
		return [
			{ heading: "Account" },
			...list.map((one) => ({ label: one.title, chosen: one.id === now, ...(one.tag ? { tag: one.tag } : {}), press: () => pay(one.id) })),
			...(options.accounts ? [{ label: "Manage accounts", icon: KeyRound, press: options.accounts }] : []),
		];
	};

	const feed = feedView(zimmo, agents, talk, { open: options.open, attach: (url, name) => attach(url, name) });
	const things = thingLists(zimmo, agents, { open: options.open, changed: () => draw() });
	const who = h("div", { class: "z-chat-id" });
	const tabs = h("div", { class: "z-chat-tabs" });
	const story = h("div", { class: "z-chat-story", role: "tabpanel", "aria-label": "Progress" });
	const more = withMenu(
		h("button", { class: "z-icon-button z-chat-more", type: "button", title: "More", "aria-label": "More" }, icon(Ellipsis, ICON.button)),
		(again) => [
			{ label: "Open in Progress", icon: ListChecks, press: options.progress },
			{ label: "Agent settings", icon: Settings2, press: options.settings },
			...(options.menu?.() ?? []),
			...paidBy(again),
		],
		"More",
	);
	const closeButton = options.close && h("button", { class: "z-icon-button z-chat-close", type: "button", title: "Close (Escape)", "aria-label": "Close", onclick: () => options.close?.() }, icon(X, ICON.button));
	const minimizeButton = options.minimize && h("button", { class: "z-icon-button z-chat-minimize", type: "button", title: "Minimize", "aria-label": "Minimize", onclick: () => options.minimize?.() }, icon(Minus, ICON.button));
	const head = options.framed ? h("header", { class: "z-chat-head z-chat-framed" }, tabs, more) : h("header", { class: "z-chat-head" }, who, more, minimizeButton, closeButton);
	const element = h("section", { class: "z-panel z-chat", "data-tab": tab, "aria-label": "Chat" }, head, !options.framed && tabs, h("div", { class: "z-chat-body" }, thread.element, feed.element, story), write.element);
	thread.element.setAttribute("role", "tabpanel");

	function attach(url: string, name = fileName(url)): void {
		write.attach(url, name);
		write.focus();
	}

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
				h("button", { class: "z-chat-tab", type: "button", role: "tab", "aria-selected": String(tab === "feed"), onclick: () => show("feed") }, "Feed"),
				h("button", { class: "z-chat-tab", type: "button", role: "tab", "aria-selected": String(tab === "progress"), onclick: () => show("progress") }, "Progress", counted && h("span", { class: "z-chat-count" }, counted)),
			),
			h("span", { class: "z-space" }),
			h("button", { class: "z-button z-button-small z-chat-progress", type: "button", title: told ? "Open this task in the Progress app" : "Open the Progress app", onclick: options.progress }, icon(ListChecks, 13), h("span", null, "Open in Progress"), icon(ArrowUpRight, 12)),
		);
		feed.show(tab === "feed");
		if (tab === "progress") morph(story, taskStory(agent, told, (url) => agents.title(url, told?.made), options.open, (picture) => drawPicture(zimmo, picture), (made) => things.list(told?.id ?? "", [...made].reverse())));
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
		attach,
		draw() {
			write.draw();
			draw();
		},
		dispose() {
			disposed = true;
			stopTalk();
			thread.dispose();
			feed.dispose();
			write.dispose();
			talk.close();
		},
	};
}
