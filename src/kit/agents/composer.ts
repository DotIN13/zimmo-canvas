// The composer (spec 3.5): where a message to an agent is written. It says what the message is
// about (each thing can be left out, and others found by name and added), takes the words and
// their attachments, each a chip that says how far it is while it is sent, and sends. Where an app lets the agent be chosen, a chip with its face
// changes it, and so does typing @ and a name.
//
// While the agent works (3.22), Enter adds the words to its running turn when its runtime can be
// steered, else queues them; Cmd+Enter always queues. The queue shows above the field. With nothing
// written, the button that sends is the one that stops the agent: one button, saying which by what
// it shows. Typing / opens the agent's commands; ZimmoCanvas's own are answered at once, over the
// field. The ring, the model chip and dictation sit with the tools (composer-parts.ts).
//
// The field is the browser's own and is made once; everything round it is drawn again from what
// the composer holds, only where it differs, so nothing typed is lost and nothing flickers.

import { ArrowUp, AtSign, ChevronDown, FileText, LayoutGrid, Paperclip, Plus, Shapes, SlidersHorizontal, Square, TextQuote, X } from "lucide";
import type { IconNode } from "lucide";
import type { Agent, Command, Found, ModelChoice, Queued } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";
import { said } from "../../apps/shared/app.ts";
import { h, icon, morph, type Child } from "../../apps/shared/dom.ts";
import { face } from "../../apps/shared/face.ts";
import { askFirst, notice } from "../../apps/shared/panels.ts";
import { filesToSend, putFile } from "../../apps/shared/upload.ts";
import { kindOf } from "../../look/kinds.ts";
import { quoteOf } from "./words.ts";
import { commandAnswer, commandMenu, dictation, dictationButton, matchingCommands, modelChip, newModelHeld, newQueueHeld, queueCard, typedCommand, usageRing } from "./composer-parts.ts";
import { newContextHeld, saysContext, type Breakdown } from "./context.ts";
import type { Agents } from "./live.ts";
import { agentMenu, findMenu, iconOf, newFindHeld, type FindHeld } from "./picker.ts";
import { payerOf, payersOf, readRuntimes, type Payer } from "./paying.ts";
import type { Talk } from "./talk.ts";
import { tried } from "./tried.ts";

/** One thing a message is about (3.5). */
export interface About {
	url: string;
	label: string;
	icon?: IconNode;
}

/** The name of the file an app's URL says it is opened on; empty for any other URL. */
function openedOn(url: string): string {
	const file = /[?&]open=([^&]*)/.exec(url)?.[1] ?? "";
	try {
		// the file's own address is written into the app's: each has its own escapes
		return decodeURIComponent(decodeURIComponent(file).split("/").pop() ?? "");
	} catch {
		return "";
	}
}

/**
 * What is in front of the person, as what a message is about (3.5): the window pressed last, else
 * the canvas in front and what is selected on it. An app whose chat is about the canvas hands this
 * to its composer; in a tab of its own, where nothing is in front, it is empty.
 */
export function aboutDesk(zimmo: Bridge, agents: Agents): About[] {
	const desk = zimmo.desk;
	if (desk.window) {
		// an app opened on a file (D.10) is named by the file: that is what the person has in front
		const file = openedOn(desk.window);
		const app = agents.title(desk.window.replace(/\?.*$/, ""));
		return [{ url: desk.window, label: file ? `${file} in ${app}` : `${app}: state and controls`, icon: file ? FileText : SlidersHorizontal }];
	}
	// no canvas is drawn: a page in a tab of its own
	if (!desk.camera) return [];
	const canvas = `#canvas/${encodeURIComponent(desk.canvas)}`;
	const list: About[] = [{ url: canvas, label: desk.canvas === "home" ? "Your canvases" : agents.title(canvas), icon: LayoutGrid }];
	if (desk.selection.length === 1) list.push({ url: `#item/${encodeURIComponent(desk.canvas)}/${encodeURIComponent(desk.selection[0]!)}`, label: "The selected item", icon: Shapes });
	else if (desk.selection.length > 1) list.push({ url: canvas, label: `${desk.selection.length} selected items`, icon: Shapes });
	return list;
}

export interface ComposerOptions {
	/** The conversation it writes to; asked each time it is drawn, so the agent may change under it. */
	talk(): Talk | undefined;
	/** What the message is about before the person adds or leaves out anything. */
	about?(): About[];
	/** The items selected on the canvas the message is about. */
	selection?(): string[];
	/** Words the person marked in the app (a passage of a document): they show as a chip and go under the message as a quote, unless left out. */
	marked?(): string;
	/** The asset project attachments are kept in; "attachments" when not said. */
	project?(): string;
	/** Given, the person can change the agent here: a chip with its face, and @name. */
	choose?(agent: string): void;
	/** True to offer adding something to talk about, found by name. */
	find?: boolean;
	/** False where what holds the composer has a Stop of its own: its button then only sends. */
	stop?: boolean;
	/** Escape, with nothing of the composer's own left to put away. */
	escape?(): void;
	/** A message went. */
	sent?(): void;
	/** Opens Settings on what agents used, from the context panel. */
	usage?(): void;
	/** Opens Settings on the accounts that pay for agents, from the model's menu. */
	accounts?(): void;
}

export interface Composer {
	readonly element: HTMLElement;
	focus(): void;
	/** Puts words in the field, in place of what it held. */
	write(words: string): void;
	/** Puts a file with the message, by its #asset/ or file:/// URL; one that is with it already stays once. */
	attach(url: string, name: string): void;
	/** Who can pay for the agent, which of them does, and the way to change it; they are read again, and `again` is called when that is done. */
	payers(again?: () => void): { list: Payer[]; now: string; pay(account: string): void };
	/** Draws it again: what it is about, or who it talks to, changed outside it. */
	draw(): void;
	dispose(): void;
}

/** The word being typed when it starts with @, and where it starts: the name of an agent to talk to. */
function mentionAt(text: string, caret: number): { start: number; typed: string } | null {
	const found = /(^|\s)@([\p{L}\p{N}_-]*)$/u.exec(text.slice(0, caret));
	return found ? { start: caret - (found[2] ?? "").length - 1, typed: (found[2] ?? "").toLowerCase() } : null;
}

/** The most marked words that go with one message, in characters: a longer passage is cut, and the agent reads the rest where it is. */
/** How many words are marked, as its chip says it. */
function markedWords(words: string): string {
	const count = words.split(/\s+/).filter(Boolean).length;
	return `${count} marked ${count === 1 ? "word" : "words"}`;
}

const MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
const MOD = MAC ? "Cmd+" : "Ctrl+";

export function composer(zimmo: Bridge, agents: Agents, options: ComposerOptions): Composer {
	// ---- what it holds
	let sending = false;
	/** The marked words that already went with a message, or that the person left out. */
	let markedDone = "";
	/** What the core said back for one of its own commands. */
	let answer: string | null = null;
	let dropped: string[] = [];
	let added: About[] = [];
	let attachments: { url: string; name: string }[] = [];
	/** The files on their way to the deck: how far each is, and the way to stop it. */
	let uploads: { name: string; sent: number; size: number; stop: AbortController }[] = [];
	let mention: { start: number; typed: string; chosen: number } | null = null;
	let commands: Command[] = [];
	let commandChosen = 0;
	/** The agent's list of agents to choose from, opened from its chip. */
	let choosing: number | null = null;
	let finding: FindHeld | null = null;
	const model = newModelHeld();
	const context = newContextHeld();
	const queue = newQueueHeld();
	let disposed = false;
	let current: Talk | undefined;
	let stopTalk: (() => void) | undefined;
	let drawnFrom = "";

	const agent = () => current?.who();
	const text = () => field.value;
	const about = (): About[] => [
		...(options.about?.() ?? []).filter((one) => {
			// the file open in the window in front is with the message already once it is attached
			const open = /[?&]open=([^&]*)/.exec(one.url)?.[1];
			return !dropped.includes(one.url + one.label) && !(open && attachments.some((file) => decodeURIComponent(file.url) === decodeURIComponent(decodeURIComponent(open))));
		}),
		...added,
	];
	/** The marked words that go with the next message: none once they went with one, or were left out, until other words are marked. */
	const marked = (): string => {
		const words = options.marked?.().trim() ?? "";
		return words && words !== markedDone ? words : "";
	};
	const mentioned = () => (mention && options.choose ? agents.all().filter((one) => one.name.toLowerCase().startsWith(mention!.typed)).slice(0, 6) : []);
	const listing = () => matchingCommands(commands, text());

	// ---- the field, made once
	const field = h("textarea", { class: "z-composer-field", rows: 1, "aria-label": "Message" });
	const write = (words: string) => {
		if (field.value !== words) field.value = words;
		draw();
	};
	const files = h("input", { type: "file", multiple: true, hidden: true });
	files.addEventListener("change", () => {
		void attach(files.files);
		files.value = "";
	});

	const readMention = () => {
		const found = options.choose ? mentionAt(field.value, field.selectionStart ?? field.value.length) : null;
		mention = found ? { ...found, chosen: 0 } : null;
	};
	const pickMention = (id: string) => {
		if (mention) {
			// the name was a way to choose, not part of the message: it leaves the field
			const caret = field.selectionStart ?? field.value.length;
			field.value = (field.value.slice(0, mention.start) + field.value.slice(caret)).replace(/^\s+/, "");
			field.setSelectionRange(mention.start, mention.start);
		}
		mention = null;
		choosing = null;
		options.choose?.(id);
		field.focus();
		draw();
	};
	const startMention = () => {
		const caret = field.selectionStart ?? field.value.length;
		const before = field.value.slice(0, caret);
		const lead = before && !/\s$/.test(before) ? " @" : "@";
		field.value = before + lead + field.value.slice(caret);
		field.focus();
		field.setSelectionRange(before.length + lead.length, before.length + lead.length);
		readMention();
		draw();
	};
	const pickCommand = (name: string) => {
		field.value = `/${name} `;
		field.focus();
		draw();
	};
	const speech = dictation(
		(heard) => {
			if (!heard) return;
			const now = field.value.replace(/\s+$/, "");
			write(now ? `${now} ${heard}` : heard);
		},
		() => draw(),
	);

	// ---- the agent's commands and models, read when the agent changes
	let asked = 0;
	const readCommands = (id: string) =>
		zimmo
			.call("agent.commands", { agent: id })
			.then((list) => {
				if (current?.agent !== id || disposed) return;
				commands = list as Command[];
				draw();
			})
			.catch(() => undefined);
	const readModels = () => {
		const who = agent();
		if (!who) return;
		const mine = ++asked;
		void zimmo
			.call("models.list", { runtime: who.runtime, ...(who.account ? { account: who.account } : {}) })
			.then((list) => mine === asked && ((model.models = list as ModelChoice[]), draw()))
			.catch(() => mine === asked && ((model.models = []), draw()));
	};
	/** Who can pay for an agent of its runtime: read ahead, so the menu opens whole, and again each time it opens. */
	const readPayers = (then?: () => void) => {
		const who = agent();
		if (!who) return;
		void readRuntimes(zimmo)
			.then((list) => {
				if (current?.agent !== who.id || disposed) return;
				model.payers = payersOf(list.find((one) => one.runtime === who.runtime));
				draw();
				then?.();
			})
			.catch(() => undefined);
	};
	/** Has another account pay. A model that account does not have is let go, for its runtime's own. */
	const pay = async (who: Agent, account: string) => {
		if (account === payerOf(who, model.payers)) return;
		await zimmo.call("agent.update", { agent: who.id, set: { account: account || null } });
		if (!who.model || who.model === "default") return;
		const list = await zimmo.call("models.list", { runtime: who.runtime, ...(account ? { account } : {}) });
		const now = agents.get(who.id);
		// the person may have chosen again meanwhile
		if (!now || now.model !== who.model || payerOf(now, model.payers) !== account) return;
		if (!list.length || list.some((one) => one.id === who.model)) return;
		await zimmo.call("agent.update", { agent: who.id, set: { model: null } });
	};
	const agentChanged = () => {
		commands = [];
		model.models = [];
		model.payers = [];
		model.open = false;
		context.open = false;
		mention = null;
		const id = current?.agent;
		if (!id) return;
		readPayers();
		void readCommands(id);
		// talking to an agent starts its runtime with no turn, so its own commands (/compact) and how full
		// its conversation is show before the first message; its commands are read again once it is up
		void zimmo.call("agent.wake", { agent: id }).then(() => readCommands(id)).catch(() => undefined);
	};

	/** Sends the message; with `after`, it waits for the turn in progress to end rather than joining it. */
	const send = async (after = false) => {
		const talk = current;
		const message = field.value.trim();
		if (!talk || !message || sending) return;
		// a message goes with all it was given: one sent now would leave the file behind
		if (uploads.length > 0) return notice(uploads.length === 1 ? `${uploads[0]!.name} is still uploading` : `${uploads.length} files are still uploading`);
		sending = true;
		draw();
		const subjects = about();
		const selection = subjects[0]?.url.startsWith("#canvas/") ? (options.selection?.() ?? []) : [];
		// the words marked go under the message as a quote; one of ZimmoCanvas's own commands takes none
		const quoted = message.startsWith("/") ? "" : marked();
		try {
			const sent = await talk.send(quoted ? `${message}\n\n${quoteOf(quoted)}` : message, { about: subjects.map((one) => one.url), selection, attachments: attachments.map((one) => one.url), after });
			// what was typed while the call was on its way stays: only the words sent are cleared
			const unchanged = field.value.trim() === message;
			if (sent.answer !== undefined) {
				// one of ZimmoCanvas's own commands: its answer shows over the field; /rewind gives the words back
				answer = sent.answer;
				if (sent.message !== undefined) field.value = sent.message;
				else if (unchanged) field.value = "";
			} else {
				answer = null;
				if (unchanged) field.value = "";
				attachments = [];
				dropped = [];
				added = [];
				if (quoted) markedDone = quoted;
				options.sent?.();
			}
		} catch (error) {
			notice(said(error), true);
		}
		sending = false;
		draw();
	};

	/** A picture from outside the deck's assets, or a deck picture that is only kept for a while, copied into them. */
	const keptPicture = async (url: string, name: string): Promise<string | undefined> => {
		const project = options.project?.() ?? "attachments";
		if (/^file:/i.test(url)) return ((await zimmo.call("asset.put", { from: url, project })) as { url: string }).url;
		const picture = await (await fetch(url)).blob();
		return putFile((call, args) => zimmo.call(call, args as never), new File([picture], /\.\w+$/.test(name) ? name : `${name}.${picture.type.split("/")[1] ?? "webp"}`, { type: picture.type }), project);
	};
	const attach = async (list: FileList | File[] | null | undefined) => {
		// one too large for the deck is not sent, and a large one only when the person says so
		const files = await filesToSend(Array.from(list ?? []), askFirst, (words) => notice(words, true));
		if (disposed) return;
		// each has its chip at once, and they are sent one after the other
		const coming = files.map((file) => ({ file, upload: { name: file.name, sent: 0, size: file.size, stop: new AbortController() } }));
		uploads = [...uploads, ...coming.map((one) => one.upload)];
		draw();
		for (const { file, upload } of coming) {
			const url = await tried(putFile((name, args) => zimmo.call(name, args as never), file, options.project?.() ?? "attachments", (sent) => ((upload.sent = sent), draw()), upload.stop.signal));
			uploads = uploads.filter((kept) => kept !== upload);
			if (url && !disposed) attachments = [...attachments, { url, name: file.name }];
			draw();
		}
	};

	// ---- finding something else to talk about
	let findTimer: ReturnType<typeof setTimeout> | undefined;
	const find = (query: string) => {
		if (!finding) return;
		finding.query = query;
		clearTimeout(findTimer);
		findTimer = setTimeout(() => {
			void zimmo
				.call("search.find", { query, kinds: ["canvas", "card", "app", "item"], limit: 8 })
				.then((found) => {
					if (!finding || finding.query !== query) return;
					finding.found = found.filter((one) => !about().some((had) => had.url === one.url));
					finding.reading = false;
					finding.chosen = 0;
					draw();
				})
				.catch(() => undefined);
		}, 120);
	};
	const openFind = () => {
		finding = newFindHeld();
		choosing = null;
		find("");
		draw();
		entry.querySelector<HTMLInputElement>(".z-find-field")?.focus();
	};
	const closeFind = () => {
		finding = null;
		draw();
		field.focus();
	};
	const pickFound = (found: Found) => {
		added = [...added, { url: found.url, label: /^#(card|app)\//.test(found.url) ? `${found.title}: state and controls` : found.title, icon: iconOf(found.url) }];
		closeFind();
	};

	const keyDown = (event: KeyboardEvent) => {
		const picking = mentioned();
		const offered = listing();
		if (event.key.toLowerCase() === "m" && event.ctrlKey && speech.available) {
			event.preventDefault();
			speech.toggle();
		} else if (offered.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
			event.preventDefault();
			commandChosen = (Math.min(commandChosen, offered.length - 1) + (event.key === "ArrowDown" ? 1 : offered.length - 1)) % offered.length;
			draw();
		} else if (offered.length > 0 && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && typedCommand(text()) !== offered[0]!.name))) {
			// Enter on a command typed in full sends it; otherwise it takes the one chosen
			event.preventDefault();
			pickCommand(offered[Math.min(commandChosen, offered.length - 1)]!.name);
		} else if (picking.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
			event.preventDefault();
			mention = { ...mention!, chosen: (Math.min(mention!.chosen, picking.length - 1) + (event.key === "ArrowDown" ? 1 : picking.length - 1)) % picking.length };
			draw();
		} else if (picking.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
			event.preventDefault();
			pickMention(picking[Math.min(mention!.chosen, picking.length - 1)]!.id);
		} else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			void send(event.metaKey || event.ctrlKey);
		} else if (event.key === "Escape") {
			// each Escape puts one thing away, the nearest first; it is taken here, so what holds the composer does not act on it too
			event.preventDefault();
			if (mention || choosing !== null) {
				mention = null;
				choosing = null;
				draw();
			} else if (model.open || context.open) {
				model.open = false;
				context.open = false;
				draw();
			} else if (answer !== null) {
				answer = null;
				draw();
			} else options.escape?.();
		}
	};
	field.addEventListener("input", () => {
		readMention();
		// a runtime lists its commands once it has started: they are read again the first time / is typed
		if (typedCommand(field.value) === "" && current) void readCommands(current.agent);
		commandChosen = 0;
		draw();
	});
	field.addEventListener("keydown", keyDown);
	field.addEventListener("click", () => {
		readMention();
		draw();
	});
	field.addEventListener("blur", () => {
		if (!mention) return;
		mention = null;
		draw();
	});
	field.addEventListener("paste", (event) => {
		if (!event.clipboardData?.files.length) return;
		event.preventDefault();
		void attach(event.clipboardData.files);
	});

	// ---- the parts round the field
	const aboutRow = h("div", { class: "z-composer-about" });
	const waiting = h("div", { class: "z-composer-waiting" });
	const menus = h("div", { class: "z-composer-menus" });
	const entry = h("div", { class: "z-composer-entry" }, menus, field);
	const tools = h("div", { class: "z-composer-tools" });
	const element = h(
		"div",
		{
			class: "z-composer",
			ondragover: (event: Event) => event.preventDefault(),
			ondrop: (event: DragEvent) => {
				event.preventDefault();
				void attach(event.dataTransfer?.files);
			},
		},
		aboutRow,
		waiting,
		entry,
		tools,
		files,
	);

	const chip = (one: About, leaveOut: () => void, title: string): Child =>
		h("span", { class: "z-chip z-about" }, icon(one.icon ?? iconOf(one.url), 13), h("span", { class: "z-about-words" }, one.label), h("button", { class: "z-chip-x", type: "button", title, "aria-label": `${title}: ${one.label}`, onclick: leaveOut }, icon(X, 11)));

	function draw(): void {
		if (disposed) return;
		const talk = options.talk();
		if (talk !== current) {
			stopTalk?.();
			current = talk;
			stopTalk = talk?.on(draw);
			agentChanged();
		}
		const who = agent();
		const busy = talk?.busy() ?? false;
		const steers = talk?.steers() ?? false;
		const subjects = about();
		// the model's list is read when the agent, its account or its model changes, and each time its menu opens
		const modelFor = JSON.stringify([who?.id, who?.account, who?.model]);
		if (who && modelFor !== model.askedFor) {
			model.askedFor = modelFor;
			readModels();
		}
		const offered = listing();
		const picking = mentioned();
		const quoting = marked();
		const from = JSON.stringify([who, subjects, quoting, attachments, uploads.map((one) => [one.name, one.sent]), sending, answer, mention, offered, commandChosen, choosing, finding, model, context, queue, speech.listening(), field.value.trim() !== "", busy, steers]);
		if (from === drawnFrom) return;
		drawnFrom = from;

		field.disabled = !who;
		field.placeholder = who ? (busy ? (steers ? `Add to what ${who.name} is doing, or / for commands` : `Message ${who.name} for after this turn`) : `Message ${who.name}, or / for commands`) : "Make an agent first, then write to it here";

		morph(
			aboutRow,
			options.choose && h("button", { class: "z-chip z-chip-press z-to", type: "button", title: "Talk to another agent", "aria-haspopup": "listbox", "aria-expanded": String(choosing !== null), onclick: () => ((choosing = choosing === null ? 0 : null), (finding = null), draw()) }, face(who, 20), who?.name ?? "No agent yet", icon(ChevronDown, 12)),
			subjects.map((one) => chip(one, () => (added.includes(one) ? (added = added.filter((kept) => kept !== one)) : (dropped = [...dropped, one.url + one.label]), draw()), "Leave this out")),
			quoting && chip({ url: "", label: markedWords(quoting), icon: TextQuote }, () => ((markedDone = quoting), draw()), "Leave this out"),
			attachments.map((one) => chip({ url: one.url, label: one.name }, () => ((attachments = attachments.filter((kept) => kept !== one)), draw()), "Remove")),
			uploads.map((one) => {
				const percent = one.size > 0 ? Math.floor((one.sent / one.size) * 100) : 0;
				const stop = () => (one.stop.abort(), (uploads = uploads.filter((kept) => kept !== one)), draw());
				return h(
					"span",
					{ class: "z-chip z-about z-uploading", role: "progressbar", "aria-label": `Uploading ${one.name}`, "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(percent), style: `--done:${percent / 100}` },
					h("span", { class: "z-upload-ring", "aria-hidden": "true" }),
					h("span", { class: "z-about-words" }, one.name),
					h("span", { class: "z-upload-percent" }, `${percent}%`),
					h("button", { class: "z-chip-x", type: "button", title: "Stop uploading", "aria-label": `Stop uploading ${one.name}`, onclick: stop }, icon(X, 11)),
				);
			}),
			options.find && h("button", { class: "z-chip z-chip-press z-about-add", type: "button", title: "Add something to talk about", "aria-label": "Add something to talk about", "aria-expanded": String(finding !== null), onclick: () => (finding ? closeFind() : openFind()) }, icon(Plus, 13)),
		);
		morph(
			waiting,
			who &&
				queueCard(who, queue, {
					move: (turn, to) => void talk!.move(turn, to).catch((error) => ((queue.moved = null), draw(), notice(said(error), true))),
					changed: draw,
					act: (action, turn) => void tried(talk!.queued(action, turn)).then(() => field.focus()),
					// its words go back to the field to change, and it leaves the queue
					edit: (one: Queued) => void talk!.queued("remove", one.turn).then(() => (write(one.message), field.focus()), (error) => notice(said(error), true)),
				}),
			commandAnswer(answer, () => ((answer = null), draw(), field.focus())),
		);
		morph(
			menus,
			finding
				? findMenu(finding, {
						typed: find,
						pick: pickFound,
						move: (by) => ((finding!.chosen = (Math.min(finding!.chosen, Math.max(0, finding!.found.length - 1)) + by + Math.max(1, finding!.found.length)) % Math.max(1, finding!.found.length)), draw()),
						close: closeFind,
					})
				: choosing !== null
					? agentMenu(agents.all(), choosing, (one) => pickMention(one.id), "Choose an agent")
					: offered.length > 0
						? commandMenu(offered, Math.min(commandChosen, offered.length - 1), (one) => pickCommand(one.name))
						: agentMenu(picking, mention?.chosen ?? 0, (one) => pickMention(one.id)),
		);
		const sendTitle = busy ? (steers ? `Add to the turn (Enter); after it ends (${MOD}Enter)` : "Send when the turn ends (Enter)") : "Send (Enter)";
		// while the agent works and nothing is written there is nothing to send: the button stops it instead
		const stops = options.stop !== false && busy && !!who && !sending && field.value.trim() === "";
		morph(
			tools,
			h("button", { class: "z-icon-button", type: "button", title: "Attach files", "aria-label": "Attach files", onclick: () => files.click() }, icon(Paperclip, 16)),
			options.choose && h("button", { class: "z-icon-button", type: "button", title: "Talk to another agent: type @ and its name", "aria-label": "Talk to another agent", onclick: startMention }, icon(AtSign, 16)),
			speech.available && dictationButton(speech.listening(), speech.toggle),
			who && modelChip(who, model, {
					toggle() {
						model.open = !model.open;
						context.open = false;
						if (model.open) {
							readModels();
							readPayers();
						}
						draw();
					},
					set: (fields) => void tried(zimmo.call("agent.update", { agent: who.id, set: fields })),
					pay: (account) => void tried(pay(who, account)),
					...(options.accounts ? { accounts: () => ((model.open = false), draw(), options.accounts!()) } : {}),
				}),
			h("span", { class: "z-space" }),
			who &&
				usageRing(who, context, {
					toggle: () => {
						context.open = !context.open;
						model.open = false;
						if (context.open) readContext(who.id);
						draw();
					},
					changed: draw,
					usage: () => options.usage?.(),
				}),
			stops
				? h("button", { class: "z-send z-send-stop", type: "button", title: `Stop ${who.name}`, "aria-label": `Stop ${who.name}`, onclick: () => void tried(talk!.stop()) }, icon(Square, 12))
				: h("button", { class: `z-send${sending ? " z-send-busy" : ""}`, type: "button", title: sendTitle, "aria-label": sendTitle, disabled: !field.value.trim() || !who || sending, onclick: (event: MouseEvent) => void send(event.metaKey || event.ctrlKey) }, icon(ArrowUp, 16)),
		);
	}

	/** Asks the runtime what fills the window, each time the panel opens. */
	function readContext(id: string): void {
		context.breakdown = null;
		context.failed = "";
		context.opened = null;
		const who = agents.get(id);
		if (!who || !saysContext(who)) return;
		void zimmo.call("agent.context", { agent: id }).then(
			(shown) => {
				if (current?.agent !== id) return;
				context.breakdown = shown as unknown as Breakdown;
				draw();
			},
			(error) => {
				context.failed = said(error);
				draw();
			},
		);
	}

	// a press anywhere but an open menu and its button puts the menu away
	const away = (event: Event) => {
		const pressed = event.target as Element | null;
		const before = JSON.stringify([model.open, context.open, choosing, !!finding]);
		if (model.open && !pressed?.closest?.(".z-model-chip-box")) model.open = false;
		if (context.open && !pressed?.closest?.(".z-usage-box")) context.open = false;
		if (choosing !== null && !pressed?.closest?.(".z-to, .z-mentions")) choosing = null;
		if (finding && !pressed?.closest?.(".z-about-add, .z-find")) finding = null;
		if (before !== JSON.stringify([model.open, context.open, choosing, !!finding])) draw();
	};
	document.addEventListener("pointerdown", away, true);
	const stopAgents = agents.on(draw);
	draw();

	return {
		element,
		focus: () => field.focus(),
		write,
		attach(url, name) {
			const add = (kept: string) => {
				if (!disposed && !attachments.some((one) => one.url === kept)) attachments = [...attachments, { url: kept, name }];
				draw();
			};
			// an agent is shown the pictures of the deck's assets: any other is copied there first
			if (url.startsWith("#asset/") || kindOf(url) !== "picture") return add(url);
			void tried(keptPicture(url, name)).then((kept) => kept && add(kept));
		},
		payers(again) {
			readPayers(again);
			const who = agent();
			return {
				list: who ? model.payers : [],
				now: who ? payerOf(who, model.payers) : "",
				pay: (account) => void (who && tried(pay(agents.get(who.id) ?? who, account))),
			};
		},
		draw,
		dispose() {
			disposed = true;
			for (const one of uploads) one.stop.abort();
			stopTalk?.();
			stopAgents();
			speech.stop();
			clearTimeout(findTimer);
			document.removeEventListener("pointerdown", away, true);
		},
	};
}
