// A file another part of the page asks an app to show (spec 3.25): an agent's feed opens Pictures
// and Code this way, each one window however many files are pressed. The file is put in the app's
// own state as `ask`, then its window is opened; the app shows it as it starts or at once when it
// is open already. Opened on a file (?open=), the app shows that one instead.

import type { Bridge } from "./app.ts";

export interface Asked {
	url: string;
	/** The agent it came from and the event that names it, by which the core serves a picture from outside the deck. */
	agent?: string;
	seq?: number;
	/** Pictures to look through with it. */
	among?: { url: string; seq?: number }[];
	/** The lines an agent put in it, to be marked, and every file it changed at the time. */
	lines?: string[];
	changed?: string[];
	/** When it was asked, so the same file asked for again is heard. */
	at?: number;
}

/** Shows what is asked for now, and whatever is asked for later; false when nothing is. */
export function whenAsked(zimmo: Bridge, show: (asked: Asked) => void): boolean {
	const read = (): Asked | undefined => {
		const kept = zimmo.state.get("ask") as unknown as Asked | undefined;
		return kept && typeof kept.url === "string" ? kept : undefined;
	};
	const open = zimmo.instance.open;
	let last = read();
	if (!open) {
		zimmo.on("state", (keys) => {
			const now = keys.includes("ask") ? read() : undefined;
			if (!now || JSON.stringify(now) === JSON.stringify(last)) return;
			last = now;
			show(now);
		});
	}
	const first = open ? { url: open } : last;
	if (first) show(first);
	return first !== undefined;
}

/** The address a page loads a picture, a video or a sound from. */
export function servedAt(zimmo: Bridge, one: { url: string; agent?: string; seq?: number }): string {
	if (one.url.startsWith("/")) return one.url;
	const address = zimmo.file(one.url);
	return /^file:/i.test(one.url) && one.agent ? `${address}&agent=${encodeURIComponent(one.agent)}&seq=${one.seq ?? 0}` : address;
}

/** The name a copy of a file is saved under; the core numbers one that is taken. */
export function copyName(name: string, ending?: string): string {
	const [, stem = name, own = ""] = /^(.+?)(\.[^.]+)?$/.exec(name) ?? [];
	return `${stem.replace(/-copy$/, "")}-copy${ending ?? own}`;
}
