// The rows of an agent's settings, shared by its page and by the New agent form: its name, its
// face (a colour, with an emoji, a drawing or a photo), its runtime, model and account, its brief,
// what it may do without asking, and what its runtime says it can take (3.22, E.8): a thinking
// level, the models its account lists, the person's own skills and MCP servers. A personal
// assistant (3.21) has an Assistant group in place of the permission: how it sends work, and
// whether it answers workers' questions for the person. Each row writes into the draft it was given, says when
// something is typed (`changed`) and when a value is settled (`settled`): a page saves then.

import { Eraser, ImageUp, PenLine } from "lucide";
import { effortWord } from "../../api/words.ts";
import type { Bridge } from "../shared/app.ts";
import { button, choice, fieldRow, toggle } from "../shared/controls.ts";
import { fill, h } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { notice } from "../shared/panels.ts";
import { drawnFace, photoFace, SIDE, smallPhoto, type Stroke } from "./face-drawing.ts";
import { ASSISTANT_MODEL, choicesFor, COLOURS, foldersAfter, PERMISSIONS, SENDS, serversOf, type Draft, type ListedFolder, type Permission, type Runtime, type Sends } from "./model.ts";

export interface FieldOptions {
	runtimes: Runtime[];
	/** False for an agent that exists: its runtime was chosen when it was made. */
	chooseRuntime: boolean;
	/** Something was typed: what is shown beside the form may follow. */
	changed(): void;
	/** A value is settled: a field was left, or a choice was made. */
	settled(): void;
	/** With the agents' sandbox on, the person's folder list, which an agent's own settings narrow (3.23); null with it off. */
	sandbox?: ListedFolder[] | null;
	/** The models an account can use, as its runtime last listed them (models.list), each with the level it thinks at when none is asked for, once known. */
	listModels?(runtime: string, account: string): Promise<{ id: string; title: string; effortDefault?: string }[]>;
	/** Opens where accounts are added and removed (Settings); with none, no way there is offered. */
	manageAccounts?(): void;
}


/** Asks the core for the models an account can use, for FieldOptions.listModels. */
export function modelLister(zimmo: Bridge): NonNullable<FieldOptions["listModels"]> {
	return async (runtime, account) =>
		((await zimmo.call("models.list", { runtime, ...(account ? { account } : {}) })) as { id: string; title: string; effortDefault?: string }[]).map((one) => ({ id: one.id, title: one.title, ...(one.effortDefault ? { effortDefault: one.effortDefault } : {}) }));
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
	const name = h("input", { class: "z-input", value: draft.name, placeholder: "Agent name", required: true, "aria-label": "Name", oninput: () => ((draft.name = name.value), drawFace(), changed()), onchange: () => settled() });
	drawFace();

	// ---- which runtime runs it, on which model, paid by which account
	const model = h("select", { class: "z-select", "aria-label": "Model", onchange: () => ((draft.model = model.value), drawAbilities(), settled()) });
	const account = h("select", { class: "z-select", "aria-label": "Paid by", onchange: () => ((draft.account = account.value), (listed = null), askModels(), settled()) });
	const why = h("span", null);
	/** The models the chosen account lists, once its runtime has said; else the runtime's own list. */
	let listed: { id: string; title: string }[] | null = null;
	/** The level each model thinks at when none is asked for, by model ("default" for the runtime's own), once a session has said it. */
	let defaults: Record<string, string> = {};
	const askModels = () => {
		const can = options.runtimes.find((one) => one.runtime === draft.runtime)?.can;
		if (!options.listModels || can?.models !== "listed") return;
		const asked = `${draft.runtime}|${draft.account}`;
		void options.listModels(draft.runtime, draft.account).then((list) => {
			if (`${draft.runtime}|${draft.account}` !== asked || !list.length) return;
			listed = list.filter((one) => one.id && one.id !== "default");
			defaults = Object.fromEntries(list.filter((one) => one.effortDefault).map((one) => [one.id, one.effortDefault!]));
			drawChoices();
			drawAbilities();
		}).catch(() => undefined);
	};
	const drawChoices = () => {
		const offered = choicesFor(options.runtimes, draft.runtime);
		if (listed) offered.models = [offered.models[0]!, ...listed];
		// a model or an account the runtime no longer lists is still shown, so saving does not change it unasked
		const withKept = (list: { id: string; title: string }[], id: string) => (list.some((one) => one.id === id) ? list : [...list, { id, title: id }]);
		fill(model, withKept(offered.models, draft.model).map((one) => h("option", { value: one.id, selected: one.id === draft.model }, one.title)));
		fill(account, withKept(offered.accounts, draft.account).map((one) => h("option", { value: one.id, selected: one.id === draft.account }, one.title)));
		const runtime = options.runtimes.find((one) => one.runtime === draft.runtime);
		// a runtime ZimmoCanvas installs for itself is offered before it is installed: its first message installs it (E.2)
		const install = (runtime as { install?: { managed?: boolean; installed?: boolean } } | undefined)?.install;
		why.textContent = runtime ? (!runtime.ready ? "Unavailable" : install?.managed && !install.installed ? "Installs on first use" : "") : "Not installed";
		why.className = runtime?.ready ? "" : "z-bad";
		why.title = runtime?.why ?? "";
	};
	const runtime = options.chooseRuntime
		? h(
				"select",
				{ class: "z-select", "aria-label": "Runtime", onchange: (event: Event) => ((draft.runtime = (event.target as HTMLSelectElement).value), (draft.model = ""), (draft.account = ""), (draft.effort = ""), (listed = null), drawChoices(), drawAbilities(), askModels(), settled()) },
				options.runtimes.map((one) => h("option", { value: one.runtime, selected: one.runtime === draft.runtime }, one.title ?? one.runtime)),
			)
		: h("span", { title: "An agent keeps the runtime it was made with" }, options.runtimes.find((one) => one.runtime === draft.runtime)?.title ?? draft.runtime);
	drawChoices();
	askModels();

	// ---- what the runtime says it can take: a thinking level, the person's own skills, MCP servers
	const effort = h("select", { class: "z-select", "aria-label": "Thinking level", onchange: () => ((draft.effort = effort.value), settled()) });
	const ownSkills = toggle("Use your Claude Code skills and commands", draft.ownSkills, (next) => ((draft.ownSkills = next), settled()));
	const serversSays = h("p", { class: "a-error", hidden: true });
	const servers = h("textarea", {
		class: "z-input g-servers",
		rows: 4,
		spellcheck: false,
		placeholder: '{ "files": { "type": "stdio", "command": "files-mcp" } }',
		"aria-label": "MCP servers, as JSON",
		oninput: () => {
			draft.servers = servers.value;
			const typed = serversOf(servers.value);
			serversSays.hidden = !("error" in typed);
			serversSays.textContent = "error" in typed ? typed.error : "";
			changed();
		},
		onchange: () => settled(),
	}) as HTMLTextAreaElement;
	servers.value = draft.servers;
	const effortRow = fieldRow("Thinking", effort);
	const skillsRow = fieldRow("Your skills", ownSkills.element);
	const serversRow = h("div", { class: "a-field-row g-servers-row" }, h("span", { class: "a-field-name" }, "MCP servers"), h("div", { class: "a-field-value" }, servers, serversSays));
	const drawAbilities = () => {
		const can = options.runtimes.find((one) => one.runtime === draft.runtime)?.can;
		const levels = (can?.effort ?? []) as string[];
		// always a level: its own, else the one its model runs at, which it then keeps; until that is
		// known the row waits, and the agent's first turn sets it
		if (!draft.effort && defaults[draft.model || "default"]) draft.effort = defaults[draft.model || "default"]!;
		fill(effort, levels.map((level) => h("option", { value: level, selected: level === draft.effort }, effortWord(level))));
		effortRow.hidden = levels.length === 0 || !draft.effort;
		// an assistant loads nothing of the person's own: it only reads and routes
		skillsRow.hidden = draft.assistant || !(can?.skills ?? []).includes("user");
		serversRow.hidden = draft.assistant || can?.mcp !== true;
	};
	drawAbilities();

	// ---- what it may do without asking
	const permission = choice(
		(Object.keys(PERMISSIONS) as Permission[]).map((value) => ({ value, label: PERMISSIONS[value].label })),
		draft.permission,
		(value) => ((draft.permission = value), settled()),
		"What it may do without asking",
	);
	const brief = h("input", { class: "z-input", value: draft.brief, placeholder: "What this agent does", "aria-label": "Brief", oninput: () => ((draft.brief = brief.value), changed()), onchange: () => settled() });
	const permissionRow = fieldRow("Permissions", permission.element);

	// ---- a personal assistant: how it sends work, and whether it answers workers' questions for the person
	const sends = choice(
		(Object.keys(SENDS) as Sends[]).map((value) => ({ value, label: SENDS[value].label })),
		draft.sends,
		(value) => ((draft.sends = value), settled()),
		"How it sends work",
	);
	const answers = toggle("Answer workers' questions for me", draft.answers, (next) => ((draft.answers = next), settled()));
	const sendsRow = fieldRow("Send tasks", sends.element);
	const answersRow = fieldRow("Answer questions", answers.element);
	const showAssistant = () => {
		sendsRow.hidden = answersRow.hidden = !draft.assistant;
		permissionRow.hidden = draft.assistant;
		drawAbilities();
	};
	const assistant = toggle("A personal assistant", draft.assistant, (next) => {
		draft.assistant = next;
		// a new assistant starts on the model it does best on, at that model's own level
		if (next && options.chooseRuntime && !draft.model && choicesFor(options.runtimes, draft.runtime).models.some((one) => one.id === ASSISTANT_MODEL.model)) {
			draft.model = ASSISTANT_MODEL.model;
			draft.effort = ASSISTANT_MODEL.effort;
			drawChoices();
		}
		showAssistant();
		settled();
	});
	const assistantRow = fieldRow("Assistant", assistant.element);

	// ---- with the sandbox on: which of the person's listed folders this agent may use (3.23)
	const offered = (options.sandbox ?? []).filter((one) => one.access !== "block");
	const folderToggles = offered.map((one) => {
		const on = draft.folders === null || draft.folders.includes(one.path);
		const row = toggle(`Let it use ${one.path}`, on, (next) => ((draft.folders = foldersAfter(offered, draft.folders, one.path, next)), settled()));
		return h("div", { class: "g-folder" }, h("span", { class: "g-folder-path a-mono", title: one.path }, one.path), h("span", { class: "g-folder-access" }, one.access === "write" ? "Read and write" : "Read only"), row.element);
	});
	const foldersRow = options.sandbox ? h("div", { class: "a-field-row g-folders-row" }, h("span", { class: "a-field-name" }, "Folders"), h("div", { class: "a-field-value g-folders" }, offered.length ? folderToggles : h("span", { class: "a-hint" }, "The deck and temporary folders only. Add folders in Settings, under Agents."))) : null;
	showAssistant();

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
		fieldRow("Paid by", account, options.manageAccounts && h("button", { class: "z-link g-manage", type: "button", onclick: options.manageAccounts }, "Manage accounts")),
		fieldRow("Brief", brief),
		effortRow,
		assistantRow,
		sendsRow,
		answersRow,
		permissionRow,
		foldersRow,
		skillsRow,
		serversRow,
	].filter((row): row is HTMLElement => row !== null);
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
						button("Use it", () => done(drawnFace(strokes, color)), { small: true, primary: true }),
			button("Start again", () => (strokes.splice(0), redraw()), { small: true }),
			button("Cancel", () => done(null), { small: true }),
		),
	);
}
