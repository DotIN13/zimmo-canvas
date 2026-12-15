// What the cloud's viewer knows of the deck it shows (spec C.9): who is signed in, the canvases
// there are, whether the cloud is reached, and what was said to the person. The shell keeps the
// same in its own store from a machine's core; here it comes from Zimmo Cloud, over the page's
// socket and the account's own address.

import { createSignal } from "solid-js";
import type { Answer, Args, CallName } from "../api/gen/api.ts";
import { openSocket } from "../bridge/socket.ts";
import type { Listed } from "../stage/holder.ts";
import { notice, refusal } from "./page.ts";
import { shareIn } from "./place.ts";

export { dismissNotice, notice, notices, refusal, setTheme, theme } from "./page.ts";

/** The share this page was opened on, when it is a canvas edited together (C.9): the page then has that one canvas of its owner's deck. */
export const guestOf = shareIn(location.pathname);

export const socket = openSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws${guestOf ? `?share=${guestOf}` : ""}`);

/** A call of the API, answered by the cloud. One it does not serve rejects: "This needs one of your machines". */
export const call = <N extends CallName>(name: N, args: Args<N>): Promise<Answer<N>> => socket.call(name, args) as Promise<Answer<N>>;

// ---- who, and which deck

export interface Me {
	/** The person's name on their account. */
	person: string;
	/** The deck's name; null when no machine has synced one yet. */
	deck: string | null;
}

const [me, setMe] = createSignal<Me | null>(null);
export { me };

/** Reads who is signed in. Someone who is not is sent to sign in. */
async function readMe(): Promise<void> {
	const response = await fetch("/api/me", { headers: { accept: "application/json" } }).catch(() => undefined);
	if (!response) return;
	if (response.status === 401) return void location.replace("/account");
	if (!response.ok) return;
	const told = (await response.json()) as { account?: { name?: string; email?: string }; deck?: { name?: string } | null };
	setMe({ person: told.account?.name || told.account?.email || "You", deck: told.deck?.name ?? null });
}

// ---- the canvases

const [canvases, setCanvases] = createSignal<readonly Listed[]>([]);
const [listed, setListed] = createSignal(false);
/** Every canvas of the deck, by title. */
export { canvases };
/** True once the list has been read. */
export { listed };

let reading: ReturnType<typeof setTimeout> | undefined;
async function readCanvases(): Promise<void> {
	const list = await call("canvas.list", {}).catch(() => undefined);
	if (!list) return;
	setCanvases(list.map((canvas) => ({ name: canvas.name, title: canvas.title, items: canvas.items })));
	setListed(true);
}
/** Reads the list again soon: many changes close together are one reading. */
function readSoon(): void {
	clearTimeout(reading);
	reading = setTimeout(() => void readCanvases(), 400);
}

export const titleOf = (canvas: string): string => (canvas === HOME ? "Home" : (canvases().find((known) => known.name === canvas)?.title ?? canvas));

/** How many items a canvas holds, in words. */
export const holds = (items: number | undefined): string => (items === undefined ? "" : items === 0 ? "Empty" : `${items} ${items === 1 ? "item" : "items"}`);

/** The canvas that is Home: the desktop whose tiles are the deck's canvases. */
export const HOME = "home";

// whether the deck holds Home yet: a machine syncs it with its first canvas
const [hasHome, setHasHome] = createSignal<boolean | null>(null);
/** True when the deck holds Home, false when it does not, null until that is known. */
export { hasHome };
async function readHome(): Promise<void> {
	setHasHome(await call("canvas.read", { canvas: HOME, depth: 0 }).then(() => true, (error: unknown) => ((error as { code?: string }).code === "offline" ? hasHome() : false)));
}

// ---- what is done to the deck from here: by the rules a machine keeps, applied by the cloud

/** Makes a canvas and answers it; says why when it could not be made. */
export async function newCanvas(title = "Untitled canvas", group?: string): Promise<Listed | undefined> {
	try {
		const made = await call("canvas.create", { title, ...(group ? { group } : {}) });
		await readCanvases();
		return made;
	} catch (error) {
		notice(refusal(error));
		return undefined;
	}
}

/** Gives a canvas another title; its name and every link to it stay. */
export function renameCanvas(canvas: string, title: string): void {
	if (title.trim() && title.trim() !== titleOf(canvas)) void call("canvas.rename", { canvas, title: title.trim() }).then(readCanvases, (error: unknown) => notice(refusal(error)));
}

/** Moves a canvas to the trash: nothing is asked first, and the notice offers Undo, which brings it back with its tile where it stood. */
export async function trashCanvas(canvas: string): Promise<boolean> {
	const title = titleOf(canvas);
	try {
		await call("canvas.remove", { canvas });
	} catch (error) {
		notice(refusal(error));
		return false;
	}
	void readCanvases();
	notice(`Moved ${title} to the trash`, { label: "Undo", run: () => void call("canvas.untrash", { canvas }).then(readCanvases, (error: unknown) => notice(refusal(error))) });
	return true;
}

// ---- whether the cloud is reached

const [online, setOnline] = createSignal(false);
export { online };

// a guest's canvas (C.9) is theirs while its owner shares it with them: when the cloud lets the
// page go, the share is asked for again, and one that is gone ends the page
const [ended, setEnded] = createSignal(false);
/** True once a canvas edited together is shared with this person no longer. */
export { ended };
async function stillShared(): Promise<void> {
	if (!guestOf || ended()) return;
	const asked = await fetch(`/s/${guestOf}/share.json`, { headers: { accept: "application/json" } }).catch(() => undefined);
	if (!asked || (asked.status !== 404 && asked.status !== 401)) return;
	setEnded(true);
	// nothing answers at the page's socket any more: it is not asked for again
	socket.close();
}

// ---- who else is at work on a canvas (C.9, E.5): said by each person's page, passed on by the cloud

export interface Here {
	/** Their page, by a name that lasts as long as it is open. */
	person: string;
	name: string;
	color: string;
	canvas: string;
	items: string[];
	position?: { x: number; y: number } | null;
	expires: number;
}
const [people, setPeople] = createSignal<Readonly<Record<string, Here>>>({});
/** The others at work on a canvas now. */
export const here = (canvas: string): Here[] => Object.values(people()).filter((one) => one.canvas === canvas);
function heard(mark: Here): void {
	const gone = () => void setPeople((all) => { const { [mark.person]: _left, ...rest } = all; return rest; });
	if (!mark.person || mark.expires <= Date.now()) return gone();
	setPeople((all) => ({ ...all, [mark.person]: mark }));
	setTimeout(() => { if ((people()[mark.person]?.expires ?? 0) <= Date.now()) gone(); }, mark.expires - Date.now() + 50);
}
/** Says where this person is at work: what they have selected, and where their pointer is on the canvas. */
export function sayHere(canvas: string, items: string[], position?: { x: number; y: number }): void {
	void call("presence.set", { canvas, items, ...(position ? { position } : {}) }).catch(() => undefined);
}

// ---- kept current

export function start(): void {
	// a guest has one canvas and no deck: who they are is read, nothing of a deck is
	if (guestOf) {
		void readMe();
		socket.onStatus((up) => { setOnline(up); if (!up) { setPeople({}); void stillShared(); } });
		socket.on("person.presence", (data) => heard(data as Here));
		return;
	}
	void readMe();
	socket.onStatus((up) => { setOnline(up); if (!up) setPeople({}); });
	socket.on("person.presence", (data) => heard(data as Here));
	void socket.up.then(() => { void readCanvases(); void readHome(); });
	// the cloud keeps no events to send again: whatever was missed while away is read again
	socket.onBack(() => { void readCanvases(); void readMe(); void readHome(); });
	socket.on("deck.changed", () => { readSoon(); if (!hasHome()) void readHome(); });
	socket.on("canvas.changed", readSoon);
}
