// Documents (spec 3.18, D.11): markdown files listed on one side (the deck's assets, and each folder
// on the server the person added in Settings), and one of them open on the other, written as it
// reads (editor/): the marks of the piece the caret is in show while it is there and fold away when
// it leaves; pictures, equations and tables stay drawn. A switch shows the whole file as plain
// markdown. Renamed with file.move, moved to the trash with file.remove.
//
// The file is the truth, and there is no Save. The text is one Loro history the core shares with
// every window of the document (shared-text.ts): what is typed goes into the page's replica at once
// and is sent with document.sync within a moment, and the core writes the file from the merged
// text, so two windows typing at once merge. Each sync, and one every 400 ms, brings back what this
// window is missing: another window's typing merges in quietly; a write from outside (an agent's,
// another program's) lands as edits to review in place, tinted and named for who made it
// (outside.ts). Settling an agent's edit tells it (document.settle). An agent reads the open
// document's title, path, outline, selection and waiting edits, and can go to a heading or find
// (zimmo.expose, D.6).
//
// A file opened changed since it was last seen comes in as edits to review too. A file over 8 MB or
// not text is not opened, and says why; one that cannot be written opens read only; one taken away
// while open says it is gone and offers to write it again where it was. One sidebar holds the files,
// the outline and the versions, as three tabs (panel.ts); Command F finds and replaces in the page,
// in a bar drawn in the app's own kit (find.ts). There is no chat here: an agent is spoken to in its
// own, which is about the window in front, and knows the document by what is exposed.
//
// A document is always Documents opened on its file (#app/documents?open=…, D.10); the app's own
// window is the list. Picking a file in the list opens it where the list is, as Preview's library
// does (openHere in shared/app.ts): the window or the canvas item becomes Documents opened on that
// file, the list kept open beside it. A file dropped on a canvas or followed from a link opens with
// the sidebar folded. Renaming the open file moves the page to the new name; trashing it goes back
// to the list.
//
// The sidebar folds away to give the page the whole window: a button at the start of the document's
// top row, or Command \, and it slides back the same way. Folded is kept in the instance's own
// state. With no document open the list always shows: it is the only thing there to use. The list
// is as wide as it is dragged, by
// the divider at its edge, kept in the app's state too; a double press puts its width back.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./documents.css";

import { ArrowLeft, ChevronDown, ChevronUp, Ellipsis, FileText, Folder, NotebookPen, PanelLeft, PenLine, Plus, Search, Trash2 } from "lucide";
import { useAccent } from "../shared/accent.ts";
import { fileUrl, openHere, said, startApp, stateText } from "../shared/app.ts";
import { button, choice, ICON, iconButton } from "../shared/controls.ts";
import { divider } from "../shared/divider.ts";
import { fill, h, icon, part, type Child } from "../shared/dom.ts";
import { withMenu } from "../shared/menu.ts";
import { askFirst, askWords, attempt, notice } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList } from "../shared/rows.ts";
import { ago } from "../shared/time.ts";
import { size } from "../shared/values.ts";
import { crumbs, fileName, freeName, isMarkdown, join, lastPart, parent, placeName, renamed, rootOf, shown as shownEntries, TOP, type Entry } from "./files.ts";
import { createEditor, type DocumentEditor } from "./editor/editor.js";
import { outsideEdits } from "./outside.ts";
import { findPanel } from "./find.ts";
import { createPanel, headings, type Tab } from "./panel.ts";
import { loroReady, SharedText } from "./shared-text.ts";

const accent = useAccent("documents");
const zimmo = await startApp();
accent(zimmo);
/** The file this page was opened on, as a path the list uses ("assets/…" or a file:/// URL); null for the app's own window. */
const openedOn: string | null = (() => {
	const open = zimmo.instance?.open ?? null;
	if (!open) return null;
	return open.startsWith("#asset/") ? `assets/${decodeURIComponent(open.slice("#asset/".length))}` : open;
})();
const root = document.getElementById("app")!;

// ---- the places, and one folder of one of them at a time

let folder = TOP;
let entries: Entry[] = [];
let listFailure = "";
/** The folders on the server the person added in Settings (3.13), as file:/// URLs. */
let places: string[] = [];
const roots = () => [TOP, ...places];

async function readPlaces(): Promise<void> {
	const settings = (await zimmo.call("settings.read", {}).catch(() => ({}))) as { filesystem?: unknown };
	const next = Array.isArray(settings.filesystem) ? settings.filesystem.filter((place): place is string => typeof place === "string" && place.startsWith("file:///")) : [];
	if (next.join("\n") === places.join("\n")) return;
	places = next;
	if (!roots().includes(rootOf(folder, roots()))) folder = TOP;
	drawPlaces();
}

const placesRow = h("div", { class: "d-places", role: "tablist", "aria-label": "Places" });
function drawPlaces(): void {
	placesRow.hidden = places.length === 0;
	const here = rootOf(folder, roots());
	fill(
		placesRow,
		roots().map((place) => h("button", { type: "button", role: "tab", "aria-selected": String(place === here), title: place === TOP ? "The deck's assets" : decodeURIComponent(place.replace(/^file:\/\//, "")), onclick: () => void go(place) }, placeName(place))),
	);
}

// the sidebar's three views: the files, the outline, the versions; the one shown is the app's own state
type SideTab = "files" | Tab;
const panel = createPanel({
	zimmo,
	url: () => open?.path ?? null,
	text: () => open?.page.text() ?? "",
	readOnly: () => !!open?.readOnly,
	who: whoIs,
	place: (at) => {
		open?.page.place(at);
		open?.page.focus();
	},
	restore: (content) => open?.page.restore(content),
});
const sideTabOf = (): SideTab => (stateText(zimmo, "sideTab") === "outline" ? "outline" : stateText(zimmo, "sideTab") === "versions" ? "versions" : "files");
let sideTab: SideTab = sideTabOf();
const sideTabs = choice<SideTab>(
	[
		{ value: "files", label: "Files" },
		{ value: "outline", label: "Outline" },
		{ value: "versions", label: "Versions" },
	],
	sideTab,
	(value) => {
		showSideTab(value);
		void zimmo.state.set("sideTab", value === "files" ? "" : value);
	},
	"What the sidebar shows",
);
function showSideTab(tab: SideTab): void {
	sideTab = tab;
	sideTabs.set(tab);
	filesView.hidden = tab !== "files";
	panel.show(tab === "files" ? null : tab);
}

const steps = h("div", { class: "d-crumbs" });
const rows = h("div", { class: "d-rows" });
const nothing = h("p", { class: "a-hint", style: "padding:8px", hidden: true }, "No documents here yet. Give one a title below to start it.");
const newTitle = h("input", { class: "z-input", placeholder: "A title for a new document", "aria-label": "A title for a new document", required: true });
const filesView = h(
	"div",
	{ class: "d-files" },
	placesRow,
	steps,
	rows,
	nothing,
	h(
		"div",
		{ class: "a-side-foot" },
		h(
			"form",
			{ class: "d-new", onsubmit: (event: SubmitEvent) => {
				event.preventDefault();
				if (newTitle.value.trim()) void newFile(newTitle.value.trim());
			} },
			newTitle,
			button("New", null, { icon: Plus, small: true, type: "submit", title: "Start a new document here" }),
		),
		h("p", { class: "d-says" }, "Markdown files. Add folders on the server in Settings, under Filesystem."),
	),
);
const side = h("nav", { class: "a-side d-side", "aria-label": "Documents" }, h("div", { class: "d-side-tabs" }, sideTabs.element), filesView, panel.element);
const main = h("div", { class: "a-main" });

/** A width kept in the app's state, as a number within its bounds. */
const kept = (key: string, otherwise: number, min: number, max: number) => {
	const value = zimmo.state.get(key);
	return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : otherwise;
};
const SIDE = { reset: 240, min: 180, max: 480 };
let sideWidth = kept("sideWidth", SIDE.reset, SIDE.min, SIDE.max);
const sideDivider = divider({
	label: "Width of the list of files",
	value: () => sideWidth,
	...SIDE,
	change: (next, done) => {
		sideWidth = next;
		split.style.setProperty("--d-side", `${next}px`);
		if (done) void zimmo.state.set("sideWidth", Math.round(next));
	},
});
const split = h("div", { class: "a-split d-split", "data-show": "side", "data-side": "open", style: `--d-side:${sideWidth}px` }, side, sideDivider, main);
root.append(split);

const showRows = glideList(rows);
const drawSteps = part(steps, (shown: { folder: string; failure: string; places: string }): Child => [
	crumbs(shown.folder, roots()).map((crumb, index) => [index > 0 && h("span", { class: "z-faint" }, "/"), h("button", { type: "button", onclick: () => void go(crumb.path) }, crumb.name)]),
	shown.failure && h("p", { class: "a-error" }, shown.failure),
]);

async function go(path: string): Promise<void> {
	folder = path;
	drawPlaces();
	await list();
}

async function list(): Promise<void> {
	try {
		entries = shownEntries(await zimmo.call("file.list", { path: folder }));
		listFailure = "";
	} catch (error) {
		entries = [];
		listFailure = said(error);
	}
	draw();
}

async function newFile(title: string): Promise<void> {
	const path = join(folder, freeName(fileName(title), entries.map((entry) => entry.name)));
	if (!(await attempt(zimmo.call("file.write", { url: path, content: `# ${title}\n\n` })))) return;
	newTitle.value = "";
	await list();
	await pick(path);
}

// ---- who wrote: agents by their own name and colour

interface Who {
	kind?: string;
	id?: string;
}
let agents = new Map<string, { name: string; color: string }>();
async function readAgents(): Promise<void> {
	const all = (await zimmo.call("agent.list", {}).catch(() => [])) as { id: string; name: string; face?: { color?: string } }[];
	agents = new Map(all.map((agent) => [agent.id, { name: agent.name, color: agent.face?.color ?? "#7c3aed" }]));
}
/** Whether a caller is the person: directly, or through an app or a card they use (another Documents window). */
const isPerson = (caller: Who | undefined) => caller?.kind === "person" || caller?.kind === "app" || caller?.kind === "card";
/** Who a caller is, in a word or two. */
function whoIs(caller: Who | undefined): string {
	if (!caller || caller.kind === "file") return "Another program";
	if (isPerson(caller)) return "You";
	if (caller.kind === "agent") return agents.get(caller.id ?? "")?.name ?? "An agent";
	if (caller.kind === "core") return "ZimmoCanvas";
	return "Another program";
}
/** The writer an edit is named for on the page: an agent's id once the page knows its name and colour, else outside. */
async function writerKey(page: DocumentEditor, by: Who | undefined): Promise<string> {
	if (by?.kind !== "agent" || !by.id) return "outside";
	if (!agents.has(by.id)) await readAgents();
	const agent = agents.get(by.id);
	if (!agent) return "outside";
	page.setCaller(by.id, agent);
	return by.id;
}

// ---- the document that is open: the page, saved by itself

interface Open {
	/** Its URL as listed: a deck path or a file:/// URL. */
	path: string;
	/** The text as the core shares it with every window of it (D.11): what is typed goes in, what others typed comes out. */
	shared: SharedText;
	readOnly: boolean;
	/** The file was taken away while it was open. */
	gone: boolean;
	/** The page itself. */
	page: DocumentEditor;
}
let open: Open | undefined;
type Mode = "formatted" | "plain";
let mode: Mode = stateText(zimmo, "mode") === "plain" ? "plain" : "formatted";

/** Where a picture's address points: a web address as it is, a path against the document's folder. */
const pictureAddress = (src: string): string => {
	if (/^(https?:|data:image\/|blob:)/i.test(src) || src.startsWith("/")) return src;
	if (!open) return src;
	if (open.path.startsWith("file://")) {
		const resolved = new URL(src, `${parent(open.path, roots())}/`);
		return `/outside?path=${encodeURIComponent(decodeURIComponent(resolved.pathname))}`;
	}
	const resolved = new URL(src, `http://deck/${parent(open.path, roots())}/`);
	return resolved.pathname + resolved.search;
};

const pageHolder = h("div", { class: "d-page" });
const named = h("h1", null);
const path = h("span", { class: "d-path a-mono" });
const readOnlyChip = h("span", { class: "d-chip", hidden: true, title: "This file cannot be written: it opens to read" }, "Read only");
/** How saving stands, in a word: the file is the truth and there is no Save button (3.18). */
const saving = h("span", { class: "d-saving", role: "status" });
const modes = choice(
	[
		{ value: "formatted", label: "Formatted" },
		{ value: "plain", label: "Markdown" },
	],
	mode,
	(value) => {
		mode = value as Mode;
		void zimmo.state.set("mode", mode === "plain" ? "plain" : "");
		open?.page.setMode(mode);
		open?.page.focus();
	},
	"How the page shows",
);
const more = withMenu(
	iconButton(Ellipsis, "Rename or delete this document", () => undefined),
	() => [
		{ label: "Rename", icon: PenLine, press: () => void rename() },
		{ label: "Move to the trash", icon: Trash2, press: () => void remove() },
	],
	"This document",
);
/** Whether the list of files is folded away: the app's own state, shared by its windows, and shown at once when this window changes it. */
// Opened on a file, the sidebar is that instance's own: folded for a file dropped or linked, open
// for one picked from the list, which says so before it opens (pick). The app's own window is the list.
const foldedOf = (): boolean => openedOn !== null && zimmo.instance.state.get("side") !== "open";
let folded = foldedOf();
function toggleSide(): void {
	if (!open) return;
	folded = !folded;
	if (openedOn !== null) void zimmo.instance.state.set("side", folded ? "folded" : "open");
	drawSide();
}
const sideButton = iconButton(PanelLeft, "Hide the list of files (Command \\)", () => toggleSide(), { className: "d-side-button" });
function drawSide(): void {
	const hide = !!open && folded;
	split.dataset.side = hide ? "folded" : "open";
	side.inert = hide;
	const says = hide ? "Show the list of files (Command \\)" : "Hide the list of files (Command \\)";
	sideButton.title = says;
	sideButton.setAttribute("aria-label", says);
	sideButton.setAttribute("aria-pressed", String(!hide));
}

const findButton = iconButton(Search, "Find in this document (Command F)", () => open?.page.find());
const bar = h("header", { class: "a-top d-top" }, iconButton(ArrowLeft, "Back to the files", () => void (split.dataset.show = "side"), { className: "a-back" }), sideButton, named, path, readOnlyChip, saving, h("span", { class: "z-space" }), modes.element, findButton, more);

// edits waiting to be reviewed: a count, a step through them, and all of them at once
const reviewCount = h("span", { class: "d-review-count" });
const reviewBar = h(
	"div",
	{ class: "d-review", hidden: true, role: "region", "aria-label": "Edits to review" },
	reviewCount,
	iconButton(ChevronUp, "The edit before (Option [)", () => void open?.page.step(-1)),
	iconButton(ChevronDown, "The next edit (Option ])", () => void open?.page.step(1)),
	h("span", { class: "z-space" }),
	button("Accept all", () => open?.page.all(true), { small: true, primary: true }),
	button("Reject all", () => open?.page.all(false), { small: true }),
);
function drawReview(): void {
	const edits = open?.page.edits() ?? [];
	reviewBar.hidden = edits.length === 0;
	const by = [...new Set(edits.map((edit) => (edit.caller === "outside" ? "another program" : (agents.get(edit.caller)?.name ?? "an agent"))))];
	reviewCount.textContent = `${edits.length === 1 ? "1 edit" : `${edits.length} edits`} from ${by.join(" and ")} to review`;
}
// a file taken away while it was open: said, with a way to write it again where it was
const goneBar = h("div", { class: "d-gone", hidden: true, role: "alert" }, h("span", { class: "d-gone-words" }), button("Write it again there", () => void writeAgain(), { small: true, primary: true }));
const body = h("div", { class: "d-body" }, pageHolder);
const empty = h("div", { class: "a-empty" }, h("span", { class: "a-mark" }, icon(NotebookPen, 22)), h("b", null, "No document open"), "Choose a markdown file in the list, or give a new one a title there to start it.");
/** A file that could not be opened, and why: too large, not text, gone. */
const cannot = (name: string, why: string) => h("div", { class: "a-empty d-cannot" }, h("span", { class: "a-mark" }, icon(FileText, 22)), h("b", null, `${name} is not open`), why);

// ---- one text shared by every window of it: what is typed is sent at once, what others typed comes back

let syncing: Promise<void> | null = null;
let again = false;
let syncSoon: ReturnType<typeof setTimeout> | undefined;
let failed = "";
/** Typed and not yet in the core. */
const unsent = () => !!open && open.shared.unsent();

function drawSaving(): void {
	if (!open) return;
	saving.hidden = open.readOnly;
	if (failed) {
		saving.textContent = "Not saved";
		saving.title = failed;
		saving.dataset.kind = "error";
	} else if (syncing || unsent()) {
		saving.textContent = "Saving";
		saving.title = "";
		saving.dataset.kind = "busy";
	} else {
		saving.textContent = "Saved";
		saving.title = "Every change is written to the file as you type, and shared with every window of it";
		saving.dataset.kind = "";
	}
}

/** Sends what was typed, at once or in a moment, and takes what others typed. */
function sendSoon(wait = 40): void {
	clearTimeout(syncSoon);
	syncSoon = setTimeout(() => void sync(), wait);
	drawSaving();
}

/** One exchange with the core: the typing it has not got, and the pieces this window has not got. One at a time. */
async function sync(): Promise<void> {
	if (syncing) {
		again = true;
		return syncing;
	}
	const target = open;
	if (!target) return;
	const out = target.shared.outgoing();
	syncing = (async () => {
		try {
			const answer = (await zimmo.call("document.sync", { url: target.path, update: out.update, version: out.version })) as { pieces: { update: string; by: Who | null }[]; readOnly: boolean; gone: boolean };
			out.mark();
			failed = "";
			if (open !== target) return;
			for (const piece of answer.pieces) {
				const { before, after } = target.shared.take(piece.update);
				if (before === after) continue;
				// what the page shows is what the replica held before this piece: it changes the same way
				if (piece.by && !isPerson(piece.by)) target.page.land(outsideEdits(before, after), await writerKey(target.page, piece.by));
				else target.page.replace(after);
			}
			drawStates(target, answer.readOnly, answer.gone);
			if (answer.pieces.length && panel.tab()) panel.refresh();
		} catch (error) {
			failed = said(error);
		}
	})();
	drawSaving();
	await syncing;
	syncing = null;
	drawSaving();
	if (again || (open === target && unsent() && !failed)) {
		again = false;
		sendSoon(0);
	}
}

/** Read only and gone, as the core sees the file now. */
function drawStates(target: Open, readOnly: boolean, gone: boolean): void {
	if (readOnly !== target.readOnly) {
		target.readOnly = readOnly;
		target.page.setReadOnly(readOnly);
		readOnlyChip.hidden = !readOnly;
	}
	if (gone !== target.gone) {
		target.gone = gone;
		goneBar.hidden = !gone;
		goneBar.querySelector(".d-gone-words")!.textContent = `${lastPart(target.path)} is gone. It was in ${parent(target.path, roots())}.`;
	}
}

/** The file was gone: what the page has is written where it was. */
async function writeAgain(): Promise<void> {
	if (!open) return;
	await sync();
	if (!(await attempt(zimmo.call("document.write", { url: open.path, content: open.shared.value }), "Written again"))) return;
	open.gone = false;
	goneBar.hidden = true;
	await list();
}

// ---- what an agent can read of the open document, and do in it (D.6)

const exposure = zimmo.expose({ title: "Documents" });
let exposeSoon: ReturnType<typeof setTimeout> | undefined;
function exposeOpen(): void {
	if (!open) return void zimmo.expose({ title: "Documents" });
	const target = open;
	zimmo.expose({
		title: lastPart(target.path),
		computed: () => {
			const view = target.page.view;
			const { from, to } = view.state.selection.main;
			return {
				path: target.path,
				outline: headings(target.page.text()).map((heading) => ({ level: heading.level, text: heading.text })),
				selected: view.state.sliceDoc(from, Math.min(to, from + 4000)),
				waiting: target.page.edits().length,
				readOnly: target.readOnly,
				words: target.page.text().split(/\s+/).filter(Boolean).length,
			};
		},
		controls: {
			go_to: {
				label: "Go to a heading",
				args: { heading: { type: "text", label: "The heading's words, or the start of them", required: true } },
				run: (args) => {
					const wanted = String(args.heading ?? "").trim().toLowerCase();
					const found = headings(target.page.text()).find((heading) => heading.text.toLowerCase().startsWith(wanted));
					if (!found) throw new Error(`There is no heading starting "${args.heading}" in ${lastPart(target.path)}.`);
					target.page.place(found.at);
					return { heading: found.text, level: found.level };
				},
			},
			find: {
				label: "Find",
				args: { words: { type: "text", label: "The words to find", required: true } },
				run: (args) => ({ matches: target.page.findWords(String(args.words ?? "")) }),
			},
		},
	});
}
/** Says the open document moved: its words, its selection, the edits waiting. */
function exposedChanged(): void {
	clearTimeout(exposeSoon);
	exposeSoon = setTimeout(() => exposure.changed(), 300);
}

/**
 * A file picked in the list (or just made) opens where this page is, as Preview's library does
 * (openHere): the window or the canvas item becomes Documents opened on it, the list kept open
 * beside it. In a plain tab it opens in this page.
 */
async function pick(path: string): Promise<void> {
	if (open?.path === path) return;
	await sync();
	const url = fileUrl(path);
	const instance = `${zimmo.self}?open=${url.replace(/[#?&%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
	await zimmo.call("state.set", { url: instance, key: "side", value: "open" }).catch(() => undefined);
	openHere(zimmo, url, () => void openFile(path));
}

let panelSoon: ReturnType<typeof setTimeout> | undefined;
async function openFile(wanted: string): Promise<void> {
	if (open?.path === wanted) return;
	await sync();
	let doc: { readOnly?: boolean };
	try {
		doc = (await zimmo.call("document.open", { url: wanted })) as typeof doc;
	} catch (error) {
		open?.page.destroy();
		open = undefined;
		folder = parent(wanted, roots());
		fill(main, cannot(lastPart(wanted), said(error)));
		split.dataset.show = "main";
		exposeOpen();
		draw();
		return;
	}
	// the shared text, from the core: what it was, then each write from outside to review
	await loroReady();
	const shared = new SharedText();
	let pieces: { update: string; by: Who | null }[] = [];
	let first: { readOnly: boolean; gone: boolean } = { readOnly: !!doc.readOnly, gone: false };
	try {
		const out = shared.outgoing();
		const answer = (await zimmo.call("document.sync", { url: wanted, update: "", version: out.version })) as { pieces: typeof pieces; readOnly: boolean; gone: boolean };
		pieces = answer.pieces;
		first = { readOnly: answer.readOnly, gone: answer.gone };
	} catch (error) {
		return notice(said(error), true);
	}
	const marked = pieces.findIndex((piece) => piece.by && !isPerson(piece.by));
	for (const piece of marked < 0 ? pieces : pieces.slice(0, marked)) shared.take(piece.update);
	open?.page.destroy();
	folder = parent(wanted, roots());
	failed = "";
	goneBar.hidden = true;
	fill(main, bar, goneBar, reviewBar, body);
	const page = createEditor(pageHolder, {
		text: shared.value,
		mode,
		readOnly: first.readOnly,
		pictureAddress,
		findPanel,
		onChange: (text, byPerson) => {
			// what the person typed or settled goes into the shared text and to the core; what came from it is in it already
			if (byPerson && open?.page === page) {
				open.shared.typed(text);
				sendSoon();
			}
			clearTimeout(panelSoon);
			panelSoon = setTimeout(() => panel.tab() && panel.refresh(), 250);
			exposedChanged();
		},
		onCaret: () => exposedChanged(),
		onReview: () => (drawReview(), exposedChanged()),
		onSettle: (caller, accept) => {
			// an agent is told what the person did with its edits (D.11)
			if (caller !== "outside" && open) void zimmo.call("document.settle", { url: open.path, agent: caller, accept }).catch(() => undefined);
		},
	});
	open = { path: wanted, shared, readOnly: first.readOnly, gone: false, page };
	drawStates(open, first.readOnly, first.gone);
	// the writes from outside not yet seen by any window: edits to review
	for (const piece of marked < 0 ? [] : pieces.slice(marked)) {
		const { before, after } = shared.take(piece.update);
		if (before === after) continue;
		if (piece.by && !isPerson(piece.by)) page.land(outsideEdits(before, after), await writerKey(page, piece.by));
		else page.replace(after);
	}
	split.dataset.show = "main";
	readOnlyChip.hidden = !open.readOnly;
	drawReview();
	drawSaving();
	showSideTab(sideTab);
	exposeOpen();
	page.focus();
	if (!entries.some((entry) => join(folder, entry.name) === wanted)) await list();
	draw();
}

/** Gives the open document another name, in the folder it is in. */
async function rename(): Promise<void> {
	if (!open) return;
	const was = lastPart(open.path);
	const typed = await askWords({ title: "Rename this document", label: "Its name", value: was.replace(/\.(md|markdown)$/i, ""), action: "Rename" });
	if (typed === null) return;
	const name = renamed(typed, was);
	if (name === was) return;
	if (entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) return notice(`There is a ${name} here already.`, true);
	const moved = join(parent(open.path, roots()), name);
	await sync();
	if (!(await attempt(zimmo.call("file.move", { url: open.path, to: moved }), "Renamed"))) return;
	open.path = moved;
	await list();
	// opened on the file by its old name: this page becomes the one opened on the new name
	if (openedOn !== null) openHere(zimmo, fileUrl(moved), () => undefined);
}

/** Moves the open document to the trash, asked first. */
async function remove(): Promise<void> {
	if (!open) return;
	const gone = open.path;
	const agreed = await askFirst({ title: `Move ${lastPart(gone)} to the trash?`, words: "It waits in the deck's trash for 30 days, then it is gone.", action: "Move to the trash", danger: true });
	if (!agreed) return;
	clearTimeout(syncSoon);
	if (!(await attempt(zimmo.call("file.remove", { url: gone }), "Moved to the trash"))) return;
	open.page.destroy();
	open = undefined;
	panel.refresh();
	exposeOpen();
	split.dataset.show = "side";
	await list();
	// opened on the file: this page goes back to the list
	if (openedOn !== null) openHere(zimmo, null, () => undefined);
}

function draw(): void {
	drawSteps({ folder, failure: listFailure, places: places.join("\n") });
	nothing.hidden = !!listFailure || entries.some((entry) => entry.folder || isMarkdown(entry.name));
	showRows(
		entries.map((entry) => {
			const whole = join(folder, entry.name);
			const says = entry.folder ? "" : [entry.changed ? ago(entry.changed) : "", size(entry.size ?? 0)].filter(Boolean).join(", ");
			return {
				key: whole,
				shown: [entry.name, entry.folder, says],
				draw: () => {
					if (entry.folder) return h("button", { class: "a-item", type: "button", onclick: () => void go(whole) }, icon(Folder, ICON.row), h("span", { class: "a-item-words" }, h("b", null, entry.name)));
					if (!isMarkdown(entry.name)) return h("div", { class: "a-item d-other", title: "Not a markdown file" }, icon(FileText, ICON.row), h("span", { class: "a-item-words" }, h("b", null, entry.name), h("span", null, says)));
					return h("button", { class: "a-item", type: "button", onclick: () => void pick(whole) }, icon(FileText, ICON.row), h("span", { class: "a-item-words" }, h("b", null, entry.name), h("span", null, says)));
				},
			};
		}),
		open?.path,
	);
	drawSide();
	if (!open) {
		if (!main.querySelector(".d-cannot") && main.firstChild !== empty) fill(main, empty);
		return;
	}
	modes.set(mode);
	named.textContent = lastPart(open.path);
	path.textContent = open.path.startsWith("file://") ? decodeURIComponent(parent(open.path, roots()).replace(/^file:\/\//, "")) : parent(open.path, roots());
	drawSaving();
}

document.addEventListener("keydown", (event) => {
	// there is no Save: Command S writes at once what the next tenth of a second would
	if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
		event.preventDefault();
		void sync();
	}
	if ((event.metaKey || event.ctrlKey) && event.key === "\\") {
		event.preventDefault();
		toggleSide();
	}
	// find, from anywhere in the window: the page's own Command F works while it has the keys
	if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && open && !open.page.view.hasFocus) {
		event.preventDefault();
		open.page.find();
	}
});
// a window closing writes what the last tenth of a second held
window.addEventListener("pagehide", () => void sync());

// ---- staying current: the shared text every 400 ms (other windows' typing, writes from outside),
// the places and the folder's list every 2 seconds
whileAwake(zimmo, 400, async () => {
	if (open && !syncing) await sync();
});
whileAwake(zimmo, 2000, async () => {
	await readPlaces();
	await list();
});
zimmo.on("state", () => {
	folded = foldedOf();
	sideWidth = kept("sideWidth", SIDE.reset, SIDE.min, SIDE.max);
	split.style.setProperty("--d-side", `${sideWidth}px`);
	const nextMode: Mode = stateText(zimmo, "mode") === "plain" ? "plain" : "formatted";
	if (nextMode !== mode) {
		mode = nextMode;
		open?.page.setMode(mode);
		modes.set(mode);
	}
	// another window chose another view for the sidebar: this one follows
	if (sideTabOf() !== sideTab) showSideTab(sideTabOf());
	drawSide();
});
await Promise.all([readPlaces(), readAgents()]);
showSideTab(sideTab);
if (openedOn) void openFile(openedOn);
else void list();
