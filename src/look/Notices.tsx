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
	/** How far what it tells of has come, from 0 to 1: drawn as a bar under its words. */
	progress?: number;
	/** Stops what it tells of: its X does this before it goes. */
	stop?: (() => void) | undefined;
}

export function Notices(props: { notices: readonly Notice[]; onDismiss(id: number): void }) {
	return (
		<div class="z-notices" role="status">
			<For each={props.notices}>
				{(one) => (
					<div class={["z-glass z-notice", { "z-notice-error": one.kind === "error", "z-leaving": one.leaving }]}>
						<Show when={one.progress !== undefined} fallback={<span>{one.text}</span>}>
							<span class="z-notice-following" role="progressbar" aria-label={one.text} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor((one.progress ?? 0) * 100)}>
								<span class="z-notice-words"><span>{one.text}</span><span class="z-notice-percent">{Math.floor((one.progress ?? 0) * 100)}%</span></span>
								<span class="z-notice-bar"><span style={{ width: `${(one.progress ?? 0) * 100}%` }} /></span>
							</span>
						</Show>
						<Show when={one.action}>{(action) => <button class="z-notice-action" onClick={() => { action().run(); props.onDismiss(one.id); }}>{action().label}</button>}</Show>
						<button class="z-chip-x" title={one.stop ? "Stop" : "Dismiss"} onClick={() => { one.stop?.(); props.onDismiss(one.id); }}><Icon icon={X} size={12} /></button>
					</div>
				)}
			</For>
		</div>
	);
}
