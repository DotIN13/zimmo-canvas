// Find and replace in a document (3.18), drawn in the app's own kit rather than CodeMirror's: one row
// to find, with how many matches there are and which one the caret is on, the way through them and
// three switches (match case, a pattern, whole words); a second row, opened on demand, to replace.
// Enter goes to the next match and Shift Enter to the one before; Escape closes. The finding itself
// is CodeMirror's (@codemirror/search): this is only its panel.

import { findNext, findPrevious, getSearchQuery, replaceAll, replaceNext, SearchQuery, setSearchQuery, closeSearchPanel } from "@codemirror/search";
import type { EditorView, Panel, ViewUpdate } from "@codemirror/view";
import { ChevronDown, ChevronUp, Replace, X } from "lucide";
import { button, iconButton } from "../shared/controls.ts";
import { h } from "../shared/dom.ts";

/** Beyond this many matches the count says "1000+": counting further is not worth the wait. */
const MOST_COUNTED = 1000;

/** How many matches the query has in the document, and which one is selected (0 when none is). */
export function countMatches(view: EditorView, query: SearchQuery): { total: number; current: number } {
	if (!query.valid || !query.search) return { total: 0, current: 0 };
	const { from, to } = view.state.selection.main;
	const cursor = query.getCursor(view.state) as Iterator<{ from: number; to: number }>;
	let total = 0;
	let current = 0;
	for (let next = cursor.next(); !next.done && total < MOST_COUNTED; next = cursor.next()) {
		total++;
		if (next.value.from === from && next.value.to === to) current = total;
	}
	return { total, current };
}

export function findPanel(view: EditorView): Panel {
	const was = getSearchQuery(view.state);
	let flags = { caseSensitive: was.caseSensitive, regexp: was.regexp, wholeWord: was.wholeWord };
	const field = h("input", { class: "z-input d-find-field", placeholder: "Find", "aria-label": "Find", "main-field": "true", spellcheck: false, value: was.search });
	const count = h("span", { class: "d-find-count", "aria-live": "polite" });
	const replaceField = h("input", { class: "z-input d-find-field", placeholder: "Replace with", "aria-label": "Replace with", spellcheck: false, value: was.replace });

	const query = () => new SearchQuery({ search: field.value, replace: replaceField.value, ...flags });
	const commit = () => {
		view.dispatch({ effects: setSearchQuery.of(query()) });
		drawCount();
	};
	const drawCount = () => {
		const q = query();
		field.classList.toggle("d-find-bad", !!field.value && !q.valid);
		if (!field.value) return void (count.textContent = "");
		if (!q.valid) return void (count.textContent = "Not a pattern");
		const { total, current } = countMatches(view, q);
		count.textContent = total === 0 ? "No matches" : `${current || "–"} of ${total >= MOST_COUNTED ? `${MOST_COUNTED}+` : total}`;
	};

	const flag = (label: string, says: string, key: keyof typeof flags) => {
		const element = h("button", { type: "button", class: "d-find-flag", title: says, "aria-label": says, "aria-pressed": String(flags[key]) }, label);
		element.addEventListener("click", () => {
			flags = { ...flags, [key]: !flags[key] };
			element.setAttribute("aria-pressed", String(flags[key]));
			commit();
			field.focus();
		});
		return element;
	};

	const replaceRow = h(
		"div",
		{ class: "d-find-row d-find-replace", hidden: true },
		replaceField,
		button("Replace", () => (commit(), replaceNext(view), drawCount()), { small: true }),
		button("Replace all", () => (commit(), replaceAll(view), drawCount()), { small: true }),
	);
	const replaceToggle = iconButton(Replace, "Replace", () => {
		replaceRow.hidden = !replaceRow.hidden;
		replaceToggle.setAttribute("aria-pressed", String(!replaceRow.hidden));
		(replaceRow.hidden ? field : replaceField).focus();
	});
	replaceToggle.hidden = view.state.readOnly;

	// as the words are typed, the first match from the caret on is selected, so the count says where it is
	field.addEventListener("input", () => {
		commit();
		const q = query();
		if (q.valid && q.search && countMatches(view, q).current === 0) {
			// findNext selects the whole field afterwards: the caret goes back to where the typing is
			const caret = field.selectionStart ?? field.value.length;
			findNext(view);
			field.setSelectionRange(caret, caret);
			drawCount();
		}
	});
	replaceField.addEventListener("input", commit);
	field.addEventListener("keydown", (event) => {
		if (event.key === "Enter") {
			event.preventDefault();
			(event.shiftKey ? findPrevious : findNext)(view);
			drawCount();
		} else if (event.key === "Escape") {
			event.preventDefault();
			closeSearchPanel(view);
			view.focus();
		}
	});
	replaceField.addEventListener("keydown", (event) => {
		if (event.key === "Enter") {
			event.preventDefault();
			commit();
			((event.metaKey || event.ctrlKey) ? replaceAll : replaceNext)(view);
			drawCount();
		} else if (event.key === "Escape") {
			event.preventDefault();
			closeSearchPanel(view);
			view.focus();
		}
	});

	const dom = h(
		"div",
		{ class: "d-find", role: "search" },
		h(
			"div",
			{ class: "d-find-row" },
			h("span", { class: "d-find-box" }, field, count),
			iconButton(ChevronUp, "The match before (Shift Enter)", () => (findPrevious(view), drawCount())),
			iconButton(ChevronDown, "The next match (Enter)", () => (findNext(view), drawCount())),
			h("span", { class: "d-find-flags" }, flag("Aa", "Match case", "caseSensitive"), flag(".*", "A pattern (regular expression)", "regexp"), flag("W", "Whole words", "wholeWord")),
			replaceToggle,
			iconButton(X, "Close (Escape)", () => (closeSearchPanel(view), view.focus())),
		),
		replaceRow,
	);

	return {
		dom,
		top: true,
		mount() {
			field.focus();
			field.select();
			drawCount();
		},
		update(update: ViewUpdate) {
			// words searched for from elsewhere (an agent's find) show in the field
			const asked = getSearchQuery(update.state);
			if (asked.search !== field.value && document.activeElement !== field) {
				field.value = asked.search;
				flags = { caseSensitive: asked.caseSensitive, regexp: asked.regexp, wholeWord: asked.wholeWord };
			}
			if (update.docChanged || update.selectionSet || update.transactions.length) drawCount();
		},
	};
}
