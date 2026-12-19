// The small things an app says over its page: a question asked before something that cannot be
// taken lightly (a restore, a delete), in the app's own panel and never the browser's, and a short
// notice that something was done or went wrong. Each is marked solid, so that in an app's layer
// (D.16), which shows only inside the boxes it names, it shows as it does in a window.

import { h } from "./dom.ts";

export interface Question {
	title: string;
	/** What will happen, in a sentence or two. */
	words: string;
	/** The word on the button that goes ahead. */
	action: string;
	/** True when going ahead removes or overwrites something. */
	danger?: boolean;
}

/** Asks before going ahead. Resolves true when the person agrees; Escape, the other button or a press beside the panel is a no. */
export function askFirst(question: Question): Promise<boolean> {
	return new Promise((resolve) => {
		const answer = (agreed: boolean) => {
			veil.remove();
			document.removeEventListener("keydown", onKey, true);
			resolve(agreed);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			answer(false);
		};
		const go = h("button", { class: `z-button ${question.danger ? "z-button-danger" : "z-button-primary"}`, type: "button", onclick: () => answer(true) }, question.action);
		const veil = h(
			"div",
			{ class: "a-veil", "data-solid": "", onclick: (event: MouseEvent) => event.target === veil && answer(false) },
			h(
				"div",
				{ class: "z-panel a-ask z-pop", role: "alertdialog", "aria-label": question.title },
				h("h2", null, question.title),
				h("p", { class: "z-muted" }, question.words),
				h("div", { class: "a-ask-buttons" }, h("button", { class: "z-button", type: "button", onclick: () => answer(false) }, "Cancel"), go),
			),
		);
		document.addEventListener("keydown", onKey, true);
		document.body.append(veil);
		go.focus();
	});
}

/** Asks for a few words in the app's own panel: a name, a title. Resolves what was typed, or null when the person changed their mind. */
export function askWords(question: { title: string; label: string; value?: string; action: string }): Promise<string | null> {
	return new Promise((resolve) => {
		const answer = (words: string | null) => {
			veil.remove();
			document.removeEventListener("keydown", onKey, true);
			resolve(words);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			answer(null);
		};
		const field = h("input", { class: "z-input", value: question.value ?? "", "aria-label": question.label, required: true });
		const veil = h(
			"div",
			{ class: "a-veil", "data-solid": "", onclick: (event: MouseEvent) => event.target === veil && answer(null) },
			h(
				"form",
				{ class: "z-panel a-ask z-pop", role: "dialog", "aria-label": question.title, onsubmit: (event: SubmitEvent) => (event.preventDefault(), field.value.trim() && answer(field.value.trim())) },
				h("h2", null, question.title),
				h("label", { class: "a-field" }, h("span", { class: "z-label" }, question.label), field),
				h("div", { class: "a-ask-buttons" }, h("button", { class: "z-button", type: "button", onclick: () => answer(null) }, "Cancel"), h("button", { class: "z-button z-button-primary", type: "submit" }, question.action)),
			),
		);
		document.addEventListener("keydown", onKey, true);
		document.body.append(veil);
		field.focus();
		field.select();
	});
}

let shown: HTMLElement | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Says one line at the foot of the app for a few seconds; a later line takes its place. */
export function notice(words: string, bad = false): void {
	shown?.remove();
	clearTimeout(timer);
	shown = h("div", { class: `a-notice z-rise ${bad ? "a-notice-bad" : ""}`, role: bad ? "alert" : "status", "data-solid": "8" }, words);
	document.body.append(shown);
	timer = setTimeout(() => shown?.remove(), bad ? 6000 : 2600);
}

/** Runs something the person asked for and answers whether it worked; a failure is said as a notice, in the words the core gave. */
export async function attempt(doing: Promise<unknown>, done?: string): Promise<boolean> {
	try {
		await doing;
		if (done) notice(done);
		return true;
	} catch (error) {
		notice(error instanceof Error ? error.message : typeof (error as { message?: unknown })?.message === "string" ? (error as { message: string }).message : String(error), true);
		return false;
	}
}
