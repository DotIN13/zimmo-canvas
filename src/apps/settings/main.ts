// Settings (spec 3.13): the theme, the language, the deck's folder, sync, the keyboard shortcuts as
// a list to read, screen reader support, and whether agents work in a sandbox. Read with
// settings.read and changed with settings.update, one setting at a time, the moment it is set.
//
// The page is made once. What the core answers is then put into the controls that are there, so
// a switch slides to where it now is and a field being typed in is left alone.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./settings.css";

import { Accessibility, Copy, FolderSync, Keyboard, Settings2, WandSparkles } from "lucide";
import type { IconNode } from "lucide";
import { useAccent } from "../shared/accent.ts";
import { said, startApp } from "../shared/app.ts";
import { choice, fieldRow, ICON, iconButton, keys, toggle } from "../shared/controls.ts";
import { copy, fill, h, icon, type Child } from "../shared/dom.ts";
import { attempt, notice } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList } from "../shared/rows.ts";
import { shortcutsWith } from "./shortcuts.ts";

/** The settings as the core answers them. */
interface Settings {
	theme: "light" | "dark" | "system";
	language: string;
	shortcuts: Record<string, string>;
	sync: { on: boolean; server?: string | null };
	screenReader: boolean;
	agents: { sandbox: boolean };
	deck: { folder: string; name: string };
}

const accent = useAccent("settings");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;

/** Changes one part of the settings, and reads them again to show what the core kept. */
async function set(change: Record<string, unknown>): Promise<void> {
	await attempt(zimmo.call("settings.update", { set: change }));
	reading.now();
}

// ---- the controls, each made once
const theme = choice(
	[
		{ value: "light", label: "Light" },
		{ value: "dark", label: "Dark" },
		{ value: "system", label: "As the Mac" },
	],
	undefined,
	(value) => void set({ theme: value }),
	"Theme",
);
const language = h("select", { class: "z-select", "aria-label": "Language", onchange: () => void set({ language: language.value }) }, h("option", { value: "en" }, "English"));
const folders = [h("span", { class: "s-path a-mono" }), h("span", { class: "s-path a-mono" })];
const name = h("span", null);
const copyFolder = () => iconButton(Copy, "Copy the folder's path", () => void copy(folders[0]!.textContent ?? "").then((done) => notice(done ? "Path copied" : "The browser would not copy it", !done)));
const server = h("input", { class: "z-input", placeholder: "https://sync.example.com", "aria-label": "Sync server", onchange: () => void set({ sync: { server: server.value.trim() || null } }) });
const reader = [0, 1].map(() => toggle("Screen reader support", false, (next) => void set({ screenReader: next })));
const readerSays = h("span", null);
const sandbox = toggle("Agents sandbox", false, (next) => void set({ agents: { sandbox: next } }));
const sandboxSays = h("span", null);
const shortcuts = h("div", { class: "a-fields" });
const shortcutRow = (does: string, ways: string[], own: boolean) => h("div", { class: "a-field-row s-shortcut" }, h("span", { class: "a-field-name" }, does, own && h("span", { class: "z-muted" }, " (your own keys)")), h("div", { class: "a-field-value s-keys" }, ways.map((one) => keys(one))));
const general = h("div", { class: "a-fields" });

const SECTIONS: { id: string; title: string; icon: IconNode; body: Child }[] = [
	{
		id: "general",
		title: "General",
		icon: Settings2,
		body: [
			h(
				"div",
				{ class: "a-fields" },
				fieldRow("Theme", theme.element),
				fieldRow("Language", language, "Only English for now"),
				fieldRow("Deck folder", folders[0], copyFolder()),
				fieldRow("Sync", toggle("Sync this deck", false, () => undefined, true).element, "Not built yet"),
			),
			general,
			h("div", { class: "a-fields" }, fieldRow("Screen reader support", reader[0]!.element, readerSays)),
		],
	},
	{
		id: "deck",
		title: "Deck and sync",
		icon: FolderSync,
		body: [
			h("p", { class: "a-hint" }, "A deck is a folder on this Mac. Which folder is chosen when ZimmoCanvas starts, not here."),
			h(
				"div",
				{ class: "a-fields" },
				fieldRow("Name", name),
				fieldRow("Folder", folders[1], copyFolder()),
				fieldRow("Sync", toggle("Sync this deck", false, () => undefined, true).element, "Not built yet"),
				fieldRow("Server", server, "Kept for when sync is built"),
			),
		],
	},
	{ id: "shortcuts", title: "Shortcuts", icon: Keyboard, body: [h("p", { class: "a-hint" }, "A list to read: the keys cannot be changed here yet. Control stands in for Command on other keyboards."), shortcuts] },
	{
		id: "agents",
		title: "Agents",
		icon: WandSparkles,
		body: [h("p", { class: "a-hint" }, "With the sandbox on, agents work inside the deck's folder only. With it off, they can reach the files of this Mac, as you can."), h("div", { class: "a-fields" }, fieldRow("Sandbox", sandbox.element, sandboxSays))],
	},
	{
		id: "accessibility",
		title: "Accessibility",
		icon: Accessibility,
		body: [h("p", { class: "a-hint" }, "Keeps a reading copy of what is on the canvas, as an outline a screen reader can follow."), h("div", { class: "a-fields" }, fieldRow("Screen reader support", reader[1]!.element))],
	},
];

const rows = h("div", { class: "s-rows" });
const side = h("nav", { class: "a-side s-side", "aria-label": "Sections" }, rows);
const failed = h("p", { class: "a-error", hidden: true });
const sections = SECTIONS.map((section) => h("section", { class: "s-section", "data-id": section.id }, h("header", { class: "a-title" }, h("h1", null, section.title)), section.body));
const page = h("main", { class: "a-page" }, failed, sections);
root.append(h("div", { class: "a-split s-split" }, side, h("div", { class: "a-main" }, page)));

let chosen = "general";
const showRows = glideList(rows);
function showSection(id: string): void {
	chosen = id;
	showRows(
		SECTIONS.map((section) => ({ key: section.id, shown: section.title, draw: () => h("button", { class: "a-item", type: "button", onclick: () => showSection(section.id) }, icon(section.icon, ICON.row), h("span", { class: "a-item-words" }, h("b", null, section.title))) })),
		chosen,
	);
	for (const section of sections) section.dataset.on = String(section.dataset.id === chosen);
	page.scrollTop = 0;
}
showSection(chosen);

/** Puts what the core answered into the controls that are there. */
function apply(now: Settings): void {
	theme.set(now.theme);
	language.value = now.language;
	for (const folder of folders) folder.textContent = now.deck.folder;
	name.textContent = now.deck.name;
	if (document.activeElement !== server) server.value = now.sync.server ?? "";
	for (const one of reader) one.set(now.screenReader);
	readerSays.textContent = now.screenReader ? "On" : "Off";
	sandbox.set(now.agents.sandbox);
	sandboxSays.textContent = now.agents.sandbox ? "On" : "Off";
	const shown = JSON.stringify(now.shortcuts);
	if (shortcuts.dataset.shown === shown) return;
	shortcuts.dataset.shown = shown;
	const groups = shortcutsWith(now.shortcuts);
	const all = groups.flatMap((group) => group.shortcuts);
	// the three a person reaches for first sit on the first page, as the whole list sits on its own
	fill(general, ["launcher", "edit", "find"].map((id) => all.find((shortcut) => shortcut.id === id)).map((shortcut) => shortcut && shortcutRow(shortcut.does, shortcut.keys, shortcut.changed)));
	fill(shortcuts, groups.map((group) => [h("h2", { class: "z-label s-group" }, group.group), group.shortcuts.map((shortcut) => shortcutRow(shortcut.does, shortcut.keys, shortcut.changed))]));
}

const reading = whileAwake(zimmo, 4000, async () => {
	try {
		apply((await zimmo.call("settings.read", {})) as unknown as Settings);
		failed.hidden = true;
	} catch (error) {
		failed.textContent = said(error);
		failed.hidden = false;
	}
});
