// The menu a secondary press opens on the canvas in edit mode: what can be done with the
// selection, each an editor command by its name (docs/EDITOR.md). The clipboard lines go through
// the browser's own copy, cut and paste, so the keys and the menu do the same thing.

import { For, onSettled, Show } from "solid-js";
import { ArrowDownToLine, ArrowUpToLine, ClipboardPaste, Copy, CopyPlus, Group, History, Link, Maximize2, MoveVertical, Scissors, Trash2, Ungroup } from "lucide";
import type { IconNode } from "lucide";
import type { StageHandle } from "../Stage.tsx";
import { Icon } from "../../look/Icon.tsx";
import { Kbd } from "../../look/Kbd.tsx";

export interface MenuAt {
	x: number;
	y: number;
}

export function ItemMenu(props: { stage: StageHandle; at: MenuAt; leaving?: boolean; onClose(): void; onCopy(cut: boolean): void; onPaste(): void }) {
	const selected = () => props.stage.selection();
	const host = () => (selected().length === 1 ? props.stage.engine.hostInfo().find((info) => info.id === selected()[0]) : undefined);
	const run = (name: string) => () => void props.stage.command(name);
	// what only some places have (a launcher to choose a target, windows, earlier versions) is offered where it is (C.9)
	const offers = props.stage.holder.offers;
	type Line = [IconNode, string, () => void, string?] | null;
	const lines = (): Line[] => {
		const some = selected().length > 0;
		return [
			...(some ? ([[Copy, "Copy", () => props.onCopy(false), "⌘C"], [Scissors, "Cut", () => props.onCopy(true), "⌘X"]] as Line[]) : []),
			[ClipboardPaste, "Paste", props.onPaste, "⌘V"],
			...(some
				? ([
						[CopyPlus, "Duplicate", run("duplicate"), "⌘D"],
						null,
						[ArrowUpToLine, "Bring to front", run("bring-to-front"), "⌥]"],
						[ArrowDownToLine, "Send to back", run("send-to-back"), "⌥["],
						...(selected().length > 1 ? ([[Group, "Group", run("group"), "⌘G"]] as Line[]) : ([[Ungroup, "Ungroup", run("ungroup"), "⇧⌘G"]] as Line[])),
						null,
						...(offers.pickLink ? ([[Link, "Link to", () => offers.pickLink!({ hint: "Link to what?", link: { show: "chip" }, pick: (href, how) => props.stage.command("link", { href, ...how }) })]] as Line[]) : []),
						...(host()?.kind === "card" && props.stage.holder.measured && props.stage.world.fits(host()!.id) === false ? ([[MoveVertical, "Fit height to contents", () => void props.stage.command("set", { ids: [host()!.id], fields: { grow: true } })]] as Line[]) : []),
						...(host() && offers.openWindow ? ([[Maximize2, "Open in a window", () => offers.openWindow!(host()!.url)]] as Line[]) : []),
						null,
						[Trash2, "Delete", run("delete"), "⌫"],
					] as Line[])
				: offers.history ? ([null, [History, "History of this canvas", () => offers.history!(props.stage.canvas)]] as Line[]) : []),
		];
	};
	onSettled(() => {
		const away = (event: Event) => { if (!(event.target as Element).closest?.(".z-item-menu")) props.onClose(); };
		const key = (event: KeyboardEvent) => event.key === "Escape" && props.onClose();
		window.addEventListener("pointerdown", away, true);
		window.addEventListener("keydown", key);
		window.addEventListener("wheel", props.onClose, { passive: true });
		return () => { window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", key); window.removeEventListener("wheel", props.onClose); };
	});
	// kept on the screen: opened near the right or the bottom edge, it grows the other way
	const place = () => ({ left: `${Math.min(props.at.x, window.innerWidth - 240)}px`, top: `${Math.min(props.at.y, window.innerHeight - 380)}px` });
	return (
		<div class={["z-glass z-menu z-pop z-item-menu", { "z-leaving": props.leaving }]} style={place()} role="menu">
			<For each={lines()}>
				{(line) => (
					<Show when={line} fallback={<div class="z-menu-line" />}>
						{(one) => (
							<button class="z-menu-item" role="menuitem" onClick={() => { props.onClose(); one()[2](); }}>
								<Icon icon={one()[0]} class="z-muted" /> {one()[1]}<span class="z-space" /><Show when={one()[3]}>{(keys) => <Kbd keys={keys()} plain />}</Show>
							</button>
						)}
					</Show>
				)}
			</For>
		</div>
	);
}
