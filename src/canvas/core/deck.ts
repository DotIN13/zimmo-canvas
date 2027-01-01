// The deck as this page knows it: the one connection to the core, and a store of everything the
// shell shows that the core keeps (canvases, cards, apps, agents, the workspace,
// settings). The store is filled once and then kept current by the core's events, so no screen
// asks for a list of its own.

import type { Notice } from "../../look/Notices.tsx";
import { switchTheme } from "../../look/theme.ts";
import { createStore, reconcile } from "solid-js";
import type { Agent, Answer, App, Args, CallName, Canvas, Card, Notification, Window } from "../../api/gen/api.ts";
import { BridgeError, retryWaitingState } from "../../bridge/bridge.ts";
import { openSocket } from "../../bridge/socket.ts";
import { accentFor } from "../../apps/shared/accent.ts";
import { createHeld } from "./held.ts";
import { canvasIn, createTab } from "./tab.ts";

export const socket = openSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);

/** What is this browser tab's own: the canvas in front, and the agent spoken to last in it (core/tab.ts). */
export const tab = createTab(socket, (what) => {
	if (what === "desktop") return setDeck((d) => void (d.workspace.desktop = tab.desktop()!));
	const [was, now] = [deck.workspace.composer, tab.composer()!];
	const asked = deck.ready && now.open && now.agent && !(was.open && was.agent === now.agent) ? now.agent : null;
	setDeck((d) => void (d.workspace.composer = { ...now }));
	if (asked) for (const told of chatAsked) told(asked);
});

/** Makes a call of the API as the person. Rejects with a BridgeError: `{ code, message }`. */
export function call<N extends CallName>(name: N, args: Args<N>): Promise<Answer<N>> {
	// a call that edits a canvas is this page's own change to it (see wasOwnChange)
	if (name === "home.update") noteOwnChange(HOME);
	else if (/^canvas\.(insert|update|delete|move|restore)$/.test(name) || name === "link.repair") noteOwnChange(String((args as { canvas?: string }).canvas ?? ""));
	return tab.call(name, args) as Promise<Answer<N>>;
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
	/** The agent spoken to last (3.5); `open` asks for its chat, which the page opens as a window (core/chats.ts). `shown` and `minimized` are of chats left open before they were windows. */
	composer: { open: boolean; agent: string | null; shown?: string[]; minimized?: string[] };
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
	/** Which apps' layers show (D.16), by app name, where the person has said; an app not named follows rules/layers.json. */
	layers?: Record<string, boolean>;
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
	/** The person's notifications, newest first (B.9). */
	notifications: Notification[];
	workspace: Workspace;
	settings: Settings;
	marks: Record<string, Mark>;
	theme: "light" | "dark";
	/** What went wrong lately, for the person to see and dismiss. One that is `leaving` is on its way out. */
	notices: Notice[];
}

const emptyWorkspace: Workspace = { desktop: "#canvas/home", desktops: {}, everywhere: [], home: {}, composer: { open: false, agent: null } };

export const [deck, setDeck] = createStore<Deck>({
	ready: false,
	online: false,
	person: "",
	canvases: [],
	cards: [],
	apps: [],
	agents: [],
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

/**
 * Says how far something long has come: a notice with a bar, which stays until what it tells of
 * ends. Its X runs `stop`.
 */
export function following(text: string, stop: () => void): { tell(progress: number, text?: string): void; end(): void } {
	const id = ++notices;
	setDeck((d) => void d.notices.push({ id, text, kind: "info", progress: 0, stop }));
	return {
		tell(progress, words) {
			setDeck((d) => {
				const found = d.notices.find((one) => one.id === id);
				if (found) Object.assign(found, { progress: Math.max(0, Math.min(1, progress)), ...(words ? { text: words } : {}) });
			});
		},
		end: () => dismissNotice(id),
	};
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

/** What this page changes of the windows and the core has not taken yet: laid over every workspace read. */
const held = createHeld<StoredWindow>(() => readSoon("workspace"));
/** How many workspaces came, so an older one answered late is known. */
let came = 0;
/** Shows a workspace the core sent, as this tab has it and with what the person is moving where they have it. */
function takeWorkspace(workspace: Workspace, read?: number) {
	held.lay([...Object.values(workspace.desktops ?? {}).flatMap((desktop) => desktop.windows ?? []), ...(workspace.everywhere ?? [])], read);
	setDeck((d) => void reconcile(tab.own(workspace), "id")(d.workspace));
}
const windowIn = (d: Deck, id: string) => [...Object.values(d.workspace.desktops).flatMap((desktop) => desktop.windows ?? []), ...d.workspace.everywhere].find((window) => window.id === id);
/**
 * Changes a window on this page at once, and keeps it so until the core has it too: the answer lets
 * it go, to be called once the core took the change or refused it. `more` changes what is already held.
 */
export function holdWindow(id: string, fields: Partial<StoredWindow>): () => void {
	const letGo = held.hold(id, fields);
	setDeck((d) => { const found = windowIn(d, id); if (found) Object.assign(found, fields); });
	return letGo;
}
export function moveHeldWindow(id: string, fields: Partial<StoredWindow>): void {
	held.more(id, fields);
	setDeck((d) => { const found = windowIn(d, id); if (found) Object.assign(found, fields); });
}

async function readAll() {
	const read = held.begin();
	const [canvases, cards, apps, agents, workspace, settings, notifications] = await Promise.all([call("canvas.list", {}), call("card.list", {}), call("app.list", {}), call("agent.list", {}), call("workspace.read", {}), call("settings.read", {}), call("notify.list", {}).catch(() => [] as Notification[])]);
	tab.start(workspace as unknown as Workspace, (url) => canvasName(url) === HOME || canvases.some((canvas) => canvas.name === canvasName(url)));
	takeWorkspace(workspace as unknown as Workspace, read);
	setDeck((d) => {
		d.canvases = canvases;
		d.cards = cards;
		d.apps = apps;
		d.agents = agents;
		d.notifications = notifications;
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
					putInFront(HOME).catch(() => undefined);
				}
			}
			else if (what === "cards") { const list = await call("card.list", {}); setDeck((d) => void (d.cards = list)); }
			else if (what === "apps") { const list = await call("app.list", {}); setDeck((d) => void (d.apps = list)); }
			else {
				const [read, before] = [held.begin(), came];
				const workspace = await call("workspace.read", {});
				// another came by itself meanwhile, and may be the newer one
				if (came !== before) return readSoon("workspace");
				takeWorkspace(workspace as unknown as Workspace, read);
			}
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
socket.on("notify.changed", (data) => {
	const one = (data as { notification: Notification }).notification;
	setDeck((d) => {
		const at = d.notifications.findIndex((known) => known.id === one.id);
		if (at < 0) d.notifications.unshift(one);
		else reconcile(one, "id")(d.notifications[at]!);
	});
});
socket.on("window.changed", () => readSoon("workspace"));
/** Puts a canvas in front in this tab, at once, and tells the core. */
export function putInFront(name: string): Promise<unknown> {
	const told = tab.show(canvasUrl(name));
	setDeck((d) => void (d.workspace.desktop = canvasUrl(name)));
	return told;
}
// the address typed over, or a link to another canvas followed in this tab
window.addEventListener("hashchange", () => {
	const url = canvasIn(location.hash);
	if (!url || url === tab.desktop() || !deck.ready) return;
	const name = canvasName(url);
	if (name === HOME || deck.canvases.some((canvas) => canvas.name === name)) void attempt(putInFront(name));
});
/**
 * Told when a chat was asked for from outside this page's own doing (an app's link to an agent,
 * another screen), with the agent's URL: core/actions.ts opens it.
 */
export const chatAsked = new Set<(agent: string) => void>();
socket.on("workspace.changed", (data) => {
	const { workspace, page } = data as { workspace: Workspace; page?: number | null };
	// this page made the change and already shows it
	if (page === socket.page()) return;
	came++;
	takeWorkspace(workspace);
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
export const titleOfCanvas = (name: string) => (name === HOME ? "Home" : (deck.canvases.find((canvas) => canvas.name === name)?.title ?? name));


export type { Agent, App, Canvas, Card, Notification, Window };
