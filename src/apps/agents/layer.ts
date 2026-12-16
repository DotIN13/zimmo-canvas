// The Agents app's layer (spec 3.6, D.16): the agents, floating in front of the canvas. Each is a
// face in a ring that says how far its one task has got; resting the pointer on it shows what it is
// doing now, and pressing it opens its chat beside it, with the task's story on a second tab. One
// chat is open at a time; the person moves and sizes it, and it stays so (panel.ts, grips.ts), or
// minimizes it to the tray, where the page shows it beside the minimized windows. A small bar holds the way into the Progress app and the plus that makes
// an agent; pressing and holding the plus tucks every face away behind a count.
//
// The row has a few seats however many agents there are (crowd.ts says who sits). The rest are
// behind the button at its end, which opens the list of them all (roster.ts).
//
// A face keeps its size and its place on the screen however the canvas is panned or zoomed, is
// dragged anywhere and stays there, and while its agent changes something on the canvas in front
// it stands beside that item. Everything drawn here is made of the agent kit's parts
// (src/kit/agents), the same any app can use. Which chat is open is the workspace's to keep
// (`composer`), so a link to an agent pressed anywhere opens it here.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "../../kit/agents/agents.css";
import "./layer.css";

import { ChevronsRight, ListChecks, MessageSquare, Pin, PinOff, Plus, Settings2, Undo2 } from "lucide";
import type { IconNode } from "lucide";
import type { Agent, Json } from "../../api/gen/api.ts";
import rules from "../../../rules/agents.json";
import { aboutDesk, agentFace, agentsOf, chat, idOf, peek, ringOf, urlOf, waitingAsk, type Chat, type ChatTab, type OpenAsk, type Ring } from "../../kit/agents/index.ts";
import { workOf } from "../../kit/agents/ring.ts";
import { useAccent } from "../shared/accent.ts";
import { openApp, openUrl, startApp } from "../shared/app.ts";
import { ICON } from "../shared/controls.ts";
import { fill, h, icon, morph } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { attempt } from "../shared/panels.ts";
import { keepSolid } from "../shared/solid.ts";
import { groupOf, seated, unseen } from "./crowd.ts";
import { edges, movedBy } from "./grips.ts";
import { chatBox, isChanged, leftAt, leftFrom, pulled, trayBox, type Box, type Left } from "./panel.ts";
import { roster } from "./roster.ts";
import { TOP, beside, driftSpot, keepOf, keptSpot, onScreen, pushApart, rowSeats, rowSpot, type Kept, type Spot } from "./spots.ts";

const accent = useAccent("agents");
const zimmo = await startApp();
accent(zimmo);
const agents = agentsOf(zimmo);
const root = document.getElementById("layer")!;

// ---- what the person left, kept as the app's own state: where faces were dragged to, whether they
// are tucked away, whose faces always have a seat, the finished task of each agent whose chat was
// opened since it ended, and where the chat was moved to and how large

const kept = <T,>(key: string, otherwise: T): T => {
	const value = zimmo.state.get(key);
	return typeof value === typeof otherwise && value !== null && !Array.isArray(value) ? (value as T) : otherwise;
};
let places = kept<Record<string, Kept>>("places", {});
let tucked = kept("tucked", false);
let pins = kept<Record<string, boolean>>("pins", {});
let read = kept<Record<string, string>>("read", {});
let chatLeft: Left = leftFrom(zimmo.state.get("chat"));
/** Keeps one of them, quietly: where the person left something is told to no agent. */
const keep = (key: string, value: Json) => void zimmo.state.set(key, value, { quiet: true }).catch(() => undefined);

// ---- what this page holds while it is open

const narrow = matchMedia("(max-width: 640px)");
/** How long the plus is held to tuck the faces away, in milliseconds. */
const HOLD = 500;
/** Where the row starts: under the bar and a gap. */
const ROW = TOP + 40 + rules.face.gap;

/** The chat that is open. */
let open: { id: string; chat: Chat } | null = null;
/** The agents whose chats are minimized, as the workspace keeps them; the last one put away is last. */
let minimized: string[] = [];
/** Those of them this page had open: kept as they were, with what was typed in them. */
const waiting = new Map<string, Chat>();
/** The agent spoken to last: whose chat the keys open. */
let last: string | null = null;
/** The agent whose peek shows. */
let peeked: string | null = null;
/** The face being dragged, and where its slot is now. */
let dragging: { id: string; spot: Spot } | null = null;
/** The chat being moved or sized: where it stood when the pull began, and where it is now. */
let pulling: { start: Box; box: Box; pull: Parameters<typeof pulled>[1] } | null = null;
/** The menu of a face, where the pointer asked for it. */
let menu: { id: string; x: number; y: number } | null = null;
/** What the button at the row's end is called among the faces' slots; no agent has this id. */
const MORE = "";
/** True while the list of every agent is open. */
let listing = false;
/** On a phone the faces are tucked until the person opens them, whatever was kept. */
let openedOnPhone = false;
/** The question each asking agent waits on, with its answers. */
const asks = new Map<string, OpenAsk>();
/** Where each agent is at work on a canvas, until the mark runs out (E.5). */
const marks = new Map<string, { canvas: string; point: Spot; expires: number; since: number }>();
/** Every face on the page: its button, what it was last drawn from, and its slot. */
const faces = new Map<string, { button: HTMLButtonElement; drawn: string; spot: Spot }>();
/** Who stands on the screen since the last draw: those in the row in its order, those beside the canvas item they are changing with no seat of their own, and those out of sight. */
let standing: { row: Agent[]; visiting: Agent[]; rest: Agent[] } = { row: [], visiting: [], rest: [] };

const screen = () => ({ width: window.innerWidth, height: window.innerHeight });
const hidden = () => (narrow.matches ? !openedOnPhone : tucked);
const ringFor = (agent: Agent): Ring => ringOf(agent, agents.story(agent.id), read[agent.id]);
const atWork = () => agents.all().filter((agent) => agent.status === "working" || agent.status === "asking").length;

// ---- the parts of the page

const faceRow = h("div", { class: "l-faces" });
const bar = h("div", { class: "z-glass l-bar", "data-solid": "10", role: "toolbar", "aria-label": "Agents" });
const peekHost = h("div", { class: "l-peek", hidden: true });
const chatHost = h("div", { class: "l-beside l-chat", "data-solid": "16", hidden: true });
const listHost = h("div", { class: "l-beside l-list", "data-solid": "16", hidden: true });
/** The button at the row's end, to every agent. */
const more = h("button", { class: "l-more", type: "button", "data-solid": "8", hidden: true, onclick: () => showList(!listing) });
const menuHost = h("div", { class: "l-menu", hidden: true });
root.append(faceRow, more, bar, chatHost, listHost, peekHost, menuHost);
const solid = keepSolid(zimmo, root);

// ---- opening the other apps

const progress = (agent?: string) => void attempt(openApp(zimmo, "progress", { task: null, agent: agent ? urlOf(agent) : null }));
const settings = (agent: string) => void attempt(openApp(zimmo, "agents", { agent: urlOf(agent), view: null }));
const newAgent = () => void attempt(openApp(zimmo, "agents", { view: "new" }));

// ---- the chat: one at a time, beside its face

/**
 * Tells the workspace which chat is open. The workspace says every change back to every page,
 * this one too. While the telling is on its way nothing heard is news (it was said before the
 * workspace had this page's word); for a moment after, this page's own word coming back is let
 * pass, and anything else is followed.
 */
type ChatSaid = { agent?: string | null; open?: boolean; minimized?: string[] } | undefined;
const chatKey = (composer: ChatSaid): string => [composer?.open && composer.agent ? composer.agent : "closed", ...(composer?.minimized ?? [])].join(" ");
let telling = 0;
const told: { key: string; until: number }[] = [];
function tellWorkspace(chat: { agent?: string; open: boolean }) {
	const composer = { ...chat, minimized: minimized.filter((id) => agents.get(id)).map(urlOf) };
	telling++;
	void zimmo.call("workspace.update", { set: { composer } }).then(
		() => void told.push({ key: chatKey(composer), until: Date.now() + 400 }),
		() => undefined,
	).finally(() => telling--);
}
/** Whether a change the workspace tells of is this page's own word, on its way or coming back. */
function ownWord(composer: ChatSaid): boolean {
	if (telling > 0) return true;
	const now = Date.now();
	while (told[0] && told[0].until < now) told.shift();
	const at = told.findIndex((one) => one.key === chatKey(composer));
	if (at < 0) return false;
	told.splice(0, at + 1);
	return true;
}

/** Keeps how the person left the chat. */
function leaveChat(left: Left) {
	chatLeft = leftFrom(left);
	keep("chat", chatLeft as unknown as Json);
}

/** Plays the chat into its place in the tray, or out of it. */
function glide(way: "in" | "out"): Animation | null {
	if (matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
	const [from, tray] = [chatHost.getBoundingClientRect(), trayBox(screen())];
	const small = { transform: `translate(${tray.x + tray.width / 2 - from.x - from.width / 2}px, ${tray.y + tray.height / 2 - from.y - from.height / 2}px) scale(${Math.min(0.3, tray.width / from.width)})`, opacity: 0, transformOrigin: "50% 50%" };
	const whole = { transform: "none", opacity: 1, transformOrigin: "50% 50%" };
	const playing = chatHost.animate(way === "in" ? [whole, small] : [small, whole], { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: way === "in" ? "forwards" : "none" });
	solid.again();
	return playing;
}

/** Takes the open chat off the page and keeps it as it is, to come back to. */
function stow() {
	if (!open) return;
	waiting.set(open.id, open.chat);
	open = null;
	pulling = null;
	fill(chatHost);
}

/** Minimizes the open chat: it goes to the tray, as a window does. */
let minimizing = false;
async function minimize() {
	const going = open;
	if (!going || minimizing) return;
	minimizing = true;
	const playing = glide("in");
	await playing?.finished.catch(() => undefined);
	minimizing = false;
	// closed, or another one opened, while it was on its way
	if (open === going) {
		const button = faces.get(going.id)?.button;
		minimized = [...minimized.filter((id) => id !== going.id), going.id];
		stow();
		tellWorkspace({ open: false });
		draw();
		if (document.hasFocus()) button?.focus({ preventScroll: true });
	}
	playing?.cancel();
}

/** What moves the chat by its top and sizes it by its edges. */
const handling = {
	// a sheet fills the foot of a phone's screen, and what is kept is how a wide screen was left
	ready: () => Boolean(open) && !narrow.matches && !chatHost.hasAttribute("data-sheet"),
	pull(pull: Parameters<typeof pulled>[1], dx: number, dy: number) {
		const now = chatHost.getBoundingClientRect();
		pulling ??= { start: { x: now.x, y: now.y, width: now.width, height: now.height }, box: now, pull };
		pulling.box = pulled(pulling.start, pull, dx, dy, screen());
		place();
	},
	end() {
		const spot = open && faces.get(open.id)?.spot;
		if (pulling && spot) leaveChat(leftAt(pulling.box, pulling.pull, chatLeft, spot, screen()));
		pulling = null;
		place();
	},
};
const chatEdges = edges(handling);

function openChat(id: string, how: { tab?: ChatTab; at?: number; focus?: boolean; tell?: boolean } = {}) {
	if (!agents.get(id)) return;
	last = id;
	const back = minimized.includes(id);
	minimized = minimized.filter((one) => one !== id);
	if (open?.id !== id) {
		open?.chat.dispose();
		const made = waiting.get(id) ?? chat(zimmo, agents, {
			agent: id,
			...(how.tab ? { tab: how.tab } : {}),
			about: () => aboutDesk(zimmo, agents),
			selection: () => (zimmo.desk.window ? [] : zimmo.desk.selection),
			project: () => zimmo.desk.canvas,
			open: (url) => void attempt(openUrl(zimmo, url)),
			progress: () => progress(id),
			settings: () => settings(id),
			usage: () => void attempt(openApp(zimmo, "settings", { view: "usage" })),
			close: () => closeChat(),
			minimize: () => void minimize(),
			menu: () => (isChanged(chatLeft) && !narrow.matches ? [{ label: "Put back beside its face", icon: Undo2, press: () => (leaveChat({}), draw()) }] : []),
		});
		open = { id, chat: made };
		fill(chatHost, made.element, chatEdges);
		if (waiting.delete(id)) {
			if (how.tab) made.show(how.tab);
			// what is in front may have changed while it waited
			made.draw();
		} else movedBy(made.element.querySelectorAll<HTMLElement>(".z-chat-head, .z-chat-tabs"), handling);
		if (how.tell !== false) tellWorkspace({ agent: urlOf(id), open: true });
	} else if (how.tab) open.chat.show(how.tab);
	peeked = null;
	menu = null;
	listing = false;
	// it grows out of the tray or pops open, never both
	chatHost.toggleAttribute("data-from-tray", back);
	draw();
	if (back) glide("out");
	if (how.at !== undefined) open.chat.reveal(how.at);
	if (how.focus !== false) {
		window.focus();
		open.chat.focus();
	}
}

function closeChat(tell = true) {
	if (!open) return;
	const button = faces.get(open.id)?.button;
	open.chat.dispose();
	open = null;
	pulling = null;
	fill(chatHost);
	if (tell) tellWorkspace({ open: false });
	draw();
	// the keys stay with the face the chat belonged to, so the arrows and Enter go on from there
	if (document.hasFocus()) button?.focus({ preventScroll: true });
}

// ---- every agent, in a list at the row's end

/** Keeps an agent's face on screen whatever it does, or lets it go. */
function pin(id: string, on: boolean) {
	const { [id]: _was, ...others } = pins;
	pins = on ? { ...others, [id]: true } : others;
	keep("pins", pins);
	draw();
}
const everyone = roster(agents, { ring: ringFor, pinned: (id) => Boolean(pins[id]), pin, choose: (id) => openChat(id), close: () => showList(false) });
listHost.append(everyone.element);

function showList(on: boolean) {
	if (on) {
		// one panel at a time: the list stands where the chat would
		closeChat();
		peeked = null;
		menu = null;
	}
	listing = on;
	draw();
	if (!on) return void (document.hasFocus() && more.focus({ preventScroll: true }));
	window.focus();
	// a finger came to look through it; keys are for a field it presses itself
	if (matchMedia("(pointer: fine)").matches) everyone.focus();
}

// ---- the faces

function faceOf(id: string): HTMLButtonElement {
	const button = h("button", { class: "l-face", type: "button", "data-agent": id, "data-solid": "6" });
	let rest = 0;
	let dragged = false;
	button.addEventListener("pointerdown", (event) => {
		dragged = false;
		if (event.button !== 0) return;
		const from = { x: event.clientX, y: event.clientY };
		const start = faces.get(id)?.spot ?? { x: 0, y: 0 };
		const move = (now: PointerEvent) => {
			const [dx, dy] = [now.clientX - from.x, now.clientY - from.y];
			if (!dragging && Math.hypot(dx, dy) < 6) return;
			dragged = true;
			peeked = null;
			dragging = { id, spot: onScreen({ x: start.x + dx, y: start.y + dy }, screen()) };
			place();
		};
		const end = () => {
			button.removeEventListener("pointermove", move);
			button.removeEventListener("pointerup", end);
			button.removeEventListener("pointercancel", end);
			if (!dragging) return;
			// it stays where it was let go, on every canvas
			places = { ...places, [id]: keepOf(dragging.spot, screen()) };
			keep("places", places as unknown as Json);
			dragging = null;
			draw();
		};
		button.setPointerCapture(event.pointerId);
		button.addEventListener("pointermove", move);
		button.addEventListener("pointerup", end);
		button.addEventListener("pointercancel", end);
	});
	button.addEventListener("click", () => {
		// the press that ends a drag opens nothing
		if (dragged) return void (dragged = false);
		if (open?.id === id) closeChat();
		else openChat(id);
	});
	button.addEventListener("contextmenu", (event) => {
		event.preventDefault();
		peeked = null;
		menu = { id, x: event.clientX, y: event.clientY };
		draw();
	});
	// the peek opens after a short rest on the face, and leaves a moment after the pointer does
	button.addEventListener("pointerenter", (event) => {
		if (event.pointerType !== "mouse" || dragging || open?.id === id) return;
		clearTimeout(leaving);
		clearTimeout(rest);
		rest = window.setTimeout(() => showPeek(id), peeked ? 0 : rules.peek.rest);
	});
	button.addEventListener("pointerleave", () => {
		clearTimeout(rest);
		leaveSoon();
	});
	// a face in focus by the keys shows its peek at once
	button.addEventListener("focus", () => {
		if (button.matches(":focus-visible") && open?.id !== id) showPeek(id);
	});
	button.addEventListener("blur", () => {
		if (peeked === id) leaveSoon();
	});
	return button;
}

let leaving = 0;
function showPeek(id: string) {
	if (dragging || open?.id === id || menu) return;
	clearTimeout(leaving);
	if (peeked === id) return;
	peeked = id;
	draw();
}
function leaveSoon() {
	clearTimeout(leaving);
	leaving = window.setTimeout(() => {
		if (!peeked) return;
		peeked = null;
		draw();
	}, rules.peek.leave);
}
peekHost.addEventListener("pointerenter", () => clearTimeout(leaving));
peekHost.addEventListener("pointerleave", leaveSoon);

/** The agents at work now on the canvas in front, the newest to start first. */
function atCanvas(): string[] {
	const now = Date.now();
	return [...marks].filter(([, mark]) => mark.expires > now && mark.canvas === zimmo.desk.canvas).sort((a, b) => b[1].since - a[1].since).map(([id]) => id).slice(0, rules.drift.most);
}

/** Chooses who stands on the screen (crowd.ts). */
function choose(): typeof standing {
	if (hidden()) return { row: [], visiting: [], rest: [] };
	const all = agents.all();
	const unplaced = all.filter((agent) => !places[agent.id]);
	const seats = seated(
		unplaced.map((agent) => ({ id: agent.id, state: ringFor(agent).state, open: open?.id === agent.id, kept: Boolean(pins[agent.id]) || last === agent.id })),
		rowSeats(unplaced.length, screen(), ROW),
		new Set(faces.keys()),
	);
	const here = new Set(atCanvas());
	const row = unplaced.filter((agent) => seats.has(agent.id));
	const visiting = unplaced.filter((agent) => !seats.has(agent.id) && here.has(agent.id));
	return { row, visiting, rest: unplaced.filter((agent) => !seats.has(agent.id) && !here.has(agent.id)) };
}

// ---- drawing: what each part shows, then where each stands

function draw() {
	standing = choose();
	const shown = hidden() ? [] : agents.all().filter((agent) => !standing.rest.includes(agent));
	// the chat of an agent that is gone, or put away with every face, closes
	if (open && (!agents.get(open.id) || hidden())) return closeChat();
	if (listing && !standing.rest.length) listing = false;
	if (peeked && !shown.some((agent) => agent.id === peeked)) peeked = null;
	if (menu && !shown.some((agent) => agent.id === menu?.id)) menu = null;

	// what an agent finished is read once its chat is open
	const opened = open && agents.get(open.id);
	const reading = opened && workOf(opened, agents.story(opened.id));
	if (open && reading && reading.status === "done" && read[open.id] !== reading.id) {
		read = { ...read, [open.id]: reading.id };
		keep("read", read);
	}

	for (const agent of shown) {
		let entry = faces.get(agent.id);
		if (!entry) {
			entry = { button: faceOf(agent.id), drawn: "", spot: { x: 0, y: 0 } };
			faces.set(agent.id, entry);
			faceRow.append(entry.button);
		}
		const ring = ringFor(agent);
		const drawnFrom = JSON.stringify([agent.name, agent.face, ring]);
		if (entry.drawn !== drawnFrom) {
			entry.drawn = drawnFrom;
			fill(entry.button, agentFace(agent, ring, ring.state === "none" ? rules.face.quiet : rules.face.size));
			// the mark hangs over the face's edge: it names its own box, or it would be cut off there (D.16)
			entry.button.querySelector(".z-agent-mark")?.setAttribute("data-solid", "4");
			entry.button.dataset.state = ring.state;
			entry.button.setAttribute("aria-label", `${agent.name}: ${ring.state === "none" ? "no task" : ring.state}. Open its chat`);
		}
		entry.button.setAttribute("aria-expanded", String(open?.id === agent.id));
	}
	for (const [id, entry] of faces) {
		if (shown.some((agent) => agent.id === id)) continue;
		entry.button.remove();
		faces.delete(id);
	}

	drawBar();
	drawMore();
	drawPeek();
	drawMenu();
	chatHost.hidden = !open;
	listHost.hidden = !listing;
	if (listing) everyone.draw();
	place();
}

/** A small count over an edge: the agents out of sight that need the person, or have something finished to read. */
function unseenMark(out: Agent[]) {
	const mark = unseen(out.map((agent) => ringFor(agent).state));
	return mark && h("span", { class: "l-unseen", "data-group": mark.group, "data-solid": "4" }, mark.count > 99 ? "99+" : String(mark.count));
}

function drawMore() {
	const { rest } = standing;
	more.hidden = !rest.length;
	if (!rest.length) return;
	const mark = unseen(rest.map((agent) => ringFor(agent).state));
	const said = mark ? `, ${mark.count} ${mark.group === "needs" ? `${mark.count === 1 ? "needs" : "need"} you` : "finished"}` : "";
	more.title = `${rest.length} more ${rest.length === 1 ? "agent" : "agents"}${said}. Find one`;
	more.setAttribute("aria-label", `All agents: ${rest.length} more${said}`);
	more.setAttribute("aria-expanded", String(listing));
	morph(more, h("span", { class: "l-more-count" }, faces.size ? `+${rest.length}` : String(rest.length)), unseenMark(rest));
}

function drawBar() {
	const all = agents.all();
	const working = atWork();
	const progressButton = h(
		"button",
		{ class: "z-icon-button l-progress", type: "button", title: working ? `Progress: ${working} at work` : "Progress: every task", "aria-label": "Open Progress", onclick: () => progress() },
		icon(ListChecks, ICON.button),
		working > 0 && h("span", { class: "l-count" }, String(working)),
	);
	if (hidden()) {
		morph(
			bar,
			all.length > 0 &&
				h(
					"button",
					{ class: "l-tucked", type: "button", title: "Show the agents", onclick: () => tuck(false) },
					// those that need the person are the faces it shows first
					h("span", { class: "l-tucked-faces" }, [...all].sort((a, b) => Number(groupOf(ringFor(b).state) === "needs") - Number(groupOf(ringFor(a).state) === "needs")).slice(0, narrow.matches ? 1 : 3).map((agent) => face(agent, 24))),
					h("span", null, narrow.matches ? String(all.length) : `${all.length} ${all.length === 1 ? "agent" : "agents"}`),
					unseenMark(all),
				),
			progressButton,
			all.length === 0 && plusButton,
		);
		return;
	}
	morph(
		bar,
		progressButton,
		plusButton,
		all.length > 0 && h("button", { class: "z-icon-button l-tuck", type: "button", title: "Tuck the agents away", "aria-label": "Tuck the agents away", onclick: () => tuck(true) }, icon(ChevronsRight, ICON.button)),
	);
}

/** The plus: a press makes an agent; held, it tucks every face away. Made once, so a hold is not lost to a redraw. */
const plusButton = (() => {
	let held = 0;
	let tuckedByHold = false;
	const button = h("button", { class: "z-icon-button l-plus", type: "button", title: "New agent. Press and hold to tuck the agents away", "aria-label": "New agent" }, icon(Plus, ICON.button));
	button.addEventListener("pointerdown", (event) => {
		tuckedByHold = false;
		if (event.button !== 0 || hidden()) return;
		held = window.setTimeout(() => {
			tuckedByHold = true;
			tuck(true);
		}, HOLD);
	});
	for (const name of ["pointerup", "pointerleave", "pointercancel"]) button.addEventListener(name, () => clearTimeout(held));
	button.addEventListener("click", () => {
		if (tuckedByHold) return void (tuckedByHold = false);
		newAgent();
	});
	return button;
})();

function tuck(away: boolean) {
	// on a phone it is for now only: what is kept is how a wide screen was left
	if (narrow.matches) openedOnPhone = !away;
	else {
		tucked = away;
		keep("tucked", away);
	}
	draw();
}

function drawPeek() {
	const agent = peeked ? agents.get(peeked) : undefined;
	peekHost.hidden = !agent;
	if (!agent) return fill(peekHost);
	const id = agent.id;
	morph(
		peekHost,
		peek(agent, agents.story(id), ringFor(agent), asks.get(id), {
			answer: (ask, value) => void attempt(zimmo.call("agent.answer", { agent: id, ask, value })),
			progress: () => progress(id),
		}),
	);
	peekHost.firstElementChild?.setAttribute("data-solid", "10");
}

function drawMenu() {
	const agent = menu ? agents.get(menu.id) : undefined;
	menuHost.hidden = !agent;
	if (!agent) return fill(menuHost);
	const id = agent.id;
	const item = (label: string, drawn: IconNode, press: () => void) =>
		h("button", { class: "z-menu-item", type: "button", role: "menuitem", onclick: () => { menu = null; draw(); press(); } }, icon(drawn, ICON.button), h("span", null, label));
	fill(
		menuHost,
		h(
			"div",
			{ class: "z-menu z-panel z-pop", role: "menu", "aria-label": agent.name, "data-solid": "10" },
			item("Chat", MessageSquare, () => openChat(id)),
			item("Its task, step by step", ListChecks, () => openChat(id, { tab: "progress" })),
			item("Open in Progress", ListChecks, () => progress(id)),
			item("Agent settings", Settings2, () => settings(id)),
			// with a seat for everyone there is nothing to keep it from
			!places[id] && (pins[id] || standing.rest.length > 0) && item(pins[id] ? "No longer keep on screen" : "Keep on screen", pins[id] ? PinOff : Pin, () => pin(id, !pins[id])),
			places[id] &&
				item("Put back in the row", Undo2, () => {
					const { [id]: _gone, ...rest } = places;
					places = rest;
					keep("places", places as unknown as Json);
					draw();
				}),
		),
	);
	menuHost.querySelector<HTMLElement>(".z-menu-item")?.focus({ preventScroll: true });
}

/** Stands every face in its slot, and the peek, the chat, the list and the menu beside theirs. */
function place() {
	const size = screen();
	const desk = zimmo.desk;
	const now = Date.now();
	const spots = new Map<string, Spot>();
	standing.row.forEach((agent, at) => spots.set(agent.id, rowSpot(at, size, ROW)));
	const end = rowSpot(standing.row.length, size, ROW);
	// one with no seat comes out from the button, and goes back behind it
	for (const agent of standing.visiting) spots.set(agent.id, end);
	const following = new Set<string>();
	const here = new Set(desk.camera ? atCanvas() : []);
	for (const id of faces.keys()) {
		const left = places[id];
		if (left) spots.set(id, keptSpot(left, size));
		// at work on the canvas in front, it stands beside what it is changing; its chat, once open, keeps it home
		const mark = here.has(id) && open?.id !== id && dragging?.id !== id ? marks.get(id) : undefined;
		if (mark && desk.camera) {
			spots.set(id, driftSpot(mark.point, desk.camera, size));
			// once it has glided there it follows the camera frame by frame, with no easing behind it
			if (now - mark.since > 300) following.add(id);
		}
	}
	if (dragging) spots.set(dragging.id, dragging.spot);
	// the button is in the way of the faces like one of them, and stays where it is
	if (standing.rest.length) spots.set(MORE, end);
	pushApart(spots, new Set([MORE, dragging?.id, open?.id].filter((id): id is string => Boolean(id))), size);
	more.style.transform = `translate(${Math.round(end.x)}px, ${Math.round(end.y)}px)`;
	for (const [id, entry] of faces) {
		const spot = spots.get(id);
		if (!spot) continue;
		entry.spot = spot;
		entry.button.style.transform = `translate(${Math.round(spot.x)}px, ${Math.round(spot.y)}px)`;
		entry.button.toggleAttribute("data-moving", dragging?.id === id || following.has(id));
		entry.button.toggleAttribute("data-dragging", dragging?.id === id);
	}

	const openSpot = open && faces.get(open.id)?.spot;
	const sheet = openSpot ? stand(chatHost, pulling?.box ?? (narrow.matches ? null : chatBox(chatLeft, openSpot, size))) : listing && stand(listHost, narrow.matches ? null : beside(end, rules.list, size, rules.list.gap));
	zimmo.layer?.cover(sheet);
	const peekSpot = peeked && faces.get(peeked)?.spot;
	if (peeked && peekSpot) {
		const at = beside(peekSpot, { width: rules.peek.width, height: peekHost.offsetHeight, least: 200 }, size, 10);
		peekHost.hidden = !at;
		if (at) peekHost.style.cssText = `left:${at.x}px;top:${Math.max(TOP, Math.min(peekSpot.y, size.height - peekHost.offsetHeight - 12))}px;width:${at.width}px`;
	}
	if (menu) {
		const box = menuHost.firstElementChild?.getBoundingClientRect();
		menuHost.style.cssText = `left:${Math.max(8, Math.min(menu.x, size.width - (box?.width ?? 220) - 8))}px;top:${Math.max(TOP, Math.min(menu.y, size.height - (box?.height ?? 200) - 8))}px`;
	}
	solid.again();
}

/** Stands the chat or the list in its place. With none (no room beside its face or button, on a phone) it is a sheet that rises from the bottom, and the answer is true. */
function stand(host: HTMLElement, at: (Box & { side?: string }) | null): boolean {
	host.toggleAttribute("data-sheet", !at);
	host.dataset.side = at?.side ?? "";
	host.style.cssText = at ? `left:${at.x}px;top:${at.y}px;width:${at.width}px;height:${at.height}px;--z-chat-wide:${at.width}px;--z-chat-tall:${at.height}px` : "";
	return !at;
}

// ---- what the page hears

/**
 * The question each asking agent waits on, read when it starts asking. The agent is said to be
 * asking a moment before its question is in its conversation, so a read that finds none is made
 * again shortly, a few times.
 */
function readAsks(triesLeft = 4) {
	// only for faces on the screen: a peek is all that shows them
	const asking = new Set([...faces.keys()].filter((id) => agents.get(id)?.status === "asking"));
	for (const id of asks.keys()) if (!asking.has(id)) asks.delete(id);
	for (const id of asking) {
		if (asks.has(id)) continue;
		void zimmo.call("agent.events", { agent: id }).then((events) => {
			if (agents.get(id)?.status !== "asking") return;
			const waiting = waitingAsk(events as never);
			if (!waiting) return void (triesLeft > 0 && window.setTimeout(() => readAsks(triesLeft - 1), 400));
			asks.set(id, waiting);
			if (peeked === id) draw();
		}).catch(() => undefined);
	}
}

/** Draws on the next frame, once for all that changed until then: a hundred agents at work change often. */
let coming = 0;
const soon = () => {
	coming ||= requestAnimationFrame(() => {
		coming = 0;
		draw();
		readAsks();
	});
};
agents.on(soon);

// an agent at work on a canvas: its face goes beside what it changes, until the mark runs out
zimmo.hear(["agent.presence"], (_name, data) => {
	const mark = data as { agent: string; canvas: string; position?: Spot | null; expires: number };
	const id = idOf(mark.agent);
	if (!mark.position) return void marks.delete(id);
	marks.set(id, { canvas: mark.canvas, point: mark.position, expires: mark.expires, since: marks.get(id)?.since ?? Date.now() });
	// one with no face on the screen gets one, by the item it changes
	if (faces.has(id)) place();
	else draw();
	// placed again once it has glided there, and once more when the mark has run out and it floats home
	window.setTimeout(place, 320);
	window.setTimeout(() => {
		if ((marks.get(id)?.expires ?? 0) <= Date.now()) marks.delete(id);
		draw();
	}, Math.max(0, mark.expires - Date.now()) + 60);
});

// the canvas moved under a face that follows an item; or what a message would be about changed
let aboutWas = "";
zimmo.on("desk", (desk) => {
	if (marks.size > 0) place();
	const words = `${desk.canvas}\n${desk.camera ? "drawn" : ""}\n${desk.selection.join(" ")}\n${desk.window ?? ""}`;
	if (words === aboutWas) return;
	aboutWas = words;
	open?.chat.draw();
});

/** Takes which chat the workspace says is open: a link to an agent pressed in another app, or on another screen. */
function follow(composer: ChatSaid, focus: boolean) {
	const id = composer?.agent ? idOf(composer.agent) : null;
	if (id) last = id;
	minimized = (composer?.minimized ?? []).map(idOf);
	if (composer?.open && id && agents.get(id)) {
		if (open?.id !== id) {
			if (hidden()) openedOnPhone = true;
			if (!narrow.matches && tucked) tucked = false;
			openChat(id, { tell: false, focus });
		}
	} else if (open && minimized.includes(open.id)) {
		// minimized on another screen: here too it waits as it was
		stow();
		draw();
	} else if (open) closeChat(false);
	for (const [one, kept] of waiting) {
		if (minimized.includes(one)) continue;
		kept.dispose();
		waiting.delete(one);
	}
}
zimmo.hear(["workspace.changed"], (_name, data) => {
	const composer = (data as { workspace?: { composer?: ChatSaid } }).workspace?.composer;
	if (!ownWord(composer)) follow(composer, true);
});

// another screen of the person's moved a face or tucked them away
zimmo.on("state", () => {
	places = kept<Record<string, Kept>>("places", {});
	tucked = kept("tucked", false);
	pins = kept<Record<string, boolean>>("pins", {});
	read = kept<Record<string, string>>("read", {});
	chatLeft = leftFrom(zimmo.state.get("chat"));
	draw();
});

// a shorter screen has fewer seats
window.addEventListener("resize", draw);
// a screen turned narrow starts with the faces tucked, however it was left when it was last narrow
narrow.addEventListener("change", () => {
	openedOnPhone = false;
	draw();
});
// pressing the canvas or a window puts away what was only passing: the peek, a face's menu and the list
window.addEventListener("blur", () => {
	if (!peeked && !menu && !listing) return;
	peeked = null;
	menu = null;
	listing = false;
	draw();
});
document.addEventListener("pointerdown", (event) => {
	if (!menu || menuHost.contains(event.target as Node)) return;
	menu = null;
	draw();
}, true);

document.addEventListener("keydown", (event) => {
	const typing = (event.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]");
	if (event.defaultPrevented) return;
	if (event.key === "Escape") {
		if (menu || peeked) {
			menu = null;
			peeked = null;
			draw();
		} else if (listing) showList(false);
		else if (open) closeChat();
		else return;
		event.preventDefault();
		return;
	}
	// the arrows move from face to face, in the order they stand on the screen
	if (!typing && event.key.startsWith("Arrow") && (event.target as Element | null)?.closest?.(".l-face, .l-more")) {
		const order: HTMLButtonElement[] = [...faces.values()].sort((a, b) => a.spot.y - b.spot.y || a.spot.x - b.spot.x).map((entry) => entry.button);
		if (!more.hidden) order.push(more);
		const at = order.indexOf(document.activeElement as HTMLButtonElement);
		const next = order[(at + (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) + order.length) % order.length];
		next?.focus();
		event.preventDefault();
	}
});

// ---- what the page that holds the layer can ask of it: the keys that open the chat, a link to an
// agent, a message found by search

zimmo.expose({
	title: "Agents",
	controls: {
		talk: {
			label: "Open an agent's chat",
			args: {
				agent: { type: "text", label: "The agent; left out, the one spoken to last", required: false },
				at: { type: "number", label: "A message to show, by its place in the conversation", required: false },
				toggle: { type: "switch", label: "Close the chat when it is open", required: false },
			},
			run(args) {
				const asked = typeof args.agent === "string" && args.agent ? idOf(args.agent) : null;
				if (args.toggle === true && open && (!asked || asked === open.id)) return void closeChat();
				const id = asked ?? open?.id ?? (last && agents.get(last) ? last : agents.all()[0]?.id);
				if (!id || !agents.get(id)) return false;
				if (hidden()) tuck(false);
				openChat(id, typeof args.at === "number" ? { at: args.at } : {});
				return true;
			},
		},
	},
});

// ---- starting: the agents, then the chat the workspace says was left open

await agents.ready;
draw();
readAsks();
void zimmo.call("workspace.read", {}).then((workspace) => follow((workspace as { composer?: ChatSaid }).composer, false)).catch(() => undefined);
