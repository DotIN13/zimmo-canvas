// The chats with agents, which are windows like any other (spec 3.5): the Agents app opened on one
// agent (D.10), "#app/agents?open=%23agent/<id>". So a chat is on the canvas it was opened on, is
// moved, sized, stacked, minimized and closed as windows are, and is there again with its canvas.
// Here is what the shell does for them beyond that: which window is whose, where a chat first
// opens, and handing it what was asked of it (a message to show, a file to attach, the keys).
//
// The workspace's `composer` names the agent spoken to last. Its `open` is how an app or an agent
// asks for a chat: the page opens the window and takes the word back.

import type { Json } from "../../api/gen/api.ts";
import type { Mounted } from "../../bridge/host-face.ts";
import { instanceOpen, instanceSelf, instanceUrl } from "../../bridge/bridge.ts";
import { layersShown } from "../../bridge/layers.ts";
import { freeBox, type Box } from "../../apps/agents/panel.ts";
import { SLOT, TOP, beside, type Spot } from "../../apps/agents/spots.ts";
import rules from "../../../rules/agents.json";
import { phone } from "../../look/device.ts";
import { call, deck, windowsInFront, type StoredWindow } from "./deck.ts";
import { runLayer } from "./layers.ts";

const AGENTS = "#app/agents";

export const chatUrl = (agent: string): string => instanceUrl(AGENTS, `#agent/${agent}`);
/** The agent a window's chat is with; null for a window that is no chat. */
export function chatAgent(url: string): string | null {
	if (!url.startsWith(`${AGENTS}?`) || instanceSelf(url) !== AGENTS) return null;
	return /^#agent\/([^/?]+)$/.exec(instanceOpen(url) ?? "")?.[1] ?? null;
}

const openOnes = () => windowsInFront().filter((window) => window.mode !== "minimized");
/** The chat in the window in front, when that is one. */
export function chatInFront(): { agent: string; window: string } | null {
	const top = openOnes().at(-1);
	const agent = top && chatAgent(top.url);
	return agent ? { agent, window: top.id } : null;
}

// ---- the pages of the chats, as their windows mount them

const pages = new Map<string, Mounted>();
const waiting = new Set<() => void>();
/** A chat's window came onto the page, or left it. */
export function setChatPage(agent: string, page: Mounted | null, was?: Mounted) {
	if (page) pages.set(agent, page);
	else if (pages.get(agent) === was) pages.delete(agent);
	for (const wake of [...waiting]) wake();
}
/** How long a window just opened may take to be on the page. */
const MOUNTS = 10_000;
function pageOf(agent: string): Promise<Mounted | undefined> {
	if (pages.has(agent)) return Promise.resolve(pages.get(agent));
	return new Promise((resolve) => {
		const done = () => {
			waiting.delete(look);
			clearTimeout(timer);
			resolve(pages.get(agent));
		};
		const look = () => pages.has(agent) && done();
		const timer = setTimeout(done, MOUNTS);
		waiting.add(look);
	});
}

// ---- opening one

/** Keeps who was spoken to last, and that nothing more is asked for. */
export function spokenTo(agent: string): void {
	const { composer } = deck.workspace;
	const url = `#agent/${agent}`;
	if (composer.agent === url && !composer.open) return;
	void call("workspace.update", { set: { composer: { agent: url, open: false } } }).catch(() => undefined);
}

type Kept = Record<string, { windows?: StoredWindow[]; last?: Record<string, Box> }>;

/** The size the person last gave a chat, which one never sized opens at (the Agents app's state `chat`; `chats` has what each was given before they were windows). */
export function keepChatSize(width: number, height: number): void {
	void call("state.set", { url: AGENTS, key: "chat", value: { width, height }, quiet: true } as never).catch(() => undefined);
}
async function sizeKept(agent: string): Promise<{ width: number; height: number } | undefined> {
	const state = (await call("state.read", { url: AGENTS }).catch(() => ({}))) as { chat?: unknown; chats?: Record<string, unknown> };
	return [state.chats?.[agent], state.chat].find((one): one is { width: number; height: number } => Number.isFinite((one as Box | undefined)?.width) && Number.isFinite((one as Box | undefined)?.height));
}

/** Where a chat opens the first time on a canvas: beside its agent's face, clear of the chats there, as large as it was made on another canvas, or as the last one was. Nothing where it has a place already. */
async function firstPlace(agent: string): Promise<Partial<Box>> {
	const url = chatUrl(agent);
	// read anew: the page hears of a window opened a moment ago a little later
	const { desktops = {}, everywhere = [] } = (await call("workspace.read", {})) as unknown as { desktops?: Kept; everywhere?: StoredWindow[] };
	const here = desktops[deck.workspace.desktop];
	const windows = [...(here?.windows ?? []), ...everywhere];
	if (here?.last?.[url] || windows.some((window) => window.url === url)) return {};
	const made = Object.values(desktops).flatMap((one) => [...(one.windows ?? []).filter((window) => window.url === url), ...(one.last?.[url] ? [one.last[url]] : [])])[0] ?? (await sizeKept(agent));
	const size = { width: made?.width ?? rules.chat.width, height: made?.height ?? rules.chat.height };
	if (phone()) return size;
	const screen = { width: window.innerWidth, height: window.innerHeight };
	const faces = layersShown(deck.apps, deck.settings.layers).some((app) => app.name === "agents");
	const row = { x: screen.width - rules.face.edge - SLOT, y: TOP, width: SLOT, height: screen.height - TOP };
	const spot = (faces ? ((await runLayer("agents", "spot", { agent })) as unknown as Spot | null | undefined) : null) ?? { x: row.x, y: TOP };
	const home = beside(spot, { ...size, least: rules.chat.least }, screen, rules.chat.gap);
	if (!home) return size;
	const { x, y, width, height } = home;
	const others = windows.filter((one) => one.mode !== "minimized" && chatAgent(one.url));
	const free = freeBox({ x, y, width, height }, others.map((one) => ({ x: one.x, y: one.y, width: one.width, height: one.height })), row, screen);
	return { x: free.x, y: free.y, width: free.width, height: free.height };
}

export interface ChatAsk {
	/** The tab it shows. */
	tab?: string;
	/** A message to show, by its place in the conversation. */
	at?: number;
	/** A file to put with the message being written, by its URL. */
	attach?: string;
}

/** Opens an agent's chat on the canvas in front, or brings the one there forward, and gives it the keys. */
export async function openChat(agent: string, ask: ChatAsk = {}): Promise<void> {
	await call("window.open", { url: chatUrl(agent), ...(await firstPlace(agent)) });
	spokenTo(agent);
	const page = await pageOf(agent);
	// nothing in a page can have the keys before it is shown
	await page?.started;
	await page?.runControl("show", ask as Record<string, Json>, () => undefined, { kind: "person" });
}

/** Chats left open before they were windows (a list in `composer`): each becomes a window on the canvas in front, once. */
export async function takeOldChats(): Promise<void> {
	const { shown, agent } = deck.workspace.composer;
	if (!shown) return;
	await call("workspace.update", { set: { composer: { agent, open: false, shown: null, minimized: null } } } as never);
	for (const url of shown) {
		const id = url.replace(/^#agent\//, "");
		if (deck.agents.some((one) => one.id === id)) await call("window.open", { url: chatUrl(id), ...(await firstPlace(id)) });
	}
}
