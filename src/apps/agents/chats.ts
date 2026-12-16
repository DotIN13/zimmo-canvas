// The chats open on the Agents layer (spec 3.5): as many as the person opens, each a window of its
// agent's own. One opens beside its agent's face, or where that place is taken, beside the chats
// there; the person moves and sizes it, and it opens as it was left (panel.ts, grips.ts). The one
// pressed or opened last is in front. Minimized, a chat goes to the tray, where the page shows it
// beside the minimized windows, and waits with what was typed in it. Where there is no room beside
// a face (a phone), a chat is a sheet and only the one in front shows.
//
// Which chats are open is the workspace's to keep (`composer`, C.4), so a link to an agent pressed
// anywhere opens its chat here, and every page of the person's shows the same ones.

import { Undo2 } from "lucide";
import type { Json } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";
import rules from "../../../rules/agents.json";
import { idOf, urlOf, type Agents, type Chat, type ChatTab } from "../../kit/agents/index.ts";
import { h } from "../shared/dom.ts";
import type { MenuItem } from "../shared/menu.ts";
import { edges, movedBy } from "./grips.ts";
import { chatBox, freeBox, isChanged, isMoved, leftAt, leftFrom, overlap, pulled, trayBox, type Box, type Left, type Pull } from "./panel.ts";
import type { Spot } from "./spots.ts";

/** What the layer does for the chats. */
export interface ChatsHost {
	/** Makes an agent's chat; what is its window's to do is handed in. */
	make(id: string, does: { tab?: ChatTab; close(): void; minimize(): void; menu(): MenuItem[] }): Chat;
	/** The slot of an agent's face, when it has one on the screen. */
	spot(id: string): Spot | undefined;
	/** The slot a chat whose agent has no face stands beside. */
	start(): Spot;
	/** The column the row of faces stands in: no chat opens over it by itself. */
	row(): Box;
	/** True on a screen so narrow that every chat is a sheet. */
	narrow(): boolean;
	/** A chat opens or comes to the front: what was only passing goes. */
	opening(): void;
	/** Draws the layer again, which stands the chats with `place`. */
	changed(): void;
	/** A chat moves with no change of the page to tell of it. */
	moving(): void;
	/** Gives the keys to an agent's face. */
	face(id: string): void;
}

export interface Chats {
	element: HTMLElement;
	open(id: string, how?: { tab?: ChatTab; at?: number; focus?: boolean }): void;
	close(id: string): void;
	/** The agent whose chat is in front, when one is. */
	front(): string | null;
	/** The agent spoken to last, whose chat the keys open. */
	last(): string | null;
	isOpen(id: string): boolean;
	/** The agents whose chats are on the screen: every open one, but of those that are sheets only the one in front. */
	showing(): string[];
	/** True when a chat on the screen lies over any of a box. */
	covers(box: Box): boolean;
	/** Lets the sheet in front go from the screen without closing it. */
	lower(): void;
	/** Closes the chats of agents that are gone. */
	sweep(): void;
	/** Stands every chat in its place; answers true when one of them is a sheet. */
	place(): boolean;
	/** What messages are about changed: every composer says so. */
	again(): void;
	/** Reads again how the chats were left, from the app's state. */
	reread(): void;
	/** Opens, closes and raises what the workspace says; news of it is followed by `hear`. */
	follow(composer: ChatSaid, focus: boolean): void;
	hear(composer: ChatSaid): void;
}

/** The chats as the workspace keeps them: the agent spoken to last and whether its chat is open, every open chat from the back to the front, and those in the tray. */
export type ChatSaid = { agent?: string | null; open?: boolean; shown?: string[]; minimized?: string[] } | undefined;

/** One chat that is open, or waits in the tray. */
interface Held {
	id: string;
	chat: Chat;
	host: HTMLElement;
	/** How the person left it. */
	left: Left;
	/** Where it was put when it opened, the place beside its face being taken; null where it was not, undefined until it first stands. */
	given?: { right: number; top: number; height: number } | null;
	/** Where its agent's face was last: with the faces tucked away the chat stays where it is. */
	spot: Spot;
	/** Where it stands; null while it is a sheet. */
	box: Box | null;
	/** It is being moved or sized: where it stood when the pull began, and where it is now. */
	pulling: { start: Box; box: Box; pull: Pull } | null;
	/** It is on its way to the tray. */
	going: boolean;
}

/** Stands a panel of the layer in its place. With none it is a sheet that rises from the bottom, and the answer is true. */
export function stand(host: HTMLElement, at: (Box & { side?: string }) | null, over = 0): boolean {
	host.toggleAttribute("data-sheet", !at);
	host.dataset.side = at?.side ?? "";
	host.style.cssText = `${at ? `left:${at.x}px;top:${at.y}px;width:${at.width}px;height:${at.height}px;--z-chat-wide:${at.width}px;--z-chat-tall:${at.height}px;` : ""}${over ? `z-index:${over}` : ""}`;
	return !at;
}

export function chatWindows(zimmo: Bridge, agents: Agents, layer: ChatsHost): Chats {
	const element = h("div", { class: "l-chats" });
	/** The open chats, from the back to the front. */
	let held: Held[] = [];
	/** The one in front; on a phone there is none once its sheet is put away, though others are open. */
	let front: string | null = null;
	let last: string | null = null;
	/** The agents whose chats are in the tray, the last one put away last. */
	let minimized: string[] = [];
	/** Those of them this page had open: kept as they were. */
	const waiting = new Map<string, Held>();

	const screen = () => ({ width: window.innerWidth, height: window.innerHeight });
	const find = (id: string) => held.find((one) => one.id === id);

	// ---- how each was left, kept as the app's own state: `chats` by agent, and in `chat` the size one was last given, which a chat never sized opens at

	const lefts = (): Record<string, Left> => {
		const kept = zimmo.state.get("chats");
		return kept && typeof kept === "object" && !Array.isArray(kept) ? Object.fromEntries(Object.entries(kept).map(([id, left]) => [id, leftFrom(left)])) : {};
	};
	const keep = (key: string, value: unknown) => void zimmo.state.set(key, value as Json, { quiet: true }).catch(() => undefined);
	function leave(one: Held, left: Left, sized: boolean) {
		one.left = left;
		one.given = null;
		const all = Object.fromEntries(Object.entries(lefts()).filter(([id]) => id !== one.id && agents.get(id)));
		keep("chats", isChanged(left) ? { ...all, [one.id]: left } : all);
		if (sized) keep("chat", left.width === undefined ? {} : { width: left.width, height: left.height });
	}
	function leftOf(id: string): Left {
		const { width, height } = leftFrom(zimmo.state.get("chat"));
		return lefts()[id] ?? leftFrom({ width, height });
	}

	// ---- the workspace

	/**
	 * Tells the workspace which chats are open. It says every change back to every page, this one
	 * too. While the telling is on its way nothing heard is news (it was said before the workspace
	 * had this page's word); for a moment after, this page's own word coming back is let pass, and
	 * anything else is followed.
	 */
	let telling = 0;
	const told: { key: string; until: number }[] = [];
	const keyOf = (said: ChatSaid) => JSON.stringify([said?.open && said.agent ? said.agent : "", said?.shown ?? [], said?.minimized ?? []]);
	function tell(heard?: ChatSaid) {
		const lists = { shown: held.map((one) => urlOf(one.id)), minimized: minimized.filter((id) => agents.get(id)).map(urlOf) };
		// put right after news from elsewhere, which chat is in front stays as it was said there
		const set = heard ? lists : { ...(front ? { agent: urlOf(front) } : {}), open: front !== null, ...lists };
		telling++;
		void zimmo.call("workspace.update", { set: { composer: set } }).then(
			() => void told.push({ key: keyOf({ ...heard, ...set }), until: Date.now() + 400 }),
			() => undefined,
		).finally(() => telling--);
	}
	/** Whether a change the workspace tells of is this page's own word, on its way or coming back. */
	function ownWord(said: ChatSaid): boolean {
		if (telling > 0) return true;
		const now = Date.now();
		while (told[0] && told[0].until < now) told.shift();
		const at = told.findIndex((one) => one.key === keyOf(said));
		if (at < 0) return false;
		told.splice(0, at + 1);
		return true;
	}

	function follow(said: ChatSaid, focus: boolean) {
		const named = said?.agent ? idOf(said.agent) : null;
		const asked = said?.open && named && agents.get(named) ? named : null;
		if (named) last = named;
		minimized = (said?.minimized ?? []).map(idOf).filter((id) => id !== asked);
		const wanted = [...(said?.shown ?? []).map(idOf).filter((id) => id !== named && !minimized.includes(id) && agents.get(id)), ...(asked ? [asked] : [])];
		for (const one of [...held]) {
			if (wanted.includes(one.id)) continue;
			// minimized on another screen: here too it waits as it was
			if (minimized.includes(one.id)) setAside(one);
			else drop(one);
		}
		for (const [id, one] of waiting) {
			if (minimized.includes(id) || wanted.includes(id)) continue;
			one.chat.dispose();
			waiting.delete(id);
		}
		const was = front;
		const fresh = wanted.filter((id) => !find(id));
		for (const id of fresh) take(id);
		held.sort((a, b) => wanted.indexOf(a.id) - wanted.indexOf(b.id));
		front = asked ?? (layer.narrow() ? null : (held.at(-1)?.id ?? null));
		if (asked && (asked !== was || fresh.includes(asked))) layer.opening();
		layer.changed();
		if (focus && asked && asked !== was) give(asked);
		// an app that asks for a chat says only which: the lists are put right here
		const right = (list: string[] | undefined, now: string[]) => JSON.stringify([...(list ?? [])].sort()) === JSON.stringify(now.map(urlOf).sort());
		if (said && !(right(said.shown, held.map((one) => one.id)) && right(said.minimized, minimized))) tell(said);
	}

	// ---- the windows

	function make(id: string, tab?: ChatTab): Held {
		const one = { id, host: h("div", { class: "l-beside l-chat", "data-agent": id, "data-solid": "16" }), left: leftOf(id), spot: layer.start(), box: null, pulling: null, going: false } as unknown as Held;
		one.chat = layer.make(id, {
			...(tab ? { tab } : {}),
			close: () => close(id),
			minimize: () => void minimize(one),
			menu: () => ((isChanged(one.left) || one.given) && !layer.narrow() ? [{ label: "Put back beside its face", icon: Undo2, press: () => (leave(one, {}, true), layer.changed()) }] : []),
		});
		const handling = {
			// a sheet fills the foot of a phone's screen, and what is kept is how a wide screen was left
			ready: () => one.box !== null,
			pull(pull: Pull, dx: number, dy: number) {
				const start = one.pulling?.start ?? one.box;
				if (!start) return;
				one.pulling = { start, box: pulled(start, pull, dx, dy, screen()), pull };
				place();
				layer.moving();
			},
			end() {
				const { pulling } = one;
				one.pulling = null;
				if (pulling) leave(one, leftAt(pulling.box, pulling.pull, one.left, one.spot, screen()), pulling.pull !== "move");
				layer.changed();
			},
		};
		one.host.append(one.chat.element, ...edges(handling));
		movedBy(one.chat.element.querySelectorAll<HTMLElement>(".z-chat-head, .z-chat-tabs"), handling);
		// the one worked in comes to the front
		const raise = () => {
			if (front === id || !find(id)) return;
			bring(one);
			tell();
			layer.opening();
			layer.changed();
		};
		one.host.addEventListener("pointerdown", raise, true);
		one.host.addEventListener("focusin", raise);
		return one;
	}

	/** Puts an agent's chat on the page, the one that waited for it when there is one. */
	function take(id: string, tab?: ChatTab): Held {
		const was = waiting.get(id);
		waiting.delete(id);
		const one = was ?? make(id, tab);
		held.push(one);
		element.append(one.host);
		if (was) {
			if (tab) one.chat.show(tab);
			// what is in front may have changed while it waited
			one.chat.draw();
		}
		return one;
	}
	function bring(one: Held) {
		held = [...held.filter((other) => other !== one), one];
		front = last = one.id;
	}
	/** Takes a chat off the page; what is in front then is the next one, or on a phone nothing: one sheet put away does not bring up another. */
	function off(one: Held) {
		one.host.remove();
		one.pulling = null;
		held = held.filter((other) => other !== one);
		if (front !== one.id) return;
		front = one.box ? (held.findLast((other) => other.box)?.id ?? null) : null;
		if (front) last = front;
	}
	function setAside(one: Held) {
		off(one);
		waiting.set(one.id, one);
	}
	function drop(one: Held) {
		off(one);
		one.chat.dispose();
	}
	/** Gives a chat the keys. */
	function give(id: string) {
		window.focus();
		find(id)?.chat.focus();
	}

	/** Once a chat is put away the keys go to the one in front then, or with none to its agent's face, so the arrows and Enter go on from there. */
	function passKeys(id: string) {
		if (!document.hasFocus()) return;
		if (front) find(front)?.chat.focus();
		else layer.face(id);
	}

	function open(id: string, how: { tab?: ChatTab; at?: number; focus?: boolean } = {}) {
		if (!agents.get(id)) return;
		const back = minimized.includes(id);
		const was = front;
		minimized = minimized.filter((other) => other !== id);
		let one = find(id);
		const fresh = !one;
		if (!one) {
			one = take(id, how.tab);
			// it grows out of the tray or pops open, never both
			one.host.toggleAttribute("data-from-tray", back);
		} else if (how.tab) one.chat.show(how.tab);
		bring(one);
		// past a few, the one left alone longest makes room
		const far = held.length > rules.chat.most ? held[0]! : null;
		if (far) {
			minimized = [...minimized, far.id];
			setAside(far);
		}
		if (fresh || back || was !== id) tell();
		layer.opening();
		layer.changed();
		if (back) glide(one, "out");
		if (how.at !== undefined) one.chat.reveal(how.at);
		if (how.focus !== false) give(id);
	}

	function close(id: string) {
		const one = find(id);
		if (!one) return;
		drop(one);
		tell();
		layer.changed();
		passKeys(id);
	}

	/** Plays a chat into its place in the tray, or out of it. */
	function glide(one: Held, way: "in" | "out"): Animation | null {
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
		const [from, tray] = [one.host.getBoundingClientRect(), trayBox(screen())];
		const small = { transform: `translate(${tray.x + tray.width / 2 - from.x - from.width / 2}px, ${tray.y + tray.height / 2 - from.y - from.height / 2}px) scale(${Math.min(0.3, tray.width / from.width)})`, opacity: 0, transformOrigin: "50% 50%" };
		const whole = { transform: "none", opacity: 1, transformOrigin: "50% 50%" };
		const playing = one.host.animate(way === "in" ? [whole, small] : [small, whole], { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: way === "in" ? "forwards" : "none" });
		layer.moving();
		return playing;
	}

	/** Minimizes a chat: it goes to the tray, as a window does. */
	async function minimize(one: Held) {
		if (one.going) return;
		one.going = true;
		const playing = glide(one, "in");
		await playing?.finished.catch(() => undefined);
		one.going = false;
		// unless it was closed while it was on its way
		if (held.includes(one)) {
			minimized = [...minimized.filter((id) => id !== one.id), one.id];
			setAside(one);
			tell();
			layer.changed();
			passKeys(one.id);
		}
		playing?.cancel();
	}

	function place(): boolean {
		const size = screen();
		let sheet = false;
		// a screen turned wide has one in front again
		if (!front && !layer.narrow()) front = held.at(-1)?.id ?? null;
		held.forEach((one, at) => {
			one.spot = layer.spot(one.id) ?? one.spot;
			const others = held.filter((other) => other !== one && other.box).map((other) => other.box!);
			let box: (Box & { side?: string }) | null = one.pulling?.box ?? (layer.narrow() ? null : chatBox(one.given ? { ...one.left, ...one.given } : one.left, one.spot, size));
			if (box && one.given === undefined) {
				// it opens clear of the others, and stays there though they go
				const free = isMoved(one.left) ? box : freeBox(box, others, layer.row(), size);
				one.given = free === box ? null : { right: size.width - free.x - free.width, top: free.y, height: free.height };
				box = free;
			}
			one.box = box && { x: box.x, y: box.y, width: box.width, height: box.height };
			const inFront = one.id === front;
			one.host.hidden = !box && !inFront;
			one.host.toggleAttribute("data-front", inFront);
			if (stand(one.host, box, at + 1) && inFront) sheet = true;
		});
		return sheet;
	}

	const showing = () => held.filter((one) => one.box || one.id === front);
	return {
		element,
		open,
		close,
		front: () => front,
		last: () => last,
		isOpen: (id) => Boolean(find(id)),
		showing: () => showing().map((one) => one.id),
		covers: (box) => showing().some((one) => !one.box || overlap(one.box, box)),
		lower: () => void (front = layer.narrow() ? null : front),
		sweep: () => held.filter((one) => !agents.get(one.id)).forEach((one) => (drop(one), tell())),
		place,
		again: () => held.forEach((one) => one.chat.draw()),
		reread() {
			const all = lefts();
			for (const one of held) if (all[one.id] && !one.pulling) [one.left, one.given] = [all[one.id]!, null];
		},
		follow,
		hear: (said) => void (ownWord(said) || follow(said, true)),
	};
}
