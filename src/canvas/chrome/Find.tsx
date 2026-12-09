// Find (spec 3.2, C.6): a bar on ⌘F that searches this canvas's drawn text, marks the matches and
// flies to each. The engine finds and draws them; cards' own text is marked with the CSS
// highlight API where the browser has it.

import { createSignal, onSettled } from "solid-js";
import { ChevronDown, ChevronUp, Search, X } from "lucide";
import type { StageHandle } from "../stage/Stage.tsx";
import { setOverlay } from "../core/actions.ts";
import { Icon } from "../core/Icon.tsx";

/** Marks the words in every card on the page; answers how many places. */
function markInCards(words: string): number {
	const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
	const Highlight = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
	if (!highlights || !Highlight) return 0;
	highlights.delete("zimmo-find");
	if (!words) return 0;
	const ranges: Range[] = [];
	const lower = words.toLowerCase();
	for (const host of document.querySelectorAll(".zimmo-card-host")) {
		const root = host.shadowRoot;
		if (!root) continue;
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const text = (node.textContent ?? "").toLowerCase();
			for (let at = text.indexOf(lower); at >= 0; at = text.indexOf(lower, at + lower.length)) {
				const range = new Range();
				range.setStart(node, at);
				range.setEnd(node, at + lower.length);
				ranges.push(range);
			}
		}
	}
	if (ranges.length > 0) highlights.set("zimmo-find", new Highlight(...ranges));
	return ranges.length;
}

export function Find(props: { stage: StageHandle; leaving?: boolean }) {
	let input!: HTMLInputElement;
	const [count, setCount] = createSignal(0);
	const [inCards, setInCards] = createSignal(0);
	const [at, setAt] = createSignal(0);
	const [typed, setTyped] = createSignal("");
	const find = (words: string) => {
		setTyped(words);
		const matches = props.stage.engine.find(words);
		setCount(matches.length);
		setInCards(markInCards(words));
		setAt(0);
		if (matches.length > 0) props.stage.engine.showMatch(0);
	};
	const step = (by: number) => {
		if (count() === 0) return;
		const next = (at() + by + count()) % count();
		setAt(next);
		props.stage.engine.showMatch(next);
	};
	const close = () => {
		props.stage.engine.find("");
		markInCards("");
		setOverlay(null);
	};
	onSettled(() => {
		input.focus();
		return () => { props.stage.engine.find(""); markInCards(""); };
	});
	return (
		<div class="z-find-wrap">
			<div class={["z-glass z-bar z-find", { "z-leaving": props.leaving }]} role="search">
				<Icon icon={Search} class="z-muted" />
				<input ref={input} placeholder="Find on this canvas" aria-label="Find on this canvas" onInput={(event) => find(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") step(event.shiftKey ? -1 : 1); else if (event.key === "Escape") close(); }} spellcheck={false} />
				<span class="z-muted z-find-count">{count() > 0 ? `${at() + 1} of ${count()}` : typed() && inCards() === 0 ? "None" : ""}{inCards() > 0 ? `${count() > 0 ? ", " : ""}${inCards()} in cards` : ""}</span>
				<button class="z-icon-button" title="Previous (Shift Enter)" disabled={count() === 0} onClick={() => step(-1)}><Icon icon={ChevronUp} /></button>
				<button class="z-icon-button" title="Next (Enter)" disabled={count() === 0} onClick={() => step(1)}><Icon icon={ChevronDown} /></button>
				<button class="z-icon-button" title="Close (Escape)" onClick={close}><Icon icon={X} /></button>
			</div>
		</div>
	);
}
