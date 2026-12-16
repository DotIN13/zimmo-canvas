// One picture file looked at over the desktop: what a link to a picture opens (spec 3.9). It is as
// large as the screen lets it be, never larger than itself; a press beside it, Escape or its button
// puts it away, and its other button opens the file by itself in the browser.

import { createSignal, onSettled, Show } from "solid-js";
import { ExternalLink, ImageOff, X } from "lucide";
import { setOverlay } from "../core/actions.ts";
import { Icon } from "../../look/Icon.tsx";

export function PictureLook(props: { title: string; address: string; leaving?: boolean }) {
	const [failed, setFailed] = createSignal(false);
	const close = () => setOverlay(null);
	let panel!: HTMLDivElement;
	onSettled(() => {
		// it is mostly opened from an app's page, which has the keys: they come here, and go back to where they were
		const before = document.activeElement;
		panel.focus({ preventScroll: true });
		const keys = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); close(); } };
		window.addEventListener("keydown", keys, true);
		return () => {
			window.removeEventListener("keydown", keys, true);
			if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
		};
	});
	return (
		<div class={["z-overlay z-veil z-look-veil", { "z-leaving": props.leaving }]} onPointerDown={(event) => { if (event.target === event.currentTarget) close(); }}>
			<div class="z-panel z-look" role="dialog" aria-label={props.title} tabindex="-1" ref={panel}>
				<header class="z-sheet-head">
					<h2>{props.title}</h2>
					<span class="z-space" />
					<a class="z-icon-button" href={props.address} target="_blank" rel="noopener" title="Open in the browser" aria-label="Open in the browser"><Icon icon={ExternalLink} /></a>
					<button class="z-icon-button" title="Close (Escape)" aria-label="Close" onClick={close}><Icon icon={X} /></button>
				</header>
				<Show when={!failed()} fallback={<div class="z-empty"><Icon icon={ImageOff} size={20} /> This picture is not there any more.</div>}>
					<img src={props.address} alt={props.title} onError={() => setFailed(true)} />
				</Show>
			</div>
		</div>
	);
}
