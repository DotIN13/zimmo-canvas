// The cloud's viewer on a deck (spec 3.24, C.9): the person's own deck in a browser, or one
// canvas of someone else's that is edited together. The page is one canvas edge to edge
// (CanvasView.tsx), Home among them, or the deck's canvases as a list (DeckList.tsx); where it is
// stands in the address (where.ts). What holds every canvas here is Zimmo Cloud (holder.ts).

import { createSignal, For, Show } from "solid-js";
import { render } from "@solidjs/web";
import { Notices } from "../look/Notices.tsx";
import { CanvasView } from "./CanvasView.tsx";
import { HOME, dismissNotice, ended, guestOf, hasHome, notices, online, start } from "./deck.ts";
import { DeckList } from "./DeckList.tsx";
import type { Guest } from "./TopRow.tsx";
import { place } from "./where.ts";

function Viewer() {
	// Home could not be drawn in this browser: its canvases are listed instead
	const [homeFailed, setHomeFailed] = createSignal(false);
	const shown = () => { const now = place(); return now.canvas && now.canvas !== HOME ? now : null; };
	// keyed by the canvas: going to another one starts its own stage
	const open = () => { const now = shown(); return now ? [`${now.canvas}\n${now.item ?? ""}`] : []; };
	const atHome = () => !shown();
	return (
		<>
			<Show when={atHome()}>
				<Show when={hasHome() !== null || !online()} fallback={<div class="z-splash"><span class="z-spinner" /> Opening the deck</div>}>
					<Show when={hasHome() && !homeFailed()} fallback={<DeckList />}>
						<CanvasView canvas={HOME} onFailed={() => setHomeFailed(true)} />
					</Show>
				</Show>
			</Show>
			<For each={open()}>{(key) => { const [canvas, item] = key.split("\n"); return <CanvasView canvas={canvas!} item={item || undefined} />; }}</For>
			<Notices notices={notices()} onDismiss={dismissNotice} />
		</>
	);
}

/** Opens a canvas someone shared to be edited together (C.9): the canvas itself, in its owner's deck, and nothing around it. */
export function openTogether(root: HTMLElement, canvas: string, guest: Guest): void {
	if (!guestOf) return;
	start();
	render(
		() => (
			<>
				<Show when={!ended()} fallback={<div class="z-stage-hint"><strong>This canvas is no longer shared with you</strong><span>{guest.owner} stopped sharing it, or took your name off it. What you changed until now stays in it.</span></div>}>
					<CanvasView canvas={canvas} guest={guest} />
				</Show>
				<Notices notices={notices()} onDismiss={dismissNotice} />
			</>
		),
		root,
	);
}

/** Opens the person's deck in the page. */
export function openDeck(root: HTMLElement): void {
	start();
	render(() => <Viewer />, root);
}
