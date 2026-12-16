// Settings (spec 3.13): the theme, the language, the deck's folder, sync, the keyboard shortcuts as
// a list to read, screen reader support, whether agents work in a sandbox and the folders they may
// use (3.23, folders.ts, chosen with the shared folder chooser), the accounts agents are paid by
// (3.10, accounts.ts), what is left of their plans and what agents used (3.22, usage.ts), the filesystem: folders on the server apps may open files from
// (Documents, Preview), the apps that draw on the canvas (D.16, layers.ts), and experimental features. Read with
// settings.read and changed the moment it is set: one setting with settings.update, and one entry
// of a list (the agents' sandbox, the filesystem) with sandbox.update and filesystem.update, which the
// core makes on the list as it then is. Every change answers the settings with their version, and
// only an answer newer than what is drawn is drawn (principle 9), so quick presses all stay.
//
// The page is made once. What the core answers is then put into the controls that are there, so
// a switch slides to where it now is and a field being typed in is left alone.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./settings.css";

import { Accessibility, Ban, Copy, FlaskConical, Folder, FolderPlus, FolderSync, Gauge, Keyboard, KeyRound, Layers, Settings2, Trash2, WandSparkles } from "lucide";
import type { IconNode } from "lucide";
import { useAccent } from "../shared/accent.ts";
import { chooseOnServer } from "../shared/chooser.ts";
import { pathOf } from "../shared/places.ts";
import { accountsPane } from "./accounts.ts";
import { layersPane } from "./layers.ts";
import { runtimesPane } from "./runtimes.ts";
import { enforcedWords, ordered, type Access, type Confines, type Folder as AgentFolder } from "./folders.ts";
import { said, startApp, stateText } from "../shared/app.ts";
import { button, choice, fieldRow, ICON, iconButton, keys, toggle } from "../shared/controls.ts";
import { copy, fill, h, icon, type Child } from "../shared/dom.ts";
import { attempt, notice } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList, keptRows, type KeptRow } from "../shared/rows.ts";
import { shortcutsWith } from "./shortcuts.ts";
import { syncPane } from "./sync.ts";
import { usagePane } from "./usage.ts";

/** The settings as the core answers them. */
interface Settings {
	theme: "light" | "dark" | "system";
	language: string;
	shortcuts: Record<string, string>;
	sync: { on: boolean; server?: string | null };
	screenReader: boolean;
	agents: { sandbox: { on: boolean; folders?: AgentFolder[] }; updates?: boolean };
	experimental?: { zoomCrossing?: boolean };
	/** Which apps' layers show on the canvas, by app name, where the person has said (D.16). */
	layers?: Record<string, boolean>;
	/** The accent colour every app uses ("#rrggbb"); null while each app keeps its own (3.13). */
	accent?: string | null;
	/** When no banner comes in, "HH:MM" to "HH:MM"; null for never (3.20). */
	quiet?: { from: string; to: string } | null;
	/** Folders on the server apps may open files from, as file:/// URLs (3.13, D.13). */
	filesystem?: string[];
	deck: { folder: string; name: string };
	/** One more with each change: what tells a newer answer from an older one. */
	version?: number;
}


const accent = useAccent("settings");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;

/** Draws the settings a change answered, what the core kept. */
async function drawAnswer(doing: Promise<unknown>): Promise<void> {
	let answer: unknown;
	const done = await attempt(doing.then((now) => void (answer = now)));
	if (done && answer && typeof answer === "object") apply(answer as Settings);
}
/** Changes one part of the settings. */
async function set(change: Record<string, unknown>): Promise<void> {
	await drawAnswer(zimmo.call("settings.update", { set: change }));
}
/** Adds one folder to the agents' list, changes its access, or (no access) takes it out. */
const setFolder = (path: string, access?: Access) => drawAnswer(zimmo.call("sandbox.update", access ? { path, access } : { path }));
/** Adds one folder to the filesystem, or takes it out. */
const setPlace = (url: string, remove = false) => drawAnswer(zimmo.call("filesystem.update", { url, remove }));

// ---- the controls, each made once
const theme = choice(
	[
		{ value: "light", label: "Light" },
		{ value: "dark", label: "Dark" },
		{ value: "system", label: "System" },
	],
	undefined,
	(value) => void set({ theme: value }),
	"Theme",
);
// The accent colour: each app's own, one of a few, or any colour picked (3.13)
const ACCENTS: { color: string; name: string }[] = [
	{ color: "#2563eb", name: "Blue" },
	{ color: "#7c5cf5", name: "Purple" },
	{ color: "#db2777", name: "Pink" },
	{ color: "#e0483e", name: "Red" },
	{ color: "#e59a0c", name: "Orange" },
	{ color: "#17a673", name: "Green" },
	{ color: "#0891b2", name: "Teal" },
	{ color: "#64748b", name: "Graphite" },
];
const swatch = (color: string | null, name: string) =>
	h("button", { class: "s-swatch", type: "button", title: name, "aria-label": name, "aria-pressed": "false", "data-color": color ?? "", style: color ? `--s-color:${color}` : "", onclick: () => void set({ accent: color }) });
const pickedColor = h("input", { class: "s-swatch-input", type: "color", value: "#2563eb", "aria-label": "Any colour", onchange: () => void set({ accent: pickedColor.value.toLowerCase() }) });
const pickedSwatch = h("label", { class: "s-swatch s-swatch-any", title: "Any colour", "aria-pressed": "false" }, pickedColor);
const accents = h("div", { class: "s-swatches", role: "group", "aria-label": "Accent colour" }, swatch(null, "Each app's own"), ACCENTS.map((one) => swatch(one.color, one.name)), pickedSwatch);
function showAccent(now: string | null): void {
	const known = ACCENTS.find((one) => one.color === now);
	for (const button of accents.querySelectorAll<HTMLButtonElement>("button.s-swatch")) button.setAttribute("aria-pressed", String((button.dataset.color || null) === now));
	pickedSwatch.setAttribute("aria-pressed", String(!!now && !known));
	if (now && !known) {
		pickedColor.value = now;
		pickedSwatch.style.setProperty("--s-color", now);
	} else pickedSwatch.style.removeProperty("--s-color");
}
const language = h("select", { class: "z-select", "aria-label": "Language", onchange: () => void set({ language: language.value }) }, h("option", { value: "en" }, "English"));
const folders = [h("span", { class: "s-path a-mono" }), h("span", { class: "s-path a-mono" })];
const name = h("span", null);
const copyFolder = () => iconButton(Copy, "Copy the folder's path", () => void copy(folders[0]!.textContent ?? "").then((done) => notice(done ? "Path copied" : "The browser would not copy it", !done)));
/** Sync with the cloud (B.7), read while its section shows. */
const sync = syncPane(zimmo);
const reader = [0, 1].map(() => toggle("Screen reader support", false, (next) => void set({ screenReader: next })));
const sandbox = toggle("Agents sandbox", false, (next) => void set({ agents: { sandbox: { on: next } } }));
// ---- the folders a sandboxed agent may use (3.23): the deck and the temporary folders always, then the list
const enforced = h("p", { class: "s-enforced" });
const folderList = h("div", { class: "a-fields s-folders" });
const sandboxed = h(
	"div",
	{ class: "s-sandboxed", hidden: true },
	enforced,
	h("h2", { class: "z-label s-group" }, "Folders agents can use"),
	folderList,
	h(
		"div",
		{ class: "s-folder-add" },
		button("Add folder…", () => void addFolder(), { icon: FolderPlus, small: true }),
		button("Block path…", () => void blockPath(), { icon: Ban, small: true }),
	),
);
async function addFolder(): Promise<void> {
	const chosen = await chooseOnServer(zimmo, { pick: "folder", title: "Add a folder for agents", lead: "Agents can read what is in it; you choose whether they may write" });
	if (chosen) await setFolder(chosen.path, "read");
}
async function blockPath(): Promise<void> {
	const chosen = await chooseOnServer(zimmo, { pick: "any", title: "Block a path for agents", lead: "Agents never read or write it, even inside a folder they may use", button: "Block" });
	if (chosen) await setFolder(chosen.path, "block");
}
/** A folder that is always open, and what is said of it. */
interface FixedFolder {
	path: string;
	says: string;
}
const fixedRow = ({ path, says }: FixedFolder) => h("div", { class: "s-folder" }, icon(Folder, ICON.row), h("span", { class: "s-folder-path a-mono", title: path }, path), h("span", { class: "s-folder-says" }, says), h("span"));
function folderRow(folder: AgentFolder): KeptRow<AgentFolder> {
	const remove = iconButton(Trash2, `Take ${folder.path} out of the list`, () => void setFolder(folder.path));
	if (folder.access === "block") {
		return { element: h("div", { class: "s-folder s-folder-blocked" }, icon(Ban, ICON.row), h("span", { class: "s-folder-path a-mono", title: folder.path }, folder.path), h("span", { class: "s-folder-says" }, "Blocked"), remove) };
	}
	const access = choice<Access>(
		[
			{ value: "read", label: "Read only" },
			{ value: "write", label: "Read and write" },
		],
		folder.access,
		(next) => void setFolder(folder.path, next),
		`What agents may do in ${folder.path}`,
	);
	return { element: h("div", { class: "s-folder" }, icon(Folder, ICON.row), h("span", { class: "s-folder-path a-mono", title: folder.path }, folder.path), access.element, remove), show: (now) => access.set(now.access) };
}
const drawFolders = keptRows<AgentFolder | FixedFolder>(
	folderList,
	(one) => ("says" in one ? `always ${one.path}` : `${one.access === "block" ? "blocked" : "open"} ${one.path}`),
	(one) => ("says" in one ? { element: fixedRow(one) } : folderRow(one)),
);
function showFolders(now: Settings): void {
	const next = (now.agents.sandbox?.folders ?? []).filter((one) => one && typeof one.path === "string");
	const on = now.agents.sandbox?.on === true;
	sandboxed.hidden = !on;
	drawFolders([{ path: now.deck.folder, says: "The deck, always read and write" }, { path: "Temporary folders", says: "The system's, always read and write" }, ...ordered(next)]);
}
/** What this server's runtime says it can enforce, read once the section is shown. */
async function readEnforced(): Promise<void> {
	try {
		const runtimes = (await zimmo.call("runtime.list", {})) as unknown as { runtime: string; can?: { sandbox?: Confines } }[];
		const shown = enforcedWords(runtimes.find((one) => one.runtime === "claude")?.can?.sandbox);
		enforced.textContent = shown.words;
		enforced.dataset.tone = shown.tone;
	} catch (failure) {
		enforced.textContent = said(failure);
		enforced.dataset.tone = "bad";
	}
}
void readEnforced();
// the runtimes agents run on, and whether ZimmoCanvas keeps the ones it installs up to date (E.2)
const runtimes = runtimesPane(zimmo, set);
void runtimes.read();
// Quiet hours (3.20): when no banner comes in; the bell still counts
const quietFrom = h("input", { class: "z-input s-time", type: "time", value: "22:00", "aria-label": "Quiet from", onchange: () => void setQuiet() });
const quietTo = h("input", { class: "z-input s-time", type: "time", value: "08:00", "aria-label": "Quiet until", onchange: () => void setQuiet() });
const quiet = toggle("Quiet hours", false, (next) => void setQuiet(next));
const quietTimes = h("span", { class: "s-times" }, quietFrom, h("span", { class: "z-muted" }, "to"), quietTo);
function setQuiet(turned?: boolean): Promise<void> {
	const on = turned ?? quiet.element.getAttribute("aria-checked") === "true";
	return set({ quiet: on ? { from: quietFrom.value || "22:00", to: quietTo.value || "08:00" } : null });
}
const zoomCrossing = toggle("Zoom into and out of canvases", false, (next) => void set({ experimental: { zoomCrossing: next } }));
const shortcuts = h("div", { class: "a-fields" });
const placeList = h("div", { class: "a-fields s-places" });
/** The filesystem's folders, or with none the words that say so, under the empty name. */
const drawPlaces = keptRows<string>(placeList, (place) => place, (place) => ({
	element: place ? fieldRow(pathOf(place), iconButton(Trash2, "Take this folder out of the filesystem", () => void setPlace(place, true))) : h("p", { class: "a-hint" }, "No folders added"),
}));
/** Adds a folder to the filesystem, chosen in the folder chooser (3.13, 3.23). */
async function addPlace(): Promise<void> {
	const chosen = await chooseOnServer(zimmo, { pick: "folder", title: "Add a folder to the filesystem", lead: "Documents and Preview can open its files, shown beside the deck's" });
	if (chosen) await setPlace(chosen.url);
}
const shortcutRow = (does: string, ways: string[], own: boolean) => h("div", { class: "a-field-row s-shortcut" }, h("span", { class: "a-field-name" }, does, own && h("span", { class: "z-muted" }, " (your own keys)")), h("div", { class: "a-field-value s-keys" }, ways.map((one) => keys(one))));
const general = h("div", { class: "a-fields" });
const usage = usagePane(zimmo);
const accounts = accountsPane(zimmo);
const layers = layersPane(zimmo, set);

const SECTIONS: { id: string; title: string; icon: IconNode; body: Child; aside?: HTMLElement }[] = [
	{
		id: "general",
		title: "General",
		icon: Settings2,
		body: [
			h(
				"div",
				{ class: "a-fields" },
				fieldRow("Theme", theme.element),
				fieldRow("Accent colour", accents),
				fieldRow("Quiet hours", h("span", { class: "s-quiet" }, quiet.element, quietTimes)),
				fieldRow("Language", language),
				fieldRow("Deck folder", folders[0], copyFolder()),
				fieldRow("Sync", toggle("Sync this deck", false, () => undefined, true).element),
			),
			general,
			h("div", { class: "a-fields" }, fieldRow("Screen reader support", reader[0]!.element)),
		],
	},
	{
		id: "deck",
		title: "Deck and sync",
		icon: FolderSync,
		body: [
			h("p", { class: "a-hint" }, "The deck folder is chosen when ZimmoCanvas starts."),
			h(
				"div",
				{ class: "a-fields" },
				fieldRow("Name", name),
				fieldRow("Folder", folders[1], copyFolder()),
			),
			h("h2", { class: "z-label s-group" }, "Sync"),
			sync.element,
		],
	},
	{ id: "shortcuts", title: "Shortcuts", icon: Keyboard, body: [h("p", { class: "a-hint" }, "On Windows and Linux, use Ctrl instead of Command."), shortcuts] },
	{
		id: "agents",
		title: "Agents",
		icon: WandSparkles,
		body: [h("p", { class: "a-hint" }, "When on, agents can only use the deck, temporary folders and the folders you add."), h("div", { class: "a-fields" }, fieldRow("Sandbox", sandbox.element)), sandboxed, runtimes.element],
	},
	{ id: "accounts", title: "Accounts", icon: KeyRound, body: [accounts.element] },
	{
		id: "usage",
		title: "Usage",
		icon: Gauge,
		body: [usage.element],
		aside: usage.aside,
	},
	{
		id: "layers",
		title: "On the canvas",
		icon: Layers,
		body: [h("p", { class: "a-hint" }, "Apps that draw in front of the canvas and its windows, like the agents' faces. Each shows only what it draws, and the canvas round it works as always."), layers.element],
	},
	{
		id: "filesystem",
		title: "Filesystem",
		icon: Folder,
		body: [
			h("p", { class: "a-hint" }, "Folders on the server that Documents and Preview can open, shown beside the deck. Files are edited where they are. Agents get no access from this; that is the agents' sandbox."),
			placeList,
			h("div", { class: "s-place-add" }, button("Add folder…", () => void addPlace(), { icon: FolderPlus, small: true })),
		],
	},
	{
		id: "experimental",
		title: "Experimental",
		icon: FlaskConical,
		body: [
			h("div", { class: "a-fields" }, fieldRow("Zoom into and out of canvases", zoomCrossing.element)),
			h("p", { class: "a-hint" }, "Zoom into a tile on Home to open its canvas, and zoom out of a canvas to return Home."),
		],
	},
	{
		id: "accessibility",
		title: "Accessibility",
		icon: Accessibility,
		body: [h("p", { class: "a-hint" }, "Provides a text outline of the canvas for screen readers."), h("div", { class: "a-fields" }, fieldRow("Screen reader support", reader[1]!.element))],
	},
];

const rows = h("div", { class: "s-rows" });
const side = h("nav", { class: "a-side s-side", "aria-label": "Sections" }, rows);
const failed = h("p", { class: "a-error", hidden: true });
const sections = SECTIONS.map((section) => h("section", { class: "s-section", "data-id": section.id }, h("header", { class: "a-title" }, h("h1", null, section.title), section.aside), section.body));
const page = h("main", { class: "a-page" }, failed, sections);
root.append(h("div", { class: "a-split s-split" }, side, h("div", { class: "a-main" }, page)));

/** With no room for the list, the sections stand under one another and all of them show. */
const narrow = () => !side.offsetParent;
/** Brings the sections that read more than the settings up to date, those that show. */
async function readShown(): Promise<void> {
	const reads: Record<string, { read(): Promise<void> }> = { deck: sync, accounts, usage, layers };
	for (const [id, section] of Object.entries(reads)) if (narrow() || chosen === id) await section.read();
}
/** The section the window was opened on (state "view"), else General. */
const asked = () => (SECTIONS.some((section) => section.id === stateText(zimmo, "view")) ? stateText(zimmo, "view") : "");
let chosen = asked() || "general";
const showRows = glideList(rows);
function showSection(id: string): void {
	chosen = id;
	showRows(
		SECTIONS.map((section) => ({ key: section.id, shown: section.title, draw: () => h("button", { class: "a-item", type: "button", onclick: () => showSection(section.id) }, icon(section.icon, ICON.row), h("span", { class: "a-item-words" }, h("b", null, section.title))) })),
		chosen,
	);
	for (const section of sections) section.dataset.on = String(section.dataset.id === chosen);
	page.scrollTop = 0;
	// the one asked for is gone to, by this page's own scroll: scrollIntoView would move the canvas page round the window too
	const gone = sections.find((section) => section.dataset.id === id);
	if (narrow() && id !== "general" && gone) page.scrollTop += gone.getBoundingClientRect().top - page.getBoundingClientRect().top - 16;
	void readShown();
}
showSection(chosen);
zimmo.on("state", () => {
	const wanted = asked();
	if (wanted && wanted !== chosen) showSection(wanted);
});

/** The version of the settings drawn: an answer older than it is never drawn over it. */
let shownVersion = -1;

/** Puts what the core answered into the controls that are there, unless something newer is drawn. */
function apply(now: Settings): void {
	const version = now.version ?? 0;
	if (version < shownVersion) return;
	shownVersion = version;
	theme.set(now.theme);
	showAccent(now.accent ?? null);
	quiet.set(!!now.quiet);
	quietTimes.hidden = !now.quiet;
	if (now.quiet) {
		if (document.activeElement !== quietFrom) quietFrom.value = now.quiet.from;
		if (document.activeElement !== quietTo) quietTo.value = now.quiet.to;
	}
	language.value = now.language;
	for (const folder of folders) folder.textContent = now.deck.folder;
	name.textContent = now.deck.name;
	for (const one of reader) one.set(now.screenReader);
	sandbox.set(now.agents.sandbox?.on === true);
	showFolders(now);
	runtimes.show(now.agents.updates !== false);
	const nextPlaces = (now.filesystem ?? []).filter((place) => typeof place === "string");
	drawPlaces(nextPlaces.length ? nextPlaces : [""]);
	const crossing = now.experimental?.zoomCrossing === true;
	zoomCrossing.set(crossing);
	layers.show(now.layers);
	const shown = JSON.stringify(now.shortcuts);
	if (shortcuts.dataset.shown === shown) return;
	shortcuts.dataset.shown = shown;
	const groups = shortcutsWith(now.shortcuts);
	const all = groups.flatMap((group) => group.shortcuts);
	// the three a person reaches for first sit on the first page, as the whole list sits on its own
	fill(general, ["launcher", "edit", "find"].map((id) => all.find((shortcut) => shortcut.id === id)).map((shortcut) => shortcut && shortcutRow(shortcut.does, shortcut.keys, shortcut.changed)));
	fill(shortcuts, groups.map((group) => [h("h2", { class: "z-label s-group" }, group.group), group.shortcuts.map((shortcut) => shortcutRow(shortcut.does, shortcut.keys, shortcut.changed))]));
}

// read again every few seconds while awake, for changes made elsewhere (another window, an agent's app)
whileAwake(zimmo, 4000, async () => {
	try {
		apply((await zimmo.call("settings.read", {})) as unknown as Settings);
		failed.hidden = true;
		await readShown();
	} catch (error) {
		failed.textContent = said(error);
		failed.hidden = false;
	}
});
