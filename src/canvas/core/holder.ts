// The core's holder (spec C.9): what the shell hands every stage. The canvas is kept by this
// machine's core, reached over the page's one socket, and everything a stage reads of the deck
// comes from the shell's store, which the core's events keep current.

import type { Holder } from "../../stage/holder.ts";
import { placeOf } from "../../stage/holder.ts";
import { brokenAmong } from "../../stage/links.ts";
import { hostDeps, openApp, openUrl, openWindow, setOverlay, talkTo } from "./actions.ts";
import { call, deck, noteOwnChange, notice, peopleAgents, socket } from "./deck.ts";

/** On a machine everything may be done (rules/places.json). */
const machine = placeOf("machine");

export const coreHolder: Holder = {
	watch: (canvas, take) => socket.watch(`#canvas/${canvas}`, { version: () => "", update: take }),
	send(canvas, bytes) {
		socket.sendUpdate(canvas, bytes);
		noteOwnChange(canvas);
	},
	on: (event, hear) => socket.on(event, hear),
	call,
	page: () => socket.page(),
	may: () => machine,
	who: () => deck.person,
	theme: () => deck.theme,
	settings: () => ({ screenReader: deck.settings.screenReader, accent: deck.settings.accent ?? null }),
	setScreenReader: (on) => void call("settings.update", { set: { screenReader: on } }).catch(() => undefined),
	canvases: () => deck.canvases,
	// agents at work on the canvas: their outlines and cursors (E.5)
	presence: (canvas) =>
		Object.values(deck.marks)
			.filter((mark) => mark.canvas === canvas)
			.map((mark) => {
				const id = decodeURIComponent(mark.agent.replace(/^#agent\//, ""));
				const agent = deck.agents.find((known) => known.id === id);
				return { agent: id, name: agent?.name ?? id, color: agent?.face?.color ?? "#6b7280", items: [...mark.items], ...(mark.position ? { position: { ...mark.position } } : {}) };
			}),
	/** The cards and apps placed on the canvas, and whatever its items' links point at outside it: those the core no longer finds. */
	broken: (canvas, placed) => brokenAmong(call, canvas, placed),
	open: (href, from) => void openUrl(href, from),
	hosts: hostDeps,
	measured: (canvas, item, { width, height, across }) => void call("card.measured", { canvas, item, width, height, across }).catch(() => undefined),
	notice: (text) => void notice(text),
	offers: {
		pickLink: (ask) => setOverlay({ kind: "launcher", hint: ask.hint, link: ask.link, pick: ask.pick }),
		openWindow: (url) => void openWindow(url),
		inspect: (url) => void openApp("inspector", { subject: url }),
		history: (canvas) => void openApp("history", { subject: `#canvas/${canvas}` }),
		ask() {
			const agent = peopleAgents().find((one) => `#agent/${one.id}` === deck.workspace.composer.agent) ?? peopleAgents()[0];
			return agent ? { name: agent.name, go: () => talkTo(agent.id) } : undefined;
		},
	},
};
