// Preview (spec 3.19, D.13): a PDF opened where it is, read, marked up, filled in, signed and its
// pages rearranged. Opened on nothing it is the library (library.ts). Opened on a PDF it reads
// the file's history from the core (pdf.open), draws the PDF as it came with pdf.js, and sends
// every change as pdf.change; the core writes the file within 300 ms.
//
// Where each value lives (D.12): the app's own state holds each tool's colour and width; this
// instance's own state, the page and zoom the PDF was left at and the side panel; this page's
// memory, the tool in hand and what is selected. The marks are part of the PDF.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./preview.css";

import { ChevronDown, ChevronUp, Circle, Ellipsis, Highlighter, Lock, MousePointer2, MoveUpRight, PanelLeft, Pencil, Search, Signature, Slash, Square, Strikethrough, StickyNote, Type, Underline, X, ZoomIn, ZoomOut, type IconNode } from "lucide";
import { useAccent } from "../shared/accent.ts";
import { openHere, said, startApp } from "../shared/app.ts";
import { ICON, iconButton } from "../shared/controls.ts";
import { h, icon } from "../shared/dom.ts";
import { withMenu } from "../shared/menu.ts";
import { attempt, notice } from "../shared/panels.ts";
import { controls as makeControls } from "./controls.ts";
import { open as openPdf, outlineOf, pagesOf } from "./engine.ts";
import { makeFinder } from "./find.ts";
import { showLibrary } from "./library.ts";
import { fillSheet, readAnnotations, showFields } from "./links.ts";
import { makeMarks, rememberTool, toolLook } from "./marks.ts";
import { readSignature } from "./signature.ts";
import { apply, boundsOf, COLORS, idle, inverse, marksOf, SIZES, summary, WIDTHS, type Change, type Mark, type PdfState } from "./model.ts";
import { makePageEdits, type PageStep } from "./pages.ts";
import { askPages } from "./adding.ts";
import { makeSide, type Tab } from "./side.ts";
import { currentPos, drawNear, goTo, layout, makeColumn, refit, setShown, setZoom, type Ctx, type Tool } from "./view.ts";

const accent = useAccent("preview");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;
root.classList.add("p-app");

const file = zimmo.instance.open;
if (!file) await showLibrary(zimmo, root);
else await openFile(file);

interface Opened {
	title: string;
	pages: number | null;
	readOnly: boolean;
	locked: boolean;
	opened: boolean;
	signed: boolean;
	version: string;
	base: string;
	state: PdfState;
	versions?: number;
}

/** Asks for a locked PDF's password in the app's own panel; null when the person gives up. */
function askPassword(name: string, wrong: boolean): Promise<string | null> {
	return new Promise((resolve) => {
		const field = h("input", { class: "z-input", type: "password", "aria-label": "Password", autocomplete: "off" });
		const done = (value: string | null) => (veil.remove(), resolve(value));
		const veil = h(
			"div",
			{ class: "a-veil" },
			h(
				"form",
				{ class: "z-panel a-ask z-pop", role: "dialog", "aria-label": "Password", onsubmit: (e: SubmitEvent) => (e.preventDefault(), field.value && done(field.value)) },
				h("h2", null, `${name} is locked`),
				h("p", { class: "z-muted" }, wrong ? "That is not its password. Try again." : "Enter it once; it's remembered on the server."),
				field,
				h("div", { class: "a-ask-buttons" }, h("button", { class: "z-button", type: "button", onclick: () => done(null) }, "Cancel"), h("button", { class: "z-button z-button-primary", type: "submit" }, "Open")),
			),
		);
		document.body.append(veil);
		field.focus();
	});
}

async function openFile(url: string): Promise<void> {
	let info: Opened;
	try {
		info = (await zimmo.call("pdf.open", { url })) as unknown as Opened;
	} catch (error) {
		root.append(h("div", { class: "p-gone" }, h("h2", null, "This PDF cannot be opened"), h("p", { class: "z-muted" }, said(error))));
		zimmo.expose({ title: decodeURIComponent(url.split("/").pop() ?? url) });
		return;
	}
	zimmo.expose({ title: info.title });
	const base = async () => new Uint8Array(await (await fetch(`${info.base}?v=${Date.now()}`, { cache: "no-store" })).arrayBuffer());
	let opened;
	try {
		opened = await openPdf(`${info.base}?v=${encodeURIComponent(info.version || "0")}-${info.versions ?? 0}`, (wrong) => askPassword(info.title, wrong));
	} catch (error) {
		const locked = (error as Error).name === "PasswordException";
		root.append(h("div", { class: "p-gone" }, icon(Lock, ICON.head), h("h2", null, locked ? `${info.title} stays locked` : "This PDF cannot be read"), h("p", { class: "z-muted" }, locked ? "Open it again to give its password." : said(error))));
		return;
	}
	// the password that opened a locked PDF goes to the core, which keeps it in .zc/ and writes the marks enciphered (D.13)
	if (opened.password && !info.opened) await zimmo.call("pdf.unlock", { url, password: opened.password }).catch(() => undefined);
	const pdf = opened.pdf;
	const pages = await pagesOf(pdf);
	const sig = zimmo.signal;

	// ---- the frame: a top row of the name, the page and the tools; the find bar; the side panel and the pages
	const scroller = h("div", { class: "p-pages", "data-tool": "select" });
	const pageNo = h("span", { class: "p-pageno" });
	const ctx: Ctx = {
		zimmo,
		file: url,
		title: info.title,
		readOnly: info.readOnly,
		locked: info.locked && !opened.password && !info.opened ? true : false,
		signed: info.signed,
		pdf,
		pages,
		outline: [],
		state: info.state ?? {},
		version: info.version,
		root,
		scroller,
		column: makeColumn(scroller),
		sheets: new Map(),
		z: 1,
		mode: "width",
		pos: 1,
		tool: "select",
		selected: null,
		hover: null,
		handle: null,
		find: { rects: [] },
		flash: null,
		change: async () => undefined,
		changed: () => undefined,
	};
	const outlineRead = outlineOf(pdf, pages).then((outline) => (ctx.outline = outline));
	await readSignature(ctx);

	// ---- changes: shown at once, sent to the core, kept for Undo
	type Step = { kind: "marks"; forward: Change; back: Change; summary: string } | PageStep;
	const undos: Step[] = [];
	const redos: Step[] = [];
	let sending = 0;
	let settled = (): void => undefined;
	ctx.change = async (change, options = {}) => {
		if (idle(ctx.state, change)) return;
		const back = inverse(ctx.state, change);
		const words = options.summary ?? summary(ctx.state, change);
		ctx.state = apply(ctx.state, change);
		if (options.undoable !== false) {
			undos.push({ kind: "marks", forward: change, back, summary: words });
			if (undos.length > 200) undos.shift();
			redos.length = 0;
		}
		ctx.changed("marks");
		sending++;
		try {
			const answer = (await zimmo.call("pdf.change", { url, set: change as never, summary: words })) as { version: string };
			ctx.version = answer.version;
		} catch (error) {
			ctx.state = apply(ctx.state, back);
			ctx.changed("marks");
			notice(`Not kept: ${said(error)}`, true);
		} finally {
			sending--;
			if (!sending) settled();
		}
	};

	async function undo(redo = false): Promise<void> {
		const step = (redo ? redos : undos).pop();
		if (!step) return notice(redo ? "Nothing to redo" : "Nothing to undo");
		ctx.selected = null;
		if (step.kind === "marks") {
			await ctx.change(redo ? step.forward : step.back, { undoable: false, summary: redo ? step.summary : `Undo: ${step.summary}` });
			(redo ? undos : redos).push(step);
		} else {
			// a page change is undone as its opposite: the pages put as they were, and nothing else (D.13)
			try {
				await edits.replay(step, !redo);
				(redo ? undos : redos).push(step);
			} catch (error) {
				(redo ? redos : undos).push(step);
				notice(said(error), true);
			}
		}
	}

	async function reload(): Promise<void> {
		const again = (await zimmo.call("pdf.open", { url })) as unknown as Opened;
		const next = await openPdf(`${again.base}?v=${encodeURIComponent(again.version || "0")}-${again.versions ?? 0}-${Date.now()}`, (wrong) => askPassword(info.title, wrong));
		ctx.pdf = next.pdf;
		ctx.pages = await pagesOf(next.pdf);
		ctx.outline = await outlineOf(next.pdf, ctx.pages);
		ctx.state = again.state ?? {};
		ctx.version = again.version;
		versionsKnown = again.versions ?? 0;
		await readAnnotations(ctx);
		side.forget();
		for (const sh of ctx.sheets.values()) sh.el.remove();
		ctx.sheets.clear();
		layout(ctx);
		for (const sh of ctx.sheets.values()) fillSheet(ctx, sh, sig);
		ctx.pos = Math.min(ctx.pos, ctx.pages.length);
		ctx.changed("pages");
	}

	const edits = makePageEdits(ctx, base, reload, (step) => {
		undos.push(step);
		redos.length = 0;
	});

	// ---- the top row
	const TOOLS: [Tool, string, IconNode][] = [
		["select", "Select and read", MousePointer2],
		["highlight", "Highlight", Highlighter],
		["underline", "Underline", Underline],
		["strike", "Strike through", Strikethrough],
		["pen", "Pen", Pencil],
		["box", "Box", Square],
		["oval", "Oval", Circle],
		["line", "Line", Slash],
		["arrow", "Arrow", MoveUpRight],
		["text", "Typed words", Type],
		["note", "Sticky note", StickyNote],
		["sign", "Sign", Signature],
	];
	const toolButtons = TOOLS.map(([tool, label, drawing]) => h("button", { class: "z-icon-button p-tool", type: "button", title: label, "aria-label": label, "data-tool": tool, onclick: () => marks.setTool(ctx.tool === tool && tool !== "select" ? "select" : tool) }, icon(drawing, ICON.button)));
	const colorDot = h("span", { class: "p-dot" });
	const colorButton = h("button", { class: "z-icon-button p-color", type: "button", title: "The tool's colour and width", "aria-label": "The tool's colour and width" }, colorDot);
	const colorMenu = h("div", { class: "z-panel z-pop p-color-menu", hidden: true });
	colorButton.addEventListener("click", () => {
		colorMenu.hidden = !colorMenu.hidden;
		if (!colorMenu.hidden) fillColorMenu();
	}, { signal: sig });
	function fillColorMenu(): void {
		const tool = ctx.tool === "select" || ctx.tool === "sign" ? null : ctx.tool;
		colorMenu.replaceChildren();
		if (!tool) return void colorMenu.append(h("p", { class: "a-hint" }, "Pick a tool first: each keeps its own colour and width."));
		const look = toolLook(ctx, tool);
		colorMenu.append(h("div", { class: "p-color-row" }, COLORS.map((c) => {
			const b = h("button", { class: `p-swatch${look.color === c.value ? " p-on" : ""}`, type: "button", title: c.name, "aria-label": c.name, onclick: () => (rememberTool(ctx, tool, { color: c.value }), fillColorMenu(), drawTop()) });
			b.style.setProperty("--c", c.value);
			return b;
		})));
		const sizes = tool === "text" ? SIZES : look.width !== undefined ? WIDTHS : null;
		if (sizes) colorMenu.append(h("div", { class: "p-color-row" }, (sizes as readonly number[]).map((w, i) => h("button", { class: `p-width${look.width === w ? " p-on" : ""}${tool === "text" ? " p-letter" : ""}`, type: "button", title: tool === "text" ? `Size ${w}` : `Width ${w}`, onclick: () => (rememberTool(ctx, tool, { width: w }), fillColorMenu()) }, tool === "text" ? ["S", "M", "L"][i]! : h("i", { style: `height:${w + 1}px` })))));
	}
	const zoomLabel = h("button", { class: "z-button z-button-small p-zoom", type: "button", title: "Fit the width, fit a page" });
	const zoomHolder = withMenu(zoomLabel, () => [
		{ label: "Fit the width", press: () => setZoom(ctx, "width") },
		{ label: "Fit a page", press: () => setZoom(ctx, "page") },
		{ label: "100%", press: () => setZoom(ctx, 1) },
		{ label: "150%", press: () => setZoom(ctx, 1.5) },
	], "Zoom");
	const sideButton = iconButton(PanelLeft, "Side panel: pages, outline, marks, versions", () => {
		void (zimmo.instance.state.get<Tab>("side") ? zimmo.instance.state.delete("side") : zimmo.instance.state.set("side", "pages"));
		side.show();
		refitSoon();
		drawTop();
	}, { className: "p-side-button" });
	const more = h("button", { class: "z-icon-button", type: "button", title: "More", "aria-label": "More" }, icon(Ellipsis, ICON.button));
	const moreHolder = withMenu(more, () => [
		{ label: "Open another PDF", press: () => openHere(zimmo, null) },
		{ label: "Take the page being read out as a PDF", press: () => void extract([ctx.pos]) },
		{ label: "Add pages of another PDF", press: () => void addFrom(null) },
		{ label: "Undo", press: () => void undo() },
		{ label: "Redo", press: () => void undo(true) },
	], "More");
	const top = h(
		"div",
		{ class: "a-top p-top" },
		// the sidebar button starts the row, as in Documents
		sideButton,
		h("div", { class: "p-name" }, h("h1", { class: "a-title" }, info.title), pageNo),
		h("div", { class: "p-tools", role: "toolbar", "aria-label": "Tools" }, toolButtons),
		h("span", { class: "p-color-holder" }, colorButton, colorMenu),
		h("div", { class: "p-zoom-group" }, iconButton(ZoomOut, "Zoom out", () => setZoom(ctx, ctx.z / 1.2)), zoomHolder, iconButton(ZoomIn, "Zoom in", () => setZoom(ctx, ctx.z * 1.2))),
		iconButton(Search, "Find (Command F)", () => finder.open()),
		moreHolder,
	);
	const strip = info.readOnly ? h("div", { class: "p-strip" }, "This file cannot be written: your marks are kept in Preview, beside it. Other readers will not see them.") : null;
	const findInput = h("input", { class: "z-input", type: "search", placeholder: "Find in this PDF", "aria-label": "Find in this PDF" });
	const findCount = h("span", { class: "z-muted p-find-count" });
	const findBar = h("div", { class: "p-find", hidden: true }, findInput, findCount, h("button", { class: "z-icon-button", type: "button", "data-act": "prev", title: "Previous match", "aria-label": "Previous match" }, icon(ChevronUp, ICON.button)), h("button", { class: "z-icon-button", type: "button", "data-act": "next", title: "Next match", "aria-label": "Next match" }, icon(ChevronDown, ICON.button)), h("button", { class: "z-icon-button", type: "button", "data-act": "close", title: "Close", "aria-label": "Close" }, icon(X, ICON.button)));

	const marks = makeMarks(ctx, sig);
	/** Adds pages of another PDF: one dropped, or one picked from the library in a sheet. */
	const addFrom = async (dropped: File | null, before?: number): Promise<void> => {
		const answer = await askPages(zimmo, dropped, ctx.pages.length, before ?? ctx.pos + 1, url);
		if (answer) await attempt(edits.insert(answer.picked.bytes, answer.chosen, answer.before, answer.picked.name, answer.carried));
	};
	const side = makeSide(ctx, edits, {
		goToMark,
		removeAgent: (id) => {
			const change: Change = { marks: Object.fromEntries(marksOf(ctx.state).filter((m) => m.caller?.id === id).map((m) => [m.id, null])) };
			void ctx.change(change, { summary: "An agent's marks removed" });
		},
		restore: (number) => void attempt(zimmo.call("pdf.restore", { url, number }).then(reload), `Version ${number} put back`),
		extract,
		addFrom,
	});
	root.append(top, ...(strip ? [strip] : []), findBar, h("div", { class: "p-body" }, side.element, scroller));
	const finder = makeFinder(ctx, findBar, findInput, findCount, () => marks.drawAll(), sig);

	function drawTop(): void {
		pageNo.textContent = `page ${ctx.pos} of ${ctx.pages.length}`;
		for (const b of toolButtons) b.classList.toggle("p-on", b.dataset.tool === ctx.tool);
		const look = ctx.tool === "select" || ctx.tool === "sign" ? null : toolLook(ctx, ctx.tool);
		colorDot.style.setProperty("--c", look?.color ?? "transparent");
		colorButton.classList.toggle("p-none", !look);
		zoomLabel.textContent = `${Math.round(ctx.z * 100)}%`;
		// open, the button is drawn in ink, as Documents draws its own
		sideButton.setAttribute("aria-pressed", String(!!zimmo.instance.state.get("side")));
	}

	function goToMark(id: string): void {
		const m = marks.markById(id);
		if (!m) return;
		goTo(ctx, ctx.pages.findIndex((p) => p.obj === m.page) + 1, boundsOf(m).y);
		if (id.startsWith("pdf:")) return flash(m, "#8a93a3");
		if (ctx.tool !== "select") marks.setTool("select");
		marks.select(id);
	}
	function flash(m: Mark, color: string): void {
		ctx.flash = { obj: m.page, ...boundsOf(m), color };
		marks.drawAll();
		setTimeout(() => ((ctx.flash = null), marks.drawAll()), 1200);
	}

	async function extract(positions: number[]): Promise<void> {
		const stem = info.title.replace(/\.pdf$/i, "");
		const folder = url.replace(/[^/]*$/, "");
		const sorted = [...positions].sort((a, b) => a - b);
		const name = `${stem}, ${sorted.length > 1 ? `pages ${sorted.slice(0, -1).join(", ")} and ${sorted.at(-1)}` : `page ${sorted[0]}`}.pdf`;
		const newUrl = folder.startsWith("file://") ? `${folder}${encodeURIComponent(name)}` : `${folder}${name}`;
		await attempt(zimmo.call("pdf.extract", { url, pages: positions, newUrl }), `Saved beside it as ${name}`);
	}

	// ---- who hears what
	let pageTimer: ReturnType<typeof setTimeout> | undefined;
	ctx.changed = (what) => {
		if (what === "marks" || what === "pages") {
			if (what === "pages") layout(ctx);
			for (const sh of ctx.sheets.values()) showFields(ctx, sh);
			if (ctx.selected && !marks.markById(ctx.selected)) ctx.selected = null;
			marks.drawAll();
			if (zimmo.instance.state.get("side") && zimmo.instance.state.get("side") !== "outline") side.show();
		}
		if (what === "tool" || what === "select") side.show();
		if (what === "page") {
			clearTimeout(pageTimer);
			// where the PDF was left is written quietly: told to no agent (D.12)
			pageTimer = setTimeout(() => void zimmo.instance.state.set("page", ctx.pos, { quiet: true }), 250);
		}
		if (what === "zoom") void zimmo.instance.state.set("zoom", ctx.mode === "custom" ? Math.round(ctx.z * 100) / 100 : ctx.mode, { quiet: true });
		drawTop();
		colorMenu.hidden = colorMenu.hidden || what === "tool";
	};
	zimmo.on("instance", () => (side.show(), refitSoon(), drawTop()));
	// where the PDF was left is written when the page goes, too: a write the core has not answered waits for the next visit
	const leave = () => {
		if (zimmo.instance.state.get("page") !== ctx.pos) void zimmo.instance.state.set("page", ctx.pos, { quiet: true });
	};
	window.addEventListener("pagehide", leave, { signal: sig });
	document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && leave(), { signal: sig });
	zimmo.on("state", () => drawTop());

	// ---- the pages, where they were left
	const kept = zimmo.instance.state;
	const zoom = kept.get<number | "width" | "page">("zoom");
	ctx.mode = typeof zoom === "number" ? "custom" : (zoom ?? "width");
	if (typeof zoom === "number") ctx.z = zoom;
	side.show();
	// drawn as large as it is shown: on a canvas zoomed in the pages are drawn finer, so they stay sharp
	setShown(ctx, zimmo.view.scale);
	zimmo.on("view", (view, changed) => void (changed.includes("scale") && setShown(ctx, view.scale)));
	layout(ctx);
	await drawNear(ctx);
	// links, fields, the PDF's own marks and its outline come a moment after the first page
	void readAnnotations(ctx).then(() => {
		for (const sh of ctx.sheets.values()) fillSheet(ctx, sh, sig);
		marks.drawAll();
		side.show();
	});
	void outlineRead.then(() => side.show());
	goTo(ctx, Math.min(Number(kept.get("page") ?? 1) || 1, ctx.pages.length), 0, true);
	marks.drawAll();
	drawTop();

	let scrollFrame = 0;
	scroller.addEventListener("scroll", () => {
		cancelAnimationFrame(scrollFrame);
		scrollFrame = requestAnimationFrame(() => {
			void drawNear(ctx);
			const pos = currentPos(ctx);
			if (pos !== ctx.pos) {
				ctx.pos = pos;
				ctx.changed("page");
			}
		});
	}, { signal: sig });
	scroller.addEventListener("wheel", (e) => {
		if (!e.ctrlKey && !e.metaKey) return;
		e.preventDefault();
		setZoom(ctx, ctx.z * Math.exp(-e.deltaY * 0.01), { x: e.clientX, y: e.clientY });
	}, { passive: false, signal: sig });
	let refitTimer: ReturnType<typeof setTimeout> | undefined;
	const refitSoon = () => (clearTimeout(refitTimer), (refitTimer = setTimeout(() => refit(ctx), 60)));
	new ResizeObserver(refitSoon).observe(scroller);

	// ---- keys: the page is the app's own
	document.addEventListener("keydown", (e) => {
		const typing = (e.target as Element | null)?.closest?.("input, textarea");
		const mod = e.metaKey || e.ctrlKey;
		if (mod && e.key.toLowerCase() === "f") return void (e.preventDefault(), finder.open());
		if (typing) return;
		if (mod && e.key.toLowerCase() === "z") return void (e.preventDefault(), void undo(e.shiftKey));
		if (mod && e.key.toLowerCase() === "y") return void (e.preventDefault(), void undo(true));
		if (e.key === "Delete" || e.key === "Backspace") {
			if (marks.removeSelected()) e.preventDefault();
			return;
		}
		if (e.key === "Escape") {
			if (!findBar.hidden) finder.close();
			else if (ctx.tool !== "select") marks.setTool("select");
			else marks.select(null);
		}
	}, { signal: sig });

	// ---- what an agent can ask (D.13), and what the page works out
	const selected = () => (document.getSelection()?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 4000);
	const exposure = zimmo.expose({
		title: info.title,
		// named apart from the instance's own keys (page, zoom, side), which the computed values are laid over
		computed: () => ({ reading: ctx.pos, pageCount: ctx.pages.length, markCount: marksOf(ctx.state).length, toolInHand: ctx.tool, selected: selected() }),
		controls: makeControls(ctx, edits, (m) => {
			goTo(ctx, ctx.pages.findIndex((p) => p.obj === m.page) + 1, boundsOf(m).y);
			flash(m, m.caller?.color ?? "#8a93a3");
		}),
	});

	// told once the pointer rests, not at each word a selection passes
	let selectedSoon: ReturnType<typeof setTimeout> | undefined;
	document.addEventListener("selectionchange", () => {
		clearTimeout(selectedSoon);
		selectedSoon = setTimeout(() => exposure.changed(), 300);
	}, { signal: sig });

	// ---- what the PDF holds changed elsewhere (another page, an agent, another program): read it again at once (D.10)
	let behind = false;
	let versionsKnown = info.versions ?? 0;
	const readAgain = async (): Promise<void> => {
		// a change of this page's own still on its way would be undone by an older answer: read once it has landed
		if (sending) return void (behind = true);
		// pages being rewritten here: read again once they are (no change of marks may come to flush it)
		if (edits.busy) return void setTimeout(() => void readAgain(), 150);
		behind = false;
		const now = (await zimmo.call("pdf.open", { url }).catch(() => null)) as unknown as Opened | null;
		if (!now || sending) return void (behind = true);
		// its pages were rewritten elsewhere: the PDF itself is read again
		if (now.versions !== versionsKnown || (now.pages !== null && now.pages !== ctx.pages.length)) return reload();
		if (now.version === ctx.version) return;
		ctx.version = now.version;
		ctx.state = now.state ?? {};
		ctx.changed("marks");
	};
	zimmo.on("open", () => void readAgain());
	settled = () => {
		if (behind) void readAgain();
	};
}
