// The holder: all a stage knows outside itself (spec C.9). A stage is the engine in a page, and it
// is handed whoever keeps the canvas. A machine's core is a holder (src/canvas/core/holder.ts makes
// it for the shell), Zimmo Cloud is one (src/cloud/holder.ts), and a test makes one in memory
// (testing.ts beside this file). Nothing under src/stage imports the shell or the viewer: what a
// stage needs of them is a member here.
//
// What is read (the theme, the settings, the canvases, who is at work) is read each time it is
// wanted, inside whatever follows it, so a holder that keeps these in signals keeps the stage current.

import type { Answer, Args, CallName } from "../api/gen/api.ts";
import type { Contents } from "../bridge/fit.ts";
import type { HostDeps, MountCard } from "../bridge/host-face.ts";
import places from "../../rules/places.json";
import type { Presence } from "./face.ts";

export type Stop = () => void;

/** How a link shows: an arrow is an item of its own (7.3), so a link is a chip or not shown. */
export type LinkShow = "chip" | "none";

/** The places a canvas opens in (rules/places.json). */
export type PlaceName = keyof typeof places.places;

/** What a place allows: one row of rules/places.json. */
export interface Place {
	/** The canvas may be changed here: the tools, the bars, undo. */
	edit: boolean;
	/** Home is here, and the deck's other canvases are gone into from it. */
	home: boolean;
	/** Canvases are made, renamed and put in the trash here. */
	makeCanvases: boolean;
	/** Cards run, or are their pictures and still pages (B.10). */
	cards: "live" | "still";
	/** Apps run, are a tile that says where they run, or are their pictures. */
	apps: "live" | "tile" | "picture";
	agents: boolean;
	share: boolean;
	fork: boolean;
}

/** The row for a place; a canvas that was trusted there runs its cards (B.10). */
export function placeOf(name: PlaceName, trusted = false): Place {
	const row = places.places[name] as Place;
	return trusted ? { ...row, cards: places.trusted.cards as Place["cards"] } : row;
}

/** A canvas as a list names it. */
export interface Listed {
	name: string;
	title: string;
	/** How many items are on it, when that is known. */
	items?: number | undefined;
}

/** What a link is given when its target is chosen. */
export interface LinkHow {
	label?: string;
	show?: LinkShow;
}

/** What only some places have. A control is shown where its function is given. */
export interface Offers {
	/** Asks the person for a link's target (the launcher, on a machine). */
	pickLink?(ask: { hint: string; link: LinkHow; pick(href: string, how?: LinkHow): void }): void;
	/** Opens a card or an app in a window of its own. */
	openWindow?(url: string): void;
	/** Opens a card's or an app's state and controls. */
	inspect?(url: string): void;
	/** Opens the canvas's earlier versions. */
	history?(canvas: string): void;
	/** The agent the person would ask about what is selected, and the way to ask. */
	ask?(): { name: string; go(): void } | undefined;
}

export interface Holder {
	// ---- the canvas
	/** Follows a canvas: the whole of it first, then each change, as Loro updates. */
	watch(canvas: string, take: (bytes: Uint8Array) => void): Stop;
	/** The engine's own changes, as it made them. */
	send(canvas: string, bytes: Uint8Array): void;
	/**
	 * Hears what the holder says, by the API's event names: "canvas.changed" (it changed, from anyone),
	 * "link.broken", what a card or an app is told ("card.changed", "asset.changed", "state.changed", "open.changed",
	 * "control.request"), and "canvas.replaced": another history took the canvas's name, and what
	 * the page holds is of the one that left (B.7).
	 */
	on(event: string, hear: (data: unknown) => void): Stop;
	/** A call to the holder's own server. One it does not serve rejects, saying so. */
	call<N extends CallName>(name: N, args: Args<N>): Promise<Answer<N>>;
	/** This page's number at its holder: what a control request is addressed to. */
	page(): number | undefined;

	// ---- what may be done here, and by whom
	may(canvas: string): Place;
	/** The person, as the engine writes them into the history. */
	who(): string;

	// ---- what the stage shows
	theme(): "light" | "dark";
	settings(): { screenReader: boolean; accent: string | null };
	/** The person asked for screen reader support, from the canvas itself. */
	setScreenReader(on: boolean): void;
	/** Every canvas of the deck: for a title, an empty canvas's hint, where a link leads. */
	canvases(): readonly Listed[];
	/** Who else is at work on a canvas (E.5). */
	presence(canvas: string): Presence[];
	/** Which targets are gone: of the canvas's links, and of the cards and apps placed on it. */
	broken(canvas: string, placed: string[]): Promise<string[]>;
	/** Where a picture named by a path beside the canvas is fetched from; left out, the deck's own addresses. */
	files?(canvas: string): string | undefined;

	// ---- around it
	/** A link was followed. */
	open(href: string, from?: string): void;
	/** What cards and apps need of the page (D.1); null where none may run. */
	hosts: HostDeps | null;
	/**
	 * How this place puts a card on the page, where its cards are not the deck's own (B.10): a
	 * shared canvas's card is its picture and its still page, and its own code once the canvas is
	 * trusted. Left out, cards are the deck's and run by the card host where the place has them live.
	 */
	mounts?: { card: MountCard; shows(entry: { kind: string; url: string }): boolean };
	/** Hears how tall the contents of a card are when its box is not, to make it as tall (D.3, `grow`); left out, boxes stay as they are. */
	measured?(canvas: string, item: string, contents: Contents): void;
	/** Says a line to the person. */
	notice(text: string): void;
	offers: Offers;
}

/** The words of an error to show the person. */
export function said(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
