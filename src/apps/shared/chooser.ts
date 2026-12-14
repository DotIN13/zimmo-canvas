// Choosing a folder or a file on the server (spec 3.23), as ZimmoOS's chooser does: places and
// disks at the side, Back and Up with the folders it goes through, a filter, the folder's list,
// New folder, a field to go to a path, and Choose. It is drawn by the app over the core's own
// listing (file.places, file.list, file.folder), so it is the same from a phone as at the server,
// where a native dialog would open on a screen the person may not be at.
//
//   const chosen = await chooseOnServer(zimmo, { pick: "folder", title: "Add a folder for agents" });   // null: cancelled
//
// It answers the chosen path as the server writes it, and its file:/// URL.

import { ChevronLeft, ChevronUp, Download, File, FileText, Folder, FolderPlus, HardDrive, House, Image, Monitor, SquareCode } from "lucide";
import type { IconNode } from "lucide";
import type { Bridge } from "./app.ts";
import { said } from "./app.ts";
import { button, ICON, iconButton } from "./controls.ts";
import { fill, h, icon } from "./dom.ts";
import { askWords } from "./panels.ts";
import { childOf, crumbsOf, parentOf, pathOf, placeOf } from "./places.ts";

export interface ChooseOptions {
	/** What may be chosen: a folder, or a file or a folder. */
	pick?: "folder" | "any";
	title?: string;
	/** A line under the title saying what the choice is for. */
	lead?: string;
	/** The word on the button that chooses. */
	button?: string;
}

export interface Chosen {
	path: string;
	url: string;
	folder: boolean;
}

interface Entry {
	name: string;
	url: string;
	folder: boolean;
	changed: number;
}

interface Place {
	name: string;
	url: string;
	kind: string;
}

const LAST = "zimmo.chooser.last";
const PLACE_ICONS: Record<string, IconNode> = { home: House, desktop: Monitor, documents: FileText, downloads: Download, pictures: Image, code: SquareCode, disk: HardDrive };

/** When something was last changed, short: "Today", "2 Dec", "2 Dec 2024". */
function when(ms: number): string {
	if (!ms) return "";
	const date = new Date(ms);
	const now = new Date();
	if (date.toDateString() === now.toDateString()) return "Today";
	return date.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** Opens the chooser; answers what was chosen, or null when the person cancels. */
export function chooseOnServer(zimmo: Bridge, options: ChooseOptions = {}): Promise<Chosen | null> {
	return new Promise((resolve) => {
		const pick = options.pick ?? "folder";
		const title = options.title ?? (pick === "folder" ? "Choose a folder on the server" : "Choose on the server");
		let here: string | null = null;
		let entries: Entry[] = [];
		let selected: string | null = null;
		let back: string[] = [];
		let hidden = false;
		/** Bumped by each folder opened, so a slow listing that is no longer wanted is dropped. */
		let opening = 0;

		const side = h("nav", { class: "a-chooser-side", "aria-label": "Places" });
		const crumbs = h("div", { class: "a-chooser-crumbs" });
		const filter = h("input", { class: "z-input a-chooser-filter", type: "search", placeholder: "Filter", "aria-label": "Filter", oninput: () => draw() }) as HTMLInputElement;
		const list = h("div", { class: "a-chooser-list", role: "listbox", tabindex: "0", "aria-label": "Folder contents", onkeydown: (event: KeyboardEvent) => keys(event) });
		const error = h("p", { class: "a-error a-chooser-error", hidden: true });
		const backButton = iconButton(ChevronLeft, "Back", () => goBack());
		const upButton = iconButton(ChevronUp, "Enclosing folder", () => here && parentOf(here) && void open(parentOf(here)!));
		const hiddenButton = button("Show hidden", () => ((hidden = !hidden), (hiddenButton.textContent = hidden ? "Hide hidden" : "Show hidden"), draw()), { small: true });
		const go = h("input", { class: "z-input a-mono a-chooser-go", placeholder: "Go to a path", spellcheck: false, "aria-label": "Go to a path", onkeydown: (event: KeyboardEvent) => event.key === "Enter" && (event.preventDefault(), goTo()),
			// typing a path drops a folder still being listed, which would put its own path over it
			oninput: () => void opening++ }) as HTMLInputElement;
		const choose = button("Choose", () => take(), { primary: true });
		const panel = h(
			"div",
			{ class: "z-panel a-chooser z-pop", role: "dialog", "aria-modal": "true", "aria-label": title },
			h("header", { class: "a-chooser-head" }, h("h2", null, title), options.lead ? h("p", { class: "z-muted" }, options.lead) : null),
			h("div", { class: "a-chooser-body" }, side, h("div", { class: "a-chooser-main" }, h("div", { class: "a-chooser-bar" }, backButton, upButton, crumbs, filter), list, error)),
			h("footer", { class: "a-chooser-foot" }, button("New folder", () => void makeFolder(), { icon: FolderPlus, small: true }), hiddenButton, go, h("span", { class: "z-space" }), button("Cancel", () => close(null)), choose),
		);
		const veil = h("div", { class: "a-veil", onpointerdown: (event: PointerEvent) => event.target === veil && close(null) }, panel);

		const close = (chosen: Chosen | null) => {
			opening++;
			veil.remove();
			document.removeEventListener("keydown", onEscape, true);
			resolve(chosen);
		};
		const onEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || document.querySelector(".a-ask")) return;
			event.preventDefault();
			event.stopPropagation();
			close(null);
		};
		const can = (entry: Entry) => pick === "any" || entry.folder;
		const shown = () => {
			const words = filter.value.trim().toLowerCase();
			return entries.filter((entry) => (hidden || !entry.name.startsWith(".")) && (!words || entry.name.toLowerCase().includes(words)));
		};
		/** What Choose takes: the selected entry when it may be chosen, else the open folder. */
		const taking = (): Chosen | null => {
			const entry = entries.find((one) => one.url === selected);
			if (entry && can(entry)) return { url: entry.url, path: pathOf(entry.url), folder: entry.folder };
			return here ? { url: here, path: pathOf(here), folder: true } : null;
		};
		const take = () => {
			const chosen = taking();
			if (chosen) close(chosen);
		};
		const draw = () => {
			const visible = shown();
			fill(
				list,
				visible.length
					? visible.map((entry) =>
							h(
								"div",
								{
									class: `a-chooser-row${entry.url === selected ? " a-chooser-on" : ""}${can(entry) ? "" : " a-chooser-off"}`,
									role: "option",
									"aria-selected": String(entry.url === selected),
									"data-url": entry.url,
									onclick: () => ((selected = entry.url), draw()),
									ondblclick: () => (entry.folder ? void open(entry.url) : can(entry) && take()),
								},
								icon(entry.folder ? Folder : File, ICON.row),
								h("span", { class: "a-chooser-name" }, entry.name),
								h("span", { class: "a-chooser-when" }, when(entry.changed)),
							),
						)
					: h("p", { class: "a-hint a-chooser-empty" }, filter.value.trim() ? "Nothing matches" : "This folder is empty"),
			);
			const chosen = taking();
			const name = chosen ? pathOf(chosen.url).replace(/[\\/]+$/, "").split(/[\\/]/).pop() || pathOf(chosen.url) : "";
			choose.textContent = chosen ? `${options.button ?? "Choose"} “${name}”` : (options.button ?? "Choose");
			choose.disabled = !chosen;
			backButton.disabled = back.length === 0;
			upButton.disabled = !here || !parentOf(here);
		};
		const open = async (url: string, remember = true) => {
			const mine = ++opening;
			try {
				const listed = (await zimmo.call("file.list", { path: url })) as { name: string; folder: boolean; changed: number }[];
				if (mine !== opening) return;
				if (remember && here && here !== url) back = [...back.slice(-50), here];
				here = url;
				entries = listed.map((one) => ({ name: one.name, url: childOf(url, one.name), folder: one.folder, changed: one.changed }));
				selected = null;
				filter.value = "";
				error.hidden = true;
				go.value = pathOf(url);
				fill(
					crumbs,
					crumbsOf(url).map((one, at, all) => [h("button", { class: "a-chooser-crumb", type: "button", "aria-current": at === all.length - 1 ? "page" : undefined, onclick: () => void open(one.url) }, one.name), at < all.length - 1 ? h("span", { class: "z-muted" }, "›") : null]),
				);
				for (const placeButton of side.querySelectorAll<HTMLElement>("[data-url]")) placeButton.setAttribute("aria-current", String(placeButton.dataset.url === url));
				try {
					localStorage.setItem(LAST, url);
				} catch {
					// a browser that keeps nothing: the chooser opens at home next time
				}
				draw();
				list.scrollTop = 0;
				queueMicrotask(() => (crumbs.scrollLeft = crumbs.scrollWidth));
			} catch (failure) {
				if (mine !== opening) return;
				error.textContent = said(failure);
				error.hidden = false;
			}
		};
		const goBack = () => {
			const previous = back.at(-1);
			if (!previous) return;
			back = back.slice(0, -1);
			void open(previous, false);
		};
		const goTo = () => {
			const url = placeOf(go.value);
			if (!url) {
				error.textContent = "Type the folder's full path on the server";
				error.hidden = false;
				return;
			}
			void open(url);
		};
		const makeFolder = async () => {
			if (!here) return;
			const name = await askWords({ title: "New folder", label: "Name", action: "Make it" });
			if (!name) return;
			try {
				const made = (await zimmo.call("file.folder", { url: childOf(here, name) })) as { url: string };
				await open(here, false);
				selected = made.url;
				draw();
			} catch (failure) {
				error.textContent = said(failure);
				error.hidden = false;
			}
		};
		const keys = (event: KeyboardEvent) => {
			const visible = shown();
			const at = visible.findIndex((entry) => entry.url === selected);
			const move = (to: number) => {
				const entry = visible[Math.max(0, Math.min(visible.length - 1, to))];
				if (!entry) return;
				selected = entry.url;
				draw();
				list.querySelector(`[data-url="${CSS.escape(entry.url)}"]`)?.scrollIntoView({ block: "nearest" });
			};
			if (event.key === "ArrowDown") move(at + 1);
			else if (event.key === "ArrowUp" && (event.metaKey || event.altKey)) here && parentOf(here) && void open(parentOf(here)!);
			else if (event.key === "ArrowUp") move(at < 0 ? visible.length - 1 : at - 1);
			else if (event.key === "ArrowRight" && visible[at]?.folder) void open(visible[at]!.url);
			else if ((event.key === "ArrowLeft" || event.key === "Backspace") && here && parentOf(here)) void open(parentOf(here)!);
			else if (event.key === "Enter") take();
			else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
				// typing a name's first letter jumps to it, as in a Finder list
				const letter = event.key.toLowerCase();
				const next = visible.findIndex((entry, index) => index > at && entry.name.toLowerCase().startsWith(letter));
				move(next >= 0 ? next : visible.findIndex((entry) => entry.name.toLowerCase().startsWith(letter)));
			} else return;
			event.preventDefault();
		};

		document.addEventListener("keydown", onEscape, true);
		document.body.append(veil);
		void (async () => {
			let start: string | null = null;
			try {
				start = localStorage.getItem(LAST);
			} catch {
				// nothing kept
			}
			// what the person opens while the places are read wins over where the chooser would start
			const before = opening;
			try {
				const found = (await zimmo.call("file.places", {})) as unknown as { home?: string | null; places: Place[]; drives: Place[] };
				const placeButton = (place: Place) => h("button", { class: "a-chooser-place", type: "button", "data-url": place.url, onclick: () => void open(place.url) }, icon(PLACE_ICONS[place.kind] ?? Folder, ICON.small), h("span", null, place.name));
				fill(side, [
					found.places.length ? [h("span", { class: "z-label a-chooser-group" }, "Places"), found.places.map(placeButton)] : null,
					found.drives.length ? [h("span", { class: "z-label a-chooser-group" }, "This server"), found.drives.map(placeButton)] : null,
				]);
				start ??= found.home ?? found.drives[0]?.url ?? null;
				if (opening !== before) return;
				if (start) await open(start, false);
				// the person went somewhere meanwhile (or typed a path): theirs stands
				if (opening !== before + (start ? 1 : 0)) return;
				// the folder last open has gone since: home instead
				if (!here && found.home) await open(found.home, false);
			} catch (failure) {
				error.textContent = said(failure);
				error.hidden = false;
			} finally {
				if (document.activeElement === document.body) list.focus();
			}
		})();
	});
}
