// The shell: what the page shows. One desktop fills the screen (the canvas in front, or Home),
// its windows over it, the apps' layers over those (the agents float there), and whatever is open
// over everything.

import { For, Show } from "solid-js";
import { render } from "@solidjs/web";
import "../look/tokens.css";
import "../look/kit.css";
import "../stage/stage.css";
import "./shell.css";
import { Ask } from "./chrome/Ask.tsx";
import { NotificationBanners, NotificationCenter } from "./chrome/Notifications.tsx";
import { Launcher } from "./chrome/Launcher.tsx";
import { PictureLook } from "./chrome/Picture.tsx";
import { ForkSheet, ShareSheet } from "./chrome/Share.tsx";
import { overlay } from "./core/actions.ts";
import { deck, dismissNotice } from "./core/deck.ts";
import { lingering } from "../look/motion.ts";
import { Notices } from "../look/Notices.tsx";
import { Journey } from "./desk/Journey.tsx";
import { FirstRun } from "./desk/FirstRun.tsx";
import { Layers } from "./desk/Layers.tsx";
import { Windows } from "./desk/Windows.tsx";
import { guardPinch } from "../bridge/pinch.ts";

function Shell() {
	// the launcher stays a moment after it is closed, to leave
	const launcher = lingering(() => { const now = overlay(); return now?.kind === "launcher" ? now : null; });
	// the sheets to share a canvas and to open a shared one (B.10) leave the same way
	const sharing = lingering(() => { const now = overlay(); return now?.kind === "share" ? now : null; });
	const forking = lingering(() => overlay()?.kind === "fork");
	const looking = lingering(() => { const now = overlay(); return now?.kind === "picture" ? now : null; });
	const asking = lingering(() => { const now = overlay(); return now?.kind === "ask" ? now : null; });
	return (
		<Show when={deck.ready} fallback={<div class="z-splash"><span class="z-spinner" /> {deck.online ? "Opening the deck" : "Reaching ZimmoCanvas"}</div>}>
			{/* Home's desktop, and the canvas's laid over it: going in changes who draws, never what is seen */}
			<Journey />
			<Windows />
			{/* each app's layer: the agents' faces and their chat, over the windows */}
			<Layers />
			<Notices notices={deck.notices} onDismiss={dismissNotice} />
			<NotificationCenter />
			<NotificationBanners />
			{/* keyed by the request: asking for another thing while one is open opens a new one */}
			<For each={launcher.value() ? [launcher.value()!] : []}>{(request) => <Launcher request={request} leaving={launcher.leaving()} />}</For>
			<For each={sharing.value() ? [sharing.value()!] : []}>{(request) => <ShareSheet canvas={request.canvas} leaving={sharing.leaving()} />}</For>
			<For each={looking.value() ? [looking.value()!] : []}>{(request) => <PictureLook title={request.title} address={request.address} leaving={looking.leaving()} />}</For>
			<For each={asking.value() ? [asking.value()!] : []}>{(request) => <Ask request={request} leaving={asking.leaving()} />}</For>
			<Show when={forking.value()}><ForkSheet leaving={forking.leaving()} /></Show>
			<Show when={!deck.settings.firstRun.done}><FirstRun /></Show>
		</Show>
	);
}

// a pinch over the toolbars, a panel or a window zooms nothing; over the canvas the stage zooms the canvas
guardPinch(window);
render(() => <Shell />, document.getElementById("root")!);
