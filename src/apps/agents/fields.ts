// The rows of an agent's settings, shared by its page and by the New agent form: its name, its
// face (a colour, with an emoji, a drawing or a photo), its runtime, model and account, its brief,
// and what it may do without asking. Each row writes into the draft it was given, says when
// something is typed (`changed`) and when a value is settled (`settled`): a page saves then.

import { Eraser, ImageUp, PenLine } from "lucide";
import { button, choice, fieldRow } from "../shared/controls.ts";
import { fill, h } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { notice } from "../shared/panels.ts";
import { drawnFace, photoFace, SIDE, smallPhoto, type Stroke } from "./face-drawing.ts";
import { choicesFor, COLOURS, PERMISSIONS, type Draft, type Permission, type Runtime } from "./model.ts";

export interface FieldOptions {
	runtimes: Runtime[];
	/** False for an agent that exists: its runtime was chosen when it was made. */
	chooseRuntime: boolean;
	/** Something was typed: what is shown beside the form may follow. */
	changed(): void;
	/** A value is settled: a field was left, or a choice was made. */
	settled(): void;
}

export function agentFields(draft: Draft, options: FieldOptions): HTMLElement[] {
	const { changed, settled } = options;

	// ---- the face: how it looks now, the colours to pick from, an emoji, a drawing or a photo in place of its first letter
	const preview = h("span", { class: "g-preview" });
	const swatches = h("div", { class: "g-swatches", role: "radiogroup", "aria-label": "Face colour" });
	const pad = h("div", { class: "g-pad-holder" });
	const clear = button("Letter", () => ((draft.svg = ""), drawFace(), settled()), { icon: Eraser, small: true, title: "Take the drawing or photo away" });
	const drawFace = () => {
		fill(preview, face({ name: draft.name || "?", face: { color: draft.color, emoji: draft.emoji || undefined, svg: draft.svg || undefined } }, 36));
		fill(
			swatches,
			COLOURS.map((color) =>
				h("button", { class: "g-swatch", type: "button", role: "radio", "aria-checked": String(color === draft.color), "aria-label": `Colour ${color}`, style: `--swatch:${color}`, onclick: () => ((draft.color = color), drawFace(), settled()) }),
			),
		);
		clear.hidden = !draft.svg;
	};
	const emoji = h("input", { class: "z-input g-emoji", value: draft.emoji, maxlength: 4, placeholder: "😀", "aria-label": "An emoji for its face", oninput: () => ((draft.emoji = emoji.value.trim()), drawFace(), changed()), onchange: () => settled() });
	const photo = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp", hidden: true, onchange: () => void takePhoto() });
	const takePhoto = async () => {
		const file = photo.files?.[0];
		if (!file) return;
		try {
			draft.svg = photoFace(await smallPhoto(file));
			drawFace();
			settled();
		} catch {
			notice("That picture could not be read.", true);
		}
		photo.value = "";
	};
	const openPad = () => fill(pad, drawingPad(draft.color, (svg) => (fill(pad), svg !== null && ((draft.svg = svg), drawFace(), settled()))));
	const name = h("input", { class: "z-input", value: draft.name, placeholder: "What it is called", required: true, "aria-label": "Name", oninput: () => ((draft.name = name.value), drawFace(), changed()), onchange: () => settled() });
	drawFace();

	// ---- which runtime runs it, on which model, paid by which account
	const model = h("select", { class: "z-select", "aria-label": "Model", onchange: () => ((draft.model = model.value), settled()) });
	const account = h("select", { class: "z-select", "aria-label": "Paid by", onchange: () => ((draft.account = account.value), settled()) });
	const why = h("span", null);
	const drawChoices = () => {
		const offered = choicesFor(options.runtimes, draft.runtime);
		// a model or an account the runtime no longer lists is still shown, so saving does not change it unasked
		const withKept = (list: { id: string; title: string }[], id: string) => (list.some((one) => one.id === id) ? list : [...list, { id, title: id }]);
		fill(model, withKept(offered.models, draft.model).map((one) => h("option", { value: one.id, selected: one.id === draft.model }, one.title)));
		fill(account, withKept(offered.accounts, draft.account).map((one) => h("option", { value: one.id, selected: one.id === draft.account }, one.title)));
		const runtime = options.runtimes.find((one) => one.runtime === draft.runtime);
		why.textContent = runtime ? (runtime.ready ? "" : `Cannot run now. ${runtime.why ?? ""}`) : "This core does not have that runtime.";
		why.className = runtime?.ready ? "" : "z-bad";
		why.title = runtime?.why ?? "";
	};
	const runtime = options.chooseRuntime
		? h(
				"select",
				{ class: "z-select", "aria-label": "Runtime", onchange: (event: Event) => ((draft.runtime = (event.target as HTMLSelectElement).value), (draft.model = ""), (draft.account = ""), drawChoices(), settled()) },
				options.runtimes.map((one) => h("option", { value: one.runtime, selected: one.runtime === draft.runtime }, one.title ?? one.runtime)),
			)
		: h("span", { title: "An agent keeps the runtime it was made with" }, options.runtimes.find((one) => one.runtime === draft.runtime)?.title ?? draft.runtime);
	drawChoices();

	// ---- what it may do without asking
	const says = h("span", null, PERMISSIONS[draft.permission].says);
	const permission = choice(
		(Object.keys(PERMISSIONS) as Permission[]).map((value) => ({ value, label: PERMISSIONS[value].label })),
		draft.permission,
		(value) => ((draft.permission = value), (says.textContent = PERMISSIONS[value].says), settled()),
		"What it may do without asking",
	);
	const brief = h("input", { class: "z-input", value: draft.brief, placeholder: "What it is for, in a sentence", "aria-label": "Brief", oninput: () => ((draft.brief = brief.value), changed()), onchange: () => settled() });

	return [
		fieldRow("Name", name),
		h(
			"div",
			{ class: "a-field-row g-face-row" },
			h("span", { class: "a-field-name" }, "Face"),
			h("div", { class: "g-face" }, h("div", { class: "g-face-line" }, preview, swatches, emoji), h("div", { class: "g-face-line" }, button("Draw", openPad, { icon: PenLine, small: true }), button("Photo", () => photo.click(), { icon: ImageUp, small: true }), clear, photo), pad),
		),
		fieldRow("Runtime", runtime, why),
		fieldRow("Model", model),
		fieldRow("Paid by", account),
		fieldRow("Brief", brief),
		h("div", { class: "a-field-row g-permission-row" }, h("span", { class: "a-field-name" }, "Permission"), h("div", { class: "g-permission" }, permission.element, h("span", { class: "a-hint" }, says))),
	];
}

/** A square to draw a face in with the pointer: white strokes on the face's colour. `done` is given the SVG, "" for an empty drawing, or null when the person changed their mind. */
function drawingPad(color: string, done: (svg: string | null) => void): HTMLElement {
	const NS = "http://www.w3.org/2000/svg";
	const strokes: Stroke[] = [];
	const svg = document.createElementNS(NS, "svg");
	svg.setAttribute("viewBox", `0 0 ${SIDE} ${SIDE}`);
	svg.setAttribute("class", "g-pad");
	svg.setAttribute("role", "img");
	svg.setAttribute("aria-label", "Draw the face here");
	svg.style.background = color;
	const path = document.createElementNS(NS, "path");
	for (const [name, value] of Object.entries({ fill: "none", stroke: "#fff", "stroke-width": "7", "stroke-linecap": "round", "stroke-linejoin": "round" })) path.setAttribute(name, value);
	svg.append(path);
	const point = (event: PointerEvent): [number, number] => {
		const box = svg.getBoundingClientRect();
		return [((event.clientX - box.left) / box.width) * SIDE, ((event.clientY - box.top) / box.height) * SIDE];
	};
	const redraw = () => path.setAttribute("d", strokes.map((stroke) => (stroke.length > 1 ? `M${stroke.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}` : `M${stroke[0]![0].toFixed(1)} ${stroke[0]![1].toFixed(1)}h0.01`)).join(""));
	svg.addEventListener("pointerdown", (event) => {
		svg.setPointerCapture(event.pointerId);
		strokes.push([point(event)]);
		redraw();
	});
	svg.addEventListener("pointermove", (event) => {
		if (!svg.hasPointerCapture(event.pointerId)) return;
		strokes[strokes.length - 1]!.push(point(event));
		redraw();
	});
	return h(
		"div",
		{ class: "g-pad-panel z-pop" },
		svg,
		h(
			"div",
			{ class: "g-pad-buttons" },
			h("span", { class: "a-hint" }, "Draw with the pointer."),
			button("Use it", () => done(drawnFace(strokes, color)), { small: true, primary: true }),
			button("Start again", () => (strokes.splice(0), redraw()), { small: true }),
			button("Cancel", () => done(null), { small: true }),
		),
	);
}
