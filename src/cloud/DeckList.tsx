// The deck's canvases as a list (spec 3.24): for a deck with no Home yet, and for a browser that
// cannot draw.

import { For, Show } from "solid-js";
import { Plus } from "lucide";
import { Icon } from "../look/Icon.tsx";
import { canvases, holds, listed, me } from "./deck.ts";
import { TopRow } from "./TopRow.tsx";
import { go, makeCanvas } from "./where.ts";

export function DeckList() {
	const about = () => {
		const count = canvases().length;
		return `${count} ${count === 1 ? "canvas" : "canvases"}, kept in step with your machines`;
	};
	return (
		<>
			<TopRow canvas={null} />
			<main class="zc-deck">
				<div class="zc-deck-inner">
					<Show when={listed()} fallback={<p class="zc-deck-about"><span class="z-spinner" /> Opening the deck</p>}>
						<Show
							when={canvases().length > 0}
							fallback={
								<div class="zc-none">
									<strong>{me()?.deck ? "No canvases yet" : "No deck here yet"}</strong>
									{me()?.deck ? "Make a canvas here or on one of your machines." : "Sign one of your machines in to Zimmo Cloud, in its Settings under Sync, and its deck is kept here."}
									<Show when={me()?.deck}><p><button class="z-button z-button-primary" onClick={() => void makeCanvas()}>Make a canvas</button></p></Show>
								</div>
							}
						>
							<h1>{me()?.deck ?? "Your deck"}</h1>
							<p class="zc-deck-about">{about()}</p>
							<ul class="zc-canvases">
								<For each={canvases()}>
									{(canvas) => (
										<li>
											<button class="zc-canvas" onClick={() => go(`#canvas/${encodeURIComponent(canvas.name)}`)}>
												<span class="zc-canvas-title">{canvas.title}</span>
												<span class="zc-canvas-detail">{holds(canvas.items)}</span>
											</button>
										</li>
									)}
								</For>
								<li><button class="zc-canvas zc-canvas-new" onClick={() => void makeCanvas()}><Icon icon={Plus} /> New canvas</button></li>
							</ul>
						</Show>
					</Show>
				</div>
			</main>
		</>
	);
}
