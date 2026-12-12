// The side panel, on demand: the pages as small pictures (turn, remove, drag to move, add a blank
// page), the PDF's own outline, every mark with who made it and its comment, and the versions the
// PDF was before its pages were rewritten. Pressing one goes to it. Which tab is open is the
// instance's own state (D.12).

import { FilePlus, Plus, RotateCw, X } from "lucide";
import { AnnotationMode } from "pdfjs-dist";
import { choice, ICON, iconButton } from "../shared/controls.ts";
import { h, icon } from "../shared/dom.ts";
import { attempt } from "../shared/panels.ts";
import { ago } from "../shared/time.ts";
import { cameWith } from "./links.ts";
import { boundsOf, marksOf, NAMES, type Mark } from "./model.ts";
import type { PageEdits } from "./pages.ts";
import { goTo, type Ctx } from "./view.ts";

export type Tab = "pages" | "outline" | "marks" | "versions";

export interface Side {
	readonly element: HTMLElement;
	show(): void;
	forget(): void;
	/** The pages chosen together, counted as they stand. */
	chosen(): number[];
}

export interface SideActions {
	goToMark(id: string): void;
	removeAgent(id: string): void;
	restore(number: number): void;
	/** Takes pages (counted as they stand) out as a PDF of their own. */
	extract(positions: number[]): Promise<void>;
	/** Adds pages of another PDF: a file dropped, or null to pick one from the library; before a page. */
	addFrom(file: File | null, before?: number): Promise<void>;
}

export function makeSide(ctx: Ctx, edits: PageEdits, actions: SideActions): Side {
	const body = h("div", { class: "p-side-list" });
	const tabs = choice<Tab>(
		[
			{ value: "pages", label: "Pages" },
			{ value: "outline", label: "Outline" },
			{ value: "marks", label: "Marks" },
			{ value: "versions", label: "Versions" },
		],
		"pages",
		(tab) => {
			void ctx.zimmo.instance.state.set("side", tab);
			show();
		},
		"What the side panel shows",
	);
	const element = h("aside", { class: "p-side", hidden: true }, h("div", { class: "p-side-head" }, tabs.element), body);
	const thumbs = new Map<number, HTMLCanvasElement>();

	const tab = () => ctx.zimmo.instance.state.get<Tab>("side");

	function show(): void {
		const now = tab();
		element.hidden = !now;
		if (!now) return;
		tabs.set(now);
		body.replaceChildren(...(now === "pages" ? pages() : now === "outline" ? outline() : now === "marks" ? marks() : [h("p", { class: "a-hint" }, "Reading the versions…")]));
		if (now === "versions") void versions();
	}

	/** The small pictures chosen together (Shift and Command with a press, as in a list), by the page's own number. */
	const chosen = new Set<number>();
	let anchor: number | null = null;
	const chosenPositions = () => ctx.pages.map((p, i) => (chosen.has(p.obj) ? i + 1 : 0)).filter(Boolean);

	/** A small picture, drawn only once it comes into view: a PDF of hundreds of pages stays light. */
	function thumb(obj: number): HTMLCanvasElement {
		let c = thumbs.get(obj);
		if (c) return c;
		const info = ctx.pages.find((p) => p.obj === obj)!;
		c = document.createElement("canvas");
		const canvas = c;
		const near = new IntersectionObserver((seen) => {
			if (!seen.some((s) => s.isIntersecting)) return;
			near.disconnect();
			const viewport = info.page.getViewport({ scale: 0.4, rotation: 0 });
			canvas.width = Math.ceil(viewport.width);
			canvas.height = Math.ceil(viewport.height);
			void info.page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise.catch(() => undefined);
		}, { rootMargin: "400px" });
		requestAnimationFrame(() => near.observe(canvas));
		thumbs.set(obj, c);
		return c;
	}

	function pages(): Node[] {
		for (const obj of [...chosen]) if (!ctx.pages.some((p) => p.obj === obj)) chosen.delete(obj);
		const rows = ctx.pages.map((info, i) => {
			const turn = (((info.rotate + (ctx.state.turns?.[String(info.obj)] ?? 0)) % 360) + 360) % 360;
			const k = 112 / Math.max(info.w, info.h);
			const pic = h("div", { class: "p-thumb-pic" });
			pic.style.width = `${(turn % 180 ? info.h : info.w) * k}px`;
			pic.style.height = `${(turn % 180 ? info.w : info.h) * k}px`;
			const c = thumb(info.obj);
			c.style.width = `${info.w * k}px`;
			c.style.height = `${info.h * k}px`;
			c.style.transform = `translate(-50%, -50%) rotate(${turn}deg)`;
			pic.append(c);
			const row = h(
				"div",
				{ class: `p-thumb${i + 1 === ctx.pos ? " p-now" : ""}${chosen.has(info.obj) ? " p-chosen" : ""}`, "data-obj": String(info.obj), "data-pos": String(i + 1), "aria-selected": String(chosen.has(info.obj)) },
				pic,
				h("span", { class: "p-thumb-n" }, String(i + 1)),
				h(
					"div",
					{ class: "p-thumb-tools" },
					iconButton(RotateCw, "Turn the page a quarter to the right", () => void attempt(edits.turn([i + 1], 90))),
					ctx.pages.length > 1 ? iconButton(X, "Remove the page", () => void attempt(edits.remove([i + 1]))) : null,
				),
			);
			drag(row, i + 1);
			return row;
		});
		const together = chosen.size > 1
			? h(
					"div",
					{ class: "p-chosen-bar" },
					h("span", { class: "z-muted" }, `${chosen.size} pages chosen`),
					h("button", { class: "z-button z-button-small", type: "button", onclick: () => void attempt(actions.extract(chosenPositions())) }, "Take out as a PDF"),
					h("button", { class: "z-button z-button-small", type: "button", onclick: () => void attempt(edits.turn(chosenPositions(), 90)) }, "Turn"),
					h("button", { class: "z-button z-button-small z-button-danger", type: "button", disabled: chosen.size >= ctx.pages.length, onclick: () => void attempt(edits.remove(chosenPositions()).then(() => chosen.clear())) }, "Remove"),
				)
			: null;
		const add = h("div", { class: "p-add-row" },
			h("button", { class: "z-button z-button-small p-add-page", type: "button", onclick: () => void attempt(edits.blank(ctx.pos + 1)) }, icon(Plus, ICON.small), h("span", null, "Blank page")),
			h("button", { class: "z-button z-button-small p-add-pdf", type: "button", onclick: () => void actions.addFrom(null) }, icon(FilePlus, ICON.small), h("span", null, "Pages of a PDF")),
		);
		return [...(together ? [together] : []), ...rows, add, h("p", { class: "a-hint p-drop-hint" }, "Drop a PDF here to add its pages.")];
	}

	// a PDF dropped on the small pictures adds its pages (3.19)
	body.addEventListener("dragover", (e) => {
		if (tab() !== "pages" || !e.dataTransfer?.types.includes("Files")) return;
		e.preventDefault();
		body.classList.add("p-dropping");
	});
	body.addEventListener("dragleave", () => body.classList.remove("p-dropping"));
	body.addEventListener("drop", (e) => {
		body.classList.remove("p-dropping");
		const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
		if (tab() !== "pages" || !file) return;
		e.preventDefault();
		const over = (e.target as Element).closest<HTMLElement>(".p-thumb");
		void actions.addFrom(file, over ? Number(over.dataset.pos) : ctx.pages.length + 1);
	});

	/** A press on a small picture: alone, it goes to the page; with Shift it chooses a run, with Command one more. Dragging moves the chosen ones together. */
	function drag(row: HTMLElement, pos: number): void {
		row.addEventListener("pointerdown", (e) => {
			if (e.button !== 0 || (e.target as Element).closest("button")) return;
			const obj = Number(row.dataset.obj);
			if (e.shiftKey || e.metaKey || e.ctrlKey) {
				e.preventDefault();
				if (e.shiftKey && anchor !== null) {
					const from = ctx.pages.findIndex((p) => p.obj === anchor);
					const [a, b] = [Math.min(from, pos - 1), Math.max(from, pos - 1)];
					for (let i = a; i <= b; i++) chosen.add(ctx.pages[i]!.obj);
				} else if (chosen.has(obj)) chosen.delete(obj);
				else chosen.add(obj);
				anchor = obj;
				show();
				return;
			}
			const y0 = e.clientY;
			let dragging = false;
			let before: number | undefined;
			const line = h("div", { class: "p-drop" });
			row.setPointerCapture(e.pointerId);
			const move = (ev: PointerEvent) => {
				if (!dragging && Math.abs(ev.clientY - y0) < 5) return;
				dragging = true;
				row.classList.add("p-lifted");
				row.style.transform = `translateY(${ev.clientY - y0}px)`;
				const others = [...body.querySelectorAll<HTMLElement>(".p-thumb")].filter((t) => t !== row);
				const next = others.find((t) => {
					const b = t.getBoundingClientRect();
					return ev.clientY < b.top + b.height / 2;
				});
				before = next ? Number(next.dataset.pos) : ctx.pages.length + 1;
				body.insertBefore(line, next ?? body.querySelector(".p-add-row"));
			};
			const up = () => {
				row.removeEventListener("pointermove", move);
				line.remove();
				row.classList.remove("p-lifted");
				row.style.transform = "";
				// the chosen ones move together when the one dragged is among them
				const moving = chosen.has(obj) && chosen.size > 1 ? chosenPositions() : [pos];
				if (dragging && before !== undefined) void attempt(edits.move(moving, before));
				else if (!dragging) {
					chosen.clear();
					chosen.add(obj);
					anchor = obj;
					goTo(ctx, pos);
					show();
				}
			};
			row.addEventListener("pointermove", move);
			row.addEventListener("pointerup", up, { once: true });
		});
	}

	function outline(): Node[] {
		if (!ctx.outline.length) return [h("p", { class: "a-hint" }, "This PDF has no outline.")];
		return ctx.outline.map((o) => {
			const pos = o.obj === null ? 0 : ctx.pages.findIndex((p) => p.obj === o.obj) + 1;
			return h("button", { class: "a-item", type: "button", disabled: !pos, style: `padding-left:${8 + (o.title.length - o.title.trimStart().length) * 6}px`, onclick: () => goTo(ctx, pos, o.y ?? 0) }, h("span", { class: "a-item-words" }, h("b", null, o.title.trim())), h("span", { class: "a-item-end" }, pos ? String(pos) : ""));
		});
	}

	function marks(): Node[] {
		const posOf = (m: Mark) => ctx.pages.findIndex((p) => p.obj === m.page) + 1;
		const list = [...cameWith(ctx), ...marksOf(ctx.state)].filter((m) => posOf(m) > 0).sort((a, b) => posOf(a) - posOf(b) || boundsOf(a).y - boundsOf(b).y);
		const agents = new Map<string, { name: string; count: number }>();
		for (const m of marksOf(ctx.state)) if (m.caller?.kind === "agent" && m.caller.id) agents.set(m.caller.id, { name: m.caller.name ?? "An agent", count: (agents.get(m.caller.id)?.count ?? 0) + 1 });
		const head = h(
			"div",
			{ class: "p-marks-head" },
			h("span", { class: "z-muted" }, `${list.length} ${list.length === 1 ? "mark" : "marks"}`),
			[...agents].map(([id, a]) => h("button", { class: "z-button z-button-small", type: "button", title: `Remove every mark ${a.name} made, in one change`, onclick: () => actions.removeAgent(id) }, `Remove ${a.name}'s ${a.count}`)),
		);
		if (!list.length) return [head, h("p", { class: "a-hint" }, "No marks yet. Select words, or pick a tool in the top row.")];
		return [
			head,
			...list.map((m) =>
				h(
					"button",
					{ class: "a-item p-mark-row", type: "button", "aria-current": String(ctx.selected === m.id), "data-mark": m.id, onclick: () => actions.goToMark(m.id) },
					h("span", { class: "p-mark-swatch", style: `--c:${m.color}` }),
					h(
						"span",
						{ class: "p-mark-words" },
						h("span", { class: "p-mark-line" }, h("b", null, NAMES[m.kind]), h("span", { class: "z-faint" }, `page ${posOf(m)}`)),
						h("span", { class: "p-who", style: `--c:${m.caller?.color ?? (m.caller?.kind === "person" ? "var(--z-ink)" : "#8a93a3")}` }, `${m.caller?.name ?? "Someone"}${m.id.startsWith("pdf:") ? ", in the PDF" : ""}`),
						m.comment || m.text ? h("span", { class: "p-mark-comment" }, m.comment || m.text) : null,
					),
				),
			),
		];
	}

	async function versions(): Promise<void> {
		const list = (await ctx.zimmo.call("pdf.versions", { url: ctx.file }).catch(() => [])) as { number: number; time?: number; bytes?: number }[];
		if (tab() !== "versions") return;
		body.replaceChildren(
			...(list.length
				? list.map((v) => h("div", { class: "a-item" }, h("span", { class: "a-item-words" }, h("b", null, `Version ${v.number}`), h("span", null, v.time ? ago(v.time) : "")), h("button", { class: "z-button z-button-small", type: "button", onclick: () => actions.restore(v.number) }, "Put back")))
				: [h("p", { class: "a-hint" }, "The PDF as it came. A version is kept each time its pages are rewritten.")]),
		);
	}

	return { element, show, forget: () => thumbs.clear(), chosen: () => chosenPositions() };
}
