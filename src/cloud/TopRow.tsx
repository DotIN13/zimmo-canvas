// The top row of the viewer's page (spec 3.24, C.9): which canvas this is, with the way back to
// Home and the canvas's own menu; who else is here; browse or edit; the theme and the account. A
// guest on a canvas edited together is shown whose canvas it is instead, and no way out of it.

import { createSignal, For, onSettled, Show } from "solid-js";
import { CloudOff, Ellipsis, House, LayoutGrid, Moon, MousePointerClick, PenLine, Sun, TextCursorInput, Trash2, Users } from "lucide";
import { focusWhenShown } from "../look/focus.ts";
import { Icon } from "../look/Icon.tsx";
import { lingering } from "../look/motion.ts";
import type { Mode } from "../stage/face.ts";
import { HOME, here, me, online, renameCanvas, setTheme, theme, titleOf, trashCanvas } from "./deck.ts";
import { goToList, renaming, setRenaming } from "./where.ts";

/** What a guest's page says of the canvas it has: its title and whose it is. */
export interface Guest {
	title: string;
	owner: string;
}

/** The canvas whose Edit together sheet is open, if any (Together.tsx). */
const [together, setTogether] = createSignal<string | null>(null);
export { together, setTogether };

export function TopRow(props: { canvas: string | null; mode?: Mode; onMode?(mode: Mode): void; guest?: Guest | undefined }) {
	const initial = () => (me()?.person || "You").trim().charAt(0).toUpperCase();
	const [menu, setMenu] = createSignal(false);
	const home = () => props.canvas === null || props.canvas === HOME;
	const rename = (canvas: string, title: string) => {
		if (renaming() === canvas) setRenaming(null);
		renameCanvas(canvas, title);
	};
	const trash = async (canvas: string) => {
		setMenu(false);
		if (await trashCanvas(canvas)) goToList();
	};
	const menuShown = lingering(() => menu() || null);
	onSettled(() => {
		// a press anywhere else, or Escape, closes the canvas's menu
		const away = (event: Event) => { if (menu() && !(event.target as Element | null)?.closest?.(".zc-canvas-menu, .zc-canvas-more")) setMenu(false); };
		const keys = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(false); };
		window.addEventListener("pointerdown", away, true);
		window.addEventListener("keydown", keys);
		return () => { window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", keys); };
	});
	return (
		<div class={["z-top", { "z-top-edit": props.mode === "edit" }]}>
			<Show when={props.guest}>
				{(guest) => (
					<>
						<span class="z-glass z-bar z-desktop-name" title={`${guest().title}, shared by ${guest().owner}`}><Icon icon={LayoutGrid} size={16} class="z-muted" /><span class="z-pill-title">{guest().title}</span></span>
						<span class="z-glass z-bar zc-shared-by">Shared by {guest().owner}</span>
						<span class="z-glass z-bar zc-state zc-state-together" title="You and the people its owner named change this canvas together"><Icon icon={Users} size={16} /> Edited together</span>
					</>
				)}
			</Show>
			<Show when={!props.guest}>
				<Show when={!home() ? props.canvas : null} fallback={<span class="z-glass z-bar z-desktop-name" title="Home: every canvas"><Icon icon={House} size={16} class="z-muted" /><span class="z-pill-title">{me()?.deck ?? "Zimmo Cloud"}</span></span>}>
					{(canvas) => (
						<>
							<Show
								when={renaming() === canvas()}
								fallback={
									<button class="z-glass z-bar z-desktop-name" title="Back to Home" onClick={goToList}>
										<Icon icon={LayoutGrid} size={16} class="z-muted" />
										<span class="z-pill-title">{titleOf(canvas())}</span>
									</button>
								}
							>
								<span class="z-glass z-bar z-desktop-name z-renaming">
									<Icon icon={LayoutGrid} size={16} class="z-muted" />
									<input aria-label="This canvas's title" ref={(element) => { element.value = titleOf(canvas()); focusWhenShown(element); }} onKeyDown={(event) => { if (event.key === "Enter") rename(canvas(), event.currentTarget.value); else if (event.key === "Escape") setRenaming(null); event.stopPropagation(); }} onBlur={(event) => { if (renaming() === canvas()) rename(canvas(), event.currentTarget.value); }} spellcheck={false} />
								</span>
							</Show>
							<button class={["z-glass z-bar zc-canvas-more", { "z-on": menu() }]} title="Rename this canvas, share it to edit together, or move it to the trash" aria-haspopup="menu" aria-expanded={menu() ? "true" : "false"} onClick={() => setMenu(!menu())}><Icon icon={Ellipsis} /></button>
							<Show when={menuShown.value()}>
								<div class={["z-menu z-glass zc-canvas-menu", { "z-leaving": menuShown.leaving() }]} role="menu">
									<button class="z-menu-item" role="menuitem" onClick={() => { setMenu(false); setRenaming(canvas()); }}><Icon icon={TextCursorInput} class="z-muted" /> Rename</button>
									<button class="z-menu-item" role="menuitem" onClick={() => { setMenu(false); setTogether(canvas()); }}><Icon icon={Users} class="z-muted" /> Edit together</button>
									<button class="z-menu-item" role="menuitem" onClick={() => void trash(canvas())}><Icon icon={Trash2} class="z-muted" /> Move to the trash</button>
								</div>
							</Show>
						</>
					)}
				</Show>
			</Show>
			<Show when={!online()}>
				<span class="z-glass z-bar z-offline" role="status"><Icon icon={CloudOff} size={16} /> Reconnecting</span>
			</Show>
			<span class="z-space" />
			<Show when={props.canvas && props.canvas !== HOME ? here(props.canvas) : []}>
				{(others) => (
					<Show when={others().length > 0}>
						<span class="z-glass z-bar zc-here" role="group" aria-label="Also here">
							<For each={others()}>{(one) => <span class="zc-here-face" style={{ background: one.color }} title={`${one.name} is here`}>{one.name.trim().charAt(0).toUpperCase()}</span>}</For>
						</span>
					</Show>
				)}
			</Show>
			<Show when={props.mode}>
				{(mode) => (
					<div class="z-glass z-bar z-mode z-seg" role="group" aria-label="Browse or edit" data-mode={mode()}>
						<button class={{ "z-seg-on": mode() === "browse" }} aria-pressed={mode() === "browse" ? "true" : "false"} onClick={() => props.onMode?.("browse")} title="Browse: the canvas reads like a page (Escape)"><Icon icon={MousePointerClick} size={14} /><span>Browse</span></button>
						<button class={{ "z-seg-on z-seg-accent": mode() === "edit" }} aria-pressed={mode() === "edit" ? "true" : "false"} onClick={() => props.onMode?.("edit")} title="Edit: select, move and draw (E)"><Icon icon={PenLine} size={14} /><span>Edit</span></button>
						<span class="z-mode-thumb" />
					</div>
				)}
			</Show>
			<div class="z-glass z-bar z-pair">
				<button class="z-icon-button" onClick={() => setTheme(theme() === "dark" ? "light" : "dark")} title={theme() === "dark" ? "Switch to light" : "Switch to dark"}><Icon icon={theme() === "dark" ? Moon : Sun} /></button>
				<a class="z-icon-button z-person" href="/account" title="Your account: machines, shared canvases, signing out"><span class="z-person-face">{initial()}</span></a>
			</div>
		</div>
	);
}
