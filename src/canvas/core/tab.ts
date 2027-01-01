// What is this browser tab's own (spec 3.1, C.4): the canvas in front, and the agent spoken to last in
// it. Two tabs of one deck show two canvases, each with its windows, the chats among them, and
// neither moves the other. The rest of the workspace (each canvas's camera and windows) is the core's, shared.
//
// The core still keeps one canvas in front and one agent spoken to: those of the tab used last. That
// is where an agent's `desktop.show`, or a window it opens, lands. So a tab that is turned to tells
// the core what it shows, and only the tab used last follows what others ask for. Which tab that is
// stands in the workspace itself (`composer.tab`), so it reaches every tab before what follows it,
// on every device; the browser's own storage comes late between tabs.

import type { Socket } from "../../bridge/socket.ts";

export interface Composer {
	open: boolean;
	agent: string | null;
	shown?: string[];
	minimized?: string[];
	/** The tab used last, whose words these are. */
	tab?: string;
	/** When it was turned to: of two tabs whose words cross on the way, the one turned to later stands. */
	at?: number;
	/** The canvas it had in front then: its desktop.show follows, and may come after another tab was turned to. */
	front?: string;
}
interface Shared {
	desktop: string;
	composer: Composer;
}
type Who = { kind: "card" | "app"; url: string };

/** How long after its answer this tab's own word may still come back as an event. */
const ECHO = 1500;
const CHATS = "zimmo.chats";

const keyOf = (said: Composer | undefined) => JSON.stringify([said?.open ?? false, said?.agent ?? null, said?.shown ?? [], said?.minimized ?? []]);

/** The canvas URL a page's address names, when it names one. */
export function canvasIn(hash: string): string | null {
	return /^#canvas\/[^/?]+$/.exec(hash)?.[0] ?? null;
}

export interface Tab {
	/** The canvas in front here, as a URL; null until the deck was read. */
	desktop(): string | null;
	composer(): Composer | null;
	/** The workspace as this tab shows it: the core's, with what is the tab's own. */
	own<T extends object>(workspace: T): T;
	/** The deck was read: takes the canvas the address names if there is one, else the core's. */
	start(workspace: Shared, exists: (url: string) => boolean): void;
	/** Puts a canvas in front here and tells the core. */
	show(url: string): Promise<unknown>;
	/** Makes a call from this page, of the person or of a card or an app on it: "in front" means in front here. */
	call(name: string, args: unknown, caller?: Who): Promise<unknown>;
}

export function createTab(socket: Pick<Socket, "call" | "on">, changed: (what: "desktop" | "composer") => void): Tab {
	const id = Math.random().toString(36).slice(2);
	let desktop: string | null = null;
	let composer: Composer | null = null;
	/** What the core has, as far as this tab was told. */
	let core: Shared | null = null;
	/** This tab's own words on their way to the core and back. */
	const sent: string[] = [];

	const usedLast = () => core?.composer.tab === id;
	/** Settled once the core knows this tab is the one in use: what it says next is heard as this tab's. */
	let known: Promise<unknown> = Promise.resolve();

	const say = (word: string, name: string, args: unknown, caller?: Who) => {
		sent.push(word);
		const forget = () => void setTimeout(() => { const at = sent.indexOf(word); if (at >= 0) sent.splice(at, 1); }, ECHO);
		const answer = known.then(() => socket.call(name, args, caller));
		answer.then(forget, forget);
		return answer;
	};
	/** A tab that is not in use changes what it shows without a word: the core keeps what the one in use shows. */
	const tellDesktop = (url: string, caller?: Who): Promise<unknown> => {
		if (!core || !usedLast()) return Promise.resolve(null);
		core.desktop = url;
		return say(url, "desktop.show", { canvas: url }, caller);
	};
	const tellComposer = (caller?: Who, rest: object = {}) => {
		if (core) core.composer = { ...composer!, ...(core.composer.tab ? { tab: core.composer.tab, at: core.composer.at ?? 0, front: core.composer.front ?? "" } : {}) };
		return say(keyOf(composer!), "workspace.update", { set: { ...rest, composer } }, caller);
	};

	const front = (url: string) => {
		desktop = url;
		// the address names the canvas, so a reload, a bookmark or a copied tab opens on it
		if (location.hash !== url) history.replaceState(history.state, "", url);
	};
	const chats = ({ tab: _, at: __, front: ___, ...next }: Composer) => {
		composer = next;
		try {
			sessionStorage.setItem(CHATS, JSON.stringify(next));
		} catch {
			// no storage in this browser: a reload knows the agent spoken to in the tab used last
		}
	};

	/** When the person last turned to this tab or pressed something in it. */
	let turned = 0;
	let claimed = 0;
	/** The canvas another tab had in front when it last said it was the one in use. */
	let theirs: string | null = null;
	/** This tab is the one in use: agents act on what it shows. */
	const use = () => {
		turned = Date.now();
		if (!usedLast()) claim();
	};
	const claim = () => {
		if (!core || !desktop || !composer) return;
		core.composer = { ...composer, tab: id, at: turned, front: desktop };
		claimed = Date.now();
		sent.push(keyOf(composer));
		known = socket.call("workspace.update", { set: { composer: core.composer } }).catch(() => undefined);
		if (core.desktop !== desktop) void tellDesktop(desktop).catch(() => undefined);
	};
	// Only being turned to counts, never having the focus still: a phone and a computer both have it.
	let focused = document.hasFocus();
	const look = () => {
		const was = focused;
		focused = document.hasFocus();
		if (focused && !was) use();
	};
	window.addEventListener("focus", () => ((focused = true), use()));
	// the focus may have gone into an app's frame, which is still this tab
	window.addEventListener("blur", () => void setTimeout(look));
	document.addEventListener("visibilitychange", look);
	for (const press of ["pointerdown", "keydown"]) window.addEventListener(press, use, true);

	socket.on("desktop.changed", (data) => {
		const { canvas, caller } = data as { canvas: string; caller?: { kind: string } };
		const url = `#canvas/${canvas}`;
		if (core) core.desktop = url;
		const at = sent.indexOf(url);
		if (at >= 0) return void sent.splice(at, 1);
		if (!desktop || url === desktop || !usedLast()) return;
		// the tab left a moment ago, only now heard saying what it shows
		if (url === theirs && caller?.kind === "person" && Date.now() - claimed < ECHO) return void tellDesktop(desktop).catch(() => undefined);
		front(url);
		changed("desktop");
	});
	socket.on("workspace.changed", (data) => {
		const said = (data as { workspace: Shared }).workspace.composer;
		const key = keyOf(said);
		const news = !core || keyOf(core.composer) !== key;
		if (core) core.composer = said;
		const at = sent.indexOf(key);
		if (at >= 0) sent.splice(at, 1);
		if (said.tab !== id) theirs = said.front ?? null;
		// another tab's word that was on its way when the person turned here
		if (said.tab !== id && turned > (said.at ?? 0)) return claim();
		if (at >= 0) return;
		if (!news || !composer || !usedLast()) return;
		chats(said);
		changed("composer");
	});

	const own = <T extends object>(workspace: T): T => ({ ...workspace, ...(desktop ? { desktop } : {}), ...(composer ? { composer } : {}) });

	return {
		desktop: () => desktop,
		composer: () => composer,
		own,
		start(workspace, exists) {
			core = { desktop: workspace.desktop, composer: workspace.composer };
			theirs = workspace.composer.front ?? null;
			const opened = !desktop;
			// read again after the connection was lost: this tab stays where it is
			if (!desktop) {
				const named = canvasIn(location.hash);
				front(named && exists(named) ? named : workspace.desktop);
				let kept: Composer | null = null;
				try {
					kept = JSON.parse(sessionStorage.getItem(CHATS) ?? "null") as Composer | null;
				} catch {}
				chats(kept ?? workspace.composer);
			}
			if (opened && !document.hidden) use();
		},
		show(url) {
			use();
			front(url);
			return tellDesktop(url);
		},
		async call(name, args, caller) {
			// a press inside an app's frame says nothing here: its call is the first word of it
			look();
			const given = (args ?? {}) as Record<string, unknown>;
			if (name === "desktop.show" && caller && desktop) {
				const written = String(given.canvas ?? "");
				const url = written.startsWith("#canvas/") ? written : `#canvas/${written}`;
				const answer = await tellDesktop(url, caller);
				if (url !== desktop) {
					front(url);
					changed("desktop");
				}
				return answer;
			}
			if (desktop && given.desktop === undefined && (name === "window.open" || name === "window.list" || (name === "window.move" && given.everywhere === false))) return socket.call(name, { ...given, desktop }, caller);
			const set = given.set as { composer?: Partial<Composer> } | undefined;
			if (name === "workspace.update" && set?.composer && composer) {
				// only what changes is named: it is laid over this tab's, not over another's
				chats({ ...composer, ...set.composer });
				changed("composer");
				const { composer: _, ...rest } = set;
				return tellComposer(caller, rest);
			}
			const answer = await socket.call(name, given, caller);
			return name === "workspace.read" ? own(answer as object) : answer;
		},
	};
}
