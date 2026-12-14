// What a host shows over a card or app when it has something to say: a failure with what can be
// done about it, an app that is starting, and the small mark that offers a waiting refresh.
//
// Nothing is made until there is something to show, so a card that runs well has no element and
// no listener from here. The words a person reads are all in this file.

import { switchTheme } from "../look/theme.ts";
import tokens from "../look/tokens.css?raw";
import chromeCss from "./chrome.css?raw";
import { sharedStyles } from "./styles.ts";

export interface Chrome {
	/** A failure over what is there, with its error as written and the ways out. */
	showFailure(what: { title: string; error: string; actions: { label: string; main?: boolean; press(): void }[] }): void;
	/** A calm word that something is on its way. */
	showStarting(words: string): void;
	/** Takes away the failure or the starting word. */
	clearPanel(): void;
	/** Shows the mark that offers a waiting refresh, or takes it away with null. */
	offerRefresh(press: (() => void) | null): void;
	setTheme(theme: "light" | "dark"): void;
	dispose(): void;
}

export const WORDS = {
	cardFailed: "This card could not start",
	goBack: "Go back one version",
	tellAgent: "Tell the agent",
	refresh: "Refresh",
	refreshHint: "A newer version of this card is ready. It refreshes when you stop typing, or now if you press this.",
	appStarting: (title: string) => `Starting ${title}`,
	appFailed: (title: string) => `${title} could not start`,
	appSlow: "It did not start in time.",
	restart: "Restart",
} as const;

const giveStyles = sharedStyles(`${tokens}\n${chromeCss}`);

export function makeChrome(frame: HTMLElement, theme: "light" | "dark"): Chrome {
	let host: HTMLElement | undefined;
	let root: ShadowRoot | undefined;
	let panel: HTMLElement | undefined;
	let mark: HTMLElement | undefined;
	let shownTheme = theme;

	const need = (): ShadowRoot => {
		if (root) return root;
		host = document.createElement("div");
		host.className = "zimmo-host-chrome";
		host.dataset.theme = shownTheme;
		root = host.attachShadow({ mode: "open" });
		giveStyles(root);
		frame.append(host);
		return root;
	};
	/** With nothing left to show, the element goes too. */
	const tidy = () => {
		if (panel || mark || !host) return;
		host.remove();
		host = root = undefined;
	};
	const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, words?: string): HTMLElementTagNameMap[K] => {
		const made = document.createElement(tag);
		if (className) made.className = className;
		if (words !== undefined) made.textContent = words;
		return made;
	};
	const showPanel = (inside: HTMLElement) => {
		panel?.remove();
		panel = element("div", "veil");
		panel.append(inside);
		need().append(panel);
	};

	return {
		showFailure(what) {
			const box = element("div", "panel");
			box.setAttribute("role", "alert");
			const actions = element("div", "actions");
			for (const action of what.actions) {
				const button = element("button", action.main ? "main" : "", action.label);
				button.type = "button";
				button.addEventListener("click", () => action.press());
				actions.append(button);
			}
			box.append(element("h2", "", what.title), element("pre", "", what.error), actions);
			showPanel(box);
		},
		showStarting(words) {
			const box = element("div", "panel starting", words);
			box.setAttribute("role", "status");
			showPanel(box);
		},
		clearPanel() {
			panel?.remove();
			panel = undefined;
			tidy();
		},
		offerRefresh(press) {
			mark?.remove();
			mark = undefined;
			if (!press) return tidy();
			const button = element("button", "mark", WORDS.refresh);
			button.type = "button";
			button.title = WORDS.refreshHint;
			// A press must not take the focus from the field the person is typing in before it is handled.
			button.addEventListener("pointerdown", (event) => event.preventDefault());
			button.addEventListener("click", () => press());
			mark = button;
			need().append(button);
		},
		setTheme(next) {
			shownTheme = next;
			if (host && root && host.dataset.theme !== next) switchTheme(root, () => (host!.dataset.theme = next));
		},
		dispose() {
			host?.remove();
			host = root = panel = mark = undefined;
		},
	};
}
