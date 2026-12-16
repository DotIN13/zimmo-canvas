// The pictures of a task's report (spec E.4): one for a step, one for the task's finding, in the
// kit's colours, so they read in light and in dark. Most show the work itself: an item or a card as
// it was then, a before and after, a gallery, a screenshot, a video or a sound. Free HTML the narrator
// wrote, often from a template, is shown by html-picture.ts; the rest are data drawn here: a checks
// row, a diff, a chart, the sources read, a long run's ring, a quote. Any may carry a caption.

import { File, Globe, ImageOff } from "lucide";
import type { Picture } from "../../api/gen/api.ts";
import { openUrl, type Bridge } from "../shared/app.ts";
import { h, icon, KEY } from "../shared/dom.ts";
import { kindOf as kindOfUrl } from "../../look/kinds.ts";
import { deckPicture, htmlPicture } from "./html-picture.ts";

const SVG = "http://www.w3.org/2000/svg";

/** An SVG element with attributes and children, made in the SVG namespace. */
function s(tag: string, attrs: Record<string, string | number>, ...children: (SVGElement | string)[]): SVGElement {
	const element = document.createElementNS(SVG, tag);
	for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
	for (const child of children) element.append(child);
	return element;
}

const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** One square a run, passed or not; past forty, a bar. */
function checks(picture: Record<string, unknown>, big: boolean): Element {
	const runs = Math.max(0, Math.round(num(picture.runs)));
	const passed = Math.min(runs, Math.max(0, Math.round(num(picture.passed))));
	const label = `${passed} of ${runs} passed`;
	if (runs > 40 || runs === 0) {
		const width = 160;
		return s("svg", { viewBox: `0 0 ${width + 90} 20`, class: "p-pic-svg", role: "img", "aria-label": label },
			s("rect", { x: 0, y: 5, width, height: 10, rx: 3, class: "p-pic-bad" }),
			s("rect", { x: 0, y: 5, width: runs ? (width * passed) / runs : 0, height: 10, rx: 3, class: "p-pic-good" }),
			s("text", { x: width + 8, y: 15, class: "p-pic-text" }, `${passed}/${runs}`));
	}
	const cell = big ? 18 : 12;
	const perRow = 20;
	const rows = Math.ceil(runs / perRow);
	const svg = s("svg", { viewBox: `0 0 ${perRow * (cell + 3) + 50} ${rows * (cell + 3)}`, class: "p-pic-svg", role: "img", "aria-label": label });
	for (let i = 0; i < runs; i++) svg.append(s("rect", { x: (i % perRow) * (cell + 3), y: Math.floor(i / perRow) * (cell + 3), width: cell, height: cell, rx: 3, class: i < passed ? "p-pic-good" : "p-pic-bad" }));
	svg.append(s("text", { x: perRow * (cell + 3) + 6, y: cell - 2, class: "p-pic-text" }, `${passed}/${runs}`));
	return svg;
}

/** Lines added and taken out, a bar a file, the four that changed most. */
function diff(picture: Record<string, unknown>): Element {
	const files = list(picture.files).map((f) => f as Record<string, unknown>).sort((a, b) => num(b.added) + num(b.removed) - (num(a.added) + num(a.removed))).slice(0, 4);
	const most = Math.max(1, ...files.map((f) => num(f.added) + num(f.removed)));
	const row = 20;
	const svg = s("svg", { viewBox: `0 0 320 ${files.length * row}`, class: "p-pic-svg", role: "img", "aria-label": `${files.length} files changed` });
	files.forEach((file, at) => {
		const name = str(file.path).split("/").pop() ?? "";
		const added = (120 * num(file.added)) / most;
		const removed = (120 * num(file.removed)) / most;
		svg.append(
			s("text", { x: 0, y: at * row + 14, class: "p-pic-text" }, name.length > 22 ? `${name.slice(0, 21)}…` : name),
			s("rect", { x: 140, y: at * row + 5, width: Math.max(added, 1), height: 10, rx: 2, class: "p-pic-good" }),
			s("rect", { x: 142 + added, y: at * row + 5, width: Math.max(removed, removed ? 1 : 0), height: 10, rx: 2, class: "p-pic-bad" }),
			s("text", { x: 150 + added + removed, y: at * row + 14, class: "p-pic-text p-pic-faint" }, `+${num(file.added)} −${num(file.removed)}`),
		);
	});
	return svg;
}

/** Bars with their labels under them, the last in the accent, the axis named by the unit. */
function chart(picture: Record<string, unknown>, big: boolean): Element {
	const labels = list(picture.labels).map(String).slice(0, 12);
	const values = list(picture.values).map(num).slice(0, labels.length);
	const top = Math.max(1, ...values.map((v) => Math.abs(v)));
	const height = big ? 110 : 56;
	const bar = big ? 44 : 26;
	const gap = big ? 28 : 12;
	const width = labels.length * (bar + gap) - gap;
	// numbers above the bars, labels under them; the title is the caption, outside the drawing
	const svg = s("svg", { viewBox: `0 -16 ${width} ${height + 34}`, class: "p-pic-svg p-pic-bars", role: "img", "aria-label": `${str(picture.title)} ${str(picture.unit)}`.trim() || "A chart" });
	values.forEach((value, at) => {
		const tall = height * (Math.abs(value) / top);
		const x = at * (bar + gap);
		svg.append(
			s("rect", { x, y: height - tall, width: bar, height: Math.max(tall, 1), rx: 4, class: at === values.length - 1 ? "p-pic-accent" : "p-pic-muted" }),
			s("text", { x: x + bar / 2, y: height + 15, "text-anchor": "middle", class: "p-pic-text p-pic-faint" }, labels[at]!.slice(0, 10)),
			s("text", { x: x + bar / 2, y: height - tall - 5, "text-anchor": "middle", class: "p-pic-text p-pic-strong" }, String(value)),
		);
	});
	const caption = [str(picture.title), str(picture.unit) && `(${str(picture.unit)})`].filter(Boolean).join(" ");
	return caption ? h("div", { class: "p-pic-chart-box" }, h("figcaption", { class: "p-pic-caption" }, caption), svg) : svg;
}

/** A long run: a ring, how far, and what is left. */
function progress(picture: Record<string, unknown>): Element {
	const of = Math.max(1, num(picture.of));
	const done = Math.min(of, Math.max(0, num(picture.done)));
	const r = 13;
	const c = 2 * Math.PI * r;
	return s("svg", { viewBox: "0 0 220 34", class: "p-pic-svg", role: "img", "aria-label": `${done} of ${of}` },
		s("circle", { cx: 17, cy: 17, r, fill: "none", class: "p-pic-track", "stroke-width": 5 }),
		s("circle", { cx: 17, cy: 17, r, fill: "none", class: "p-pic-ring", "stroke-width": 5, "stroke-linecap": "round", "stroke-dasharray": `${(c * done) / of} ${c}`, transform: "rotate(-90 17 17)" }),
		s("text", { x: 40, y: 15, class: "p-pic-text p-pic-strong" }, `${done} of ${of}`),
		s("text", { x: 40, y: 30, class: "p-pic-text p-pic-faint" }, str(picture.left)));
}

/** A source's address, as a link may hold it: a web page only, never javascript: or data:. */
export function webAddress(url: string): string | undefined {
	return /^https?:\/\//i.test(url.trim()) ? url.trim() : undefined;
}

/** A short hash of words (FNV-1a), for a key. */
function hash(words: string): string {
	let value = 0x811c9dc5;
	for (let at = 0; at < words.length; at++) value = Math.imul(value ^ words.charCodeAt(at), 0x01000193);
	return (value >>> 0).toString(36);
}

type Shown = { kind?: string; url?: string; still?: string; title?: string };

/** The last part of an address, as it reads: "plan.pdf". */
function fileName(url: string): string {
	const last = url.replace(/\/+$/, "").split("/").pop() ?? "";
	try {
		return decodeURIComponent(last);
	} catch {
		return last;
	}
}

/** What a piece of the work is, by its address where it does not say. */
function kindOf(one: Shown): "picture" | "video" | "audio" | "file" | "page" {
	const url = str(one.url);
	const kind = kindOfUrl(url);
	if (one.kind === "video" || kind === "video") return "video";
	if (one.kind === "audio" || kind === "sound") return "audio";
	if (one.still || one.kind === "image" || ["picture", "item", "card", "canvas"].includes(kind)) return "picture";
	return webAddress(url) ? "page" : "file";
}

/** One piece of the work: how it looked then where that was kept, else as it is now; what has no look, by its name. Pressed, it opens. */
export function thing(zimmo: Bridge, one: Shown, { name = true, tag = "", wide = false }: { name?: boolean; tag?: string; wide?: boolean } = {}): HTMLElement {
	const url = str(one.url);
	const kind = kindOf(one);
	// a screenshot from outside the deck is named as its file was, which says nothing to a reader
	const named = name && url ? str(one.title) || (kind === "picture" ? "" : fileName(url)) : "";
	const image = h("img", { alt: str(one.title), loading: "lazy" }) as HTMLImageElement;
	// what cannot be shown keeps its place, so the tiles beside it do not jump
	const blank = () => image.replaceWith(h("span", { class: "p-thing-blank" }, icon(kind === "page" ? Globe : kind === "file" ? File : ImageOff, 18)));
	// nothing kept, or what was kept is gone: the item as it is now, drawn by the core
	const now = () => {
		if (kind === "page" || kind === "file") return blank();
		if (url.startsWith("#asset/")) {
			image.addEventListener("error", blank, { once: true });
			return void (image.src = zimmo.file(url));
		}
		if (!/^#(item|card|canvas)\//.test(url)) return blank();
		void deckPicture(zimmo, url, wide ? 1024 : 512)
			.then((address) => (address ? void (image.src = address) : blank()))
			.catch(blank);
	};
	if (one.still) {
		image.addEventListener("error", now, { once: true });
		image.src = one.still;
	} else queueMicrotask(now);
	const inside = [image, tag && h("span", { class: "p-thing-tag" }, tag), named && h("span", { class: "p-thing-name" }, named)];
	const className = `p-thing${tag === "After" ? " p-thing-after" : ""}`;
	return url.startsWith("#") || kind === "page" ? h("button", { class: className, type: "button", title: `Open ${str(one.title) || url}`, onclick: () => void openUrl(zimmo, url) }, inside) : h("div", { class: className }, inside);
}

/** A video or a sound of the deck, with its controls; it plays only when pressed. */
function media(zimmo: Bridge, one: Shown): HTMLElement {
	return h(one.kind === "audio" ? "audio" : "video", { src: zimmo.file(str(one.url)), controls: true, preload: "metadata", "aria-label": str(one.title) });
}

/** One piece of the work, played where it plays and looked at where it does not. */
export function piece(zimmo: Bridge, one: Shown, how?: Parameters<typeof thing>[2]): HTMLElement {
	const kind = kindOf(one);
	return kind === "video" || kind === "audio" ? h("div", { class: "p-thing" }, media(zimmo, { ...one, kind }), how?.name !== false && str(one.title) && h("span", { class: "p-thing-name" }, str(one.title))) : thing(zimmo, one, how);
}

/** A picture from its data; null for a kind this app does not know. `big` is the task's own. */
export function drawPicture(zimmo: Bridge, picture: Picture | null | undefined, big = false): HTMLElement | null {
	if (!picture || typeof picture !== "object") return null;
	const data = picture as unknown as Record<string, unknown>;
	const caption = str(data.caption);
	// keyed by what it shows, so a report drawn again in place keeps a picture that is the same and
	// replaces one that is not, shadow root and late-loading image included
	const key = `${big ? "big" : "small"} ${hash(JSON.stringify(picture))}`;
	const box = (child: Element | null) => (child ? h("figure", { class: `p-pic p-pic-${picture.kind}${big ? " p-pic-big" : ""}`, [KEY]: key }, child, caption && h("figcaption", { class: "p-pic-caption" }, caption)) : null);
	switch (picture.kind) {
		case "html":
			return str(data.html).trim() ? box(htmlPicture(zimmo, str(data.html), big)) : null;
		case "checks":
			return box(checks(data, big));
		case "diff":
			return box(diff(data));
		case "chart":
			return box(chart(data, big));
		case "progress":
			return box(progress(data));
		case "quote":
			return box(h("blockquote", { class: "p-pic-quote" }, str(data.text)));
		case "sources":
			return box(
				h("div", { class: "p-pic-sources" }, list(data.items).slice(0, 6).map((item) => {
					const one = item as Record<string, unknown>;
					let host = "";
					try {
						host = new URL(str(one.url)).hostname.replace(/^www\./, "");
					} catch {}
					return h("a", { class: "p-pic-source", href: webAddress(str(one.url)), target: "_blank", rel: "noopener", title: str(one.url) }, h("b", null, str(one.title) || host || "A source"), host && h("span", null, host));
				})),
			);
		case "item":
		case "image":
			return data.url || data.still ? box(thing(zimmo, data, { wide: big })) : null;
		case "video":
		case "audio":
			return data.url ? box(media(zimmo, data)) : null;
		case "compare": {
			const [before, after] = [data.before, data.after] as Shown[];
			if (!before || !after) return null;
			return box(h("div", { class: "p-things" }, piece(zimmo, before, { tag: "Before", name: false, wide: big }), piece(zimmo, after, { tag: "After", name: false, wide: big })));
		}
		case "gallery": {
			const items = (list(data.items) as Shown[]).slice(0, 6);
			return items.length ? box(h("div", { class: "p-things" }, items.map((one) => piece(zimmo, one, { wide: big })))) : null;
		}
		default:
			return null;
	}
}
