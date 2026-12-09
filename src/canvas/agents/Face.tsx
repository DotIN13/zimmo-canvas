// An agent's face: its drawn picture, its emoji, or its first letter on its colour. With
// `progress` it sits inside a ring that shows how far its work has got.

import { Show } from "solid-js";
import type { Agent } from "../core/deck.ts";

export function Face(props: { agent: Pick<Agent, "name" | "face"> | undefined; size?: number; progress?: number; pulse?: boolean }) {
	const size = () => props.size ?? 28;
	const color = () => props.agent?.face?.color ?? "var(--z-muted)";
	const ring = () => props.progress !== undefined;
	const inner = () => (ring() ? size() - 10 : size());
	// the ring is a circle whose dash is as long as the progress
	const around = () => Math.PI * (size() - 4);
	return (
		<span class={["z-face-wrap", { "z-face-pulse": props.pulse }]} style={{ width: `${size()}px`, height: `${size()}px` }}>
			<Show when={ring()}>
				<svg class="z-face-ring" width={size()} height={size()} viewBox={`0 0 ${size()} ${size()}`}>
					<circle cx={size() / 2} cy={size() / 2} r={(size() - 4) / 2} fill="none" stroke="var(--z-line)" stroke-width="3" />
					<circle cx={size() / 2} cy={size() / 2} r={(size() - 4) / 2} fill="none" stroke={color()} stroke-width="3" stroke-linecap="round" stroke-dasharray={`${around() * Math.min(1, Math.max(0.02, props.progress ?? 0))} ${around()}`} transform={`rotate(-90 ${size() / 2} ${size() / 2})`} />
				</svg>
			</Show>
			<span class="z-face" style={{ width: `${inner()}px`, height: `${inner()}px`, background: color(), "font-size": `${Math.round(inner() * 0.44)}px` }}>
				<Show when={props.agent?.face?.svg} fallback={props.agent?.face?.emoji ?? (props.agent?.name ?? "?").trim().charAt(0).toUpperCase()}>
					{(svg) => <img alt="" src={`data:image/svg+xml,${encodeURIComponent(svg())}`} />}
				</Show>
			</span>
		</span>
	);
}
