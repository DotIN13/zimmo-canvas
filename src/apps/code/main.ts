// Code (spec 3.26): files read the way a code editor shows them, most often ones an agent changed
// or opened, pressed in its feed. The project a file belongs to is a tree at the side, each open
// file a tab, its language's colours on it, and the lines the agent put in it marked. A markdown
// file can also be read as it reads. A picture in the tree opens in Pictures, a PDF in Preview.
//
// A file is only read here. Edit a copy types on a copy, kept in the assets of the canvas in front
// once it is saved; from then on the copy is a tab of its own and is saved as it is typed. Add to
// chat puts the file with the message to the agent it came from, or the copy when one was typed in.
//
// One window shows whatever was pressed last, as one more tab (shared/asked.ts). The tabs are kept
// in the app's own state, so they are there when it opens again.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "../../kit/agents/agents.css";
import "./code.css";

import { BookOpen, Check, Code, MessageSquarePlus, PanelLeft, PenLine, X } from "lucide";
import { markdown } from "../../kit/agents/markdown.ts";
import { KINDS, kindOf } from "../../look/kinds.ts";
import { useAccent } from "../shared/accent.ts";
import { openUrl, said, startApp } from "../shared/app.ts";
import { copyName, whenAsked, type Asked } from "../shared/asked.ts";
import { button, iconButton } from "../shared/controls.ts";
import { divider } from "../shared/divider.ts";
import { h, icon, morph } from "../shared/dom.ts";
import { attempt, notice } from "../shared/panels.ts";
import { putFile } from "../shared/upload.ts";
import { size } from "../shared/values.ts";
import { page, type Page } from "./editor.ts";
import { languageOf } from "./language.ts";
import { nameOf, pathOf, projectOf, urlOf } from "./paths.ts";
import { tree } from "./tree.ts";

const accent = useAccent("code");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;
root.classList.add("c-app");

interface Tab {
	path: string;
	agent?: string | undefined;
	project: string;
	/** A copy saved here: it is the person's own, and saved as it is typed. */
	copy: boolean;
	page?: Page | undefined;
	/** Why it cannot be read. */
	failed?: string | undefined;
	bytes: number;
	editing: boolean;
	/** A markdown file shown as it reads. */
	reading: boolean;
	saved: string;
	timer: number;
}

const deck = ((await zimmo.call("settings.read", {}).catch(() => ({}))) as { deck?: { folder?: string } }).deck?.folder ?? "";
let tabs: Tab[] = [];
let now: Tab | undefined;
let saving = false;
const narrow = matchMedia("(max-width: 620px)");
let folded = zimmo.state.get("folded") === true || narrow.matches;
let width = Number(zimmo.state.get("width")) || 220;
const copies = new Set<string>(Array.isArray(zimmo.state.get("copies")) ? (zimmo.state.get("copies") as string[]) : []);

const files = tree(zimmo, (path) => {
	// on a narrow page the tree lies over the file: it makes way for the one chosen
	if (narrow.matches) fold(true);
	void open(path, { agent: now?.agent });
});
const row = h("div", { class: "c-tabs", role: "tablist", "aria-label": "Open files" });
const crumbs = h("div", { class: "c-crumbs" });
const body = h("div", { class: "c-body" });
const foot = h("footer", { class: "c-foot" });
const side = h("aside", { class: "c-side", "aria-label": "Files" }, files.element);
const line = divider({ label: "Width of the files", value: () => width, min: 140, max: 480, reset: 220, change(next, done) {
	width = next;
	place();
	if (done) keep("width", width);
} });
root.replaceChildren(h("div", { class: "c-main" }, side, line, h("main", { class: "c-desk" }, h("div", { class: "c-top" }, row), crumbs, body, foot)));

const keep = (key: string, value: unknown) => void zimmo.state.set(key, value as never, { quiet: true }).catch(() => undefined);
const place = () => {
	side.hidden = line.hidden = folded;
	side.style.width = `${width}px`;
};
const fold = (on: boolean) => {
	folded = on;
	if (!narrow.matches) keep("folded", on);
	place();
	draw();
};
const keepTabs = () => {
	if (!zimmo.instance.open) keep("tabs", { open: tabs.slice(-20).map((tab) => ({ path: tab.path, agent: tab.agent ?? null })), active: now?.path ?? null });
};

const exposure = zimmo.expose({
	title: "Code",
	computed: () => ({ file: now ? urlOf(now.path, deck) : null, line: now?.page?.at().line ?? null, open: tabs.map((tab) => urlOf(tab.path, deck)), editing: !!now?.editing }),
	controls: { edit: { label: "Edit a copy", run: () => edit(true) }, attach: { label: "Add to chat", run: () => addToChat() } },
});

// ---- the tabs

async function open(path: string, how: { agent?: string | undefined; lines?: string[] | undefined; behind?: boolean } = {}): Promise<void> {
	const kind = kindOf(`file://${path}`);
	if (kind === "pdf") return void (await attempt(openUrl(zimmo, urlOf(path, deck))));
	if ((kind === "picture" && !/\.svg$/i.test(path)) || kind === "video" || kind === "sound") return void (await attempt(openPicture(path, how.agent)));
	let tab = tabs.find((one) => one.path === path);
	if (!tab) {
		tab = { path, agent: how.agent, project: "", copy: copies.has(path), bytes: 0, editing: false, reading: false, saved: "", timer: 0 };
		tabs = [...tabs, tab];
		await load(tab);
	} else {
		if (how.agent) tab.agent = how.agent;
		// a file only read is read again: the agent may have changed it since
		if (!tab.editing && !tab.copy) await load(tab);
	}
	if (how.behind) return draw();
	if (how.lines?.length) {
		tab.reading = false;
		tab.page?.mark(how.lines);
	}
	await show(tab);
}

async function load(tab: Tab): Promise<void> {
	const read = (await zimmo.call("file.read", { url: urlOf(tab.path, deck) } as never).catch((error) => said(error))) as { content: string } | string;
	if (typeof read !== "string" && tab.page && tab.page.text() === read.content) return;
	tab.page?.dispose();
	tab.page = undefined;
	tab.failed = undefined;
	if (typeof read === "string") {
		tab.failed = /not found/i.test(read) ? `${nameOf(tab.path)} is no longer there.` : read;
		return;
	}
	tab.bytes = new Blob([read.content]).size;
	tab.page = page(nameOf(tab.path), read.content, { typed: (text) => typed(tab, text), moved: () => tab === now && drawFoot() });
	if (tab.copy) tab.page.edit(true);
}

async function show(tab: Tab): Promise<void> {
	now = tab;
	draw();
	keepTabs();
	exposure.changed();
	tab.project ||= await projectOf(tab.path, deck, files.names);
	draw();
	if (now === tab) await files.reveal(tab.path, tab.project);
}

function close(tab: Tab): void {
	if (tab.editing && tab.page?.changed()) return notice("Save the copy or discard it first");
	const at = tabs.indexOf(tab);
	tabs = tabs.filter((one) => one !== tab);
	tab.page?.dispose();
	if (now === tab) {
		now = tabs[at] ?? tabs[at - 1];
		if (now) return void show(now);
		body.replaceChildren();
	}
	draw();
	keepTabs();
}

async function openPicture(path: string, agent?: string): Promise<void> {
	await zimmo.call("state.set", { url: "#app/pictures", key: "ask", value: { url: urlOf(path, deck), at: Date.now(), ...(agent ? { agent } : {}) } });
	await zimmo.call("window.open", { url: "#app/pictures" });
}

// ---- a copy

function edit(on: boolean): void {
	if (!now?.page) return;
	now.editing = on;
	now.reading = false;
	now.page.edit(on);
	draw();
	exposure.changed();
}

/** What was typed in a copy is kept within a moment. */
function typed(tab: Tab, text: string): void {
	if (!tab.copy) return;
	clearTimeout(tab.timer);
	tab.saved = "Saving";
	if (tab === now) drawFoot();
	tab.timer = window.setTimeout(() => {
		void zimmo.call("file.write", { url: urlOf(tab.path, deck), content: text }).then(
			() => (tab.saved = "Saved"),
			(error) => ((tab.saved = "Not saved"), notice(said(error), true)),
		).then(() => tab === now && drawFoot());
	}, 400);
}

async function saveCopy(): Promise<Tab | undefined> {
	const tab = now;
	if (!tab?.page) return;
	saving = true;
	draw();
	try {
		const url = await putFile((call, args) => zimmo.call(call, args as never), new File([tab.page.text()], copyName(nameOf(tab.path)), { type: "text/plain" }), zimmo.desk.canvas || "attachments");
		if (!url) return;
		const path = pathOf(url, deck);
		copies.add(path);
		keep("copies", [...copies].slice(-200));
		tab.editing = false;
		tab.page.edit(false);
		await open(path, { agent: tab.agent });
		return now;
	} catch (error) {
		notice(said(error), true);
		return undefined;
	} finally {
		saving = false;
		draw();
	}
}

async function addToChat(): Promise<void> {
	const tab = now?.editing && now.page?.changed() ? await saveCopy() : now;
	if (!tab) return;
	await attempt(openUrl(zimmo, `#agent/${tab.agent ? encodeURIComponent(tab.agent) : ""}?attach=${encodeURIComponent(urlOf(tab.path, deck))}`));
}

// ---- drawing

function drawFoot(): void {
	const at = now?.page?.at();
	morph(foot, now?.page && [h("span", null, now.saved || (now.copy ? "Your copy" : now.editing ? "Not saved yet" : "Read only")), h("span", { class: "z-space" }), !now.reading && at && h("span", null, `Line ${at.line}, column ${at.column}`), h("span", null, size(now.bytes)), h("span", null, languageOf(nameOf(now.path)).name)]);
}

function draw(): void {
	document.title = now ? nameOf(now.path) : "Code";
	const same = (tab: Tab) => tabs.some((one) => one !== tab && nameOf(one.path) === nameOf(tab.path));
	morph(
		row,
		tabs.map((tab) =>
			h(
				"div",
				{ class: "c-tab", "data-on": tab === now, title: tab.path, onauxclick: (event: MouseEvent) => event.button === 1 && close(tab) },
				// two files of one name are told apart by their folders
				h("button", { class: "c-tab-name", type: "button", role: "tab", "aria-selected": String(tab === now), onclick: () => void show(tab) }, icon(KINDS[kindOf(`file://${tab.path}`)].icon, 14), h("span", null, nameOf(tab.path)), same(tab) && h("small", null, tab.path.split("/").at(-2))),
				h("button", { class: "c-tab-close", type: "button", title: "Close", "aria-label": `Close ${nameOf(tab.path)}`, onclick: () => close(tab) }, icon(X, 13)),
			),
		),
	);
	row.querySelector("[data-on]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
	const parts = now ? (now.project && now.path.startsWith(`${now.project}/`) ? [nameOf(now.project), ...now.path.slice(now.project.length + 1).split("/")] : now.path.split("/").slice(-2)) : [];
	const written = !!now && /\.(md|markdown)$/i.test(now.path);
	morph(
		crumbs,
		iconButton(PanelLeft, folded ? "Show the files" : "Hide the files", () => fold(!folded)),
		h("span", { class: "c-path", title: now?.path }, parts.slice(0, -1).map((one, at) => [at > 0 && h("i", null, "/"), h("span", null, one)])),
		now?.page && [
			written && !now.editing && button(now.reading ? "Source" : "Preview", () => ((now!.reading = !now!.reading), draw()), { small: true, icon: now.reading ? Code : BookOpen }),
			!now.editing && !now.copy && button("Edit a copy", () => edit(true), { small: true, icon: PenLine }),
			now.editing && button("Discard", () => edit(false), { small: true, icon: X }),
			now.editing && button("Save copy", () => void saveCopy(), { small: true, icon: Check, disabled: saving }),
			button("Add to chat", () => void addToChat(), { small: true, primary: true, icon: MessageSquarePlus, disabled: saving }),
		],
	);
	const shown = !now
		? h("div", { class: "a-empty" }, icon(Code, 28), h("p", null, "Press a file in an agent's feed to read it here."))
		: now.failed
			? h("div", { class: "a-empty" }, icon(KINDS[kindOf(`file://${now.path}`)].icon, 28), h("p", null, now.failed))
			: now.reading
				? h("div", { class: "c-written z-md" }, markdown(now.page!.text(), { open: (link) => void attempt(openUrl(zimmo, link)), file: (link) => zimmo.file(link) }))
				: now.page?.element;
	if (shown && body.firstElementChild !== shown) {
		body.replaceChildren(shown);
		now?.page?.shown();
	}
	drawFoot();
}

window.addEventListener("keydown", (event) => {
	if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "b" || event.shiftKey || event.altKey) return;
	event.preventDefault();
	fold(!folded);
});
narrow.addEventListener("change", () => ((folded = narrow.matches || zimmo.state.get("folded") === true), place(), draw()));

// ---- starting: the tabs left open, then what is asked for

place();
draw();
const left = zimmo.state.get("tabs") as unknown as { open?: { path: string; agent?: string | null }[]; active?: string | null } | undefined;
if (!zimmo.instance.open) for (const one of left?.open ?? []) if (typeof one?.path === "string") await open(one.path, { agent: one.agent ?? undefined, behind: true });
let turn: Promise<void> = Promise.resolve();
const any = whenAsked(zimmo, (asked: Asked) => {
	// one after another, so two pressed quickly end on the second
	turn = turn.then(async () => {
		files.changed((asked.changed ?? []).map((url) => pathOf(url, deck)));
		await open(pathOf(asked.url, deck), { agent: asked.agent, lines: asked.lines });
	}).catch((error) => notice(said(error), true));
});
if (!any) {
	const last = tabs.find((tab) => tab.path === left?.active) ?? tabs[0];
	if (last) await show(last);
}
