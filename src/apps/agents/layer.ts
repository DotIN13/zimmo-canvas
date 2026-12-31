// The Agents app's layer (spec 3.6, D.16): the agents, floating in front of the canvas. Each is a
// small face that says by its colour, a hairline and a dot how its one task stands. One bubble of
// words serves them all (bubble.ts): it says once what is new, names the face under the pointer and
// what it does, and grows into the whole peek when the pointer rests. Pressing a face opens its
// agent's chat, a window of its own beside it, however many others are open (chats.ts). Over the
// row is a plus that opens into the way to the Progress app, the list and tucking every face away
// (bar.ts).
//
// The row has a few seats however many agents there are (crowd.ts says who sits). The rest are
// three beads at its end, which open the list of them all (roster.ts). Everything that moves here
// moves on springs (springs.ts).
//
// A face keeps its size and its place on the screen however the canvas is panned or zoomed, is
// dragged anywhere and stays there, and while its agent changes something on the canvas in front
// it stands beside that item. Everything drawn here is made of the agent kit's parts
// (src/kit/agents), the same any app can use.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "../../kit/agents/agents.css";
import "./layer.css";

import { ListChecks, MessageSquare, Pin, PinOff, Settings2, Undo2 } from "lucide";
import type { IconNode } from "lucide";
import type { Agent, Json } from "../../api/gen/api.ts";
import rules from "../../../rules/agents.json";
import { aboutDesk, agentFace, agentsOf, chat, idOf, peek, ringOf, urlOf, waitingAsk, type OpenAsk, type Ring } from "../../kit/agents/index.ts";
import { readRuntimes } from "../../kit/agents/paying.ts";
import { workOf } from "../../kit/agents/ring.ts";
import { useAccent } from "../shared/accent.ts";
import { openApp, openUrl, startApp } from "../shared/app.ts";
import { ICON } from "../shared/controls.ts";
import { fill, h, icon, morph, type Child } from "../shared/dom.ts";
import { attempt } from "../shared/panels.ts";
import { keepSolid } from "../shared/solid.ts";
import { bar } from "./bar.ts";
import { bubble } from "./bubble.ts";
import { chatWindows, stand, type ChatSaid } from "./chats.ts";
import { endOf, lineOf, seated, unseen } from "./crowd.ts";
import type { Runtime } from "./model.ts";
import { makeAgent, runtimeRows } from "./new-agent.ts";
import { pushes } from "./press.ts";
import { roster } from "./roster.ts";
import { SLOT, TOP, beside, driftSpot, keepOf, keptSpot, onScreen, pushApart, rowSeats, rowSpot, swell, type Kept, type Spot } from "./spots.ts";
import { Spring, motion } from "./springs.ts";

const accent = useAccent("agents");
const zimmo = await startApp();
accent(zimmo);
const agents = agentsOf(zimmo);
const root = document.getElementById("layer")!;

// ---- what the person left, kept as the app's own state: where faces were dragged to, whether they
// are tucked away, whose faces always have a seat, and the finished task of each agent whose chat
// was opened since it ended; how the chats were left is chats.ts's

const kept = <T,>(key: string, otherwise: T): T => {
	const value = zimmo.state.get(key);
	return typeof value === typeof otherwise && value !== null && !Array.isArray(value) ? (value as T) : otherwise;
};
let places = kept<Record<string, Kept>>("places", {});
let tucked = kept("tucked", false);
let pins = kept<Record<string, boolean>>("pins", {});
let read = kept<Record<string, string>>("read", {});
/** Keeps one of them, quietly: where the person left something is told to no agent. */
const keep = (key: string, value: Json) => void zimmo.state.set(key, value, { quiet: true }).catch(() => undefined);

// ---- what this page holds while it is open

const narrow = matchMedia("(max-width: 640px)");
/** Where the row starts: under the plus. */
const ROW = TOP + 42;
/** Where an agent comes from, and where it goes when the faces are tucked: the slot round the plus. */
const plusSpot = (): Spot => ({ x: screen().width - rules.face.edge - SLOT, y: TOP - 4 });
/** Between the slots of the row; a finger asks for more room than a pointer. */
const gap = matchMedia("(pointer: coarse)").matches ? rules.face.touch : rules.face.gap;

/** The agent the pointer or the keys are on: its line shows, or with `whole` its peek. */
let peeked: { id: string; whole: boolean } | null = null;
/** What faces have to say by themselves, first come first said; the first one is being said. */
let saying: { id: string; words: string; asked?: boolean }[] = [];
/** True while the pointer or the keys are on the beads at the row's end. */
let counting = false;
/** The pointer over the layer, as far as it swells the row; kept where it was while it is on the bubble. */
let point: Spot | null = null;
/** The face being dragged, and where its slot is now. */
let dragging: { id: string; spot: Spot } | null = null;
/** The menu of a face, where the pointer asked for it. */
let menu: { id: string; x: number; y: number } | null = null;
/** True while the plus asks which runtime a new agent runs on. */
let adding = false;
/** The runtimes as last read; null until they were. */
let runtimes: Runtime[] | null = null;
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
interface Placed {
	button: HTMLButtonElement;
	drawn: string;
	spot: Spot;
	x: Spring;
	y: Spring;
	size: Spring;
	/** Beside the canvas item its agent changes: once it got there it follows the camera with nothing between. */
	following: boolean;
}
const faces = new Map<string, Placed>();
/** Faces on their way out, with nobody's name on them any more. */
const leaving = new Set<Placed>();
/** Every agent seen since the page opened: one that is not here yet comes out of the plus. Null until the first draw. */
let known: Set<string> | null = null;
/** Who stands on the screen since the last draw: those in the row in its order, those beside the canvas item they are changing with no seat of their own, and those out of sight. */
let standing: { row: Agent[]; visiting: Agent[]; rest: Agent[] } = { row: [], visiting: [], rest: [] };

const screen = () => ({ width: window.innerWidth, height: window.innerHeight });
const hidden = () => (narrow.matches ? !openedOnPhone : tucked);
const ringFor = (agent: Agent): Ring => ringOf(agent, agents.story(agent.id), read[agent.id]);
const atWork = () => agents.all().filter((agent) => agent.status === "working" || agent.status === "asking").length;

// ---- the parts of the page

const faceRow = h("div", { class: "l-faces" });
const moves = motion(step);
const over = bar(moves.wake, {
	progress: () => progress(),
	find: () => showList(!listing),
	add: () => askRuntime(!adding),
	tuck: (away) => tuck(away),
	ring: (agent) => ringFor(agent),
});
const words = bubble(moves.wake);
const chats = chatWindows(zimmo, agents, {
	make: (id, does) =>
		chat(zimmo, agents, {
			agent: id,
			...does,
			about: () => aboutDesk(zimmo, agents),
			selection: () => (zimmo.desk.window ? [] : zimmo.desk.selection),
			project: () => zimmo.desk.canvas,
			open: (url) => void attempt(openUrl(zimmo, url)),
			progress: () => progress(id),
			settings: () => settings(id),
			usage: () => void attempt(openApp(zimmo, "settings", { view: "usage" })),
			accounts: () => void attempt(openApp(zimmo, "settings", { view: "accounts" })),
		}),
	spot: (id) => faces.get(id)?.spot,
	start: () => plusSpot(),
	row: () => ({ x: plusSpot().x, y: TOP, width: SLOT, height: screen().height - TOP }),
	narrow: () => narrow.matches,
	opening() {
		peeked = null;
		counting = false;
		menu = null;
		adding = false;
		listing = false;
	},
	changed: () => draw(),
	moving() {
		solid.again();
		giveWay();
	},
	face: (id) => faces.get(id)?.button.focus({ preventScroll: true }),
});
const listHost = h("div", { class: "l-beside l-list", "data-solid": "16", hidden: true });
/** The beads at the row's end, to every agent. */
const more = h("button", { class: "l-more", type: "button", "data-solid": "8", hidden: true, onclick: () => showList(!listing) });
const menuHost = h("div", { class: "l-menu", hidden: true });
root.append(faceRow, more, over.element, chats.element, listHost, words.element, menuHost);
// the whole page, not only what is drawn here: a question or a notice the kit puts over it is solid too
const solid = keepSolid(zimmo, document.body);
pushes(root);

// ---- opening the other apps

const progress = (agent?: string) => void attempt(openApp(zimmo, "progress", { task: null, agent: agent ? urlOf(agent) : null }));
const settings = (agent: string) => void attempt(openApp(zimmo, "agents", { agent: urlOf(agent), view: null }));

// ---- a new agent: which runtime is all that is asked (3.10)

function askRuntime(on: boolean) {
	adding = on;
	if (on) {
		peeked = null;
		counting = false;
		menu = null;
		listing = false;
		window.focus();
		void attempt(
			readRuntimes(zimmo).then((list) => {
				runtimes = list;
				if (adding) draw();
			}),
		);
	}
	draw();
	if (!on && document.hasFocus()) over.plus.focus({ preventScroll: true });
}

/** Makes the agent, which comes out of the plus, and opens its chat. */
async function addAgent(runtime: Runtime) {
	adding = false;
	draw();
	const { id } = await makeAgent(zimmo, runtime);
	// the core's word of it comes by another way, and may be behind its answer
	if (!agents.get(id)) await agents.read();
	draw();
	chats.open(id);
}

// ---- every agent, in a list at the row's end

/** Keeps an agent's face on screen whatever it does, or lets it go. */
function pin(id: string, on: boolean) {
	const { [id]: _was, ...others } = pins;
	pins = on ? { ...others, [id]: true } : others;
	keep("pins", pins);
	draw();
}
const everyone = roster(agents, { ring: ringFor, pinned: (id) => Boolean(pins[id]), pin, choose: (id) => chats.open(id), close: () => showList(false) });
listHost.append(everyone.element);

function showList(on: boolean) {
	if (on) {
		// one sheet at a time on a phone; elsewhere the list stands over the chats
		chats.lower();
		peeked = null;
		counting = false;
		menu = null;
		adding = false;
	}
	listing = on;
	draw();
	if (!on) return void (document.hasFocus() && (more.hidden ? over.plus : more).focus({ preventScroll: true }));
	window.focus();
	// a finger came to look through it; keys are for a field it presses itself
	if (matchMedia("(pointer: fine)").matches) everyone.focus();
}

// ---- the faces

function faceOf(id: string): HTMLButtonElement {
	const button = h("button", { class: "l-face", type: "button", "data-agent": id, "data-solid": "9" });
	let rest = 0;
	let dragged = false;
	button.addEventListener("pointerdown", (event) => {
		// pressed, it opens its chat: a rest begun before that asks for nothing more
		clearTimeout(rest);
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
		// the one in front is put away; one behind the others comes to the front
		if (chats.front() === id) chats.close(id);
		else chats.open(id);
	});
	button.addEventListener("contextmenu", (event) => {
		event.preventDefault();
		peeked = null;
		adding = false;
		menu = { id, x: event.clientX, y: event.clientY };
		draw();
	});
	// its line shows at once, the whole peek after a rest on the face, and either leaves a moment after the pointer does
	button.addEventListener("pointerenter", (event) => {
		if (event.pointerType !== "mouse" || dragging) return;
		clearTimeout(rest);
		// asked for by the pointer it shows over whatever is there, its own chat too
		showPeek(id, false);
		rest = window.setTimeout(() => showPeek(id, true), rules.peek.rest);
	});
	button.addEventListener("pointerleave", () => {
		clearTimeout(rest);
		leaveSoon();
	});
	// a face in focus by the keys shows its peek at once
	button.addEventListener("focus", () => {
		if (button.matches(":focus-visible")) showPeek(id, true);
	});
	button.addEventListener("blur", () => {
		if (peeked?.id === id) leaveSoon();
	});
	return button;
}

/** Whether a chat or the list lies where the words beside a slot would be: what a face says unasked does not lie over them. */
function covered(spot: Spot | undefined): boolean {
	if (listing) return true;
	if (!spot) return false;
	const wide = 340;
	return chats.covers({ x: spot.x > screen().width / 2 ? spot.x - wide : spot.x + SLOT, y: spot.y, width: wide, height: SLOT });
}

let parting = 0;
function showPeek(id: string, whole: boolean) {
	if (dragging || menu || adding) return;
	clearTimeout(parting);
	// a question is shown with its answers at once, and a peek that is whole stays so
	const full = whole || agents.get(id)?.status === "asking" || (peeked?.id === id && peeked.whole);
	if (peeked?.id === id && peeked.whole === full) return;
	peeked = { id, whole: full };
	draw();
}
function leaveSoon() {
	clearTimeout(parting);
	parting = window.setTimeout(() => {
		if (!peeked && !counting) return;
		peeked = null;
		counting = false;
		draw();
	}, rules.peek.leave);
}
words.element.addEventListener("pointerenter", () => {
	clearTimeout(parting);
	// what a face said by itself opens whole under the pointer
	if (!peeked && !counting && saying[0]) showPeek(saying[0].id, true);
});
words.element.addEventListener("pointerleave", leaveSoon);
const count = (on: boolean) => {
	if (!on) return leaveSoon();
	if (listing) return;
	clearTimeout(parting);
	counting = true;
	peeked = null;
	draw();
};
more.addEventListener("pointerenter", (event) => event.pointerType === "mouse" && count(true));
more.addEventListener("pointerleave", () => count(false));
more.addEventListener("focus", () => more.matches(":focus-visible") && count(true));
more.addEventListener("blur", () => count(false));

// the row swells round the pointer; on the bubble it stays as it was, so what is reached for stands still
const swells = (event: PointerEvent) => {
	if (event.pointerType !== "mouse" || words.element.contains(event.target as Node)) return;
	point = { x: event.clientX, y: event.clientY };
	moves.wake();
};
document.addEventListener("pointermove", swells);
// the move that brings the pointer onto the layer is the page's, not the layer's: here it is only over something
document.addEventListener("pointerover", swells);
document.documentElement.addEventListener("pointerleave", () => {
	point = null;
	moves.wake();
});

// ---- what a face says by itself: once, for a few seconds, one face at a time

let silence = 0;
/**
 * Has an agent's face say something new, and answers whether it will. It will not while no face of
 * its own shows, while its chat does, or where another chat or the list lies in the words' place:
 * the page then says it its own way (a banner, 3.20).
 */
async function say(id: string, what: string): Promise<boolean> {
	// news may come a moment before the agent's own change, which gives it a seat
	for (let wait = 0; wait < 10 && !faces.has(id); wait++) await new Promise((done) => window.setTimeout(done, 50));
	if (hidden() || narrow.matches || !faces.has(id) || chats.showing().includes(id) || covered(faces.get(id)?.spot)) return false;
	saying = [...saying.filter((one) => one.id !== id), { id, words: what }];
	// past a few they would still be talking when the next ones come: their dots say the rest
	if (saying.length > rules.says.most) saying = [saying[0]!, ...saying.slice(1 - rules.says.most)];
	if (!silence) nextSaid();
	draw();
	return true;
}
function nextSaid() {
	silence = window.setTimeout(() => {
		silence = 0;
		saying = saying.slice(1);
		if (saying.length) nextSaid();
		draw();
	}, rules.says.stay);
}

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
		unplaced.map((agent) => ({ id: agent.id, state: ringFor(agent).state, open: chats.isOpen(agent.id), kept: Boolean(pins[agent.id]) || chats.last() === agent.id })),
		rowSeats(unplaced.length, screen(), ROW, gap),
		new Set(faces.keys()),
	);
	const here = new Set(atCanvas());
	// the newest stands first, under the plus it came from
	const row = unplaced.filter((agent) => seats.has(agent.id)).reverse();
	const visiting = unplaced.filter((agent) => !seats.has(agent.id) && here.has(agent.id));
	return { row, visiting, rest: unplaced.filter((agent) => !seats.has(agent.id) && !here.has(agent.id)) };
}

// ---- drawing: what each part shows, then where each stands

function draw() {
	chats.sweep();
	standing = choose();
	const shown = hidden() ? [] : agents.all().filter((agent) => !standing.rest.includes(agent));
	if (listing && (hidden() || !agents.all().length)) listing = false;
	if (peeked && !shown.some((agent) => agent.id === peeked?.id)) peeked = null;
	if (!standing.rest.length) counting = false;
	// a question answered meanwhile is not said any longer
	for (const one of saying) one.asked ||= agents.get(one.id)?.status === "asking";
	saying = saying.filter((one) => !chats.showing().includes(one.id) && shown.some((agent) => agent.id === one.id && (!one.asked || agent.status === "asking")));
	if (menu && !shown.some((agent) => agent.id === menu?.id)) menu = null;

	// what an agent finished is read once its chat is open
	for (const id of chats.showing()) {
		const agent = agents.get(id);
		const reading = agent && workOf(agent, agents.story(id));
		if (reading?.status !== "done" || read[id] === reading.id) continue;
		read = { ...read, [id]: reading.id };
		keep("read", read);
	}

	const end = rowSpot(standing.row.length, screen(), ROW, gap);
	for (const agent of shown) {
		let entry = faces.get(agent.id);
		if (!entry) {
			// a new agent comes out of the plus, one that gets a seat out of the beads; when the page opens each is where it stands
			const born = !known ? null : known.has(agent.id) && !untucked ? end : plusSpot();
			if (known && !known.has(agent.id)) over.turn();
			entry = { button: faceOf(agent.id), drawn: "", spot: born ?? { x: NaN, y: NaN }, x: new Spring(born?.x ?? NaN), y: new Spring(born?.y ?? NaN), size: new Spring(0, 0.002), following: false };
			faces.set(agent.id, entry);
			faceRow.append(entry.button);
		}
		const ring = ringFor(agent);
		const drawnFrom = JSON.stringify([agent.name, agent.face, ring]);
		if (entry.drawn !== drawnFrom) {
			entry.drawn = drawnFrom;
			// brought up to date in place, so it grows and fades from one state to the next
			morph(entry.button, agentFace(agent, ring));
			entry.button.dataset.state = ring.state;
			entry.button.setAttribute("aria-label", `${agent.name}: ${ring.state === "none" ? "no task" : ring.state}. Open its chat`);
		}
		entry.button.setAttribute("aria-expanded", String(chats.showing().includes(agent.id)));
	}
	untucked = false;
	known = new Set([...(known ?? []), ...agents.all().map((agent) => agent.id)]);
	for (const [id, entry] of faces) {
		if (shown.some((agent) => agent.id === id)) continue;
		faces.delete(id);
		// it goes back into the plus, or behind the beads, with no name on it
		entry.button.className = "l-leaving";
		entry.button.disabled = true;
		for (const name of ["data-agent", "data-state", "aria-label"]) entry.button.removeAttribute(name);
		entry.button.setAttribute("aria-hidden", "true");
		entry.spot = hidden() || !standing.rest.length ? plusSpot() : end;
		entry.size.goal = 0;
		leaving.add(entry);
	}

	over.draw({ agents: agents.all(), tucked: hidden(), narrow: narrow.matches, working: atWork() });
	drawMore();
	drawWords();
	drawMenu();
	listHost.hidden = !listing;
	if (listing) everyone.draw();
	place();
}

/** How many have no seat, and how many of them need the person or have something to read. */
function restWords(): string {
	const mark = unseen(standing.rest.map((agent) => ringFor(agent).state));
	return mark ? `${mark.count} ${mark.group === "needs" ? `${mark.count === 1 ? "needs" : "need"} you` : "finished"}` : "see every agent";
}

function drawMore() {
	const { rest } = standing;
	more.hidden = !rest.length;
	if (!rest.length) return;
	const mark = unseen(rest.map((agent) => ringFor(agent).state));
	more.setAttribute("aria-label", `All agents: ${rest.length} more${mark ? `, ${restWords()}` : ""}`);
	more.setAttribute("aria-expanded", String(listing));
	morph(
		more,
		[...rest].reverse().slice(0, 3).map((agent, at) => h("i", { class: `l-bead${at === 0 && mark ? " l-unseen" : ""}`, ...(at === 0 && mark ? { "data-group": mark.group } : {}), style: `--z-agent:${agent.face?.color ?? "var(--z-accent)"}` })),
	);
}

/** True for the one draw after the faces were tucked: they come back out of the plus. */
let untucked = false;
function tuck(away: boolean) {
	untucked = !away;
	// on a phone it is for now only: what is kept is how a wide screen was left
	if (narrow.matches) openedOnPhone = !away;
	else {
		tucked = away;
		keep("tucked", away);
	}
	draw();
}

/** Looks again whether what a face says by itself has a chat in its place, once the chats stand where they go. */
function giveWay() {
	if (peeked || counting || !saying.length) return;
	drawWords();
	moves.wake();
}

/** What the bubble holds now: the peek or the line of the face looked at, how many have no seat, or what a face says by itself. */
function drawWords() {
	const id = peeked?.id ?? (counting ? MORE : saying[0]?.id);
	if (id === undefined || menu || adding) return words.hold(null);
	// what nobody asked for goes from under a chat that comes to lie there
	if (!peeked && !counting && covered(faces.get(id)?.spot)) return words.hold(null);
	const agent = id === MORE ? undefined : agents.get(id);
	const line = (name: string, rest: string, press: () => void): Child => h("button", { class: "l-say", type: "button", tabindex: "-1", onclick: press }, h("b", null, name), rest);
	if (id === MORE) return words.hold({ key: `more ${standing.rest.length} ${restWords()}`, draw: () => line(`${standing.rest.length} more`, restWords(), () => showList(true)) });
	if (!agent) return words.hold(null);
	const story = agents.story(id);
	const ring = ringFor(agent);
	if (!peeked) return words.hold({ key: `said ${id} ${saying[0]!.words}`, draw: () => line(agent.name, saying[0]!.words, () => chats.open(id)) });
	if (!peeked.whole) {
		const doing = [lineOf(agent, story, ring), ring.state === "working" ? endOf(agent, story, ring) : ""].filter(Boolean).join(", ");
		return words.hold({ key: `line ${id} ${doing}`, draw: () => line(agent.name, doing, () => chats.open(id)) });
	}
	const drawn = () =>
		peek(agent, story, ring, asks.get(id), {
			answer: (ask, value) => void attempt(zimmo.call("agent.answer", { agent: id, ask, value })),
			progress: () => progress(id),
		});
	words.hold({ key: `peek ${id}`, draw: drawn });
	// the same peek again: its words change in place
	const shown = words.element.querySelector(".z-peek");
	if (shown) morph(shown.parentElement!, drawn());
}

/** What the menu was last drawn from: drawn again only when that changes, so it does not open anew or take the keys while an agent works. */
let menuDrawn = "";
function drawMenu() {
	const agent = menu ? agents.get(menu.id) : undefined;
	const from = adding ? `add ${JSON.stringify(runtimes)}` : agent ? `${JSON.stringify(menu)} ${agent.name} ${Boolean(places[agent.id])} ${Boolean(pins[agent.id])} ${standing.rest.length > 0}` : "";
	if (from === menuDrawn) return;
	menuDrawn = from;
	menuHost.hidden = !from;
	fill(menuHost, adding ? runtimeMenu() : agent && faceMenu(agent));
	menuHost.querySelector<HTMLElement>(".z-menu-item:not(:disabled)")?.focus({ preventScroll: true });
}

/** Under the plus: the runtimes a new agent can run on. */
function runtimeMenu(): Child {
	return h(
		"div",
		{ class: "z-menu z-panel z-pop l-runtimes", role: "menu", "aria-label": "Choose a runtime", "data-solid": "10" },
		h("div", { class: "z-menu-head" }, "Choose a runtime"),
		runtimes ? runtimeRows(runtimes, (runtime) => void attempt(addAgent(runtime))) : h("div", { class: "l-looking z-muted" }, "Loading runtimes"),
	);
}

function faceMenu(agent: Agent): Child {
	const id = agent.id;
	const item = (label: string, drawn: IconNode, press: () => void) =>
		h("button", { class: "z-menu-item", type: "button", role: "menuitem", onclick: () => { menu = null; draw(); press(); } }, icon(drawn, ICON.button), h("span", null, label));
	return h(
		"div",
		{ class: "z-menu z-panel z-pop", role: "menu", "aria-label": agent.name, "data-solid": "10" },
		item("Chat", MessageSquare, () => chats.open(id)),
		item("Task progress", ListChecks, () => chats.open(id, { tab: "progress" })),
		item("Open in Progress", ListChecks, () => progress(id)),
		item("Agent settings", Settings2, () => settings(id)),
		// with a seat for everyone there is nothing to keep it from
		!places[id] && (pins[id] || standing.rest.length > 0) && item(pins[id] ? "Unpin from screen" : "Pin to screen", pins[id] ? PinOff : Pin, () => pin(id, !pins[id])),
		places[id] &&
			item("Reset position", Undo2, () => {
				const { [id]: _gone, ...rest } = places;
				places = rest;
				keep("places", places as unknown as Json);
				draw();
			}),
	);
}

/** Stands every face in its slot, and the peek, the chat, the list and the menu beside theirs. */
function place() {
	const size = screen();
	const desk = zimmo.desk;
	const spots = new Map<string, Spot>();
	standing.row.forEach((agent, at) => spots.set(agent.id, rowSpot(at, size, ROW, gap)));
	const end = rowSpot(standing.row.length, size, ROW, gap);
	// one with no seat comes out from the beads, and goes back behind them
	for (const agent of standing.visiting) spots.set(agent.id, end);
	const following = new Set<string>();
	const here = new Set(desk.camera ? atCanvas() : []);
	const showing = new Set(chats.showing());
	for (const id of faces.keys()) {
		const left = places[id];
		if (left) spots.set(id, keptSpot(left, size));
		// at work on the canvas in front, it stands beside what it is changing; its chat, once open, keeps it home
		const mark = here.has(id) && !showing.has(id) && dragging?.id !== id ? marks.get(id) : undefined;
		if (mark && desk.camera) {
			spots.set(id, driftSpot(mark.point, desk.camera, size));
			following.add(id);
		}
	}
	if (dragging) spots.set(dragging.id, dragging.spot);
	// the beads are in the way of the faces like one of them, and stay where they are
	if (standing.rest.length) spots.set(MORE, end);
	pushApart(spots, new Set([MORE, dragging?.id, ...showing].filter((id): id is string => Boolean(id))), size);
	for (const [id, entry] of faces) {
		const spot = spots.get(id);
		if (!spot) continue;
		entry.spot = spot;
		if (Number.isNaN(entry.x.value)) {
			entry.x.put(spot.x);
			entry.y.put(spot.y);
		}
		if (!following.has(id)) entry.following = false;
		// in the hand, or at its item already, it goes where that goes with nothing between
		if (dragging?.id === id || entry.following) {
			entry.x.put(spot.x);
			entry.y.put(spot.y);
		}
		entry.button.toggleAttribute("data-dragging", dragging?.id === id);
	}
	beads = end;
	visitors = following;
	moves.wake();

	const sheets = [chats.place(), listing && stand(listHost, narrow.matches ? null : beside(standing.rest.length ? end : rowSpot(0, size, ROW, gap), rules.list, size, rules.list.gap))];
	zimmo.layer?.cover(sheets.includes(true));
	giveWay();
	// the question hangs under the plus, where the styles put it
	menuHost.toggleAttribute("data-adding", adding);
	if (adding) menuHost.style.cssText = "";
	else if (menu) {
		const box = menuHost.firstElementChild?.getBoundingClientRect();
		menuHost.style.cssText = `left:${Math.max(8, Math.min(menu.x, size.width - (box?.width ?? 220) - 8))}px;top:${Math.max(TOP, Math.min(menu.y, size.height - (box?.height ?? 200) - 8))}px`;
	}
	solid.again();
}

/** The beads' slot, and the faces that stand beside a canvas item, as place() last had them. */
let beads: Spot = { x: 0, y: 0 };
let visitors: ReadonlySet<string> = new Set();
/** How much the row answers the pointer, 0 to 1, and where the beads are. */
const near = new Spring(0, 0.005);
const beadsAt = new Spring(NaN);
/** How far down the pointer was last, so the row settles round where it left. */
let pointed = 0;

/** One frame of everything that moves: the faces, the beads, the bubble. Answers whether any of it still does. */
function step(seconds: number): boolean {
	const row = new Set(standing.row.map((agent) => agent.id));
	const column = screen().width - rules.face.edge - SLOT / 2;
	const inRow = point && !dragging && !menu && !adding && Math.abs(point.x - column) < SLOT && point.y > ROW - 4 && point.y < beads.y + SLOT;
	near.goal = inRow ? 1 : 0;
	let moving = near.step(seconds);
	if (point) pointed = point.y;
	const looked = peeked?.id;
	const showing = new Set(chats.showing());
	for (const [id, entry] of faces) {
		const held = dragging?.id === id;
		const asks = entry.button.dataset.state === "asking";
		let [x, y, size] = [entry.spot.x, entry.spot.y, held ? 1.2 : showing.has(id) ? 1.12 : 1];
		if (row.has(id) && !visitors.has(id) && !held) {
			const wave = swell(entry.spot.y + SLOT / 2 - pointed);
			y += wave.push * near.value;
			size = Math.max(size, 1 + (wave.size - 1) * near.value);
			// one that asks steps out of the row
			if (asks) x -= 7;
		} else if (looked === id && !held) size = 1.2;
		if (!held && !entry.following) [entry.x.goal, entry.y.goal] = [x, y];
		entry.size.goal = size;
		moving = stepFace(entry, seconds) || moving;
		if (visitors.has(id) && entry.x.value === entry.x.goal && entry.y.value === entry.y.goal) entry.following = true;
	}
	for (const entry of leaving) {
		[entry.x.goal, entry.y.goal] = [entry.spot.x, entry.spot.y];
		if (stepFace(entry, seconds) && entry.size.value > 0.03) moving = true;
		else {
			entry.button.remove();
			leaving.delete(entry);
		}
	}
	if (Number.isNaN(beadsAt.value)) beadsAt.put(beads.y);
	beadsAt.goal = beads.y + 6 * near.value * (pointed < beads.y ? 1 : 0);
	moving = beadsAt.step(seconds) || moving;
	more.style.transform = `translate(${beads.x}px, ${beadsAt.value.toFixed(2)}px)`;
	standWords();
	// each is stepped, whatever the others do
	const moves = [words.step(seconds), over.step(seconds), moving].includes(true);
	lively(moves);
	return moves;
}

/** How long all of it is still before the faces are drawn sharp again, in milliseconds: a pointer going down the row stops for a moment often. */
const STILL = 250;
let resting = 0;
/** Says on the page that something moves, and that it no longer does once it has been still a while. */
function lively(moves: boolean): void {
	clearTimeout(resting);
	if (moves) document.body.toggleAttribute("data-lively", true);
	else resting = window.setTimeout(() => document.body.removeAttribute("data-lively"), STILL);
}

/** Moves one face on, and leans it into its own speed: a little longer the way it goes. */
function stepFace(entry: Placed, seconds: number): boolean {
	const moved = [entry.x, entry.y, entry.size].map((spring) => spring.step(seconds)).some(Boolean);
	const { x, y, size } = entry;
	const lean = Math.min(0.16, Math.hypot(x.speed, y.speed) / 9000);
	const way = Math.atan2(y.speed, x.speed);
	entry.button.style.transform = `translate(${x.value.toFixed(2)}px, ${y.value.toFixed(2)}px) scale(${Math.max(0, size.value).toFixed(3)})${lean > 0.012 ? ` rotate(${way.toFixed(3)}rad) scale(${(1 + lean).toFixed(3)}, ${(1 - lean).toFixed(3)}) rotate(${(-way).toFixed(3)}rad)` : ""}`;
	entry.button.toggleAttribute("data-moving", moved);
	return moved;
}

/** Stands the bubble beside what it belongs to, on the side with more room. */
function standWords() {
	const id = peeked?.id ?? (counting ? MORE : saying[0]?.id);
	const entry = id ? faces.get(id) : undefined;
	if (id === undefined || (id !== MORE && !entry)) return;
	const size = screen();
	const [x, y, grown] = entry ? [entry.x.goal, entry.y.goal, entry.size.goal] : [beads.x, beadsAt.goal, 1];
	const middle = { x: x + SLOT / 2, y: y + (entry ? SLOT / 2 : 22) };
	const side = middle.x > size.width / 2 ? "left" : "right";
	const toward = side === "left" ? -1 : 1;
	const rim = entry ? (SLOT / 2) * grown + 5 : 14;
	// it grows out of the dot, or out of the beads
	const from = entry ? { x: middle.x + 11 * grown, y: middle.y - 11 * grown } : middle;
	words.stand({ x: middle.x + toward * rim, y: middle.y, side, from }, TOP, size.height - 12);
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
			if (peeked?.id === id) draw();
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
	// drawn once more when the mark has run out, and it floats home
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
	chats.again();
});

zimmo.hear(["workspace.changed"], (_name, data) => chats.hear((data as { workspace?: { composer?: ChatSaid } }).workspace?.composer));

// another screen of the person's moved a face or tucked them away
zimmo.on("state", () => {
	places = kept<Record<string, Kept>>("places", {});
	tucked = kept("tucked", false);
	pins = kept<Record<string, boolean>>("pins", {});
	read = kept<Record<string, string>>("read", {});
	chats.reread();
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
	if (!peeked && !counting && !menu && !adding && !listing) return;
	peeked = null;
	counting = false;
	menu = null;
	adding = false;
	listing = false;
	draw();
});
document.addEventListener("pointerdown", (event) => {
	// the plus puts away what it opened by itself
	if (!(menu || adding) || menuHost.contains(event.target as Node) || (adding && over.plus.contains(event.target as Node))) return;
	menu = null;
	adding = false;
	draw();
}, true);

document.addEventListener("keydown", (event) => {
	const typing = (event.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]");
	if (event.defaultPrevented) return;
	if (event.key === "Escape") {
		const front = chats.front();
		if (adding) askRuntime(false);
		else if (menu || peeked) {
			menu = null;
			peeked = null;
			draw();
		} else if (listing) showList(false);
		else if (front) chats.close(front);
		else return;
		event.preventDefault();
		return;
	}
	// the arrows move through an open menu
	const rows = [...menuHost.querySelectorAll<HTMLButtonElement>(".z-menu-item:not(:disabled)")];
	if (rows.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
		const at = rows.indexOf(document.activeElement as HTMLButtonElement);
		rows[event.key === "ArrowDown" ? (at + 1) % rows.length : at <= 0 ? rows.length - 1 : at - 1]!.focus();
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
// agent, a message found by search, a new agent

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
				const front = chats.front();
				if (args.toggle === true && front && (!asked || asked === front)) return void chats.close(front);
				const last = chats.last();
				const id = asked ?? front ?? (last && agents.get(last) ? last : agents.all()[0]?.id);
				if (!id || !agents.get(id)) return false;
				chats.open(id, typeof args.at === "number" ? { at: args.at } : {});
				return true;
			},
		},
		add: {
			label: "Make an agent: asks which runtime",
			run: () => askRuntime(true),
		},
		say: {
			label: "Have an agent's face say something once",
			args: { agent: { type: "text", label: "The agent" }, words: { type: "text", label: "What it says" } },
			run: (args) => (typeof args.agent === "string" && typeof args.words === "string" ? say(idOf(args.agent), args.words) : false),
		},
	},
});

// ---- starting: the agents, then the chats the workspace says were left open

await agents.ready;
draw();
readAsks();
void zimmo.call("workspace.read", {}).then((workspace) => chats.follow((workspace as { composer?: ChatSaid }).composer, false)).catch(() => undefined);
