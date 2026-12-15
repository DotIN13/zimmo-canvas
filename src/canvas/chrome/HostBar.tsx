// Over a card or an app in browse mode (spec 3.2: "a way into its inspector and to open it in a
// window, in both modes"). Nothing is selected in browse mode, so the way in shows while the
// pointer rests on the card: two small controls above its corner, gone again when it leaves.
// In edit mode the selected item's bar (ItemBar.tsx) carries the same two.

import { createSignal, onSettled, Show } from "solid-js";
import { Maximize2, SlidersHorizontal } from "lucide";
import type { StageHandle } from "../../stage/Stage.tsx";
import { openApp, openWindow } from "../core/actions.ts";
import { Icon } from "../../look/Icon.tsx";
import { lingering } from "../../look/motion.ts";

interface Over {
	url: string;
	element: HTMLElement;
}

export function HostBar(props: { stage: StageHandle }) {
	let bar: HTMLDivElement | undefined;
	const [over, setOver] = createSignal<Over | null>(null);
	onSettled(() => {
		let leaving: ReturnType<typeof setTimeout> | undefined;
		// entering a card says so even for an app, whose own page keeps every later move to itself
		const moved = (event: PointerEvent) => {
			const target = event.target as Element | null;
			const host = target?.closest?.<HTMLElement>(".z-stage-hosts > .zimmo-host");
			if (host) {
				clearTimeout(leaving);
				const url = props.stage.engine.hostInfo().find((info) => info.id === host.dataset.item)?.url;
				if (url && over()?.element !== host) setOver({ url, element: host });
			} else if (target && bar?.contains(target)) clearTimeout(leaving);
			else if (over()) {
				// a moment to cross from the card to its controls
				clearTimeout(leaving);
				leaving = setTimeout(() => setOver(null), 280);
			}
		};
		document.addEventListener("pointerover", moved);
		return () => { document.removeEventListener("pointerover", moved); clearTimeout(leaving); };
	});
	const shown = lingering(over);
	/** Above the card's top left corner, kept under the top row; read again whenever the camera moves. */
	const place = (now: Over) => {
		props.stage.camera();
		const box = now.element.getBoundingClientRect();
		return { left: `${Math.max(12, Math.min(box.left, window.innerWidth - 100))}px`, top: `${Math.max(104, box.top - 8)}px` };
	};
	return (
		<Show when={shown.value()}>
			{(now) => (
				<div class={["z-glass z-bar z-host-bar", { "z-leaving": shown.leaving() }]} ref={bar} style={place(now())}>
					<button class="z-icon-button" title="State and controls" onClick={() => void openApp("inspector", { subject: now().url })}><Icon icon={SlidersHorizontal} /></button>
					<button class="z-icon-button" title="Open in a window" onClick={() => void openWindow(now().url)}><Icon icon={Maximize2} /></button>
				</div>
			)}
		</Show>
	);
}
