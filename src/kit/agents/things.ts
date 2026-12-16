// What an agent made, drawn as a list to open (spec 3.5, 3.7): a row each, with a small picture of
// it or the icon of its kind, its name, and what and where it is. The pictures of one folder are
// one row that opens to all of them, and a long list shows its first few. What a URL alone does not
// say (an item's name and type, whether it is still there) is asked of the core once and drawn when
// it comes; a thing that is gone says so and opens nothing.

import { ChevronDown, ChevronRight } from "lucide";
import type { Resolved } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";
import { h, icon, KEY, type Child } from "../../apps/shared/dom.ts";
import { deckPicture } from "../../apps/progress/html-picture.ts";
import { fileName, ITEM_KINDS, KINDS, kindOf } from "../../look/kinds.ts";
import type { Agents } from "./live.ts";
import { gathered, type Thing } from "./made.ts";

/** How many rows show before the rest are asked for. */
const FIRST = 4;

export interface Things {
	/** The list for these things; `name` tells lists apart, so each keeps what was opened in it. */
	list(name: string, things: Thing[]): HTMLElement | null;
	/** All that the list of these things is drawn from beside them: the same words, the same drawing. */
	drawnFrom(name: string, things: Thing[]): string;
}

/** The lists of one part of the page. `changed` is asked for when something in one is opened or becomes known. */
export function thingLists(zimmo: Bridge, agents: Agents, does: { open(url: string): void; changed(): void }): Things {
	const facts = new Map<string, Resolved | null>();
	const opened = new Set<string>();
	const toggle = (key: string) => {
		if (!opened.delete(key)) opened.add(key);
		does.changed();
	};
	/** What the core says of a thing: asked the first time, null until it answered. */
	const factOf = (url: string): Resolved | null => {
		if (!url.startsWith("#")) return null;
		const known = facts.get(url);
		if (known !== undefined) return known;
		facts.set(url, null);
		void zimmo.call("link.resolve", { url }).then(
			(fact) => {
				facts.set(url, fact ?? null);
				if (fact) does.changed();
			},
			() => undefined,
		);
		return null;
	};

	/** The things as they stand by themselves: one found to be part of a frame is that frame, listed once. */
	const whole = (things: Thing[]): Thing[] => {
		const standing = new Map<string, Thing>();
		for (const thing of things) {
			const outer = kindOf(thing.url) === "item" ? factOf(thing.url)?.inside : undefined;
			const one = outer ? { url: outer } : thing;
			const known = standing.get(one.url);
			standing.set(one.url, known ? { ...one, ...known } : one);
		}
		return [...standing.values()];
	};

	const read = (thing: Thing) => {
		const kind = kindOf(thing.url);
		const fact = factOf(thing.url);
		const canvas = /^#item\/([^/]+)\//.exec(thing.url)?.[1];
		const shown = (kind === "item" && ITEM_KINDS[fact?.type ?? ""]) || KINDS[kind];
		const held = kind === "item" || kind === "card" || kind === "canvas" || kind === "app";
		// a file goes by its name: a title made from it only loses how it ends
		const title = held ? (fact?.title ?? thing.title ?? agents.title(thing.url)) : fileName(thing.url);
		const gone = fact?.exists === false;
		const where = gone ? "No longer there" : canvas ? `${shown.word} on ${agents.title(`#canvas/${canvas}`)}` : shown.word;
		return { url: thing.url, kind, shown, title, where, gone, still: thing.still ?? "" };
	};
	type Shown = ReturnType<typeof read>;

	/** A picture of the thing once there is one, the icon of its kind until then and where there is none. */
	const look = (one: Shown, size: "row" | "grid"): HTMLElement => {
		const box = h("span", { class: `z-thing-look z-thing-${one.kind}`, [KEY]: `${size} ${one.url} ${one.still} ${one.where}` }, icon(one.shown.icon, size === "row" ? 16 : 20));
		if (one.gone) return box;
		const show = (address: string, otherwise?: () => void) => {
			const image = h("img", { alt: "", loading: "lazy" }) as HTMLImageElement;
			image.addEventListener("load", () => box.classList.add("z-thing-seen"), { once: true });
			image.addEventListener("error", () => (image.remove(), otherwise?.()), { once: true });
			image.src = address;
			box.append(image);
		};
		const now = () => {
			if (one.kind === "picture") show(one.url.startsWith("#") || /^file:/i.test(one.url) ? zimmo.file(one.url) : one.url);
			else if (one.kind === "item" || one.kind === "card" || one.kind === "canvas") void deckPicture(zimmo, one.url, 256).then((address) => address && show(address), () => undefined);
		};
		// the picture kept with it, else as it is now: an older one may have been let go
		if (one.still) show(one.still, now);
		else queueMicrotask(now);
		return box;
	};

	const row = (one: Shown): HTMLElement =>
		h(
			"button",
			{ class: "z-thing", type: "button", disabled: one.gone, title: one.title, onclick: () => does.open(one.url) },
			look(one, "row"),
			h("span", { class: "z-thing-words" }, h("b", null, one.title), h("span", { class: "z-muted" }, one.where)),
		);

	const pictures = (name: string, folder: string, things: Thing[]): HTMLElement => {
		const key = `${name} ${folder}`;
		const open = opened.has(key);
		const all = things.map(read);
		return h(
			"div",
			{ class: "z-thing-folder" },
			h(
				"button",
				{ class: "z-thing", type: "button", "aria-expanded": String(open), onclick: () => toggle(key) },
				look(all.at(-1)!, "row"),
				h("span", { class: "z-thing-words" }, h("b", null, `${things.length} pictures`), h("span", { class: "z-muted" }, `In ${fileName(folder)}`)),
				icon(open ? ChevronDown : ChevronRight, 14),
			),
			open && h("div", { class: "z-thing-grid" }, all.map((one) => h("button", { class: "z-thing-tile", type: "button", disabled: one.gone, title: one.title, "aria-label": one.title, onclick: () => does.open(one.url) }, look(one, "grid")))),
		);
	};

	return {
		list(name, things) {
			const listed = gathered(whole(things));
			if (!listed.length) return null;
			const all = opened.has(name);
			const rest = listed.length - FIRST;
			// one left over is shown: a button in its place would take as much room
			const shown = all || rest <= 1 ? listed : listed.slice(0, FIRST);
			const rows: Child = shown.map((one) => (one.pictures ? pictures(name, one.folder, one.pictures) : row(read(one.thing))));
			return h("div", { class: "z-things" }, rows, rest > 1 && h("button", { class: "z-things-more", type: "button", "aria-expanded": String(all), onclick: () => toggle(name) }, all ? "Show fewer" : `Show ${rest} more`));
		},
		drawnFrom: (name, things) => JSON.stringify([whole(things).map((thing) => { const { title, where } = read(thing); return [title, where]; }), [...opened].filter((key) => key === name || key.startsWith(`${name} `))]),
	};
}
