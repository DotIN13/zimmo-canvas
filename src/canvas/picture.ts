// One card, alone, filling the page: what the core's headless browser opens to take a card's
// picture (spec C.3). `?url=#card/<name>&theme=light|dark`. The card runs as it does on a canvas,
// at rest: awake, not active, so its picture is its resting look.

import "../look/tokens.css";
import { fileAddress } from "../bridge/addresses.ts";
import { mountCard } from "../bridge/card.ts";
import { openSocket } from "../bridge/socket.ts";

const asked = new URLSearchParams(location.search);
const url = asked.get("url") ?? "";
const theme = asked.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
document.body.style.background = "var(--z-paper)";

const socket = openSocket(`ws://${location.host}/ws`);
await socket.up;
const element = document.getElementById("card")!;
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
await mounted.started;
document.title = "ready";
