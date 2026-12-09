// History (spec 3.12): the changes of the canvas, card or app named by its own state (`subject`),
// newest first, each with who made it, when and what it did. Beside the list is the chosen
// change: for a card, the card as it was before that change, running in place, with the lines
// and the values the change touched; and the ways back: restore the code, the state or both,
// restore a canvas, or undo one agent's whole turn. Each of those is asked first.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./history.css";

import { AppWindow, ArrowLeft, Code, Eye, FileCode, History, LayoutGrid, PanelTop, SlidersHorizontal, Tag, Undo2 } from "lucide";
import type { Agent, Answer, Caller, Revision } from "../../api/gen/api.ts";
import { useAccent } from "../shared/accent.ts";
import { said, startApp, stateText } from "../shared/app.ts";
import { button, choice, ICON, iconButton } from "../shared/controls.ts";
import { diffView, readUnified } from "../shared/diff.ts";
import { fill, h, icon, part, type Child } from "../shared/dom.ts";
import { face, personFace } from "../shared/face.ts";
import { askFirst, attempt, notice } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList } from "../shared/rows.ts";
import { ago, moment, shortWhen } from "../shared/time.ts";
import { count, showValue, who, type KeyChange } from "../shared/values.ts";
import { cardPreview } from "./preview.ts";
import { changeDetail, changeTitle, shown as shownBy, subjectOf, turnOf, undoSaid, versionBefore, type Filter, type Subject } from "./revisions.ts";

const accent = useAccent("history");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;

let subject: Subject = { kind: "none" };
let title = "";
let revisions: Revision[] = [];
let agents: Agent[] = [];
let failure = "";
let places: { url: string; title: string }[] = [];
let filter: Filter = "both";
/** The version of the change that is chosen. */
let chosen = "";
/** What each change of a card differed in, by the version it made; a string when it could not be read. */
const diffs = new Map<string, Answer<"card.diff"> | string>();
/** The file whose lines are open in the version pane. */
let openFile = "";
/** True once the person asked to name the version they look at. */
let naming = false;
/** Where the core serves a picture of the canvas as it is now, for the pane beside a canvas's changes. */
let picture = "";
/** What the last undo of a turn reached. */
let undone: { version: string; reached: string; clashes: string[] } | undefined;

const subjectChip = h("span", { class: "z-chip y-top-chip" });
const kinds = choice(
	[
		{ value: "code", label: "Code" },
		{ value: "state", label: "State" },
		{ value: "both", label: "Both" },
	],
	filter,
	(value) => ((filter = value), draw()),
	"Which changes show",
);
const top = h("header", { class: "a-top" }, subjectChip, h("span", { class: "z-space" }), kinds.element);
const rows = h("div", { class: "y-rows" });
const sideFoot = h("div", { class: "a-side-foot y-side-foot" });
const side = h("nav", { class: "a-side y-side", "aria-label": "Changes" }, rows, sideFoot);
const version = h("div", { class: "a-page" });
const versionFoot = h("div", { class: "a-foot" });
const main = h("div", { class: "a-main y-version" }, version, versionFoot);
const split = h("div", { class: "a-split", "data-show": "side" }, side, main);
const empty = h("main", { class: "a-main" });
root.append(top, split, empty);

const preview = cardPreview(zimmo);
const showRows = glideList(rows);
const SUBJECT_ICON = { canvas: LayoutGrid, card: PanelTop, app: AppWindow } as const;

/** Who made a change, as a face: the person's, the agent's, or a mark for a card, an app or the core. */
function callerFace(caller: Caller): HTMLElement {
	if (caller.kind === "person") return personFace(26);
	if (caller.kind === "agent") return face(agents.find((agent) => agent.id === caller.id) ?? { name: "?" }, 26);
	return h("span", { class: "y-who" }, icon(caller.kind === "card" ? PanelTop : caller.kind === "app" ? AppWindow : History, ICON.small));
}

const keysOf = (revision: Revision): KeyChange[] | undefined => {
	const diff = diffs.get(revision.version);
	return typeof diff === "object" ? diff.state : undefined;
};

const drawEmpty = part(empty, (shown: { places: { url: string; title: string }[]; failure: string; subject: Subject; none: boolean }): Child => {
	if (shown.subject.kind === "none") {
		return h(
			"div",
			{ class: "a-empty" },
			h("span", { class: "a-mark" }, icon(History, 22)),
			h("b", null, "No history chosen yet"),
			"The changes of a canvas or a card show here, newest first, each with who made it. Open History from a canvas or a card, or choose one.",
			h(
				"select",
				{ class: "z-select", "aria-label": "Choose a canvas or a card", onchange: (event: Event) => void zimmo.state.set("subject", (event.target as HTMLSelectElement).value).then(() => reading.now()) },
				h("option", { value: "" }, shown.places.length ? "Choose a canvas or a card" : "Nothing in this deck yet"),
				shown.places.map((place) => h("option", { value: place.url }, place.title)),
			),
		);
	}
	if (shown.failure) return h("div", { class: "a-empty" }, h("b", null, "Its history could not be read"), shown.failure);
	return h("div", { class: "a-empty" }, h("span", { class: "a-mark" }, icon(History, 22)), h("b", null, "Nothing has changed here yet"), shown.subject.kind === "app" ? "An app's changes are not kept yet: only canvases and cards have a history." : "Each change will show here with who made it and when.");
});

/** The pane beside the list: the subject as it was before the chosen change, and what that change did. */
const drawVersion = part(version, (shown: { subject: Subject; revision: Revision | undefined; before: string | undefined; diff: unknown; openFile: string; naming: boolean; undone: unknown; age: string; picture: string }): Child => {
	const revision = shown.revision;
	if (!revision || shown.subject.kind === "none") return null;
	const when = shortWhen(revision.time);
	const back = iconButton(ArrowLeft, "Back to the changes", () => choose(""), { className: "a-back" });
	const looking = (words: string) => h("div", { class: "y-looking" }, back, icon(Eye, ICON.small), h("span", null, words));
	const reached = undone?.version === revision.version && h("div", { class: "y-undone z-rise", role: "status" }, h("span", null, undone.reached), undone.clashes.length > 0 && [h("b", null, "Later work was kept instead:"), undone.clashes.map((clash) => h("span", { class: "z-muted" }, clash))]);
	if (shown.subject.kind !== "card") {
		return [
			looking(shown.before ? `The change of ${when}: ${changeTitle(revision, undefined, "canvas").toLowerCase()}. A canvas as it was cannot be looked at yet; this is how it is now.` : "This is where its history starts."),
			shown.picture && shown.subject.kind === "canvas" ? h("img", { class: "y-picture", src: shown.picture, alt: "The canvas as it is now" }) : null,
			revision.files?.length ? h("p", { class: "a-hint" }, revision.files.map((file) => `${file.path} +${file.added ?? 0} −${file.removed ?? 0}`).join(", ")) : null,
			reached,
		];
	}
	const diff = diffs.get(revision.version);
	const files = typeof diff === "object" ? (diff.files ?? []) : [];
	const keys = typeof diff === "object" ? (diff.state ?? []) : [];
	const open = files.find((file) => file.path === shown.openFile);
	const label = h("input", { class: "z-input", placeholder: "A name for the version you are looking at", "aria-label": "A name for this version" });
	const lookedAt = shown.before ?? revision.version;
	return [
		looking(shown.before ? `The card as it was before ${when}. Nothing is changed yet.` : "The card as it was first made."),
		preview.element,
		diff === undefined && h("div", { class: "z-row z-muted" }, h("span", { class: "z-spinner" }), "Reading what changed"),
		typeof diff === "string" && h("p", { class: "a-error" }, diff),
		files.length > 0 &&
			h(
				"div",
				{ class: "y-changed" },
				files.map((file) => [
					h("button", { class: "z-chip y-file", type: "button", "aria-expanded": String(file.path === shown.openFile), title: "Show its changed lines", onclick: () => ((openFile = file.path === openFile ? "" : file.path), draw()) }, icon(FileCode, ICON.small), h("span", null, file.path)),
					h("span", { class: "y-added" }, `${file.added ?? 0} added`),
					h("span", { class: "y-removed" }, `${file.removed ?? 0} removed`),
				]),
			),
		open?.lines ? diffView(readUnified(open.lines)) : null,
		keys.length > 0 && h("dl", { class: "y-keys" }, keys.map((key) => [h("dt", null, key.key), h("dd", null, `${showValue(key.before)} → ${showValue(key.after)}`)])),
		reached,
		shown.naming &&
			h(
				"form",
				{ class: "y-name z-rise", onsubmit: (event: SubmitEvent) => {
					event.preventDefault();
					if (!label.value.trim() || shown.subject.kind !== "card") return;
					void attempt(zimmo.call("card.label", { url: shown.subject.url, version: lookedAt, label: label.value.trim() }), "Named. A named version is kept for good.").then(() => ((naming = false), reading.now()));
				} },
				label,
				button("Name it", null, { small: true, type: "submit" }),
			),
	];
});

const drawVersionFoot = part(versionFoot, (shown: { subject: Subject; version: string; before: string | undefined; naming: boolean }): Child => {
	const revision = revisions.find((one) => one.version === shown.version);
	versionFoot.hidden = !revision;
	if (!revision || shown.subject.kind === "none" || shown.subject.kind === "app") return null;
	const before = shown.before;
	if (shown.subject.kind === "canvas") return before ? button("Restore the canvas to before this", () => void restore(revision, before, ["canvas"]), { small: true, primary: true }) : h("span", { class: "a-hint" }, "Nothing came before this.");
	return [
		button("Name it", () => ((naming = !naming), draw(), (version.querySelector(".y-name input") as HTMLInputElement | null)?.focus()), { icon: Tag, small: true, title: "Name the version you are looking at, so it is kept for good" }),
		h("span", { class: "z-space" }),
		before
			? [button("Restore the code", () => void restore(revision, before, ["code"]), { small: true }), button("Restore the state", () => void restore(revision, before, ["state"]), { small: true }), button("Restore both", () => void restore(revision, before, ["code", "state"]), { small: true, primary: true })]
			: h("span", { class: "a-hint" }, "Nothing came before this."),
	];
});

const drawSideFoot = part(sideFoot, (shown: { turn: { agent: string; turn: string } | undefined; name: string; version: string }): Child => {
	const revision = revisions.find((one) => one.version === shown.version);
	if (!shown.turn || !revision) return null;
	return button(`Undo ${shown.name}'s whole turn`, () => void undo(revision, shown.turn!, shown.name), { icon: Undo2, small: true, title: "Take back everything this agent changed in that turn: canvases, code and state" });
});

function draw(): void {
	const none = subject.kind === "none";
	const list = shownBy(revisions, subject.kind === "card" ? filter : "both");
	const blank = none || !!failure || !list.length;
	if (!list.some((revision) => revision.version === chosen)) chosen = "";
	// in a wide window the newest change is chosen from the start, as in a list with nothing beside it there is little to see
	if (!chosen && list.length && window.innerWidth >= 600) choose(list[0]!.version, false);
	const revision = list.find((one) => one.version === chosen);
	const before = revision && versionBefore(revisions, revision.version);
	const turn = revision && turnOf(revision);

	fill(subjectChip, none ? null : [icon(SUBJECT_ICON[(subject as { kind: "canvas" | "card" | "app" }).kind], ICON.small), h("span", null, title || (subject as { url: string }).url)]);
	subjectChip.hidden = none;
	subjectChip.title = none ? "" : (subject as { url: string }).url;
	kinds.element.hidden = subject.kind !== "card";
	top.hidden = none;
	split.hidden = blank;
	empty.hidden = !blank;
	drawEmpty({ places, failure, subject, none: !list.length });
	if (blank) return preview.clear();

	split.dataset.show = revision ? "main" : "side";
	const kind = (subject as { kind: "canvas" | "card" | "app" }).kind;
	showRows(
		list.map((one) => {
			const what = changeTitle(one, keysOf(one), kind);
			const when = shortWhen(one.time);
			return {
				key: one.version,
				shown: [what, changeDetail(one), when, one.label, one.started, one.caller, agents.map((agent) => [agent.name, agent.face])],
				draw: () =>
					h(
						"button",
						{ class: "a-item y-row", type: "button", title: `${who(one.caller, agents)}, ${moment(one.time)}`, onclick: () => choose(one.version) },
						callerFace(one.caller),
						h(
							"span",
							{ class: "a-item-words" },
							h("b", null, what),
							h("span", { class: "y-detail" }, icon(one.kind === "state" ? SlidersHorizontal : one.kind === "canvas" ? LayoutGrid : Code, 12), h("span", null, changeDetail(one)), one.label && h("span", { class: "y-named" }, one.label), one.started === "failed" && h("span", { class: "y-bad" }, "Did not start")),
						),
						h("span", { class: "a-item-end" }, when),
					),
			};
		}),
		chosen || undefined,
	);
	drawSideFoot({ turn, name: turn ? (agents.find((agent) => agent.id === turn.agent)?.name ?? "the agent") : "", version: chosen });
	drawVersion({ subject, revision, before, diff: revision && diffs.get(revision.version), openFile, naming, undone, age: revision ? ago(revision.time) : "", picture });
	drawVersionFoot({ subject, version: chosen, before, naming });
	if (revision && subject.kind === "card") preview.show(subject.url, before ?? revision.version);
	else preview.clear();
}

/** Chooses one change, or none; what it differed in is asked once. */
function choose(wanted: string, redraw = true): void {
	chosen = wanted;
	openFile = "";
	naming = false;
	if (redraw) draw();
}

/** What each change of a card set or touched, asked once for each version: the list says "Set seats from 12 to 15" with it. */
async function readDiffs(): Promise<void> {
	if (subject.kind !== "card") return;
	const url = subject.url;
	for (const revision of revisions.slice(0, 40)) {
		if (diffs.has(revision.version) || revision.kind === "created") continue;
		diffs.set(revision.version, await zimmo.call("card.diff", { url, version: revision.version }).catch((error: unknown) => said(error)));
	}
}

async function restore(revision: Revision, before: string, include: ("code" | "state" | "canvas")[]): Promise<void> {
	if (subject.kind === "none" || subject.kind === "app") return;
	const what = include.includes("canvas") ? "the canvas" : include.length === 2 ? "its code and its state" : `its ${include[0]}`;
	const agreed = await askFirst({
		title: "Restore this version?",
		words: `This brings ${what} back to how it was before the change of ${shortWhen(revision.time)} (${ago(revision.time)}), as a new change on top. Nothing is erased: the restore itself can be taken back from here.`,
		action: "Restore",
	});
	if (!agreed) return;
	const done = subject.kind === "canvas" ? zimmo.call("canvas.restore", { canvas: subject.name, version: before }) : zimmo.call("card.restore", { url: subject.url, version: before, include: include as ("code" | "state")[] });
	if (!(await attempt(done, "Restored"))) return;
	chosen = "";
	reading.now();
}

async function undo(revision: Revision, turn: { agent: string; turn: string }, name: string): Promise<void> {
	const agreed = await askFirst({
		title: `Undo ${name}'s whole turn?`,
		words: `Everything ${name} changed in this turn is taken back: on canvases, in cards' code and in their state. Work others did later is kept, and what clashes is listed.`,
		action: "Undo the turn",
		danger: true,
	});
	if (!agreed) return;
	try {
		undone = { version: revision.version, ...undoSaid(await zimmo.call("turn.undo", turn)) };
		notice("Turn undone");
	} catch (error) {
		notice(said(error), true);
	}
	reading.now();
}

const reading = whileAwake(zimmo, 3000, async () => {
	const wanted = subjectOf(stateText(zimmo, "subject"));
	if (wanted.kind === "none" || subject.kind === "none" || wanted.url !== subject.url) {
		chosen = "";
		undone = undefined;
		diffs.clear();
	}
	subject = wanted;
	try {
		const [knownAgents, canvases, cards] = await Promise.all([zimmo.call("agent.list", {}), zimmo.call("canvas.list", {}), zimmo.call("card.list", {})]);
		agents = knownAgents;
		places = [...canvases.map((canvas) => ({ url: `#canvas/${encodeURIComponent(canvas.name)}`, title: canvas.title })), ...cards.map((card) => ({ url: card.url, title: card.title }))];
		title = subject.kind === "none" ? "" : (places.find((place) => place.url === (subject as { url: string }).url)?.title ?? "");
		if (subject.kind === "none") revisions = [];
		else if (subject.kind === "canvas") {
			revisions = await zimmo.call("canvas.history", { canvas: subject.name });
			picture = (await zimmo.call("picture.get", { url: subject.url, width: 960, theme: zimmo.view.theme }).catch(() => ({ url: "" }))).url ?? "";
		}
		else revisions = await zimmo.call("card.history", { url: subject.url });
		failure = "";
	} catch (error) {
		revisions = [];
		failure = said(error);
	}
	draw();
	await readDiffs();
	draw();
});
zimmo.on("state", () => reading.now());
