// What one turn of an agent made, as things to open (spec 3.5: "links to what it made"). A turn's
// events do not say it outright, so it is read from them: the files the runtime wrote, and what
// the calls that make things answered. Only what stands by itself counts: an item drawn inside a
// frame is the frame, and a card put on a canvas is the card. The core's story keeps a list too
// (E.4 `made`), but for the whole task, not per turn.

import { kindOf } from "../../look/kinds.ts";

/** One event of a conversation, with its own fields as the core wrote them. */
export interface Said {
	seq: number;
	turn: string;
	time: number;
	kind: string;
	author?: "agent" | "person";
	data?: Record<string, unknown>;
}

/** Something made, by its URL, with its title and a picture of it where they are known. */
export interface Thing {
	url: string;
	title?: string;
	still?: string | null;
}

const URL = /#(?:canvas|card|app|item|asset)\/[^\s"'<>)\],;]+/g;
/** A call makes something when its name ends this way, however the runtime writes the dot. */
const MAKES = /(create|insert|duplicate|write|put)$/i;

/** The URL a file in the deck goes by: a card's part is its card, a canvas's file its canvas. */
export function urlOfPath(path: string, folder = ""): string | undefined {
	const inDeck = folder && path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path.replace(/^\.?\//, "");
	const [top, name, ...rest] = inDeck.split("/");
	if (!name) return undefined;
	if (top === "cards") return `#card/${name}`;
	if (top === "canvases") return `#canvas/${name}`;
	if (top === "apps") return `#app/${name}`;
	if (top === "assets" && rest.length > 0) return `#asset/${[name, ...rest].join("/")}`;
	return undefined;
}

const words = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** What a turn's events show it made, each once, in the order made; at most `most`, the latest kept. */
export function madeBy(events: Said[], folder = "", most = 12): Thing[] {
	const made = new Map<string, Thing>();
	const add = (url: string | undefined, title?: string) => {
		if (!url) return;
		const known = made.get(url);
		if (!known) made.set(url, title ? { url, title } : { url });
		else if (title && !known.title) known.title = title;
	};
	/** The items put inside another, by the one that stands by itself: what is put in them next is that one's too. */
	const within = new Map<string, string>();
	const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
	for (const event of events) {
		const data = event.data ?? {};
		if (event.kind === "file.changed") add(urlOfPath(String(data.path ?? ""), folder));
		else if (event.kind === "tool.call") calls.set(String(data.id ?? ""), { name: String(data.name ?? ""), input: (data.input as Record<string, unknown> | undefined) ?? {} });
		else if (event.kind === "tool.result" && data.error !== true) {
			const call = calls.get(String(data.use ?? ""));
			if (!call || !MAKES.test(call.name)) continue;
			const content = String(data.content ?? "");
			let answer: Record<string, unknown> = {};
			try {
				const read: unknown = JSON.parse(content);
				if (read && typeof read === "object") answer = read as Record<string, unknown>;
			} catch {
				// not JSON: only the URLs written in it count
			}
			// an item put on a canvas is named by its id in the answer and its canvas in the call
			const canvas = words(call.input.canvas);
			const item = words(answer.item) ?? words(answer.id);
			if (canvas && item && /insert$/i.test(call.name)) {
				const given = (call.input.item as Record<string, unknown> | undefined) ?? {};
				const url = item.startsWith("#") ? item : `#item/${canvas}/${item}`;
				const parent = words(call.input.parent);
				const shows = words(given.url);
				if (parent) {
					const inside = `#item/${canvas}/${parent}`;
					const whole = within.get(inside) ?? inside;
					within.set(url, whole);
					add(whole);
				} else if (shows && made.has(shows)) within.set(url, shows);
				else add(url, words(given.name));
				continue;
			}
			for (const url of content.match(URL) ?? []) add(url, /create$/i.test(call.name) ? words(call.input.title) : undefined);
		}
	}
	return [...made.values()].slice(-most);
}

/** Things as they are listed: one by itself, or the pictures of one folder together. */
export type Listed = { thing: Thing; pictures?: undefined } | { folder: string; pictures: Thing[]; thing?: undefined };

/** How many pictures of one folder are listed as one: two are still read as two. */
const TOGETHER = 3;

/** The things to list, the pictures of one folder gathered where the first of them stood. */
export function gathered(things: Thing[]): Listed[] {
	const folderOf = (thing: Thing) => (kindOf(thing.url) === "picture" ? thing.url.slice(0, thing.url.lastIndexOf("/")) : "");
	const folders = new Map<string, Thing[]>();
	for (const thing of things) {
		const folder = folderOf(thing);
		if (folder) folders.set(folder, [...(folders.get(folder) ?? []), thing]);
	}
	const listed: Listed[] = [];
	for (const thing of things) {
		const folder = folderOf(thing);
		const pictures = folders.get(folder) ?? [];
		if (pictures.length < TOGETHER) listed.push({ thing });
		else if (pictures[0] === thing) listed.push({ folder, pictures });
	}
	return listed;
}
