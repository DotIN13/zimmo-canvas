// The conversation with one agent, drawn (spec 3.5): what was said, the agent's tool calls folded
// to one line each with what came of them, its to-do list, its helpers, what a turn made, to open,
// a personal assistant's plan, and its questions, answerable in place. A message of the person's
// has a menu to go back to before it, or to start a second agent from it, when the agent's runtime
// can (3.22); words added to a running turn are marked as such, and until the agent has read them
// they stand at the foot with a button that takes them back.
//
// Each row is one element kept by its place in the conversation and drawn again only when what it
// shows changed, so a reply written word by word redraws its own row and nothing else. It opens at
// its newest line and stays there as lines arrive, unless the person scrolled up to read.

import { Bot, Check, ChevronRight, Circle, CircleDot, CircleHelp, Ellipsis, GitFork, Undo2 } from "lucide";
import type { Bridge } from "../../bridge/face.ts";
import { h, icon, morph, morphElement, type Child } from "../../apps/shared/dom.ts";
import { face } from "../../apps/shared/face.ts";
import { notice } from "../../apps/shared/panels.ts";
import type { Agents } from "./live.ts";
import { markdown } from "./markdown.ts";
import { newPlanHeld, planCard, type PlanHeld } from "./plan-card.ts";
import type { Steer } from "../../api/gen/api.ts";
import type { Talk } from "./talk.ts";
import { thingLists } from "./things.ts";
import { helperWords, toolIcon, turningOf, type AskRow, type Did, type HelperRow, type Row, type TodoItem } from "./thread.ts";
import { tried } from "./tried.ts";
import { firstLine, quoteUnder } from "./words.ts";

export interface ConversationOptions {
	/** Follows a URL pressed in the conversation. */
	open(url: string): void;
	/** A rewind gave a message's words back, or words the agent had not read were taken back: they go to the field. */
	rewound?(words: string): void;
}

export interface Conversation {
	readonly element: HTMLElement;
	/** Brings a message into view by its place in the conversation and marks it for a moment (a message found by search). */
	reveal(seq: number): void;
	dispose(): void;
}

/** How near its foot the conversation must be to follow new lines, and how tall the message menu may be. */
const NEAR_FOOT = 200;

const prints = new WeakMap<Row, string>();
/**
 * A row in a few characters, to tell whether it changed: a hash of all it holds (cyrb53), since a
 * step's row has its whole result in it, and keeping that as words would keep it twice. Worked
 * out once for each row, which is made anew when an event comes and never while words stream in.
 */
export function printOf(row: Row): string {
	let print = prints.get(row);
	if (print === undefined) {
		const words = JSON.stringify(row);
		let [a, b] = [0xdeadbeef, 0x41c6ce57];
		for (let at = 0; at < words.length; at++) {
			const code = words.charCodeAt(at);
			a = Math.imul(a ^ code, 2654435761);
			b = Math.imul(b ^ code, 1597334677);
		}
		a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
		b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
		prints.set(row, (print = `${words.length}.${(b >>> 0).toString(36)}.${(a >>> 0).toString(36)}`));
	}
	return print;
}
const MENU_HEIGHT = 168;

export function conversation(zimmo: Bridge, agents: Agents, talk: Talk, options: ConversationOptions): Conversation {
	const scroller = h("div", { class: "z-conversation-rows", role: "log", "aria-label": "Conversation" });
	const menuHost = h("div", { class: "z-said-menu-host" });
	/** The row at the foot while the agent thinks: kept as one element, so its spinner turns on through every draw. */
	const thinking = h("div", { class: "z-thinking", role: "status" }, h("span", { class: "z-spinner z-did-spinner", "aria-hidden": "true" }), h("span", null, "Thinking"));
	const element = h("div", { class: "z-conversation" }, scroller, menuHost);
	/** What is drawn for each row, by its place in the conversation: the element, and what it was drawn from. */
	const shown = new Map<number, { drawnFrom: string; element: Element }>();
	/** The same for the words the agent has not read yet, by their id: they stand after every row. */
	const unreadShown = new Map<string, { drawnFrom: string; element: Element }>();
	/** The words being taken back now. */
	const recalling = new Set<string>();
	const plans = new Map<string, PlanHeld>();
	const things = thingLists(zimmo, agents, { open: options.open, changed: () => draw() });
	/** The tool call or helper opened to its detail. */
	let opened: number | null = null;
	/** The message whose menu is open, and its turn. */
	let menu: { seq: number; turn: string } | null = null;
	let wanted: number | null = null;
	let atNewest = false;
	let disposed = false;

	const agent = () => talk.who();
	const can = () => (agent()?.can ?? {}) as { rewind?: boolean; rewindFiles?: boolean; fork?: boolean | string };
	/** Whether Fork from here is offered on a message: any, or the newest alone for a runtime that copies its whole conversation (E.8 fork "latest"). */
	const forksFrom = (turn: string, rows: Row[]) => can().fork === true || (can().fork === "latest" && rows.findLast((row) => row.kind === "mine")?.turn === turn);

	const closeMenu = () => {
		if (!menu) return;
		menu = null;
		draw();
	};
	const rewind = async (turn: string, undo: boolean) => {
		closeMenu();
		const back = await tried(talk.rewind(turn, undo));
		if (back !== undefined) options.rewound?.(back);
	};
	const recall = async (steer: string) => {
		if (recalling.has(steer)) return;
		recalling.add(steer);
		draw();
		// read in the meantime, it says so, and the words are in the conversation as part of the turn
		const back = await tried(talk.recall(steer));
		recalling.delete(steer);
		draw();
		if (back !== undefined) options.rewound?.(back);
	};
	const fork = async (turn: string) => {
		closeMenu();
		const name = await tried(talk.fork(turn));
		if (name) notice(`${name} created from this message`);
	};
	const answer = (ask: string, value: string) => void tried(talk.answer(ask, value));
	/** What was said, drawn as the markdown it is. */
	const written = (text: string) => markdown(text, { open: options.open, file: (url) => zimmo.file(url) });

	// ---- the rows, each one element
	const didLine = (did: Did, running: boolean): Child => [
		running ? h("span", { class: "z-spinner z-did-spinner", role: "img", "aria-label": "Running" }) : icon(toolIcon(did.name), 14),
		h("span", { class: "z-did-title" }, did.title),
		did.result !== undefined && did.result !== "" && h("span", { class: "z-did-result" }, did.failed ? "failed" : firstLine(did.result)),
	];
	const todoRow = (items: TodoItem[]) =>
		h(
			"div",
			{ class: "z-did-run" },
			h(
				"ul",
				{ class: "z-todo", "aria-label": "To-do list" },
				items.map((item) => h("li", { class: `z-todo-${item.state}` }, icon(item.state === "done" ? Check : item.state === "active" ? CircleDot : Circle, 13), h("span", null, item.text))),
			),
		);
	const helperRow = (row: HelperRow) => {
		const open = opened === row.seq;
		const ended = { running: "", done: "Done", failed: "Could not finish", stopped: "Stopped" }[row.state];
		return h(
			"div",
			{ class: "z-did-run" },
			h(
				"div",
				{ class: `z-did z-helper${open ? " z-did-open" : ""}${row.state === "failed" ? " z-did-failed" : ""}${row.state === "running" ? " z-helper-running" : ""}` },
				h(
					"button",
					{ class: "z-did-line z-helper-line", type: "button", "aria-expanded": String(open), onclick: () => toggle(row.seq) },
					row.state === "running" ? h("span", { class: "z-spinner z-helper-spinner", "aria-hidden": "true" }) : icon(Bot, 14),
					h("span", { class: "z-did-title" }, row.state === "running" ? helperWords(row) : row.title),
					ended && h("span", { class: "z-did-result" }, `${ended}${row.calls.length ? `, ${row.calls.length} step${row.calls.length === 1 ? "" : "s"}` : ""}`),
					h("span", { class: "z-did-turn" }, icon(ChevronRight, 14)),
				),
				open &&
					h(
						"div",
						{ class: "z-helper-steps" },
						row.calls.map((did) => h("div", { class: "z-helper-step" }, icon(toolIcon(did.name), 13), h("span", { class: "z-did-title" }, did.title), did.result !== undefined ? h("span", { class: "z-did-result" }, did.failed ? "failed" : firstLine(did.result)) : h("span", { class: "z-helper-now" }, "working"))),
						(row.summary ?? row.said) && h("div", { class: "z-helper-said z-md" }, written(row.summary ?? row.said ?? "")),
					),
			),
		);
	};
	const askRow = (row: AskRow, waiting: boolean) =>
		h(
			"div",
			{ class: "z-ask" },
			h("div", { class: "z-ask-words" }, icon(CircleHelp, 16), h("span", null, `${agent()?.name ?? "The agent"} asks: ${row.question}`)),
			waiting
				? h("div", { class: "z-ask-choices" }, row.choices.map((choice, at) => h("button", { class: `z-button z-button-small${at === 0 ? " z-button-primary" : ""}`, type: "button", onclick: () => answer(row.ask, choice) }, choice)))
				: h("div", { class: "z-ask-answer z-muted" }, row.answer !== undefined ? `You answered ${row.answer}` : "Not answered"),
		);
	/** Words added to the turn that the agent has not read: the person's, quieter, with the way to take them back. */
	const unreadRow = (steer: Steer): Element => {
		const under = quoteUnder(steer.message);
		const busy = recalling.has(steer.steer);
		return h(
			"div",
			{ class: "z-said z-said-mine z-said-unread", "data-steer": steer.steer },
			h(
				"div",
				{ class: "z-said-words" },
				h("div", { class: "z-md" }, written(under.said)),
				under.quote && h("blockquote", { class: "z-said-quote" }, under.quote),
				h(
					"span",
					{ class: "z-said-steered z-said-waits" },
					h("span", null, "Not read yet"),
					h("button", { class: "z-said-recall", type: "button", title: "Take these words back to change them", disabled: busy, onclick: () => void recall(steer.steer) }, icon(Undo2, 12), "Recall"),
				),
			),
		);
	};
	const drawRow = (row: Row, rows: Row[], waiting: AskRow | undefined, running: Set<number>): Element => {
		const who = agent();
		switch (row.kind) {
			case "mine":
			case "said": {
				const mine = row.kind === "mine";
				const tools = mine && row.turn && (can().rewind || forksFrom(row.turn, rows));
				// words marked in an app went under the message as a quote: shown as one, a few lines of it
				const under = mine ? quoteUnder(row.text) : { said: row.text, quote: "" };
				return h(
					"div",
					{ class: `z-said${mine ? " z-said-mine" : ""}${row.streaming ? " z-said-streaming" : ""}`, "data-seq": row.seq },
					!mine && face(who, 26),
					tools &&
						h(
							"div",
							{ class: "z-said-tools" },
							h("button", { class: "z-icon-button z-said-more", type: "button", title: "Rewind or fork from this message", "aria-haspopup": "menu", "aria-expanded": String(menu?.seq === row.seq), disabled: talk.busy(), onclick: () => ((menu = menu?.seq === row.seq ? null : { seq: row.seq, turn: row.turn! }), draw()) }, icon(Ellipsis, 15)),
						),
					h(
						"div",
						{ class: "z-said-words" },
						h("div", { class: "z-md" }, written(under.said)),
						under.quote && h("blockquote", { class: "z-said-quote" }, under.quote),
						mine && row.steered && h("span", { class: "z-said-steered" }, "Added to the turn"),
						// said in another app's composer: one agent has one conversation, wherever the words were typed
						mine && row.via && row.via !== zimmo.self && h("span", { class: "z-said-steered z-said-via" }, `From ${agents.title(row.via)}`),
					),
				);
			}
			case "note":
				return h("div", { class: "z-said-note" }, row.text);
			case "failed":
				return h("div", { class: "z-said z-said-failed" }, row.text);
			case "relayed":
				return h(
					"div",
					{ class: "z-said z-said-relayed", "data-seq": row.seq },
					row.from ? face(agents.get(row.from), 22) : h("span", { class: "z-said-from-core", "aria-hidden": "true" }),
					h("div", { class: "z-said-words" }, h("span", { class: "z-said-from" }, row.from ? `From ${agents.get(row.from)?.name ?? "an agent"}` : "News of the work"), h("div", { class: "z-md" }, written(row.text))),
				);
			case "plan": {
				let held = plans.get(row.plan.id);
				if (!held) plans.set(row.plan.id, (held = newPlanHeld()));
				return h("div", { class: "z-said z-said-plan", "data-seq": row.seq }, face(who, 26), planCard(zimmo, agents, row.plan, held, draw));
			}
			case "did":
				return h(
					"div",
					{ class: "z-did-run" },
					row.calls.map((did) => {
						const open = opened === did.seq;
						return h(
							"button",
							{ class: `z-did${open ? " z-did-open" : ""}${did.failed ? " z-did-failed" : ""}`, type: "button", "aria-expanded": String(open), onclick: () => toggle(did.seq) },
							h("span", { class: "z-did-line" }, didLine(did, running.has(did.seq)), h("span", { class: "z-did-turn" }, icon(ChevronRight, 14))),
							open && h("pre", null, `${JSON.stringify(did.input, null, 1)}${did.result ? `\n\n${did.result}` : ""}`),
						);
					}),
				);
			case "todo":
				return todoRow(row.items);
			case "helper":
				return helperRow(row);
			case "made":
				return h("div", { class: "z-said-made" }, things.list(String(row.seq), row.things));
			case "ask":
				return askRow(row, row === waiting);
		}
	};
	const toggle = (seq: number) => {
		opened = opened === seq ? null : seq;
		draw();
	};

	/** What else a row is drawn from, beside itself: what is open, who the agent is, and whether it can still be answered. */
	const drawnFrom = (row: Row, waiting: AskRow | undefined, shared: string, running: Set<number>): string => {
		const own = row.kind === "did" ? row.calls.map((did) => [did.seq === opened, running.has(did.seq)]).join() : row.kind === "helper" ? opened === row.seq : row.kind === "ask" ? row === waiting : row.kind === "mine" ? menu?.seq === row.seq : row.kind === "plan" ? JSON.stringify(plans.get(row.plan.id) ?? null) : row.kind === "made" ? things.drawnFrom(String(row.seq), row.things) : "";
		return `${printOf(row)}|${String(own)}|${shared}`;
	};

	const nearFoot = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_FOOT;
	/** Whether its newest lines were in view when it was last scrolled. */
	let atFoot = true;
	/** How far down it was scrolled then. */
	let readAt = 0;

	function draw(): void {
		if (disposed) return;
		const rows = talk.rows();
		const waiting = talk.asking();
		const who = agent();
		// what every row may show of the agent: its face and name, what its runtime can do, whether it is at work
		const shared = JSON.stringify([who?.name, who?.face, who?.can?.rewind, can().fork, talk.busy(), rows.findLast((row) => row.kind === "mine")?.turn]);
		const follows = nearFoot();
		const turning = turningOf(rows, who?.status);
		const seen = new Set<number>();
		let place: Element | null = scroller.firstElementChild;
		if (place?.classList.contains("z-conversation-empty")) {
			place.remove();
			place = scroller.firstElementChild;
		}
		for (const row of rows) {
			seen.add(row.seq);
			const from = drawnFrom(row, waiting, shared, turning.calls);
			let kept = shown.get(row.seq);
			if (!kept) {
				kept = { drawnFrom: from, element: drawRow(row, rows, waiting, turning.calls) };
				shown.set(row.seq, kept);
			} else if (kept.drawnFrom !== from) {
				kept.element = morphElement(kept.element, drawRow(row, rows, waiting, turning.calls));
				kept.drawnFrom = from;
			}
			if (kept.element !== place) scroller.insertBefore(kept.element, place);
			else place = place.nextElementSibling;
		}
		// then the words the agent has not read, in the order they were added
		const unread = talk.unread();
		for (const steer of unread) {
			const from = `${JSON.stringify(steer)}|${recalling.has(steer.steer)}`;
			let kept = unreadShown.get(steer.steer);
			if (!kept) {
				kept = { drawnFrom: from, element: unreadRow(steer) };
				unreadShown.set(steer.steer, kept);
			} else if (kept.drawnFrom !== from) {
				kept.element = morphElement(kept.element, unreadRow(steer));
				kept.drawnFrom = from;
			}
			if (kept.element !== place) scroller.insertBefore(kept.element, place);
			else place = place.nextElementSibling;
		}
		for (const [seq, kept] of shown) {
			if (seen.has(seq)) continue;
			kept.element.remove();
			shown.delete(seq);
		}
		for (const [steer, kept] of unreadShown) {
			if (unread.some((one) => one.steer === steer)) continue;
			kept.element.remove();
			unreadShown.delete(steer);
		}
		if (rows.length === 0 && unread.length === 0 && talk.read() && !turning.thinking) scroller.append(h("p", { class: "z-conversation-empty" }, `Nothing said yet. Tell ${who?.name ?? "the agent"} what you need.`));
		// after every row: the rows above are put before it as they come
		if (!turning.thinking) thinking.remove();
		else if (scroller.lastElementChild !== thinking) scroller.append(thinking);
		drawMenu(rows);
		if (rows.length === 0) return void (atNewest = false);
		// it opens at its newest line, and stays there as lines arrive unless the person scrolled up to read
		if (!atNewest) {
			atNewest = true;
			scroller.scrollTop = scroller.scrollHeight;
		} else if (follows) scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
		if (wanted !== null) reveal(wanted);
	}

	/** The open message's menu, drawn over the conversation at its button: below it, or above when there is no room below, and kept inside. */
	function drawMenu(rows: Row[]): void {
		const button = menu ? shown.get(menu.seq)?.element.querySelector<HTMLElement>(".z-said-more") : null;
		if (!menu || !button) return void morph(menuHost);
		const turn = menu.turn;
		const [box, frame] = [button.getBoundingClientRect(), element.getBoundingClientRect()];
		// its message scrolled out of view: the menu has nothing to stand by
		if (box.bottom < frame.top || box.top > frame.bottom) return void ((menu = null), morph(menuHost));
		const below = frame.bottom - box.bottom > MENU_HEIGHT + 12;
		const place = `right:${Math.max(8, frame.right - box.right)}px;${below ? `top:${box.bottom - frame.top + 4}px` : `bottom:${frame.bottom - box.top + 4}px;transform-origin:100% 100%`}`;
		morph(
			menuHost,
			h(
				"div",
				{ class: "z-glass z-menu z-pop z-said-menu", role: "menu", style: place, onkeydown: (event: KeyboardEvent) => event.key === "Escape" && closeMenu() },
				can().rewind && [
					h("button", { class: "z-menu-item", type: "button", role: "menuitem", onclick: () => void rewind(turn, false) }, icon(Undo2, 15), h("span", { class: "z-menu-words" }, "Rewind to here", h("span", { class: "z-muted" }, "Discard this message and later ones"))),
					h("button", { class: "z-menu-item", type: "button", role: "menuitem", onclick: () => void rewind(turn, true) }, icon(Undo2, 15), h("span", { class: "z-menu-words" }, "Rewind and undo changes", h("span", { class: "z-muted" }, can().rewindFiles ? "Also undo canvas and file changes" : "Also undo canvas changes"))),
				],
				forksFrom(turn, rows) && h("button", { class: "z-menu-item", type: "button", role: "menuitem", onclick: () => void fork(turn) }, icon(GitFork, 15), h("span", { class: "z-menu-words" }, "Fork from here", h("span", { class: "z-muted" }, "Continue with a new agent"))),
			),
		);
	}

	function reveal(seq: number): void {
		wanted = seq;
		const row = scroller.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
		if (!row) return;
		wanted = null;
		row.scrollIntoView({ block: "center", behavior: "smooth" });
		row.classList.add("z-said-found");
		setTimeout(() => row.classList.remove("z-said-found"), 2400);
	}

	// a press anywhere but the menu and its button puts it away; the menu follows its button as the conversation scrolls
	const away = (event: Event) => {
		if (menu && !(event.target as Element | null)?.closest?.(".z-said-tools, .z-said-menu")) closeMenu();
	};
	document.addEventListener("pointerdown", away, true);
	scroller.addEventListener("scroll", () => {
		if (menu) drawMenu(talk.rows());
		// with no size (its tab not shown, the chat minimized) it is read at no place
		if (scroller.clientHeight > 0) [atFoot, readAt] = [nearFoot(), scroller.scrollTop];
	}, { passive: true });
	// made smaller or larger, or back on the page, it stays at its newest line when that is what was read, else where it was
	const sized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
		if (scroller.clientHeight > 0) scroller.scrollTop = atFoot ? scroller.scrollHeight : readAt;
	});
	sized?.observe(scroller);
	// its rows go from the top: not while the person is up there reading them
	talk.mayForget(() => atFoot);
	const stop = talk.on(draw);
	draw();

	return {
		element,
		reveal,
		dispose() {
			disposed = true;
			stop();
			sized?.disconnect();
			document.removeEventListener("pointerdown", away, true);
		},
	};
}
