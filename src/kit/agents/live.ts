// What the agent kit knows, kept live (spec D.17): the agents as the core lists them, each one's
// task as the narrator tells it, and what the deck calls its canvases, cards and apps, for the
// links a conversation holds. Read once, then kept current by the core's events (the bridge's
// `hear`), and read again now and then in case an event was missed. One per bridge, shared by every
// part of the page that asks, and made of plain values: nothing here touches the page.

import type { Agent, Story } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";
import rules from "../../../rules/agents.json";

export interface Agents {
	/** Resolves once the agents and their tasks have been read the first time. */
	readonly ready: Promise<void>;
	/** The agents a person talks to and watches: every one but the narrator, in the order they were made. */
	all(): Agent[];
	get(id: string): Agent | undefined;
	/** An agent's one task now, as the narrator reports it; none while what it was asked has no report (its record's `work` says what that is). */
	story(id: string): Story | undefined;
	/** What a deck URL is called: a canvas's, card's or app's title; else its last part, as words. `known` are titles already at hand. */
	title(url: string, known?: { url: string; title?: string }[]): string;
	/** Told whenever an agent or a task changed. The answer stops it. */
	on(fn: () => void): () => void;
	/** Reads everything again now. */
	read(): Promise<void>;
}

const NARRATOR = "narrator";
const made = new WeakMap<object, Agents>();

/** The order agents are listed in: as they were made, and two made in the same moment by their ids, so the order never flips. */
const inOrder = (a: Agent, b: Agent): number => (a.created ?? 0) - (b.created ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** An agent's id from its URL or its id. */
export const idOf = (agent: string): string => decodeURIComponent(agent.replace(/^#agent\//, "").replace(/\?.*$/, ""));
export const urlOf = (id: string): string => `#agent/${id}`;

/** The live agents of the deck this bridge belongs to. */
export function agentsOf(zimmo: Bridge): Agents {
	const known = made.get(zimmo);
	if (known) return known;

	let agents: Agent[] = [];
	/** The tasks, by their ids. */
	const stories = new Map<string, Story>();
	const titles = new Map<string, string>();
	const listeners = new Set<() => void>();
	let telling = false;
	// changes that come together are told once, after all of them are in
	const tell = () => {
		if (telling) return;
		telling = true;
		queueMicrotask(() => {
			telling = false;
			for (const listener of [...listeners]) {
				try {
					listener();
				} catch (error) {
					console.error("zimmo/agents: a listener failed.", error);
				}
			}
		});
	};

	const readNames = async () => {
		const [canvases, cards, apps] = await Promise.all([zimmo.call("canvas.list", {}), zimmo.call("card.list", {}), zimmo.call("app.list", {})]);
		titles.clear();
		for (const canvas of canvases) titles.set(`#canvas/${canvas.name}`, canvas.title);
		for (const card of cards) titles.set(card.url, card.title);
		for (const app of apps) titles.set(`#app/${app.name}`, app.title);
		tell();
	};
	const read = async () => {
		const [list, tasks] = await Promise.all([zimmo.call("agent.list", {}), zimmo.call("progress.read", {})]);
		agents = list;
		stories.clear();
		for (const task of tasks) stories.set(task.id, task);
		tell();
	};

	zimmo.hear(["agent.changed", "progress.changed", "deck.changed", "canvas.changed"], (name, data) => {
		if (name === "agent.changed") {
			const { agent, removed } = data as unknown as { agent: Agent; removed?: boolean };
			const at = agents.findIndex((one) => one.id === agent.id);
			if (removed) agents = agents.filter((one) => one.id !== agent.id);
			else if (at < 0) agents = [...agents, agent];
			else agents = agents.map((one) => (one.id === agent.id ? agent : one));
			tell();
		} else if (name === "progress.changed") {
			const task = (data as unknown as { task?: Story }).task;
			if (!task) return;
			stories.set(task.id, task);
			tell();
		} else void readNames().catch(() => undefined);
	});
	// an event can be missed (the connection dropped for longer than the core keeps them): read again now and then while awake
	let timer: ReturnType<typeof setInterval> | undefined;
	const clock = () => {
		if (zimmo.view.awake && timer === undefined) timer = setInterval(() => void read().catch(() => undefined), rules.reread);
		else if (!zimmo.view.awake && timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	};
	zimmo.on("view", (_view, changed) => {
		if (!changed.includes("awake")) return;
		clock();
		if (zimmo.view.awake) void read().catch(() => undefined);
	});
	clock();
	zimmo.signal.addEventListener("abort", () => {
		if (timer !== undefined) clearInterval(timer);
		listeners.clear();
	});

	const ready = read().catch((error) => console.warn("zimmo/agents: the agents could not be read.", error));
	void readNames().catch(() => undefined);

	const live: Agents = {
		ready,
		all: () => agents.filter((agent) => agent.id !== NARRATOR).sort(inOrder),
		get: (id) => agents.find((agent) => agent.id === id),
		// the agent's record names what it is on, so an older task of its own is never taken for it
		story: (id) => stories.get(agents.find((agent) => agent.id === id)?.work?.id ?? ""),
		title(url, already = []) {
			const said = already.find((one) => one.url === url)?.title;
			if (said) return said;
			const whole = /^#(?:canvas|card|app)\/[^/?]+/.exec(url)?.[0];
			if (whole === "#canvas/home") return "Home";
			const named = whole ? titles.get(whole) : undefined;
			if (named && !url.startsWith("#item/")) return named;
			const last = decodeURIComponent(url.split("/").at(-1) ?? url).replace(/[-_]+/g, " ");
			return last.charAt(0).toUpperCase() + last.slice(1);
		},
		on(fn) {
			listeners.add(fn);
			return () => void listeners.delete(fn);
		},
		read,
	};
	made.set(zimmo, live);
	return live;
}
