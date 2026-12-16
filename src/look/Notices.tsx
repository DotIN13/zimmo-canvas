// What went wrong lately, or went right, where the person will see it: the shell and the viewer both
// say it here. A press takes one away.

import { For, Show } from "solid-js";
import { X } from "lucide";
import { Icon } from "./Icon.tsx";

export interface Notice {
	id: number;
	text: string;
	kind?: "error" | "info";
	/** Something to do about it, offered beside the words. */
	action?: { label: string; run(): void } | undefined;
	/** It is on its way out. */
	leaving?: boolean;
}

export function Notices(props: { notices: readonly Notice[]; onDismiss(id: number): void }) {
	return (
		<div class="z-notices" role="status">
			<For each={props.notices}>
				{(one) => (
					<div class={["z-glass z-notice", { "z-notice-error": one.kind === "error", "z-leaving": one.leaving }]}>
						<span>{one.text}</span>
						<Show when={one.action}>{(action) => <button class="z-notice-action" onClick={() => { action().run(); props.onDismiss(one.id); }}>{action().label}</button>}</Show>
						<button class="z-chip-x" title="Dismiss" onClick={() => props.onDismiss(one.id)}><Icon icon={X} size={12} /></button>
					</div>
				)}
			</For>
		</div>
	);
}
