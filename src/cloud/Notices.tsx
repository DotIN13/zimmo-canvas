// What the viewer says to the person, at the foot of the page.

import { For, Show } from "solid-js";
import { X } from "lucide";
import { Icon } from "../look/Icon.tsx";
import { dismissNotice, notices } from "./page.ts";

export function Notices() {
	return (
		<div class="z-notices" role="status">
			<For each={notices()}>
				{(one) => (
					<div class={["z-glass z-notice", { "z-leaving": one.leaving }]}>
						<span>{one.text}</span>
						<Show when={one.action}>{(action) => <button class="z-notice-action" onClick={() => { action().run(); dismissNotice(one.id); }}>{action().label}</button>}</Show>
						<button class="z-chip-x" title="Dismiss" onClick={() => dismissNotice(one.id)}><Icon icon={X} size={12} /></button>
					</div>
				)}
			</For>
		</div>
	);
}
