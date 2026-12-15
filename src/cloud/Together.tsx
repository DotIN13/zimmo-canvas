// Edit together (spec 3.24, B.10, C.9): the sheet in which a canvas's owner names the people who
// may change it with them, is told what those people are sent, and is given the link. Opened
// again it shows who is named, to change, and stops the sharing.

import { createSignal, onSettled, Show } from "solid-js";
import { Copy, Users } from "lucide";
import { focusWhenShown } from "../look/focus.ts";
import { Icon } from "../look/Icon.tsx";
import { notice, titleOf } from "./deck.ts";
import { copyLink, refusal } from "./page.ts";

/** A share as its owner is told of it (the cloud's /api/shares). */
interface Shared {
	id: string;
	address: string;
	canvas: string | null;
	edit?: boolean;
	who: string[] | "link";
}

export function Together(props: { canvas: string; onClose(): void }) {
	// undefined while the account's shares are read; null when this canvas is not shared this way
	const [shared, setShared] = createSignal<Shared | null | undefined>(undefined);
	const [busy, setBusy] = createSignal(false);
	let field!: HTMLInputElement;
	const asked = async (path: string, method: string, body?: unknown): Promise<unknown> => {
		const response = await fetch(path, { method, headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
		const told = (await response.json().catch(() => ({}))) as { error?: string };
		if (!response.ok) throw new Error(told.error ?? "The cloud could not do that");
		return told;
	};
	void asked("/api/shares", "GET").then(
		(told) => setShared(((told as { shares?: Shared[] }).shares ?? []).find((one) => one.edit && one.canvas === props.canvas) ?? null),
		() => setShared(null),
	);
	const named = () => field.value.split(/[\s,;]+/).map((one) => one.trim().toLowerCase()).filter((one) => one.includes("@"));
	const share = async () => {
		const who = named();
		if (who.length === 0) return notice("Name at least one person by their email address");
		setBusy(true);
		try {
			const now = shared();
			setShared((now ? await asked(`/api/shares/${now.id}`, "POST", { who }) : await asked("/api/shares", "POST", { canvas: props.canvas, title: titleOf(props.canvas), who, edit: true })) as Shared);
			notice(now ? "The people named were changed" : "Shared to edit together");
		} catch (error) {
			notice(refusal(error));
		}
		setBusy(false);
	};
	const stop = async () => {
		const now = shared();
		if (!now) return;
		setBusy(true);
		try {
			await asked(`/api/shares/${now.id}`, "DELETE");
			setShared(null);
			notice("No longer shared: the people named can change it no more");
		} catch (error) {
			notice(refusal(error));
		}
		setBusy(false);
	};
	onSettled(() => {
		const keys = (event: KeyboardEvent) => { if (event.key === "Escape") props.onClose(); };
		window.addEventListener("keydown", keys);
		return () => window.removeEventListener("keydown", keys);
	});
	return (
		<div class="zc-scrim" onPointerDown={(event) => { if (event.target === event.currentTarget) props.onClose(); }}>
			<section class="z-glass zc-sheet" role="dialog" aria-modal="true" aria-labelledby="zc-together-title">
				<span class="zc-sheet-mark"><Icon icon={Users} size={18} /></span>
				<h2 id="zc-together-title">Edit {titleOf(props.canvas)} together</h2>
				<p>The people you name change this canvas with you, each in their own browser, signed in to Zimmo Cloud. What one changes the others see at once.</p>
				<p class="zc-sheet-note">They are sent the canvas's whole history: what was deleted, its earlier versions and who made what. Nothing else of your deck is theirs to see, and its cards do not run for them.</p>
				<Show when={shared() !== undefined} fallback={<p class="zc-sheet-note"><span class="z-spinner" /> Reading how it is shared</p>}>
					<label class="zc-field">Their email addresses
						<input class="z-input" ref={(element) => { field = element; const now = shared(); element.value = now && Array.isArray(now.who) ? now.who.join(", ") : ""; focusWhenShown(element); }} placeholder="bo@example.org, cy@example.org" onKeyDown={(event) => { if (event.key === "Enter") void share(); }} />
					</label>
					<Show when={shared()}>
						{(now) => (
							<>
								<div class="zc-link"><input class="z-input" readonly value={now().address} aria-label="The link to send them" onFocus={(event) => event.currentTarget.select()} /><button class="z-button" onClick={() => void copyLink(now().address)}><Icon icon={Copy} size={14} /> Copy</button></div>
								<p class="zc-sheet-note">Send them this link. It opens the canvas for the people named and nobody else.</p>
							</>
						)}
					</Show>
					<div class="zc-sheet-foot">
						<Show when={shared()}><button class="z-button z-button-danger" disabled={busy()} onClick={() => void stop()}>Stop sharing</button></Show>
						<span class="z-space" />
						<button class="z-button" onClick={props.onClose}>Close</button>
						<button class="z-button z-button-primary" disabled={busy()} onClick={() => void share()}>{shared() ? "Save who may edit" : "Share to edit together"}</button>
					</div>
				</Show>
			</section>
		</div>
	);
}
