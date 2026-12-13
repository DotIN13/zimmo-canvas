// The bar by a selected arrow (spec 3.2, C.8): its route (straight, curved, elbow), its heads (at the
// end, both, none), dashed, flip, and its label. Each press is one change of the person's, made by
// the editor's `arrow` command, so undo takes it back. What the arrow is now is read from the core,
// and read again when the canvas changes.

import { createEffect, createMemo, createSignal, onSettled, Show } from "solid-js";
import { ArrowLeftRight, ArrowRight, CornerDownRight, Ellipsis, Minus, Repeat2, SeparatorHorizontal, Spline, Type } from "lucide";
import type { StageHandle } from "../stage/Stage.tsx";
import { call, socket } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";

/** What the bar shows of the arrow: its route, its heads, whether it is dashed, and its box on the canvas. */
interface Arrow {
	id: string;
	route: "straight" | "curved" | "elbow";
	heads: "end" | "both" | "none";
	dashed: boolean;
	box: { x: number; y: number; width: number; height: number };
}

export function ArrowBar(props: { stage: StageHandle }) {
	const [arrow, setArrow] = createSignal<Arrow | null>(null);
	const selected = () => {
		const ids = props.stage.selection();
		return ids.length === 1 ? ids[0] : undefined;
	};
	let asked = 0;
	const load = async (id: string) => {
		const mine = ++asked;
		const item = (await call("canvas.read", { canvas: props.stage.canvas, item: id }).catch(() => undefined)) as Record<string, any> | undefined;
		if (mine !== asked || !props.stage.alive()) return;
		const meta = item?.metadata;
		if (!item || meta?.type !== "arrow") return setArrow(null);
		setArrow({
			id,
			route: meta.route ?? "straight",
			heads: meta.heads ?? "end",
			dashed: Boolean(item.strokeDash),
			box: { x: item.x ?? 0, y: item.y ?? 0, width: item.width ?? 0, height: item.height ?? 0 },
		});
	};
	createEffect(selected, (id) => {
		if (id) void load(id);
		else {
			asked++;
			setArrow(null);
		}
	});
	onSettled(() => socket.on("canvas.changed", (data) => {
		const id = selected();
		if (id && (data as { canvas?: string }).canvas === props.stage.canvas) void load(id);
	}));

	const now = () => {
		const kept = arrow();
		return kept && kept.id === selected() ? kept : null;
	};
	/** Runs the bar's command, and shows what it set at once: the core's answer follows when the canvas changes. */
	const run = (args: Record<string, unknown>) => {
		props.stage.command("arrow", args);
		setArrow((kept) => {
			if (!kept) return kept;
			const next = { ...kept };
			if (typeof args.route === "string") next.route = args.route as Arrow["route"];
			if (typeof args.heads === "string") next.heads = args.heads as Arrow["heads"];
			if (typeof args.dashed === "boolean") next.dashed = args.dashed;
			return next;
		});
	};

	// just above the arrow's box, kept on the screen
	const place = createMemo(() => {
		const kept = now();
		if (!kept) return null;
		const camera = props.stage.camera();
		const x = (kept.box.x - camera.x) * camera.zoom;
		const y = (kept.box.y - camera.y) * camera.zoom;
		return { arrow: kept, left: Math.max(12, Math.min(x, window.innerWidth - 420)), top: Math.max(108, Math.min(y - 52, window.innerHeight - 90)) };
	});

	const choice = (on: () => boolean, label: string, icon: Parameters<typeof Icon>[0]["icon"], args: () => Record<string, unknown>) => (
		<button class={["z-icon-button", { "z-on": on() }]} aria-pressed={on() ? "true" : "false"} title={label} aria-label={label} onClick={() => run(args())}>
			<Icon icon={icon} size={16} />
		</button>
	);

	return (
		<Show when={place()}>
			{(at) => (
				<div class="z-item-bar z-arrow-bar" style={{ left: `${at().left}px`, top: `${at().top}px` }}>
					<div class="z-glass z-bar z-item-actions z-rise" role="toolbar" aria-label="The selected arrow">
						{choice(() => at().arrow.route === "straight", "Straight", Minus, () => ({ route: "straight" }))}
						{choice(() => at().arrow.route === "curved", "Curved", Spline, () => ({ route: "curved" }))}
						{choice(() => at().arrow.route === "elbow", "Elbow", CornerDownRight, () => ({ route: "elbow" }))}
						<span class="z-bar-gap" />
						{choice(() => at().arrow.heads === "end", "Head at the end", ArrowRight, () => ({ heads: "end" }))}
						{choice(() => at().arrow.heads === "both", "Heads at both ends", ArrowLeftRight, () => ({ heads: "both" }))}
						{choice(() => at().arrow.heads === "none", "No heads", SeparatorHorizontal, () => ({ heads: "none" }))}
						<span class="z-bar-gap" />
						{choice(() => at().arrow.dashed, "Dashed", Ellipsis, () => ({ dashed: !at().arrow.dashed }))}
						{choice(() => false, "Flip", Repeat2, () => ({ flip: true }))}
						<button class="z-text-button" title="Label" onClick={() => run({ label: true })}><Icon icon={Type} size={14} /> Label</button>
					</div>
				</div>
			)}
		</Show>
	);
}
