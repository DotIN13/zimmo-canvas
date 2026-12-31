// The menu under the canvas's name (spec 3.1, 3.16): a field that finds a canvas by its title, Home,
// the canvases opened lately, a new one, and what is done to the canvas in front. The field has the
// keys while it is open: typing finds, the arrows go through every row, Enter takes the marked one.

import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { History, House, LayoutGrid, Plus, Search, Share2, SquareArrowOutUpRight, TextCursorInput, Trash2 } from "lucide";
import type { IconNode } from "lucide";
import type { Canvas } from "../../api/gen/api.ts";
import { goHome, newCanvas, openApp, openInNewTab, openUrl, overlay, recentUrls, setOverlay, setRenaming, trashCanvas } from "../core/actions.ts";
import { canvasUrl, deck, HOME } from "../core/deck.ts";
import { focusWhenShown } from "../../look/focus.ts";
import { Icon } from "../../look/Icon.tsx";
import { phone } from "../../look/device.ts";
import { foundCanvases, recentCanvases } from "./canvas-list.ts";

interface Row {
	icon: IconNode;
	label: string;
	run(): void;
	danger?: boolean;
}
interface Group {
	name?: string;
	rows: Row[];
}

export function CanvasMenu(props: { canvas: string; leaving: boolean }) {
	let field!: HTMLInputElement;
	const [typed, setTyped] = createSignal("");
	/** The row the arrows are on; none until they are used, or something is typed. */
	const [marked, setMarked] = createSignal(-1);
	const visited = recentUrls();
	const close = () => setOverlay(null);

	const canvasRow = (one: Canvas): Row => ({ icon: LayoutGrid, label: one.title, run: () => void openUrl(canvasUrl(one.name)) });
	const groups = createMemo((): Group[] => {
		const words = typed().trim();
		if (words) {
			const found = foundCanvases(deck.canvases, words);
			return [
				...(found.length ? [{ name: "Canvases", rows: found.map(canvasRow) }] : []),
				{ rows: [{ icon: Plus, label: `Create “${words}”`, run: () => void newCanvas(words) }] },
			];
		}
		const { canvas } = props;
		const recent = recentCanvases(deck.canvases, visited, canvas);
		return [
			...(canvas === HOME ? [] : [{ rows: [{ icon: House, label: "Home", run: goHome }] }]),
			...(recent.length ? [{ name: "Recent", rows: recent.map(canvasRow) }] : []),
			{ rows: [{ icon: Plus, label: "New canvas", run: () => void newCanvas() }] },
			...(canvas === HOME
				? []
				: [
						{
							rows: [
								{ icon: SquareArrowOutUpRight, label: "Open in a new browser tab", run: () => openInNewTab(canvas) },
								{ icon: TextCursorInput, label: "Rename", run: () => void setRenaming(canvas) },
								{ icon: Share2, label: "Share", run: () => void setOverlay({ kind: "share", canvas }) },
								{ icon: History, label: "History", run: () => void openApp("history", { subject: canvasUrl(canvas) }) },
								{ icon: Trash2, label: "Move to trash", run: () => void trashCanvas(canvas), danger: true },
							],
						},
					]),
		];
	});
	/** The groups with each row's place among all of them, as the arrows go through them. */
	const placed = createMemo(() => {
		let at = 0;
		return groups().map((group) => ({ name: group.name, rows: group.rows.map((row) => ({ row, at: at++ })) }));
	});
	const all = createMemo(() => groups().flatMap((group) => group.rows));
	const take = (row: Row | undefined) => {
		if (!row) return;
		close();
		row.run();
	};
	const key = (event: KeyboardEvent) => {
		const count = all().length;
		if (event.key === "Escape") {
			close();
			document.querySelector<HTMLElement>(".z-canvas-name")?.focus();
		} else if (event.key === "ArrowDown") setMarked((marked() + 1) % count);
		else if (event.key === "ArrowUp") setMarked((Math.max(marked(), 0) - 1 + count) % count);
		else if (event.key === "Enter") take(all()[marked()]);
		else return;
		event.preventDefault();
		event.stopPropagation();
	};
	onSettled(() => {
		// on a phone the field would bring the keyboard up over the list
		if (!phone()) focusWhenShown(field);
		const away = (event: PointerEvent) => { if (overlay()?.kind === "canvases" && !(event.target as Element).closest(".z-canvas-menu, .z-canvas-name")) close(); };
		window.addEventListener("pointerdown", away, true);
		return () => window.removeEventListener("pointerdown", away, true);
	});
	return (
		<div class={["z-glass z-menu z-pop z-canvas-menu", { "z-leaving": props.leaving }]} role="dialog" aria-label="Canvases" onKeyDown={key}>
			<label class="z-canvas-find">
				<Icon icon={Search} size={15} class="z-muted" />
				<input ref={field} type="text" placeholder="Search canvases" aria-label="Search canvases" aria-controls="z-canvas-rows" aria-activedescendant={marked() >= 0 ? `z-canvas-row-${marked()}` : undefined} onInput={(event) => { const words = event.currentTarget.value; setTyped(words); setMarked(words.trim() ? 0 : -1); }} spellcheck={false} autocomplete="off" />
			</label>
			<div class="z-canvas-rows" id="z-canvas-rows" role="listbox" aria-label="Canvases">
				<For each={placed()}>
					{(group) => (
						<div class="z-canvas-group" role="group" aria-label={group.name}>
							<Show when={group.name}>{(name) => <div class="z-label">{name()}</div>}</Show>
							<For each={group.rows}>
								{({ row, at }) => (
									<button id={`z-canvas-row-${at}`} class={["z-menu-item", { "z-on": marked() === at, "z-bad": !!row.danger }]} role="option" tabindex={-1} aria-selected={marked() === at ? "true" : "false"} onClick={() => take(row)}>
										<Icon icon={row.icon} class={row.danger ? "" : "z-muted"} /><span class="z-canvas-row-name">{row.label}</span>
									</button>
								)}
							</For>
						</div>
					)}
				</For>
			</div>
		</div>
	);
}
