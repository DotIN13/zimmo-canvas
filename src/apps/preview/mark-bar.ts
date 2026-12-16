// What can be done to the selected mark: the bar over it (its colour, its width or size, a comment,
// taking it away) and the box its comment is written in.

import { MessageSquare, Trash2 } from "lucide";
import { ICON } from "../shared/controls.ts";
import { h, icon } from "../shared/dom.ts";
import { boundsOf, COLORS, SIZES, STROKED, WIDTHS, type Mark } from "./model.ts";
import { rectOnScreen, type Ctx } from "./view.ts";

export interface MarkBar {
	/** Puts the bar by the selected mark, or away when there is none. */
	place(): void;
	/** Opens the comment of this mark under the bar; null closes it. */
	comment(id: string | null): void;
	/** Puts the pointer's caret in the open comment. */
	focus(): void;
}

/** `shown` is a mark as it is drawn now, which differs while it is dragged; `remove` takes the selected one away. */
export function markBar(ctx: Ctx, host: { shown(mark: Mark): Mark; remove(): void }, sig: AbortSignal): MarkBar {
	let commenting: string | null = null;
	const bar = h("div", { class: "p-bar z-panel", hidden: true });
	const commentArea = h("textarea", { class: "z-input", placeholder: "A comment, then Enter", "aria-label": "Comment" });
	const commentBox = h("div", { class: "p-comment z-panel", hidden: true }, commentArea);
	ctx.root.append(bar, commentBox);
	let barFor = "";
	const saveComment = () => {
		const id = commentBox.dataset.for;
		const m = id ? ctx.state.marks?.[id] : undefined;
		if (m && (m.comment ?? "") !== commentArea.value) void ctx.change({ marks: { [m.id]: { ...m, comment: commentArea.value } } }, { summary: "Comment written" });
	};
	commentArea.addEventListener("change", saveComment, { signal: sig });
	commentArea.addEventListener("keydown", (e) => {
		e.stopPropagation();
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			saveComment();
			commenting = null;
			place();
		}
		if (e.key === "Escape") (commenting = null), place();
	}, { signal: sig });

	function recolor(m: Mark, color: string): void {
		// recolouring a mark that exists is not a use of its tool (D.13)
		void ctx.change({ marks: { [m.id]: { ...m, color } } }, { summary: "Colour changed" });
	}
	function rewidth(m: Mark, width: number): void {
		void ctx.change({ marks: { [m.id]: m.kind === "text" ? { ...m, size: width } : { ...m, width } } }, { summary: "Width changed" });
	}

	function place(): void {
		const m = ctx.selected && ctx.tool === "select" ? ctx.state.marks?.[ctx.selected] : undefined;
		if (!m) {
			bar.hidden = true;
			commentBox.hidden = true;
			barFor = "";
			return;
		}
		const sh = ctx.sheets.get(m.page);
		if (!sh) return void (bar.hidden = true);
		const key = `${m.id}${m.color}${m.width ?? m.size ?? ""}${m.comment ? 1 : 0}`;
		if (barFor !== key) buildBar(m), (barFor = key);
		const area = ctx.root.getBoundingClientRect();
		const r = rectOnScreen(ctx, sh, boundsOf(host.shown(m)));
		const view = ctx.scroller.getBoundingClientRect();
		bar.hidden = r.bottom < view.top || r.top > view.bottom;
		const bw = bar.offsetWidth;
		const bh = bar.offsetHeight;
		let x = (r.left + r.right) / 2 - area.left - bw / 2;
		let y = r.top - area.top - bh - 10;
		if (y < view.top - area.top + 4) y = r.bottom - area.top + 10;
		x = Math.max(6, Math.min(area.width - bw - 6, x));
		bar.style.transform = `translate(${x}px, ${y}px)`;
		commentBox.hidden = commenting !== m.id || bar.hidden;
		if (!commentBox.hidden) {
			if (commentBox.dataset.for !== m.id) {
				commentArea.value = m.comment ?? "";
				commentBox.dataset.for = m.id;
			}
			const below = y > r.top - area.top ? y + bh + 6 : y + bh + 6 + (r.bottom - r.top) + 20;
			commentBox.style.transform = `translate(${Math.max(6, Math.min(area.width - commentBox.offsetWidth - 6, x))}px, ${below}px)`;
		}
	}

	function buildBar(m: Mark): void {
		bar.replaceChildren();
		const add = (child: Node) => bar.append(child);
		for (const c of COLORS) {
			const swatch = h("button", { class: `p-swatch${c.value === m.color ? " p-on" : ""}`, type: "button", title: c.name, "aria-label": c.name, onclick: () => recolor(m, c.value) });
			swatch.style.setProperty("--c", c.value);
			add(swatch);
		}
		const sep = () => add(h("span", { class: "p-sep" }));
		if (STROKED.has(m.kind)) {
			sep();
			for (const w of WIDTHS) add(h("button", { class: `p-width${w === m.width ? " p-on" : ""}`, type: "button", title: `Width ${w}`, "aria-label": `Width ${w}`, onclick: () => rewidth(m, w) }, h("i", { style: `height:${w + 1}px` })));
		}
		if (m.kind === "text") {
			sep();
			SIZES.forEach((s, i) => add(h("button", { class: `p-width p-letter${s === m.size ? " p-on" : ""}`, type: "button", title: `Size ${s}`, onclick: () => rewidth(m, s) }, ["S", "M", "L"][i]!)));
		}
		sep();
		add(h("button", { class: `z-icon-button${m.comment ? " p-has" : ""}`, type: "button", title: m.comment ? `Comment: ${m.comment}` : "Add a comment", "aria-label": "Comment", onclick: () => {
			commenting = commenting === m.id ? null : m.id;
			commentBox.dataset.for = "";
			place();
			commentArea.focus();
		} }, icon(MessageSquare, ICON.button)));
		add(h("button", { class: "z-icon-button", type: "button", title: "Remove (Delete)", "aria-label": "Remove", onclick: () => host.remove() }, icon(Trash2, ICON.button)));
	}

	return {
		place,
		comment: (id) => void (commenting = id),
		focus: () => commentArea.focus(),
	};
}
