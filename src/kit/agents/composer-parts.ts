// The composer's parts for working with an agent while it works (spec 3.22): the queue of messages
// waiting for its turn to end, the menu of slash commands, what the core said back for one of its
// own, the ring of how full its conversation is, the chip for its model, thinking level and account,
// and dictation. Each shows only for what the agent's runtime said it can do (E.8); what needs no
// runtime (the queue, ZimmoCanvas's own commands) shows for every agent. Every one is drawn from
// what the composer holds, so drawing again changes only what differs.

import { Check, ChevronDown, GripVertical, Mic, Pencil, SendHorizontal, Sparkles, Trash2, X } from "lucide";
import type { Agent, Command, ModelChoice, Queued } from "../../api/gen/api.ts";
import { DEFAULT, effortWord, tokensWords } from "../../api/words.ts";
import { h, icon, type Child } from "../../apps/shared/dom.ts";
import { contextPanel, noContextWords, type ContextHeld } from "./context.ts";
import { payerOf, type Payer } from "./paying.ts";
import { canSteer } from "./talk.ts";

// ---- the queue

/** What the queue holds while its messages are put in another order. */
export interface QueueHeld {
	/** The message being dragged: where it was in the queue, where the pointer took it and is now, and how far apart two messages are. */
	drag: { turn: string; from: number; startY: number; y: number; step: number; going: boolean } | null;
	/** A message let go at its new place, shown there until the core's queue, in this order when it was let go, says so too. */
	moved: { turn: string; to: number; was: string } | null;
}
export const newQueueHeld = (): QueueHeld => ({ drag: null, moved: null });

export interface QueueDoes {
	act(action: "remove" | "now" | "release", turn?: string): void;
	edit(one: Queued): void;
	/** Moves a message to a place in the queue, counted from 0. */
	move(turn: string, to: number): void;
	/** What is held changed: draw again. */
	changed(): void;
}

/** A press moves no message until it has gone this far, in pixels. */
const SLACK = 4;
const orderOf = (queue: Queued[]) => queue.map((one) => one.turn).join(" ");
/** The queue with one message moved to another place. */
function withMoved(queue: Queued[], turn: string, to: number): Queued[] {
	const one = queue.find((each) => each.turn === turn);
	if (!one) return queue;
	const others = queue.filter((each) => each !== one);
	return [...others.slice(0, to), one, ...others.slice(to)];
}

/** Messages waiting for the agent's turn to end: each one edited, removed, sent now, or dragged to another place (its grip also takes the up and down keys); a queue Stop held is let go from here. */
export function queueCard(agent: Agent, held: QueueHeld, does: QueueDoes): Child {
	const kept = agent.queue ?? [];
	const order = orderOf(kept);
	if (held.moved && held.moved.was !== order) held.moved = null;
	const queue = held.moved ? withMoved(kept, held.moved.turn, held.moved.to) : kept;
	const { drag } = held;
	if (drag) {
		const at = queue.findIndex((one) => one.turn === drag.turn);
		// it started, or was taken out elsewhere, under the pointer
		if (at < 0) held.drag = null;
		else {
			// one before it started: its place moved up, and it stays under the pointer
			drag.startY += (at - drag.from) * drag.step;
			drag.from = at;
		}
	}
	if (!queue.length) return null;
	const pulled = held.drag?.going ? held.drag : null;
	/** How far the dragged one is from its place, never past the ends of the queue. */
	const by = pulled ? Math.max(-pulled.from * pulled.step, Math.min((queue.length - 1 - pulled.from) * pulled.step, pulled.y - pulled.startY)) : 0;
	const to = pulled ? pulled.from + Math.round(by / pulled.step) : 0;
	const move = (turn: string, place: number) => {
		held.moved = { turn, to: place, was: order };
		does.move(turn, place);
		does.changed();
	};
	const shift = (at: number): string | null => {
		if (!pulled) return null;
		if (at === pulled.from) return `transform:translateY(${by}px)`;
		const past = at > pulled.from && at <= to ? -1 : at < pulled.from && at >= to ? 1 : 0;
		return `transform:translateY(${past * pulled.step}px)`;
	};
	const press = (event: PointerEvent, one: Queued, at: number) => {
		const target = event.target as Element;
		// a finger drags by the grip only: elsewhere it scrolls
		if (event.button !== 0 || queue.length < 2 || (!target.closest(".z-composer-grip") && (event.pointerType === "touch" || target.closest("button")))) return;
		const row = event.currentTarget as HTMLElement;
		const beside = (at ? row.previousElementSibling : row.nextElementSibling)!;
		held.drag = { turn: one.turn, from: at, startY: event.clientY, y: event.clientY, step: Math.abs(beside.getBoundingClientRect().top - row.getBoundingClientRect().top) || 32, going: false };
		// the queue keeps the pointer, not the message: drawn again, a row may hold another message
		(row.parentElement as HTMLElement).setPointerCapture(event.pointerId);
	};
	const keys = (event: KeyboardEvent, one: Queued, at: number) => {
		const place = at + (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0);
		if (place === at) return;
		event.preventDefault();
		if (place < 0 || place >= queue.length) return;
		const list = (event.currentTarget as Element).closest(".z-composer-queue");
		move(one.turn, place);
		list?.querySelectorAll<HTMLElement>(".z-composer-grip")[place]?.focus();
	};
	const nowTitle = canSteer(agent) && agent.status === "working" ? "Add it to the turn now" : "Send it next";
	const small = (drawing: typeof Pencil, title: string, press: () => void) => h("button", { class: "z-icon-button z-composer-small", type: "button", title, "aria-label": title, onclick: press }, icon(drawing, 14));
	return h(
		"div",
		{
			class: `z-composer-queue${pulled ? " z-moving" : ""}`,
			role: "list",
			"aria-label": "Waiting messages",
			onpointermove: (event: PointerEvent) => {
				const now = held.drag;
				if (!now) return;
				now.y = event.clientY;
				now.going ||= Math.abs(now.y - now.startY) >= SLACK;
				if (now.going) does.changed();
			},
			onpointerup: () => {
				held.drag = null;
				if (pulled && to !== pulled.from) move(pulled.turn, to);
				else does.changed();
			},
			onpointercancel: () => {
				held.drag = null;
				does.changed();
			},
		},
		agent.held && h("div", { class: "z-composer-queue-held" }, h("span", null, "Held after Stop"), h("button", { class: "z-button z-button-small z-button-primary", type: "button", onclick: () => does.act("release") }, queue.length === 1 ? "Let it go" : "Let them go")),
		queue.map((one, at) =>
			h(
				"div",
				{ class: `z-composer-queued${queue.length > 1 ? " z-movable" : ""}${pulled?.from === at ? " z-pulled" : ""}`, role: "listitem", style: shift(at), onpointerdown: (event: PointerEvent) => press(event, one, at) },
				queue.length > 1 &&
					h("button", { class: "z-composer-grip", type: "button", title: "Drag to move, or use the up and down keys", "aria-label": `Move ${one.message.slice(0, 60)}, ${at + 1} of ${queue.length}`, onkeydown: (event: KeyboardEvent) => keys(event, one, at) }, icon(GripVertical, 13)),
				h("span", { class: "z-composer-queued-words", title: one.message }, one.message),
				small(Pencil, "Edit: back into the field", () => does.edit(one)),
				small(SendHorizontal, nowTitle, () => does.act("now", one.turn)),
				small(Trash2, "Remove", () => does.act("remove", one.turn)),
			),
		),
	);
}

// ---- slash commands

/** The command being typed: a slash at the start of the field and no space after it yet. */
export function typedCommand(text: string): string | null {
	const found = /^\/([\w:-]*)$/.exec(text);
	return found ? found[1]!.toLowerCase() : null;
}

/** The commands that start with what was typed, at most eight. */
export function matchingCommands(all: Command[], text: string): Command[] {
	const typed = typedCommand(text);
	return typed === null ? [] : all.filter((one) => one.name.toLowerCase().startsWith(typed)).slice(0, 8);
}

const FROM: Record<string, string> = { zimmo: "ZimmoCanvas", runtime: "Built-in", skill: "Skill", user: "Custom" };

export function commandMenu(commands: Command[], chosen: number, pick: (command: Command) => void): Child {
	if (!commands.length) return null;
	return h(
		"div",
		{ class: "z-glass z-menu z-pop z-mentions z-commands", role: "listbox", "aria-label": "Commands" },
		commands.map((one, at) =>
			h(
				"button",
				// the press must not take the keys from the field
				{ class: `z-menu-item${at === chosen ? " z-on" : ""}`, type: "button", role: "option", "aria-selected": String(at === chosen), onpointerdown: (event: Event) => event.preventDefault(), onclick: () => pick(one) },
				h("span", { class: "z-menu-words" }, h("span", null, h("b", null, `/${one.name}`), one.args ? h("span", { class: "z-muted" }, ` ${one.args}`) : null), h("span", { class: "z-muted" }, one.about)),
				h("span", { class: "z-command-from" }, FROM[one.from] ?? one.from),
			),
		),
	);
}

/** What the core said back for one of its own commands, over the field until it is put away. */
export function commandAnswer(words: string | null, close: () => void): Child {
	return words === null ? null : h("div", { class: "z-composer-answer", role: "status" }, h("span", { class: "z-composer-answer-words" }, words), h("button", { class: "z-icon-button z-composer-small", type: "button", title: "Put away", "aria-label": "Put away", onclick: close }, icon(X, 13)));
}

/** Escape puts away what a button of the composer opened, from the button or from inside it, and no more than that. */
function escapes(event: KeyboardEvent, open: boolean, close: () => void): void {
	if (event.key !== "Escape" || !open) return;
	event.stopPropagation();
	event.preventDefault();
	close();
}

// ---- usage

const SVG = "http://www.w3.org/2000/svg";
function shape(tag: "svg" | "circle", attributes: Record<string, string | number>): SVGElement {
	const made = document.createElementNS(SVG, tag);
	for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, String(value));
	return made;
}

/** How full the agent's conversation is, as a ring, always shown: empty, with the reason, when there are no figures. A press shows what fills it. */
export function usageRing(agent: Agent, held: ContextHeld, does: { toggle(): void; changed(): void; usage(): void }): HTMLElement {
	const context = agent.usage?.context;
	const share = typeof context?.used === "number" && typeof context?.max === "number" && context.max > 0 ? Math.min(1, context.used / context.max) : null;
	const title = noContextWords(agent) ?? `The conversation is ${Math.round((share ?? 0) * 100)}% full: ${tokensWords(context?.used ?? 0)} of ${tokensWords(context?.max ?? 0)} tokens. Show what fills it`;
	const radius = 7;
	const around = 2 * Math.PI * radius;
	const drawn = shape("svg", { viewBox: "0 0 18 18", width: 18, height: 18, "aria-hidden": "true" });
	drawn.append(
		shape("circle", { cx: 9, cy: 9, r: radius, fill: "none", class: "z-usage-track", "stroke-width": 2.5 }),
		shape("circle", { cx: 9, cy: 9, r: radius, fill: "none", class: "z-usage-used", "stroke-width": 2.5, "stroke-linecap": "round", "stroke-dasharray": `${around * (share ?? 0)} ${around}`, transform: "rotate(-90 9 9)" }),
	);
	return h(
		"span",
		{ class: "z-usage-box", onkeydown: (event: KeyboardEvent) => escapes(event, held.open, does.toggle) },
		h("button", { class: `z-icon-button z-usage-ring${(share ?? 0) >= 0.8 ? " z-usage-full" : ""}${share === null ? " z-usage-none" : ""}`, type: "button", title, "aria-label": title, "aria-expanded": String(held.open), onclick: does.toggle }, drawn),
		held.open && contextPanel(agent, held, { changed: does.changed, close: does.toggle, usage: does.usage }),
	);
}

// ---- model, thinking level and account

/** What the picker holds: the models its agent's account lists, who can pay for it, and whether it is open. */
export interface ModelHeld {
	open: boolean;
	models: ModelChoice[];
	payers: Payer[];
	/** What the models were last asked for: the agent, its account and its model. */
	askedFor: string;
}
export const newModelHeld = (): ModelHeld => ({ open: false, models: [], payers: [], askedFor: "" });

/** The agent's model and thinking level in a few words: "Fable 5.2, high". */
export function modelWords(agent: Pick<Agent, "model" | "effort">, models: ModelChoice[]): string {
	const chosen = agent.model && agent.model !== "default" ? agent.model : null;
	const listed = models.find((one) => one.id === (chosen ?? "default"));
	const name = chosen ? (models.find((one) => one.id === chosen)?.title ?? chosen.replace(/^claude-/, "").replace(/-(\d)-(\d)$/, " $1.$2")) : DEFAULT;
	const level = agent.effort ?? listed?.effortDefault ?? null;
	return `${name}${level ? `, ${effortWord(level)}` : ""}`;
}

export interface ModelDoes {
	toggle(): void;
	set(fields: { model?: string; effort?: string }): void;
	/** Another account pays from now on; empty for the runtime's own login on the server. */
	pay(account: string): void;
	/** Opens where accounts are added and removed; with none, no way there is offered. */
	accounts?(): void;
}

/** The agent's model, thinking level and account, changed in one menu that stays open until it is put away. Nothing for a runtime that leaves nothing to choose. */
export function modelChip(agent: Agent, held: ModelHeld, does: ModelDoes): Child {
	const listed = agent.can?.models === "listed";
	const chosen = agent.model && agent.model !== "default" ? agent.model : null;
	const now = held.models.find((one) => one.id === (chosen ?? "default"));
	const runtime = (agent.can?.effort ?? []) as string[];
	const levels = now?.effort?.length ? runtime.filter((level) => now.effort!.includes(level)) : runtime;
	if (!listed && !levels.length && held.payers.length < 2) return null;
	// the level it thinks at: its own, else the level its model runs at when none is asked for
	const level = agent.effort ?? now?.effortDefault ?? null;
	const paying = payerOf(agent, held.payers);
	const choice = (on: boolean, press: () => void, words: Child, tag?: string) =>
		h("button", { class: "z-menu-item", type: "button", role: "menuitemradio", "aria-checked": String(on), onclick: press }, words, tag && h("span", { class: "z-chip z-model-tag" }, tag), on && icon(Check, 14));
	const title = "Model, thinking level and account";
	return h(
		"span",
		{ class: "z-model-chip-box", onkeydown: (event: KeyboardEvent) => escapes(event, held.open, does.toggle) },
		h("button", { class: "z-chip z-chip-press z-model-chip", type: "button", title, "aria-haspopup": "menu", "aria-expanded": String(held.open), onclick: does.toggle }, icon(Sparkles, 13), h("span", null, modelWords(agent, held.models)), icon(ChevronDown, 12)),
		held.open &&
			h(
				"div",
				{ class: "z-glass z-menu z-pop z-model-menu", role: "menu", "aria-label": title },
				listed &&
					h(
						"div",
						{ class: "z-model-list", role: "group", "aria-label": "Model" },
						held.models.map((one) =>
							// the runtime's own choice is Default, whatever the runtime calls it
							choice(one.id === (chosen ?? "default"), () => does.set({ model: one.id }), h("span", { class: "z-menu-words" }, one.id === "default" ? DEFAULT : one.title, one.about && one.id !== "default" ? h("span", { class: "z-muted" }, one.about) : null)),
						),
					),
				levels.length > 0 &&
					h("div", { class: "z-model-effort", role: "group", "aria-label": "Thinking level" }, h("span", { class: "z-muted" }, "Thinking"), levels.map((one) => h("button", { class: `z-chip z-chip-press${level === one ? " z-on" : ""}`, type: "button", "aria-pressed": String(level === one), onclick: () => does.set({ effort: one }) }, effortWord(one)))),
				held.payers.length > 0 &&
					h(
						"div",
						{ class: "z-model-pay", role: "group", "aria-label": "Account" },
						h("div", { class: "z-model-head" }, h("span", { class: "z-muted" }, "Account"), does.accounts && h("button", { class: "z-link", type: "button", title: "Add or remove accounts in Settings", onclick: does.accounts }, "Manage")),
						held.payers.map((one) => choice(one.id === paying, () => does.pay(one.id), h("span", { class: "z-model-payer", title: one.title }, one.title), one.tag)),
					),
			),
	);
}

// ---- dictation

interface Recognition {
	continuous: boolean;
	interimResults: boolean;
	lang: string;
	start(): void;
	stop(): void;
	onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
	onend: (() => void) | null;
	onerror: ((event: { error: string }) => void) | null;
}

/** The browser's speech recognition, when it has one. */
const Speech = (globalThis as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition ?? (globalThis as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;

export interface Dictation {
	/** False in a browser that cannot listen: no button is shown. */
	readonly available: boolean;
	listening(): boolean;
	toggle(): void;
	stop(): void;
}

/** Dictation into the field: on and off with the button or Ctrl+M; what is heard is given to `add`, and `changed` says it started or stopped. */
export function dictation(add: (words: string) => void, changed: () => void): Dictation {
	let recognition: Recognition | null = null;
	const ended = () => {
		recognition = null;
		changed();
	};
	const start = () => {
		if (!Speech || recognition) return;
		recognition = new Speech();
		recognition.continuous = true;
		recognition.interimResults = false;
		recognition.lang = navigator.language || "en-US";
		recognition.onresult = (event) => {
			for (let at = event.resultIndex; at < event.results.length; at++) {
				const result = event.results[at]!;
				if (result.isFinal) add(result[0]!.transcript.trim());
			}
		};
		recognition.onend = ended;
		recognition.onerror = ended;
		recognition.start();
		changed();
	};
	const stop = () => recognition?.stop();
	return { available: !!Speech, listening: () => recognition !== null, toggle: () => (recognition ? stop() : start()), stop };
}

export function dictationButton(listening: boolean, toggle: () => void): HTMLElement {
	const title = listening ? "Stop dictating (Ctrl+M)" : "Dictate (Ctrl+M)";
	return h("button", { class: `z-icon-button${listening ? " z-dictating" : ""}`, type: "button", title, "aria-label": title, "aria-pressed": String(listening), onclick: toggle }, icon(Mic, 16));
}
