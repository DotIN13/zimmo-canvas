// A mark as SVG, in the page's own points: the mark itself, the outline of what a press on it would
// take, and the handles it is resized by. Nothing here is kept or listens.

import { boundsOf, ON_WORDS, type Mark } from "./model.ts";

const SVG = "http://www.w3.org/2000/svg";

export function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number | undefined> = {}, ...kids: Node[]): SVGElementTagNameMap[K] {
	const e = document.createElementNS(SVG, tag);
	for (const [k, v] of Object.entries(attrs)) if (v !== undefined) e.setAttribute(k, String(v));
	e.append(...kids);
	return e;
}
const pathOf = (s: number[]) => s.reduce((d, v, i) => d + (i % 2 ? `,${v}` : `${i ? " L" : "M"}${v}`), "");

function arrowHead(p: number[], w: number): string {
	const [x1, y1, x2, y2] = [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 0];
	const a = Math.atan2(y2 - y1, x2 - x1);
	const L = Math.max(8, w * 4);
	return `M${x2 - L * Math.cos(a - 0.45)},${y2 - L * Math.sin(a - 0.45)} L${x2},${y2} L${x2 - L * Math.cos(a + 0.45)},${y2 - L * Math.sin(a + 0.45)}`;
}

/** One mark as SVG, in the page's own space. */
export function shape(m: Mark): SVGGElement {
	const g = el("g", { "data-mark": m.id, class: `p-mark p-${m.kind}` });
	const c = m.color;
	const w = m.width ?? 2;
	const line = (d: string, width: number) => el("path", { d, stroke: c, "stroke-width": width, fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" });
	switch (m.kind) {
		case "highlight":
			for (const r of m.rects ?? []) g.append(el("rect", { x: r.x, y: r.y, width: r.w, height: r.h, fill: c, class: "p-hl" }));
			break;
		case "underline":
		case "strike":
			for (const r of m.rects ?? []) {
				const y = r.y + r.h * (m.kind === "underline" ? 0.92 : 0.55);
				g.append(line(`M${r.x},${y} H${r.x + r.w}`, Math.max(0.6, Math.min(2, r.h / 14))));
			}
			break;
		case "pen":
		case "signature":
			for (const s of m.points ?? []) g.append(line(s.length === 2 ? `M${s[0]},${s[1]} l0.01,0` : pathOf(s), m.kind === "signature" ? (m.width ?? 1.6) : w));
			break;
		case "box": {
			const b = m.box!;
			g.append(el("rect", { x: b.x, y: b.y, width: b.w, height: b.h, stroke: c, "stroke-width": w, fill: "none" }));
			break;
		}
		case "oval": {
			const b = m.box!;
			g.append(el("ellipse", { cx: b.x + b.w / 2, cy: b.y + b.h / 2, rx: b.w / 2, ry: b.h / 2, stroke: c, "stroke-width": w, fill: "none" }));
			break;
		}
		case "line":
		case "arrow": {
			const p = m.points?.[0] ?? [0, 0, 0, 0];
			g.append(line(`M${p[0]},${p[1]} L${p[2]},${p[3]}`, w));
			if (m.kind === "arrow") g.append(line(arrowHead(p, w), w));
			break;
		}
		case "text": {
			const b = m.box!;
			const fo = el("foreignObject", { x: b.x, y: b.y, width: Math.max(b.w, 1), height: Math.max(b.h, 1) });
			const words = document.createElement("div");
			words.className = "p-typed";
			words.style.cssText = `font-size:${m.size ?? 14}px;color:${c}`;
			words.textContent = m.text ?? "";
			fo.append(words);
			g.append(fo);
			break;
		}
		case "note": {
			const b = m.box!;
			g.append(el("path", { d: `M${b.x},${b.y} h${b.w} v${b.h * 0.7} l${-b.w * 0.3},${b.h * 0.3} h${-b.w * 0.7} z`, fill: c, stroke: "#00000040", "stroke-width": 0.6 }));
			g.append(el("path", { d: `M${b.x + b.w * 0.2},${b.y + b.h * 0.3} h${b.w * 0.6} M${b.x + b.w * 0.2},${b.y + b.h * 0.5} h${b.w * 0.45}`, stroke: "#00000060", "stroke-width": 0.9 }));
			break;
		}
	}
	return g;
}

/** The outline of what a press would take, following the mark's shape. */
export function outline(m: Mark, cls: string): SVGElement {
	const a = { class: cls, "vector-effect": "non-scaling-stroke", fill: "none" };
	if (m.kind === "line" || m.kind === "arrow" || m.kind === "pen") {
		const g = el("g", a);
		for (const s of m.points ?? []) g.append(el("path", { d: m.kind === "pen" ? pathOf(s) : `M${s[0]},${s[1]} L${s[2]},${s[3]}`, "vector-effect": "non-scaling-stroke" }));
		return g;
	}
	if (m.rects) {
		const g = el("g", a);
		for (const r of m.rects) g.append(el("rect", { x: r.x - 1, y: r.y - 1, width: r.w + 2, height: r.h + 2, "vector-effect": "non-scaling-stroke" }));
		return g;
	}
	const b = boundsOf(m);
	if (m.kind === "oval") return el("ellipse", { ...a, cx: b.x + b.w / 2, cy: b.y + b.h / 2, rx: b.w / 2, ry: b.h / 2 });
	return el("rect", { ...a, x: b.x, y: b.y, width: b.w, height: b.h });
}

const resizable = (m: Mark) => !ON_WORDS.has(m.kind) && m.kind !== "note";
export const movable = (m: Mark) => !ON_WORDS.has(m.kind);

export function handles(m: Mark): { part: string; x: number; y: number }[] {
	if (m.kind === "line" || m.kind === "arrow") {
		const p = m.points?.[0] ?? [0, 0, 0, 0];
		return [
			{ part: "a", x: p[0]!, y: p[1]! },
			{ part: "b", x: p[2]!, y: p[3]! },
		];
	}
	if (!resizable(m)) return [];
	const b = boundsOf(m);
	return [
		{ part: "nw", x: b.x, y: b.y },
		{ part: "ne", x: b.x + b.w, y: b.y },
		{ part: "sw", x: b.x, y: b.y + b.h },
		{ part: "se", x: b.x + b.w, y: b.y + b.h },
	];
}
