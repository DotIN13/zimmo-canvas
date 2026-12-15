// A list whose rows can be chosen. Rows are kept by a key: when the list is shown again, a row
// that says the same stays the element it was (no flicker, no jump, the scroll stays), a new row
// rises into place, and the highlight of the chosen row glides to wherever that row now is.

import { h, morphElement } from "./dom.ts";

export interface Row {
	key: string;
	/** What the row shows, as JSON can compare it: the row is drawn again only when this differs. */
	shown: unknown;
	draw(): HTMLElement;
}

export function glideList(host: HTMLElement): (rows: Row[], chosen?: string) => void {
	const glide = h("div", { class: "a-glide", "aria-hidden": "true" });
	host.classList.add("a-glide-list");
	host.prepend(glide);
	const kept = new Map<string, { element: HTMLElement; shown: string }>();
	let chosenKey: string | undefined;
	let placed = false;

	const place = () => {
		const on = chosenKey === undefined ? undefined : kept.get(chosenKey)?.element;
		if (!on || !on.offsetHeight) {
			glide.style.opacity = "0";
			placed = false;
			return;
		}
		// the first time it simply is there; after that it glides
		glide.style.transitionProperty = placed ? "" : "none";
		glide.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
		glide.style.width = `${on.offsetWidth}px`;
		glide.style.height = `${on.offsetHeight}px`;
		glide.style.opacity = "1";
		placed = true;
	};
	if (typeof ResizeObserver !== "undefined") new ResizeObserver(place).observe(host);

	return (rows, chosen) => {
		const first = kept.size === 0;
		const wanted = new Set(rows.map((row) => row.key));
		for (const [key, row] of kept) {
			if (wanted.has(key)) continue;
			row.element.remove();
			kept.delete(key);
		}
		let before: Element | null = glide;
		for (const row of rows) {
			const shown = JSON.stringify(row.shown);
			let had = kept.get(row.key);
			if (!had) {
				const element = row.draw();
				// a row that arrives later rises into place; the first filling of a list rises as one
				if (!first) element.classList.add("z-rise");
				had = { element, shown };
				kept.set(row.key, had);
			} else if (had.shown !== shown) {
				// a row that changed is brought up to date in place, so its face and icons do not blink
				const rising = had.element.classList.contains("z-rise");
				had = { element: morphElement(had.element, row.draw()) as HTMLElement, shown };
				if (rising) had.element.classList.add("z-rise");
				kept.set(row.key, had);
			}
			had.element.setAttribute("aria-current", String(row.key === chosen));
			if (before.nextElementSibling !== had.element) before.after(had.element);
			before = had.element;
		}
		if (first && rows.length) host.classList.add("z-rise");
		chosenKey = chosen;
		place();
	};
}

/** One row of a list that keeps them: its element, and how it takes a change to what it shows. */
export interface KeptRow<T> {
	element: HTMLElement;
	show?(one: T): void;
}

/**
 * A list whose rows hold controls of their own. A row stays the very element it is for as long as
 * its key is listed, and is never taken off the page meanwhile: a press on its button counts even
 * when the list changes under it, as it does when two rows are taken out one after the other.
 */
export function keptRows<T>(host: HTMLElement, key: (one: T) => string, make: (one: T) => KeptRow<T>): (rows: T[]) => void {
	const kept = new Map<string, KeptRow<T>>();
	return (rows) => {
		const wanted = new Set(rows.map(key));
		for (const [name, row] of kept) {
			if (wanted.has(name)) continue;
			row.element.remove();
			kept.delete(name);
		}
		let place = host.firstElementChild;
		for (const one of rows) {
			let row = kept.get(key(one));
			if (!row) kept.set(key(one), (row = make(one)));
			row.show?.(one);
			if (row.element === place) place = place.nextElementSibling;
			else host.insertBefore(row.element, place);
		}
	};
}
