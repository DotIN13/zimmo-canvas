// The picture of each card on a canvas, which the engine draws while the card is not running: it is
// off the screen, or drawn too small to read (spec C.2). Each is kept at about the size it shows at.
//
// Every card has a small one at all times, so none is ever blank. The ones on the screen or near it
// have one as sharp as the zoom calls for, and go back to the small one when they are left behind.
// A card with no picture to show is told to the engine, which keeps that card running instead.
//
// Only so many apps run at once, however many a canvas has, and nobody draws a picture of one. The
// rest show the still picture the app brings with it, where the place says it has one (`still`).
//
// A picture is of the card laid out in the box it is placed in: one of another shape would be cut
// at its foot or leave the foot of its box bare. A box being sized is waited for until it rests,
// so a drag does not ask for a picture at every size it passes.

import rules from "../../rules/devices.json";
import { HOST_NUMBERS, HostField, HostState, type Engine } from "./face.ts";
import { smaller } from "./sizes.ts";

/** The widths a picture is kept at, in pixels. */
const WIDTHS = [128, 256, 512, 1024, 2048];
/** The least that is asked for: what is kept smaller is made here, from this one. */
const LEAST_ASKED = 512;
/** How much a picture may be stretched before a wider one is worth asking for. */
const STRETCH = 1.25;
/** Cards within this many screens of the view have a picture for the zoom they are seen at. */
const NEAR = 1;
/** How long after the view moved it is looked over, in milliseconds: so often, too, while it goes on moving. */
const LOOK_AFTER = 120;
/** How many are fetched at once. */
const AT_ONCE = 4;
/** How long a box keeps its size before a picture is asked for in it, in milliseconds. */
const RESTS = 600;

/** The box a card is laid out in. */
export interface Box {
	width: number;
	height: number;
}

export interface CardPictures {
	/** The view moved, or the set of cards changed: what it now calls for is asked for in a moment, once for however many times this is called. */
	look(): void;
	/** A newer picture of a card is there. */
	ready(url: string): void;
	/** A card's code or state changed, so its picture is of an earlier one: a newer is asked for once the picture is what shows. */
	changed(url: string): void;
	/** Every picture is of the other theme. */
	forget(): void;
	stop(): void;
}

export interface PictureParts {
	engine: Pick<Engine, "hosts" | "hostInfo" | "setPicture" | "releasePicture">;
	/** Where the picture of a card laid out in a box is, at least `width` pixels wide; null when there is none, or none yet. */
	address(url: string, width: number, box: Box): Promise<string | null>;
	/** Where an app's own still picture is; left out, apps have none. One with none runs however small it is drawn. */
	still?(url: string): string | null;
	/** The window's size in CSS pixels, and the screen's pixel ratio. */
	screen(): { width: number; height: number; ratio: number };
	fetch(address: string): Promise<ImageBitmap>;
}

/** How wide the picture of a card is worth keeping. `scale` is how large the card is drawn, `width` its own width. */
export function widthFor(width: number, scale: number, ratio: number, near: boolean): number {
	if (!near) return WIDTHS[0]!;
	// at a scale it runs at, the picture is only what shows while the card starts
	const pixels = scale < rules.hosts.liveScale ? width * scale * ratio : Math.min(width * ratio, LEAST_ASKED);
	return WIDTHS.find((kept) => kept * STRETCH >= pixels) ?? WIDTHS[WIDTHS.length - 1]!;
}

const boxWords = (box: Box) => `${Math.round(box.width)}x${Math.round(box.height)}`;

export function createCardPictures(parts: PictureParts): CardPictures {
	/** The width kept for each card, by its url; 0 for one that has no picture. */
	const kept = new Map<string, number>();
	/** The box each kept picture was asked in, as words. */
	const keptIn = new Map<string, string>();
	/** The box each card was last seen in, and since when. */
	const seenIn = new Map<string, { box: string; since: number }>();
	/** Cards whose picture is of an earlier state. */
	const old = new Set<string>();
	/** Cards with a newer picture to fetch. */
	const newer = new Set<string>();
	/** What is to be fetched, the first wanted first. */
	let queue = new Map<string, { width: number; box: Box }>();
	const fetching = new Set<string>();
	/** The urls that are an app's. */
	const apps = new Set<string>();
	/** The cards and apps on the canvas when it was last looked over. */
	let here = new Set<string>();
	let stopped = false;
	let looking: ReturnType<typeof setTimeout> | undefined;
	/** The look to come once a box that is being sized has rested. */
	let again: ReturnType<typeof setTimeout> | undefined;

	const take = async (url: string, width: number, box: Box) => {
		newer.delete(url);
		keptIn.set(url, boxWords(box));
		try {
			const address = apps.has(url) ? (parts.still?.(url) ?? null) : await parts.address(url, Math.max(width, LEAST_ASKED), box);
			if (stopped || !here.has(url)) return;
			if (!address) {
				// the small one it has still says more than nothing
				if (!kept.get(url)) (kept.set(url, 0), parts.engine.setPicture(url, null));
				return;
			}
			const whole = await parts.fetch(address);
			const bitmap = await smaller(whole, Math.round(width * Math.max(1, whole.height / whole.width)));
			// one taken off the canvas meanwhile has no use for it, and nothing would let go of it again
			if (!stopped && here.has(url)) {
				parts.engine.setPicture(url, bitmap);
				kept.set(url, width);
			}
			bitmap.close();
		} catch {
			if (!stopped && here.has(url) && !kept.get(url)) (kept.set(url, 0), parts.engine.setPicture(url, null));
		}
	};

	const next = () => {
		for (const [url, { width, box }] of queue) {
			if (stopped || fetching.size >= AT_ONCE) return;
			if (fetching.has(url)) continue;
			queue.delete(url);
			fetching.add(url);
			void take(url, width, box).finally(() => {
				fetching.delete(url);
				next();
			});
		}
	};

	const lookOver = () => {
		looking = undefined;
		clearTimeout(again);
		if (stopped) return;
		const pictured = parts.engine.hostInfo().filter((host) => host.kind === "card" || host.kind === "app");
		const urls = new Map(pictured.map((host) => [host.host, host.url]));
		for (const host of pictured) if (host.kind === "app") apps.add(host.url);
		const { width: across, height: down, ratio } = parts.screen();
		const table = parts.engine.hosts();
		/** For each card, the widest any of its places calls for, the box of that place, and whether one of them shows the picture on the screen. */
		const wanted = new Map<string, { width: number; shown: boolean; box: Box }>();
		for (let offset = 0; offset + HOST_NUMBERS <= table.length; offset += HOST_NUMBERS) {
			const url = urls.get(table[offset + HostField.Id]!);
			if (!url) continue;
			const scale = Math.hypot(table[offset + HostField.A]!, table[offset + HostField.B]!);
			const [x, y] = [table[offset + HostField.Tx]!, table[offset + HostField.Ty]!];
			const [width, height] = [table[offset + HostField.Width]!, table[offset + HostField.Height]!];
			const within = (screens: number) => x < across * (1 + screens) && x + width * scale > -across * screens && y < down * (1 + screens) && y + height * scale > -down * screens;
			const before = wanted.get(url);
			const calls = widthFor(width, scale, ratio, within(NEAR));
			wanted.set(url, {
				width: Math.max(before?.width ?? 0, calls),
				shown: before?.shown || (table[offset + HostField.State] === HostState.Far && within(0)),
				// a card placed twice at two sizes has one picture: that of the place that shows it largest
				box: before && before.width >= calls ? before.box : { width, height },
			});
		}
		here = new Set(wanted.keys());
		// what is on the canvas no more gives its picture back
		for (const url of kept.keys()) if (!wanted.has(url)) (kept.delete(url), keptIn.delete(url), parts.engine.releasePicture(url));
		for (const url of seenIn.keys()) if (!wanted.has(url)) seenIn.delete(url);
		for (const url of newer) if (!wanted.has(url)) newer.delete(url);
		queue = new Map();
		const later: [string, { width: number; box: Box }][] = [];
		const time = Date.now();
		let resting = Infinity;
		for (const [url, { width, shown, box }] of wanted) {
			const has = kept.get(url);
			const words = boxWords(box);
			const seen = seenIn.get(url);
			if (seen?.box !== words) seenIn.set(url, { box: words, since: seen ? time : -Infinity });
			const renew = shown && old.has(url);
			// one a size too large is left: the next zoom may want it. One with no picture is asked for again only when it changes.
			const sharp = has !== undefined && (has === 0 || (has >= width && has <= width * 2));
			const fits = keptIn.get(url) === words;
			if (sharp && fits && !renew && !newer.has(url)) continue;
			// only its box is another: the picture it has stays until the box has kept its size a moment
			const rested = time - seenIn.get(url)!.since;
			if (sharp && !fits && rested < RESTS) {
				resting = Math.min(resting, RESTS - rested);
				continue;
			}
			if (renew) old.delete(url);
			if (shown) queue.set(url, { width, box });
			else later.push([url, { width, box }]);
		}
		for (const [url, ask] of later) queue.set(url, ask);
		next();
		if (resting < Infinity) again = setTimeout(look, resting);
	};

	const look = () => {
		if (!stopped) looking ??= setTimeout(lookOver, LOOK_AFTER);
	};

	return {
		look,
		ready(url) {
			old.delete(url);
			newer.add(url);
			look();
		},
		changed(url) {
			old.add(url);
			look();
		},
		forget() {
			kept.clear();
			keptIn.clear();
			old.clear();
			newer.clear();
			look();
		},
		stop() {
			stopped = true;
			clearTimeout(looking);
			clearTimeout(again);
			queue.clear();
		},
	};
}

/** The parts in a page: the window's own size, and pictures fetched and decoded as the browser does. */
export const pageParts = {
	screen: () => ({ width: innerWidth, height: innerHeight, ratio: devicePixelRatio }),
	fetch: async (address: string) => {
		const response = await fetch(address);
		if (!response.ok) throw new Error(`No picture at ${address}`);
		return createImageBitmap(await response.blob());
	},
};
