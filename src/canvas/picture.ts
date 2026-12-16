// One card, alone, filling the page: what the core's headless browser opens to take a card's
// picture (spec C.3). `?url=#card/<name>&theme=light|dark&width=<px>&height=<px>&widths=<px>,<px>&held=<word>`. The card
// runs as it does on a canvas, at rest: awake, not active, so its picture is its resting look. With
// `widths` it first tells the core how tall the card's contents are at each of them (D.3).

import "../look/tokens.css";
import { fileAddress } from "../bridge/addresses.ts";
import { mountCard } from "../bridge/card.ts";
import { openSocket } from "../bridge/socket.ts";

/** How long a card laid out at another width is given to settle, in milliseconds. */
const SETTLE = 60;
/** How much taller a box is made to see whether a card's contents fill whatever box they are in. */
const TALLER = 200;

const asked = new URLSearchParams(location.search);
const url = asked.get("url") ?? "";
const theme = asked.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
document.body.style.background = "var(--z-paper)";

const socket = openSocket(`ws://${location.host}/ws`);
await socket.up;
const element = document.getElementById("card")!;
// the card at its own size, whatever the window's: a browser's window is never narrower than
// about 500 pixels, and a narrower card laid out to fill it would be pictured cut off
const side = (name: string) => { const given = Number(asked.get(name)); return Number.isFinite(given) && given >= 40 ? `${given}px` : ""; };
if (side("width")) element.style.width = side("width");
if (side("height")) element.style.height = side("height");
const mounted = mountCard(element, url, {
	call: (name, args, caller) => socket.call(name, args, caller),
	fileUrl: fileAddress,
	theme: () => theme,
	accent: () => null,
	async card(card) {
		const read = (await socket.call("card.read", { url: card })) as { manifest: never; state?: never; codeVersion?: string; version?: string };
		return { manifest: read.manifest, state: (read.state ?? {}) as never, version: read.codeVersion ?? read.version ?? "" };
	},
	app: async () => { throw new Error("A picture is of a card"); },
	// a picture is looked at, not used: it opens nothing and reports nothing
	open: () => undefined,
	exposed: () => undefined,
	started: () => undefined,
	goBack: () => undefined,
	tellAgent: () => undefined,
});
mounted.setView({ theme, width: element.clientWidth, height: element.clientHeight, awake: true, active: false });
const { ok } = await mounted.started;
if (ok) await measure().catch(console.error);
document.title = "ready";
const held = asked.get("held");
if (held) void fetch(`/pictures/held/${held}?ready`);

async function measure() {
	const height = element.clientHeight;
	const laidOut = async (width: number, height: number) => {
		element.style.width = `${width}px`;
		element.style.height = `${height}px`;
		mounted.setView({ width, height });
		// a timer and not a frame, since the browser draws none until it takes the picture; and each font
		// it is set in, since document.fonts.ready waits for the page to have loaded
		await new Promise((settled) => setTimeout(settled, SETTLE));
		await Promise.allSettled([...document.fonts].filter((font) => font.status === "loading").map((font) => font.loaded));
		return mounted.contents?.();
	};
	for (const width of (asked.get("widths") ?? "").split(",").map(Number).filter((width) => width >= 40)) {
		const contents = await laidOut(width, height);
		if (!contents) continue;
		// in a box as tall as they are, or in a taller one when they just fill this one, contents stay as
		// tall as they are, unless they are only as tall as their box makes them
		const again = await laidOut(width, contents.height === height ? height + TALLER : contents.height);
		await socket.call("card.measured", { url, ...contents, follows: again?.height !== contents.height }).catch(() => undefined);
	}
}
