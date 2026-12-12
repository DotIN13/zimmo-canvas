// The Inspector (spec 3.8): the state and the controls of the card or app named by its own state
// (`subject`, a #card/ or #app/ URL). Values are read again every 1.5 seconds while it is awake;
// a control is run with control.run and its answer, or its error, shown under it.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./inspector.css";

import { Copy, Download, Link, Play, Save, Send, SlidersHorizontal } from "lucide";
import type { Agent, Exposure, Json, Revision } from "../../api/gen/api.ts";
import type { ControlArg } from "../../bridge/face.ts";
import { useAccent } from "../shared/accent.ts";
import { said, startApp, stateText } from "../shared/app.ts";
import { button, choice, ICON, iconButton, toggle } from "../shared/controls.ts";
import { copy, fill, h, icon, part, type Child } from "../shared/dom.ts";
import { face, personFace } from "../shared/face.ts";
import { withMenu } from "../shared/menu.ts";
import { attempt, notice } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { ago, moment } from "../shared/time.ts";
import { lowerFirst, showValue, stateWords, who, type KeyChange } from "../shared/values.ts";
import { controlsOf, entries, exportJson, exportPath, readArg, rowKind, startValue, stateUrl, type ShownControl } from "./controls.ts";

const accent = useAccent("inspector");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;
const head = h("header", { class: "i-head" });
const values = h("section", { class: "a-section" });
const controls = h("section", { class: "a-section" });
const change = h("section", { class: "a-section" });
const actions = h("div", { class: "i-actions" });
root.append(h("main", { class: "a-page i-page" }, head, values, controls, change, actions));

let subject = "";
let exposure: Exposure | undefined;
let last: Revision | undefined;
/** What the last change of state set, key by key, by the version it made. */
const lastKeys = new Map<string, KeyChange[]>();
let agents: Agent[] = [];
let failure = "";
let cards: { url: string; title: string }[] = [];

/** For each control that is a choice naming a state value: how to show which of its words holds now. */
const held = new Map<string, { key: string; values: string[]; set(value: string | undefined): void }>();

const copied = (words: string, what: string) => void copy(words).then((done) => notice(done ? `${what} copied` : "The browser would not copy it", !done));
const rule = () => h("hr", { class: "a-rule" });

const drawHead = part(head, (shown: { subject: string; title: string }): Child => (shown.subject ? [icon(SlidersHorizontal, ICON.button), h("h1", { title: shown.subject }, shown.title || shown.subject)] : null));

const drawValues = part(values, (shown: { subject: string; state: [string, Json][]; computed: [string, Json][]; controls: number; failure: string; cards: { url: string; title: string }[] }): Child => {
	if (!shown.subject) {
		return h(
			"div",
			{ class: "a-empty" },
			h("span", { class: "a-mark" }, icon(SlidersHorizontal, 22)),
			h("b", null, "Nothing to inspect yet"),
			"The state and the controls of a card or an app show here. Select one on a canvas, or choose a card.",
			h(
				"select",
				{ class: "z-select i-pick", "aria-label": "Choose a card", onchange: (event: Event) => void zimmo.state.set("subject", (event.target as HTMLSelectElement).value).then(() => reading.now()) },
				h("option", { value: "" }, shown.cards.length ? "Choose a card" : "No cards in this deck yet"),
				shown.cards.map((card) => h("option", { value: card.url }, card.title)),
			),
		);
	}
	if (shown.failure) return h("p", { class: "a-error" }, shown.failure);
	if (!shown.state.length && !shown.computed.length && !shown.controls) return h("p", { class: "a-hint" }, `${shown.subject.startsWith("#app/") ? "This app" : "This card"} exposes no state and no controls.`);
	const row = (key: string, value: Json, computed: boolean) =>
		h(
			"div",
			{ class: "i-value" },
			h("span", { class: "i-key", title: key }, key),
			computed && h("span", { class: "i-tag" }, "worked out"),
			h("span", { class: "i-now", title: typeof value === "string" ? value : JSON.stringify(value) }, showValue(value)),
			iconButton(Link, `Copy the URL of ${key}`, () => copied(stateUrl(shown.subject, key), "URL")),
		);
	return [
		h("h2", null, "State"),
		shown.state.length || shown.computed.length ? h("div", { class: "i-rows" }, shown.state.map(([key, value]) => row(key, value, false)), shown.computed.map(([key, value]) => row(key, value, true))) : h("p", { class: "a-hint" }, "It has saved no values."),
	];
});

/** One field for one argument, by its kind, and how to read what it holds. */
function field(name: string, arg: ControlArg): { element: HTMLElement; read(): string | boolean } {
	const start = startValue(arg);
	const label = arg.label ?? name;
	if (arg.type === "switch") {
		const made = toggle(label, start === true, () => undefined);
		return { element: h("label", { class: "z-row" }, made.element, h("span", null, label), arg.hint && h("small", { class: "z-muted" }, arg.hint)), read: () => made.element.getAttribute("aria-checked") === "true" };
	}
	let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
	if (arg.type === "choice") input = h("select", { class: "z-select", "aria-label": label }, arg.values.map((value) => h("option", { value, selected: value === start }, value)));
	else if (arg.type === "number") input = h("input", { class: "z-input", type: "number", inputmode: "decimal", min: arg.min, max: arg.max, step: arg.step ?? "any", value: String(start), "aria-label": label });
	else if (arg.type === "text" && arg.multiline) input = h("textarea", { class: "z-input", rows: 3, value: String(start), "aria-label": label });
	else input = h("input", { class: "z-input", type: "text", value: String(start), placeholder: arg.type === "file" ? `A file's URL${arg.accept?.length ? `: ${arg.accept.join(", ")}` : ""}` : arg.type === "list" ? `${arg.of === "number" ? "Numbers" : "Values"} with commas between` : "", "aria-label": label });
	return { element: h("label", { class: "a-field" }, h("span", { class: "z-label" }, label, arg.required === false && " (optional)"), input, arg.hint && h("small", null, arg.hint)), read: () => input.value };
}

function controlRow(control: ShownControl): HTMLElement {
	const how = rowKind(control);
	const fields = how.kind === "fields" ? control.args.map((one) => ({ ...one, ...field(one.name, one.arg) })) : [];
	const result = h("div", { class: "i-result", role: "status" });
	let running = false;
	const run = async (args: Record<string, Json>) => {
		if (running) return;
		running = true;
		fill(result, h("span", { class: "z-spinner" }), h("span", { class: "z-muted" }, control.progress ? "Running. It reports as it goes, to whoever watches its events." : "Running"));
		try {
			const answer = await zimmo.call("control.run", { url: subject, control: control.name, args });
			fill(result, h("span", { class: "z-good" }, answer.value === undefined || answer.value === null ? "Done" : `Answered: ${showValue(answer.value, 400)}`));
		} catch (error) {
			fill(result, h("span", { class: "z-bad" }, said(error)));
		}
		running = false;
		reading.now();
	};
	const runFields = () => {
		const args: Record<string, Json> = {};
		for (const one of fields) {
			const read = readArg(one.name, one.arg, one.read());
			if (read.error) return fill(result, h("span", { class: "z-bad" }, read.error));
			if (read.value !== undefined) args[one.name] = read.value;
		}
		void run(args);
	};
	let right: HTMLElement;
	if (how.kind === "choice") {
		// a choice that names a state value shows which of its words holds now, and follows it (draw)
		const made = choice(how.values.map((value) => ({ value, label: value })), undefined, (value) => void run({ [how.name]: value }), control.label);
		held.set(control.name, { key: how.name, values: how.values, set: made.set });
		right = made.element;
	} else right = button("Run", how.kind === "run" ? () => void run({}) : null, { icon: Play, small: true, type: how.kind === "fields" ? "submit" : "button" });
	const row = h("div", { class: "i-control-row" }, h("span", null, control.label), right);
	if (how.kind !== "fields") return h("div", { class: "i-control" }, row, result);
	// The form checks its own fields and says what is wrong in its own words, so the browser's bubbles are turned off.
	return h("form", { class: "i-control", novalidate: true, onsubmit: (event: SubmitEvent) => (event.preventDefault(), runFields()) }, row, h("div", { class: "i-fields" }, fields.map((one) => one.element)), result);
}

// Drawn again only when the controls themselves change, so what the person typed in a field and what a control answered stay.
const drawControls = part(controls, (shown: ShownControl[]): Child => {
	held.clear();
	return shown.length ? [rule(), h("h2", null, "Controls"), shown.map(controlRow)] : null;
});

const drawChange = part(change, (shown: { last: Revision | undefined; when: string; words: string; name: string }): Child => {
	if (!shown.last) return null;
	const caller = shown.last.caller;
	const agent = caller.kind === "agent" ? agents.find((one) => one.id === caller.id) : undefined;
	return [rule(), h("h2", null, "Last change"), h("div", { class: "i-change", title: moment(shown.last.time) }, caller.kind === "person" ? personFace(20) : agent ? face(agent, 20) : null, h("span", null, `${shown.name} ${shown.words}, ${shown.when}`))];
});

const drawActions = part(actions, (shown: { subject: string; any: boolean; path: string | null; agents: string[] }): Child => {
	if (!shown.subject || !shown.any) return null;
	const exportMenu = withMenu(
		button("Export", null, { icon: Download, small: true }),
		() => [
			{ label: "Copy as JSON", icon: Copy, press: () => exposure && copied(exportJson(exposure), "State") },
			...(shown.path ? [{ label: "Save beside the card", icon: Save, press: () => exposure && void attempt(zimmo.call("file.write", { url: shown.path!, content: exportJson(exposure) }), `Saved as ${shown.path}`) }] : []),
		],
		"Export the state",
	);
	const sendMenu = withMenu(
		button("Send to agent", null, { icon: Send, small: true }),
		() => agents.filter((agent) => !agent.role).map((agent) => ({ label: agent.name, lead: face(agent, 20), press: () => void send(agent) })),
		"Send the state to an agent",
	);
	return [exportMenu, sendMenu, button("Copy URL", () => copied(shown.subject, "URL"), { icon: Copy, small: true })];
});

async function send(agent: Agent): Promise<void> {
	if (!exposure) return;
	const message = `Here is the state of ${exposure.title || subject} (${subject}):\n\n${exportJson(exposure)}`;
	await attempt(zimmo.call("agent.send", { agent: agent.id, message, subject }), `Sent to ${agent.name}`);
}

function draw(): void {
	const state = entries(exposure?.state);
	const computed = entries(exposure?.computed);
	const shownControls = subject && !failure ? controlsOf(exposure) : [];
	const keys = last ? lastKeys.get(last.version) : undefined;
	drawHead({ subject, title: exposure?.title ?? "" });
	drawValues({ subject, state, computed, controls: shownControls.length, failure, cards });
	drawControls(shownControls);
	for (const one of held.values()) {
		const now = state.find(([key]) => key === one.key)?.[1];
		one.set(typeof now === "string" && one.values.includes(now) ? now : undefined);
	}
	drawChange({ last: failure ? undefined : last, when: last ? ago(last.time) : "", words: last ? lowerFirst(stateWords(keys ?? [], last.keys)) : "", name: last ? who(last.caller, agents) : "" });
	drawActions({ subject, any: !failure && (state.length > 0 || computed.length > 0), path: exportPath(subject), agents: agents.map((agent) => agent.name) });
}

const reading = whileAwake(zimmo, 1500, async () => {
	subject = stateText(zimmo, "subject");
	try {
		if (!subject) {
			exposure = last = undefined;
			cards = (await zimmo.call("card.list", {})).map((card) => ({ url: card.url, title: card.title }));
		} else {
			const isCard = subject.startsWith("#card/");
			[exposure, agents, last] = await Promise.all([
				zimmo.call("exposure.read", { url: subject }),
				zimmo.call("agent.list", {}),
				// only a card keeps a history of its state
				isCard ? zimmo.call("card.history", { url: subject, kind: "state", limit: 1 }).then((revisions) => revisions[0], () => undefined) : Promise.resolve(undefined),
			]);
			// what that change set, from and to: asked once for each version
			if (last && !lastKeys.has(last.version)) lastKeys.set(last.version, (await zimmo.call("card.diff", { url: subject, version: last.version }).catch(() => ({ state: [] }))).state ?? []);
		}
		failure = "";
	} catch (error) {
		exposure = undefined;
		failure = said(error);
	}
	draw();
});
zimmo.on("state", () => reading.now());
