// Documents (spec 3.17): the markdown files of the deck's assets, browsed on one side and written
// on the other with a preview beside the words. Saved with file.write, renamed with file.move,
// moved to the trash with file.remove.
//
// While a document is open its hash is read again every 2 seconds. When the file changed on disk
// and it was not this app's own save, an agent (or a hand) edited it: the edit shows as a line
// diff against what the person has, to accept (take theirs) or reject (write the person's back).

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./documents.css";

import { ArrowLeft, Ellipsis, FileText, Folder, NotebookPen, PenLine, Plus, Save, Trash2 } from "lucide";
import { useAccent } from "../shared/accent.ts";
import { openUrl, said, startApp, stateText } from "../shared/app.ts";
import { button, choice, ICON, iconButton } from "../shared/controls.ts";
import { diffView, fold, lineDiff, tally } from "../shared/diff.ts";
import { fill, h, icon, part, type Child } from "../shared/dom.ts";
import { withMenu } from "../shared/menu.ts";
import { askFirst, askWords, attempt, notice } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList } from "../shared/rows.ts";
import { ago } from "../shared/time.ts";
import { count, size } from "../shared/values.ts";
import { crumbs, fileName, freeName, isMarkdown, join, lastPart, parent, renamed, shown as shownEntries, TOP, type Entry } from "./files.ts";
import { renderMarkdown } from "./markdown.ts";

const accent = useAccent("documents");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;

// ---- the browser: one folder of the deck's assets at a time

let folder = TOP;
let entries: Entry[] = [];
let listFailure = "";

const steps = h("div", { class: "d-crumbs" });
const rows = h("div", { class: "d-rows" });
const nothing = h("p", { class: "a-hint", style: "padding:8px", hidden: true }, "No documents here yet. Give one a title below to start it.");
const newTitle = h("input", { class: "z-input", placeholder: "A title for a new document", "aria-label": "A title for a new document", required: true });
const side = h(
	"nav",
	{ class: "a-side", "aria-label": "Documents" },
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
		h("p", { class: "d-says" }, "Markdown files only. Word and Google Docs files are not built yet."),
	),
);
const main = h("div", { class: "a-main" });
const split = h("div", { class: "a-split", "data-show": "side" }, side, main);
root.append(split);

const showRows = glideList(rows);
const drawSteps = part(steps, (shown: { folder: string; failure: string }): Child => [
	crumbs(shown.folder).map((crumb, index) => [index > 0 && h("span", { class: "z-faint" }, "/"), h("button", { type: "button", onclick: () => void go(crumb.path) }, crumb.name)]),
	shown.failure && h("p", { class: "a-error" }, shown.failure),
]);

async function go(path: string): Promise<void> {
	folder = path;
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
	await openFile(path);
}

// ---- the document that is open

interface Open {
	path: string;
	/** The file as this app last read or wrote it. */
	saved: string;
	/** The hash of that. */
	hash: string;
	/** What is on disk now, when it is not what this app wrote: an edit to accept or reject. */
	theirs?: { content: string; hash: string };
}
let open: Open | undefined;
let mode: "write" | "both" | "read" = window.innerWidth >= 720 ? "both" : "write";

const editor = h("textarea", { spellcheck: true, "aria-label": "The document's words", oninput: () => edited() });
const preview = h("div", { class: "d-read", onclick: (event: MouseEvent) => followLink(event) });
const work = h("div", { class: "d-work" }, h("div", { class: "d-write" }, editor), preview);
const named = h("h1", null);
const path = h("span", { class: "d-path a-mono" });
const unsaved = h("span", { class: "d-dirty", title: "Not saved yet", role: "img", "aria-label": "Not saved yet", hidden: true });
const modes = choice(
	[
		{ value: "write", label: "Write" },
		{ value: "both", label: "Both" },
		{ value: "read", label: "Read" },
	],
	mode,
	(value) => ((mode = value), draw()),
	"What shows",
);
const saveButton = button("Save", () => void save(), { icon: Save, small: true, primary: true, title: "Save (Command S)" });
const more = withMenu(
	iconButton(Ellipsis, "Rename or delete this document", () => undefined),
	() => [
		{ label: "Rename", icon: PenLine, press: () => void rename() },
		{ label: "Move to the trash", icon: Trash2, press: () => void remove() },
	],
	"This document",
);
const bar = h("header", { class: "a-top d-top" }, iconButton(ArrowLeft, "Back to the files", () => void (split.dataset.show = "side"), { className: "a-back" }), named, unsaved, path, h("span", { class: "z-space" }), modes.element, more, saveButton);
const changed = h("div", { hidden: true });
const empty = h("div", { class: "a-empty" }, h("span", { class: "a-mark" }, icon(NotebookPen, 22)), h("b", null, "No document open"), "Choose a markdown file in the list, or give a new one a title there to start it.");

const dirty = () => !!open && editor.value !== open.saved;

/** An edit made on disk while the document is open, against what the person has in the editor. */
const drawChanged = part(changed, (shown: { theirs: string | undefined; mine: string }): Child => {
	changed.hidden = shown.theirs === undefined;
	if (shown.theirs === undefined) return null;
	const lines = lineDiff(shown.mine, shown.theirs);
	const { added, removed } = tally(lines);
	return h(
		"div",
		{ class: "d-changed z-rise", role: "alert" },
		h("b", null, "This document was changed on disk"),
		h("span", { class: "a-hint" }, `An agent or another program saved it while it was open here: ${count(added, "line")} added, ${count(removed, "line")} removed against what you have.`),
		diffView(fold(lines)),
		h("div", { class: "a-actions" }, button("Accept: take theirs", () => accept(), { small: true, primary: true }), button("Reject: keep mine", () => void reject(), { small: true })),
	);
});

/** Shows the preview a moment after the last key, not on every one. */
let previewTimer: ReturnType<typeof setTimeout> | undefined;
function edited(): void {
	clearTimeout(previewTimer);
	previewTimer = setTimeout(() => (preview.innerHTML = renderMarkdown(editor.value)), 120);
	draw();
}

async function openFile(wanted: string): Promise<void> {
	if (dirty() && open && open.path !== wanted && !(await save())) return;
	try {
		const file = await zimmo.call("file.read", { url: wanted });
		open = { path: wanted, saved: file.content ?? "", hash: file.hash ?? "" };
		editor.value = open.saved;
		preview.innerHTML = renderMarkdown(open.saved);
		folder = parent(wanted);
		void zimmo.state.set("file", wanted);
		split.dataset.show = "main";
		fill(main, bar, changed, work);
		if (!entries.some((entry) => join(folder, entry.name) === wanted)) await list();
		draw();
	} catch (error) {
		notice(said(error), true);
	}
}

/** Writes the editor's words to the file. The hash the core answers marks this save as the app's own. */
async function save(): Promise<boolean> {
	if (!open) return false;
	const saving = open.path;
	const content = editor.value;
	try {
		const written = await zimmo.call("file.write", { url: saving, content });
		if (open?.path === saving) open = { path: saving, saved: content, hash: written.hash ?? (await zimmo.call("file.read", { url: saving })).hash ?? "" };
		notice("Saved");
		draw();
		return true;
	} catch (error) {
		notice(said(error), true);
		return false;
	}
}

/** Takes the edit made on disk: the editor shows it, and it is what is saved. */
function accept(): void {
	if (!open?.theirs) return;
	open = { path: open.path, saved: open.theirs.content, hash: open.theirs.hash };
	editor.value = open.saved;
	preview.innerHTML = renderMarkdown(open.saved);
	notice("Took their edit");
	draw();
}

/** Keeps what the person has: it is written back over the edit made on disk. */
async function reject(): Promise<void> {
	if (!open?.theirs) return;
	open.theirs = undefined;
	if (await save()) notice("Kept yours and wrote it back");
}

/** Gives the open document another name, in the folder it is in. What was typed and not saved goes with it. */
async function rename(): Promise<void> {
	if (!open) return;
	const was = lastPart(open.path);
	const typed = await askWords({ title: "Rename this document", label: "Its name", value: was.replace(/\.(md|markdown)$/i, ""), action: "Rename" });
	if (typed === null) return;
	const name = renamed(typed, was);
	if (name === was) return;
	if (entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) return notice(`There is a ${name} here already.`, true);
	const moved = join(parent(open.path), name);
	if (dirty() && !(await save())) return;
	if (!(await attempt(zimmo.call("file.move", { url: open.path, to: moved }), "Renamed"))) return;
	open = { ...open, path: moved };
	void zimmo.state.set("file", moved);
	await list();
}

/** Moves the open document to the trash, asked first. */
async function remove(): Promise<void> {
	if (!open) return;
	const gone = open.path;
	const agreed = await askFirst({ title: `Move ${lastPart(gone)} to the trash?`, words: "It waits in the deck's trash for 30 days, then it is gone.", action: "Move to the trash", danger: true });
	if (!agreed || !(await attempt(zimmo.call("file.remove", { url: gone }), "Moved to the trash"))) return;
	open = undefined;
	void zimmo.state.set("file", "");
	split.dataset.show = "side";
	await list();
}

/** A link pressed in the preview: a deck URL opens what it points at, a web address a browser tab; a path goes nowhere from here. */
function followLink(event: MouseEvent): void {
	const link = (event.target as Element).closest("a");
	if (!link) return;
	event.preventDefault();
	const address = link.getAttribute("href") ?? "";
	if (/^(#|https?:|mailto:)/i.test(address)) void attempt(openUrl(zimmo, address));
}

function draw(): void {
	drawSteps({ folder, failure: listFailure });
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
					return h("button", { class: "a-item", type: "button", onclick: () => void openFile(whole) }, icon(FileText, ICON.row), h("span", { class: "a-item-words" }, h("b", null, entry.name), h("span", null, says)));
				},
			};
		}),
		open?.path,
	);
	if (!open) return void (main.firstChild === empty || fill(main, empty));
	work.dataset.show = mode;
	modes.set(mode);
	named.textContent = lastPart(open.path);
	path.textContent = parent(open.path);
	unsaved.hidden = !dirty();
	saveButton.disabled = !dirty();
	drawChanged({ theirs: open.theirs?.content, mine: editor.value });
}

document.addEventListener("keydown", (event) => {
	if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
		event.preventDefault();
		if (dirty()) void save();
	}
});

// ---- staying current: the folder's list, and the open file's hash
whileAwake(zimmo, 2000, async () => {
	if (open) {
		const reading = open.path;
		const file = await zimmo.call("file.read", { url: reading });
		if (open?.path === reading && file.hash !== open.hash && file.hash !== open.theirs?.hash) {
			// the same words as the person has are no edit to ask about
			if ((file.content ?? "") === editor.value) open = { path: reading, saved: editor.value, hash: file.hash ?? "" };
			else open.theirs = { content: file.content ?? "", hash: file.hash ?? "" };
		}
	}
	await list();
});
zimmo.on("state", () => {
	const wanted = stateText(zimmo, "file");
	if (wanted && wanted !== open?.path) void openFile(wanted);
});
const first = stateText(zimmo, "file");
if (first) void openFile(first);
else draw();
