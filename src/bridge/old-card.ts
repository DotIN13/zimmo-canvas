// Cards written for Decks get a `card` object: card.root, card.signal, card.file(name), card.url,
// card.path, card.theme, card.size, card.active, card.awake, card.on("theme", fn), card.frame(draw),
// card.store, card.document and card.decks.<group>.<verb>(…). About a thousand of them exist.
//
// So what a card's module is called with is the bridge and the old object in one: the ten members
// of the bridge as they are, and the old members beside them, worked out from the bridge. A card
// written for ZimmoCanvas never touches the old ones and pays nothing for them; a Decks card runs
// unchanged. docs/HOSTS.md says what is not covered.

import type { Agent, Url } from "../api/gen/api.ts";
import type { Bridge, View } from "./face.ts";

/** A `card.decks` call: the old SDK's verbs by group and name, each answering a promise. */
export type OldDecks = { [group: string]: { [verb: string]: (...args: unknown[]) => Promise<unknown> } } & {
	here(): Promise<unknown>;
	now(): Promise<unknown>;
};

/** The members a Decks card expects beyond those the bridge already has under the same name (root, signal, file, frame). */
export interface OldCard {
	/** The whole address of the card's index.html, for `new URL("data.json", card.url)`. */
	readonly url: string;
	/** The card's path in the deck: "cards/<name>/index.html". */
	readonly path: string;
	readonly theme: "light" | "dark";
	readonly size: { w: number; h: number };
	readonly active: boolean;
	readonly awake: boolean;
	/** The root dressed as a document: `body` is the card's own element, `querySelector` searches the card. */
	readonly document: Document;
	readonly elements: CustomElementRegistry;
	/** A little data of the card's own, kept in this browser. */
	readonly store: Pick<Storage, "getItem" | "setItem" | "removeItem">;
	readonly decks: OldDecks;
}

type OldEvent = "theme" | "size" | "active" | "awake";
/** What a module is called with. `on` hears the bridge's two events and the four old ones. */
export type CardObject = Omit<Bridge, "on"> &
	OldCard & {
		on: Bridge["on"] & ((event: OldEvent, fn: () => void) => () => void);
	};

/** Which changes of the view an old event stands for. */
const OLD_EVENTS: Record<OldEvent, (keyof View)[]> = { theme: ["theme"], size: ["width", "height"], active: ["active"], awake: ["awake"] };

export interface OldCardParts {
	/** The whole address of the card's index.html. */
	address: string;
	/** The element that holds the card's content, standing in for `document.body`. */
	body: HTMLElement;
	/** Where `card.store` keeps its values; the browser's localStorage when left out. */
	storage?: () => Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

export function asOldCard(bridge: Bridge, parts: OldCardParts): CardObject {
	const name = bridge.self.replace(/^#card\//, "");
	let dressed: Document | undefined;
	let decks: OldDecks | undefined;
	let store: OldCard["store"] | undefined;

	const on = (event: string, fn: (...given: never[]) => void): (() => void) => {
		const stands = OLD_EVENTS[event as OldEvent];
		if (!stands) return (bridge.on as (event: string, fn: unknown) => () => void)(event, fn);
		return bridge.on("view", (_view, changed) => {
			if (changed.some((key) => stands.includes(key))) (fn as () => void)();
		});
	};

	const card = {
		self: bridge.self,
		view: bridge.view,
		signal: bridge.signal,
		...(bridge.root ? { root: bridge.root } : {}),
		call: bridge.call,
		expose: bridge.expose,
		on: on as CardObject["on"],
		frame: bridge.frame,
		file: bridge.file,
		state: bridge.state,

		url: parts.address,
		path: `cards/${name}/index.html`,
		get theme() {
			return bridge.view.theme;
		},
		get size() {
			return { w: bridge.view.width, h: bridge.view.height };
		},
		get active() {
			return bridge.view.active;
		},
		get awake() {
			return bridge.view.awake;
		},
		get document() {
			return (dressed ??= asDocument(bridge.root!, parts.body));
		},
		get elements() {
			return customElements;
		},
		get store() {
			return (store ??= cardStore(name, parts.storage));
		},
		get decks() {
			return (decks ??= oldDecks(bridge));
		},
	};
	return card as CardObject;
}

// ---- card.decks

type Call = (name: string, args: unknown) => Promise<unknown>;
/** One old verb done with the API: its old arguments in, a promise of its answer out. */
type OldVerb = (args: unknown[], call: Call, bridge: Bridge) => Promise<unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const options = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const refuse = (verb: string, why: string) => Promise.reject(new Error(`card.decks.${verb}: ${why}`));

/** The old verbs for which the API has a call of the same meaning. Every other verb rejects, saying so. */
export const OLD_VERBS: Record<string, OldVerb> = {
	"agent.list": (_args, call) => call("agent.list", {}),
	"agent.get": async ([who], call) => findAgent(text(who), call),
	// Decks: send(agent, { task, cards }) with cards as deck paths. Here: the words, and the cards as URLs sent along.
	"agent.send": async ([who, message], call, bridge) => {
		const agent = await findAgent(text(who), call);
		const work = typeof message === "string" ? { task: message } : options(message);
		const cards = Array.isArray(work.cards) ? work.cards.map((path) => cardUrl(text(path), bridge.self)) : [];
		const answer = await call("agent.send", { agent: agent.id, message: text(work.task), subject: bridge.self, ...(cards.length ? { attachments: cards } : {}) });
		return { delivered: true, ...options(answer) };
	},
	"canvas.list": (_args, call) => call("canvas.list", {}),
	"canvas.create": ([title], call) => call("canvas.create", { title: text(title) }),
	"card.list": (_args, call) => call("card.list", {}),
	"card.get": ([card], call, bridge) => call("card.read", { url: cardUrl(text(card), bridge.self) }),
	"file.url": async ([file], _call, bridge) => bridge.file(text(file)),
	"file.read": async ([path], call) => {
		const answer = options(await call("file.read", { url: text(path) }));
		return { ...answer, text: answer.content };
	},
	"file.write": ([path, content], call) => call("file.write", { url: text(path), content: text(content) }),
	"view.goto": ([canvas], call) => call("desktop.show", { canvas: text(canvas) }),
	"view.open": ([what, given], call, bridge) => {
		const target = text(what);
		const kind = options(given).kind;
		if (kind === "canvas") return call("desktop.show", { canvas: target });
		if (kind === "app") return call("window.open", { url: `#app/${target}` });
		if (target.startsWith("#") || kind === "card" || /(?:^|\/)cards\/[^/]+\//.test(target)) return call("window.open", { url: cardUrl(target, bridge.self) });
		return refuse("view.open", `say what "${target}" is with { kind: "canvas" | "card" | "app" }, or give its URL.`);
	},
	"apps.list": (_args, call) => call("app.list", {}),
	"apps.restart": ([app], call) => call("app.restart", { app: text(app) }),
	"apps.logs": async ([app, given], call) => {
		const tail = options(given).tail;
		const answer = options(await call("app.logs", { app: text(app), ...(typeof tail === "number" ? { lines: tail } : {}) }));
		return text(answer.text).split("\n");
	},
	now: async () => {
		const date = new Date();
		return { iso: date.toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, words: date.toString(), epoch: date.getTime() };
	},
};

/** `card.decks`: `decks.agent.send(…)` runs the old verb "agent.send". Awaiting `card.decks` or a group is not a call. */
export function oldDecks(bridge: Bridge): OldDecks {
	const call = bridge.call as unknown as Call;
	const level = (path: readonly string[]): unknown =>
		new Proxy(function () {}, {
			get: (_target, key) => (typeof key === "string" && key !== "then" ? level([...path, key]) : undefined),
			apply: (_target, _self, args: unknown[]) => {
				const verb = path.join(".");
				const run = Object.hasOwn(OLD_VERBS, verb) ? OLD_VERBS[verb] : undefined;
				if (!run) return refuse(verb, "ZimmoCanvas has no call of this meaning for a Decks card. Use zimmo.call(name, args) with a call from the api skill (plugin/skills/api).");
				return run(args, call, bridge);
			},
		});
	return level([]) as OldDecks;
}

/** An agent by its id, or by its name as Decks cards often wrote it. */
async function findAgent(who: string, call: Call): Promise<Agent> {
	const agents = (await call("agent.list", {})) as Agent[];
	const wanted = who.trim().toLowerCase();
	const found = agents.find((agent) => agent.id === who) ?? agents.find((agent) => agent.name.toLowerCase() === wanted);
	if (!found) throw new Error(`There is no agent called "${who}".`);
	return found;
}

/** A card as Decks named it ("cards/sales/index.html", or under a canvas's folder) as its URL here. */
export function cardUrl(path: string, self: Url): Url {
	if (path.startsWith("#")) return path;
	const found = /(?:^|\/)cards\/([^/@]+)(?:@[^/]*)?(?:\/|$)/.exec(path);
	return found ? `#card/${found[1]}` : path ? `#card/${path}` : self;
}

// ---- card.store

/** What cards kept on this page when the browser's storage was not theirs to use, by the same keys. */
const onPage = new Map<string, string>();

/**
 * `card.store`: strings kept in this browser under the card's name, as in Decks. It is not the
 * card's state: nothing here is shared with other devices, kept in history or told to an agent.
 * When the browser refuses its storage the value stays on the page for as long as it is open.
 */
export function cardStore(name: string, storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> = () => localStorage): OldCard["store"] {
	const named = (key: string) => `zimmo.card:${name}:${key}`;
	const browser = () => {
		try {
			return storage();
		} catch {
			return undefined;
		}
	};
	return {
		getItem(key) {
			if (onPage.has(named(key))) return onPage.get(named(key))!;
			try {
				return browser()?.getItem(named(key)) ?? null;
			} catch {
				return null;
			}
		},
		setItem(key, value) {
			try {
				const kept = browser();
				if (kept) {
					kept.setItem(named(key), String(value));
					onPage.delete(named(key));
					return;
				}
			} catch {
				// Full, or turned off: kept on the page below.
			}
			onPage.set(named(key), String(value));
		},
		removeItem(key) {
			onPage.delete(named(key));
			try {
				browser()?.removeItem(named(key));
			} catch {
				// Nothing of it was there to remove.
			}
		},
	};
}

// ---- card.document

/** The root dressed as a document, for a script written against `document`: searches look in the card, `body` is the card's own element. */
function asDocument(root: ShadowRoot, body: HTMLElement): Document {
	type Methods = Record<string | symbol, (...given: unknown[]) => unknown>;
	return new Proxy(document, {
		get(target, key) {
			if (key === "body" || key === "documentElement" || key === "head") return body;
			if (key === "readyState") return "complete";
			if (key === "activeElement") return root.activeElement;
			if (key === "querySelector" || key === "querySelectorAll" || key === "getElementById") return (root as unknown as Methods)[key]!.bind(root);
			if (key === "getElementsByClassName" || key === "getElementsByTagName") return (body as unknown as Methods)[key]!.bind(body);
			// A card is whole when its script runs: what waits for the page to load runs at once.
			if (key === "addEventListener")
				return (type: string, listener: EventListenerOrEventListenerObject, given?: AddEventListenerOptions | boolean) => {
					if (type === "DOMContentLoaded" || type === "readystatechange") return void queueMicrotask(() => (typeof listener === "function" ? listener.call(root, new Event(type)) : listener.handleEvent(new Event(type))));
					root.addEventListener(type, listener, given);
				};
			if (key === "removeEventListener") return root.removeEventListener.bind(root);
			const value = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}
