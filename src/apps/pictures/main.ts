// Pictures (spec 3.25): a picture looked at closely, most often one an agent opened or made, pressed
// in its feed. It is zoomed, moved and drawn on; the others of the same step stand in a row under
// it, a press or an arrow key away. A video or a sound plays. The file itself is never changed:
// Edit a copy draws on a copy, kept in the assets of the canvas in front once it is saved. Add to
// chat puts the picture with the message being written to the agent it came from; what was drawn
// first is saved as a copy, so one press sends what is on the screen.
//
// One window shows whatever was pressed last (shared/asked.ts). A picture outside the deck that the
// core does not serve can be copied into it, when the person asks for that.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./pictures.css";

import { Check, Copy, Images, MessageSquarePlus, PenLine, X } from "lucide";
import { fileName, KINDS, kindOf } from "../../look/kinds.ts";
import { useAccent } from "../shared/accent.ts";
import { openUrl, said, startApp } from "../shared/app.ts";
import { copyName, servedAt, whenAsked, type Asked } from "../shared/asked.ts";
import { button } from "../shared/controls.ts";
import { h, icon, morph } from "../shared/dom.ts";
import { attempt, notice } from "../shared/panels.ts";
import { putFile } from "../shared/upload.ts";
import { pictureView, type PictureView } from "./picture.ts";

const accent = useAccent("pictures");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;

const top = h("header", { class: "a-top v-top" });
const body = h("main", { class: "v-body" });
const strip = h("nav", { class: "v-strip", "aria-label": "Pictures of the same step" });
root.classList.add("v-app");

type One = { url: string; seq?: number };
let agent: string | undefined;
let among: One[] = [];
let now: One | undefined;
let view: PictureView | undefined;
let editing = false;
let saving = false;
/** Copies saved here, to be told apart from the files they came from. */
const copies = new Set<string>();
/** Takes down the picture shown before. */
let ends = new AbortController();

const project = () => zimmo.desk.canvas || "attachments";
const pathOf = (url: string) => decodeURIComponent(url.replace(/^file:\/\//, ""));

const exposure = zimmo.expose({
	title: "Pictures",
	computed: () => ({ file: now?.url ?? null, editing }),
	controls: { edit: { label: "Edit a copy", run: () => edit(true) }, attach: { label: "Add to chat", run: () => addToChat() } },
});

function draw(): void {
	if (!now) return;
	const name = fileName(now.url);
	const facts = [copies.has(now.url) ? "Your copy" : "", view?.facts() ?? ""].filter(Boolean).join(", ");
	document.title = name;
	morph(
		top,
		h("div", { class: "v-name" }, h("strong", { title: pathOf(now.url) }, name), facts && h("span", { class: "z-muted" }, facts)),
		view && !editing && button("Edit a copy", () => edit(true), { small: true, icon: PenLine }),
		editing && button("Discard", () => edit(false), { small: true, icon: X }),
		editing && button("Save copy", () => void saveCopy(), { small: true, icon: Check, disabled: saving }),
		button("Add to chat", () => void addToChat(), { small: true, primary: true, icon: MessageSquarePlus, disabled: saving }),
	);
	strip.hidden = among.length < 2;
	morph(
		strip,
		among.map((one) => h("button", { class: "v-small", type: "button", title: fileName(one.url), "aria-label": fileName(one.url), "aria-current": one.url === now?.url ? "true" : undefined, onclick: () => void show(one) }, h("img", { alt: "", loading: "lazy", src: servedAt(zimmo, { ...one, agent }) }))),
	);
	strip.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function edit(on: boolean): void {
	if (!view) return;
	editing = on;
	view.edit(on);
	draw();
	exposure.changed();
}

async function show(one: One): Promise<void> {
	if (editing && view?.changed()) {
		// what was drawn is kept before another picture takes its place
		if (!(await saveCopy(false))) return;
	}
	ends.abort();
	ends = new AbortController();
	const mine = ends;
	now = one;
	view = undefined;
	editing = false;
	const kind = kindOf(one.url);
	const name = fileName(one.url);
	const address = servedAt(zimmo, { ...one, agent });
	draw();
	exposure.changed();
	const failed = () => {
		const outside = /^file:/i.test(one.url);
		body.replaceChildren(
			h("div", { class: "a-empty" }, icon(KINDS[kind].icon, 28), h("p", null, outside ? `${name} is outside this deck. If it is still there, a copy of it can be shown.` : `${name} is no longer there, or can't be shown.`), outside && button("Copy it into the deck", () => void attempt(bringIn(one)), { icon: Copy })),
		);
	};
	if (kind === "video" || kind === "sound") {
		const player = h(kind === "video" ? "video" : "audio", { controls: true, src: address });
		player.addEventListener("error", failed);
		body.replaceChildren(h("div", { class: "v-player" }, player));
		return;
	}
	const made = await pictureView(address, mine.signal).catch(() => undefined);
	if (mine.signal.aborted) return;
	if (!made) return failed();
	view = made;
	body.replaceChildren(made.tools, made.element);
	draw();
}

/** A copy of a file from outside the deck, shown in its place. */
async function bringIn(one: One): Promise<void> {
	const { url } = (await zimmo.call("asset.put", { from: one.url, project: project() })) as { url: string };
	among = among.map((other) => (other.url === one.url ? { url } : other));
	await show({ url });
}

/** Saves what is drawn as a copy of its own, and shows it unless told not to. */
async function saveCopy(shows = true): Promise<string | undefined> {
	if (!view || !now) return;
	saving = true;
	draw();
	try {
		const copy = await putFile((call, args) => zimmo.call(call, args as never), new File([await view.bytes()], copyName(fileName(now.url), ".png")), project());
		if (!copy) return;
		copies.add(copy);
		const at = among.findIndex((one) => one.url === now?.url);
		if (!among.some((one) => one.url === copy)) among = at < 0 ? [now, { url: copy }] : among.toSpliced(at + 1, 0, { url: copy });
		view.edit(false);
		editing = false;
		if (shows) await show({ url: copy });
		return copy;
	} catch (error) {
		notice(said(error), true);
		return undefined;
	} finally {
		saving = false;
		draw();
	}
}

/** Puts the picture with the message to its agent: as it is, or with what was drawn, saved as a copy first. */
async function addToChat(): Promise<void> {
	if (!now) return;
	const file = editing && view?.changed() ? await saveCopy() : now.url;
	if (file) await attempt(openUrl(zimmo, `#agent/${agent ? encodeURIComponent(agent) : ""}?attach=${encodeURIComponent(file)}`));
}

window.addEventListener("keydown", (event) => {
	if (event.target instanceof HTMLInputElement || editing || among.length < 2 || !/^Arrow(Left|Right)$/.test(event.key)) return;
	const at = among.findIndex((one) => one.url === now?.url);
	const next = among[(at + (event.key === "ArrowRight" ? 1 : among.length - 1)) % among.length];
	if (next) void show(next);
	event.preventDefault();
});

root.replaceChildren(top, body, strip);
const any = whenAsked(zimmo, (asked: Asked) => {
	agent = asked.agent;
	among = asked.among ?? [];
	void show({ url: asked.url, ...(asked.seq ? { seq: asked.seq } : {}) });
});
if (!any) body.replaceChildren(h("div", { class: "a-empty" }, icon(Images, 28), h("p", null, "Press a picture in an agent's feed to look at it here.")));
