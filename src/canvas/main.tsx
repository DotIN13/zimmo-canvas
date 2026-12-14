// The shell: what the page shows. One desktop fills the screen (the canvas in front, or Home),
// its windows over it, agents along the edge, and whatever is open over everything.

import { For, Show } from "solid-js";
import { render } from "@solidjs/web";
import "../look/tokens.css";
import "../look/kit.css";
import "./shell.css";
import { Bubbles } from "./agents/Bubbles.tsx";
import { Notices } from "./chrome/Chrome.tsx";
import { NotificationBanners, NotificationCenter } from "./chrome/Notifications.tsx";
import { Launcher } from "./chrome/Launcher.tsx";
import { overlay } from "./core/actions.ts";
import { deck } from "./core/deck.ts";
import { lingering } from "./core/motion.ts";
import { Journey } from "./desk/Journey.tsx";
import { FirstRun } from "./desk/FirstRun.tsx";
import { Windows } from "./desk/Windows.tsx";
import { guardPinch } from "../bridge/pinch.ts";

function Shell() {
	// the launcher stays a moment after it is closed, to leave
	const launcher = lingering(() => { const now = overlay(); return now?.kind === "launcher" ? now : null; });
	return (
		<Show when={deck.ready} fallback={<div class="z-splash"><span class="z-spinner" /> {deck.online ? "Opening the deck" : "Reaching ZimmoCanvas"}</div>}>
			{/* Home's desktop, and the canvas's laid over it: going in changes who draws, never what is seen */}
			<Journey />
			<Windows />
			<Bubbles />
			<Notices />
			<NotificationCenter />
			<NotificationBanners />
			{/* keyed by the request: asking for another thing while one is open opens a new one */}
			<For each={launcher.value() ? [launcher.value()!] : []}>{(request) => <Launcher request={request} leaving={launcher.leaving()} />}</For>
			<Show when={!deck.settings.firstRun.done}><FirstRun /></Show>
		</Show>
	);
}

// a pinch over the toolbars, a panel or a window zooms nothing; over the canvas the stage zooms the canvas
guardPinch(window);
render(() => <Shell />, document.getElementById("root")!);
