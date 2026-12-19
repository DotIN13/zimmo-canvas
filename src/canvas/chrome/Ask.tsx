// A question asked over the desktop before something that is not done lightly (uploading a very
// large file): what will happen, a button that goes ahead and one that does not. Escape, a press
// beside it, or anything else opening in its place is a no. The apps ask the same way in their
// own pages (apps/shared/panels.ts).

import { onSettled } from "solid-js";
import type { AskRequest } from "../core/actions.ts";

export function Ask(props: { request: AskRequest; leaving?: boolean }) {
	// read once: the panel is made for one request, and still answers it after another took its place
	const { question, answer } = props.request;
	let go!: HTMLButtonElement;
	onSettled(() => {
		// the keys come here, and go back to where they were
		const before = document.activeElement;
		go.focus({ preventScroll: true });
		const keys = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); answer(false); } };
		window.addEventListener("keydown", keys, true);
		return () => {
			window.removeEventListener("keydown", keys, true);
			answer(false);
			if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
		};
	});
	return (
		<div class={["z-overlay z-veil z-ask-veil", { "z-leaving": props.leaving }]} onPointerDown={(event) => { if (event.target === event.currentTarget) answer(false); }}>
			<div class="z-panel z-ask" role="alertdialog" aria-label={question.title}>
				<h2>{question.title}</h2>
				<p class="z-muted">{question.words}</p>
				<div class="z-ask-buttons">
					<button class="z-button" type="button" onClick={() => answer(false)}>Cancel</button>
					<button class={["z-button", question.danger ? "z-button-danger" : "z-button-primary"]} type="button" ref={go} onClick={() => answer(true)}>{question.action}</button>
				</div>
			</div>
		</div>
	);
}
