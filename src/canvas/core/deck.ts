// The deck as this page knows it: the one connection to the core, and a store of everything the
// shell shows that the core keeps (canvases, cards, apps, agents, their stories, the workspace,
// settings). The store is filled once and then kept current by the core's events, so no screen
// asks for a list of its own.

import { switchTheme } from "../../look/theme.ts";
import { createStore, reconcile } from "solid-js";
import type { Agent, Answer, App, Args, CallName, Canvas, Card, Notification, Story, Window } from "../../api/gen/api.ts";
import { BridgeError, retryWaitingState } from "../../bridge/bridge.ts";
import { openSocket } from "../../bridge/socket.ts";
import { accentFor } from "../../apps/shared/accent.ts";

export const socket = openSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);

/** Makes a call of the API as the person. Rejects with a BridgeError: `{ code, message }`. */
export function call<N extends CallName>(name: N, args: Args<N>): Promise<Answer<N>> {
	// a call that edits a canvas is this page's own change to it (see wasOwnChange)
	if (name === "home.update") noteOwnChange(HOME);
	else if (/^canvas\.(insert|update|delete|move|restore)$/.test(name) || name === "link.repair") noteOwnChange(String((args as { canvas?: string }).canvas ?? ""));
	return socket.call(name, args) as Promise<Answer<N>>;
}

/** The words of an error to show the person. */
export function said(error: unknown): string {
	return error instanceof BridgeError || error instanceof Error ? error.message : String(error);
}

/** A window as the workspace keeps it. */
export interface StoredWindow {
	id: string;
	url: string;
	x: number;
	y: number;
	width: number;
	height: number;
	z: number;
	mode: "open" | "minimized" | "full";
}

export interface Workspace {
	desktop: string;
	desktops: Record<string, { camera?: { x: number; y: number; zoom: number }; windows?: StoredWindow[]; focus?: string | null; /** edit or browse, as it was left (C.4) */ mode?: "edit" | "browse" }>;
	everywhere: StoredWindow[];
	home: { camera?: { x: number; y: number; zoom: number }; mode?: "edit" | "browse" };
	/** The composer: folded or open, the agent it talks to, its status line (shown unless `line` is false), and whether the whole conversation is open above it (`thread`). */
	composer: { open: boolean; agent: string | null; line?: boolean; thread?: boolean };
	/** The bubbles: tucked to a count, pinned open (idle agents keep their name and line), and where the person dragged them, as the gaps from the right and top edges. */
	agents: { tucked: boolean; pinned?: boolean; place?: { right: number; top: number } | null };
}

export interface Settings {
	theme: "light" | "dark" | "system";
	language: string;
	screenReader: boolean;
	shortcuts: Record<string, string>;
	sync: { on: boolean; server: string | null };
	agents: { sandbox: { on: boolean; folders?: { path: string; access: string }[] } };
	firstRun: { done: boolean };
	/** Features still being tried, each off until switched on: a core that does not know one yet leaves it out. */
	experimental?: { zoomCrossing?: boolean };
	/** The accent colour every app, card and the page itself use ("#rrggbb"); null or left out, each app keeps its own (3.13). */
	accent?: string | null;
	/** When no banner comes in, in the person's own time; null for never (3.20). */
	quiet?: { from: string; to: string } | null;
	deck: { folder: string; name: string };
}

/** An agent at work on a canvas (spec E.5). */
export interface Mark {
	agent: string;
	canvas: string;
	items: string[];
	position?: { x: number; y: number };
	status: string;
	expires: number;
}

export interface Deck {
	/** True once the first read has landed. */
	ready: boolean;
	online: boolean;
	person: string;
	canvases: Canvas[];
	cards: Card[];
	apps: App[];
	agents: Agent[];
	/** Each agent's task now, by the agent's URL: what its bubble and the composer tell (E.4). */
	stories: Record<string, Story>;
	/** The person's notifications, newest first (B.9). */
	notifications: Notification[];
	workspace: Workspace;
	settings: Settings;
	marks: Record<string, Mark>;
	theme: "light" | "dark";
	/** What went wrong lately, for the person to see and dismiss. One that is `leaving` is on its way out. */
	notices: { id: number; text: string; kind: "error" | "info"; leaving?: boolean; action?: { label: string; run(): void } }[];
}

const emptyWorkspace: Workspace = { desktop: "#canvas/home", desktops: {}, everywhere: [], home: {}, composer: { open: false, agent: null }, agents: { tucked: false } };

export const [deck, setDeck] = createStore<Deck>({
	ready: false,
	online: false,
	person: "",
	canvases: [],
	cards: [],
	apps: [],
	agents: [],
	stories: {},
	notifications: [],
	workspace: emptyWorkspace,
	settings: { theme: "system", language: "en", screenReader: false, shortcuts: {}, sync: { on: false, server: null }, agents: { sandbox: { on: false, folders: [] } }, firstRun: { done: true }, deck: { folder: "", name: "" } },
	marks: {},
	theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
	notices: [],
});

let notices = 0;

/** Tells the person something went wrong, or went right; it goes by itself after a while. One with an action (Undo) stays ten seconds. */
export function notice(text: string, kind: "error" | "info" = "error", action?: { label: string; run(): void }) {
	const id = ++notices;
	setDeck((d) => void d.notices.push({ id, text, kind, ...(action ? { action } : {}) }));
	setTimeout(() => dismissNotice(id), action ? 10_000 : kind === "error" ? 7000 : 3500);
	return id;
}

/** Takes a notice away: it fades first, then leaves the list. */
export function dismissNotice(id: number) {
	setDeck((d) => {
		const found = d.notices.find((one) => one.id === id);
		if (found) found.leaving = true;
	});
	setTimeout(() => setDeck((d) => void (d.notices = d.notices.filter((one) => one.id !== id))), 200);
}

/** Runs something the person asked for and says so when it fails. */
export function attempt<T>(doing: Promise<T>): Promise<T | undefined> {
	return doing.catch((error) => {
		notice(said(error));
		return undefined;
	});
}

// ---- the theme: the person's choice, or the system's

const systemDark = matchMedia("(prefers-color-scheme: dark)");

/** Shows a theme. The setting is handed in: a store that was just written still reads as it was. */
function applyTheme(wanted: Settings["theme"] = deck.settings.theme) {
	const theme = wanted === "system" ? (systemDark.matches ? "dark" : "light") : wanted;
	if (document.documentElement.dataset.theme !== theme) switchTheme(document, () => (document.documentElement.dataset.theme = theme));
	try {
		localStorage.setItem("zimmo.theme", wanted === "system" ? "" : wanted);
	} catch {}
	setDeck((d) => void (d.theme = theme));
}
systemDark.addEventListener("change", () => applyTheme());

// ---- the accent: the person's colour, or the kit's own blue

const accentStyle = document.createElement("style");
accentStyle.dataset.zimmo = "accent";
document.head.append(accentStyle);
/** Gives the page the person's accent colour, in shades that read in light and in dark. A card's tokens keep the theme's own blue; the colour reaches it as view.accent, to use if its author wants (3.13). */
function applyAccent(color: string | null | undefined) {
	if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return void (accentStyle.textContent = "");
	const rule = (selector: string, theme: "light" | "dark") => {
		const shades = accentFor(color, theme);
		return `${selector}{--z-accent:${shades.fill};--z-accent-soft:${shades.soft};--z-on-accent:${shades.on}}`;
	};
	accentStyle.textContent = rule(":root", "light") + rule(':root[data-theme="dark"]', "dark");
}

// ---- reading, and staying current

async function readAll() {
	const [canvases, cards, apps, agents, tasks, workspace, settings, notifications] = await Promise.all([call("canvas.list", {}), call("card.list", {}), call("app.list", {}), call("agent.list", {}), call("progress.read", {}), call("workspace.read", {}), call("settings.read", {}), call("notify.list", {}).catch(() => [] as Notification[])]);
	setDeck((d) => {
		d.canvases = canvases;
		d.cards = cards;
		d.apps = apps;
		d.agents = agents;
		// newest first: the first task naming an agent as its lead is the one it is on
		const stories: Record<string, Story> = {};
		for (const task of tasks) if (!stories[task.agent]) stories[task.agent] = task;
		d.stories = stories;
		d.notifications = notifications;
		reconcile(workspace as unknown as Workspace, "id")(d.workspace);
		d.settings = settings as unknown as Settings;
		d.person = String((settings as { person?: string }).person ?? "");
		d.ready = true;
	});
	applyTheme((settings as unknown as Settings).theme);
	applyAccent((settings as unknown as Settings).accent);
}

const reads: Partial<Record<string, ReturnType<typeof setTimeout>>> = {};
/** Reads one list again, once, however many events asked for it in the same moment. */
function readSoon(what: "canvases" | "cards" | "apps" | "workspace") {
	clearTimeout(reads[what]);
	reads[what] = setTimeout(async () => {
		try {
			if (what === "canvases") {
				const list = await call("canvas.list", {});
				const front = desktopName();
				const known = deck.canvases.some((canvas) => canvas.name === front);
				setDeck((d) => void (d.canvases = list));
				// the canvas in front was trashed, here or on another screen: Home comes forward
				// (one only just made may not be in a list read a moment before it was)
				if (front !== HOME && known && !list.some((canvas) => canvas.name === front)) {
					setDeck((d) => void (d.workspace.desktop = canvasUrl(HOME)));
					void call("desktop.show", { canvas: HOME }).catch(() => undefined);
				}
			}
			else if (what === "cards") { const list = await call("card.list", {}); setDeck((d) => void (d.cards = list)); }
			else if (what === "apps") { const list = await call("app.list", {}); setDeck((d) => void (d.apps = list)); }
			else { const workspace = await call("workspace.read", {}); setDeck((d) => void reconcile(workspace as unknown as Workspace, "id")(d.workspace)); }
		} catch {
			// the socket dropped: everything is read again when it is back
		}
	}, 40);
}

socket.onStatus((up) => setDeck((d) => void (d.online = up)));
socket.onBack(() => {
	retryWaitingState();
	void readAll().catch(() => undefined);
});
void socket.up.then(readAll).catch((error) => notice(said(error)));

socket.on("deck.changed", (data) => {
	const what = (data as { what?: string }).what;
	if (what === "canvases" || what === "home") readSoon("canvases");
	else if (what === "cards") readSoon("cards");
	else if (what === "apps") readSoon("apps");
});
socket.on("canvas.changed", () => readSoon("canvases"));
socket.on("app.changed", (data) => {
	const app = (data as { app?: App }).app;
	if (app) setDeck((d) => void (d.apps = d.apps.map((known) => (known.name === app.name ? app : known))));
});
socket.on("agent.changed", (data) => {
	const { agent, removed } = data as { agent: Agent; removed?: boolean };
	setDeck((d) => {
		const at = d.agents.findIndex((known) => known.id === agent.id);
		if (removed) d.agents = d.agents.filter((known) => known.id !== agent.id);
		else if (at < 0) d.agents.push(agent);
		// changed in place: only what reads a field that changed is told, and the agent stays the same thing to everything that holds it
		else reconcile(agent, "id")(d.agents[at]!);
	});
});
socket.on("progress.changed", (data) => {
	const task = (data as { task?: Story }).task;
	if (!task) return;
	setDeck((d) => void (d.stories[task.agent] = task));
});
socket.on("notify.changed", (data) => {
	const one = (data as { notification: Notification }).notification;
	setDeck((d) => {
		const at = d.notifications.findIndex((known) => known.id === one.id);
		if (at < 0) d.notifications.unshift(one);
		else reconcile(one, "id")(d.notifications[at]!);
	});
});
socket.on("window.changed", () => readSoon("workspace"));
socket.on("desktop.changed", () => readSoon("workspace"));
socket.on("workspace.changed", (data) => {
	const { workspace, page } = data as { workspace: Workspace; page?: number | null };
	// this page made the change and already shows it
	if (page !== socket.page()) setDeck((d) => void reconcile(workspace, "id")(d.workspace));
});
socket.on("settings.changed", (data) => {
	const settings = (data as { settings: Settings }).settings;
	setDeck((d) => void (d.settings = settings));
	applyTheme(settings.theme);
	applyAccent(settings.accent);
});
socket.on("agent.presence", (data) => {
	const mark = data as Mark;
	setDeck((d) => void (d.marks[mark.agent] = mark));
	setTimeout(() => setDeck((d) => { if ((d.marks[mark.agent]?.expires ?? 0) <= Date.now()) delete d.marks[mark.agent]; }), Math.max(0, mark.expires - Date.now()) + 50);
});

// ---- whose change a canvas.changed is. The event says who made a change but not from which
// page, so this page counts the changes it sent itself: a change by the person beyond that count
// came from another screen.

const sent: Record<string, { count: number; last: number }> = {};
/** This page sent a change to a canvas (its engine's update, or a call that edits it). */
export function noteOwnChange(canvas: string) {
	const kept = (sent[canvas] ??= { count: 0, last: 0 });
	// changes the core folded into one are not waited on for ever
	if (Date.now() - kept.last > 3000) kept.count = 0;
	kept.count += 1;
	kept.last = Date.now();
}
/** True when a change by the person to this canvas is one this page sent; it is counted off. */
export function wasOwnChange(canvas: string): boolean {
	const kept = sent[canvas];
	if (!kept || kept.count === 0 || Date.now() - kept.last > 3000) return false;
	kept.count -= 1;
	return true;
}

// ---- what screens read from the store

export const canvasUrl = (name: string) => `#canvas/${name}`;
export const canvasName = (url: string) => decodeURIComponent(url.replace(/^#canvas\//, ""));
export const HOME = "home";

/** The canvas whose desktop is in front. */
export const desktopName = () => canvasName(deck.workspace.desktop);

/** The windows of the desktop in front, with those shown on every desktop, lowest first. */
export function windowsInFront(): (StoredWindow & { desktop: string })[] {
	const desktop = deck.workspace.desktop;
	const own = (deck.workspace.desktops[desktop]?.windows ?? []).map((w) => ({ ...w, desktop }));
	const everywhere = deck.workspace.everywhere.map((w) => ({ ...w, desktop: "everywhere" }));
	return [...own, ...everywhere].sort((a, b) => a.z - b.z);
}

export const agentById = (id: string) => deck.agents.find((agent) => agent.id === id);
/** The agents a person talks to and watches: every one but the narrator, who only tells the others' stories. */
export const peopleAgents = () => deck.agents.filter((agent) => agent.id !== "narrator");
export const agentUrl = (id: string) => `#agent/${id}`;
export const titleOfCanvas = (name: string) => (name === HOME ? "Home" : (deck.canvases.find((canvas) => canvas.name === name)?.title ?? name));

/** How far an agent's story has got, from 0 to 1. */
export function progressOf(story: Story | undefined): number {
	if (!story || story.steps.length === 0) return story?.status === "done" ? 1 : 0;
	return story.steps.filter((step) => step.status === "done").length / story.steps.length;
}

export type { Agent, App, Canvas, Card, Notification, Story, Window };
