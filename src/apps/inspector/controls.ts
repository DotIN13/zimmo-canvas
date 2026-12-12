// What a card or app exposes, read for the inspector: its controls with each argument as the kind
// of input it needs, the value a field starts with, what a field's words mean as an argument, and
// the addresses and the file its state goes to. No page in it.

import type { Exposure, Json } from "../../api/gen/api.ts";
import type { ControlArg } from "../../bridge/face.ts";

export interface ShownControl {
	name: string;
	label: string;
	args: { name: string; arg: ControlArg }[];
	/** True when it reports how far it has got. */
	progress: boolean;
}

const KINDS = new Set(["choice", "number", "text", "switch", "file", "list"]);

/** The controls of an exposure, with anything that is not shaped as a control left out. */
export function controlsOf(exposure: Pick<Exposure, "controls"> | undefined): ShownControl[] {
	const shown: ShownControl[] = [];
	for (const [name, given] of Object.entries(exposure?.controls ?? {})) {
		const control = given as { label?: unknown; args?: unknown; progress?: unknown } | null;
		if (!control || typeof control !== "object") continue;
		const args: ShownControl["args"] = [];
		for (const [argName, arg] of Object.entries((control.args as Record<string, unknown> | undefined) ?? {})) {
			// a list of words is a choice among them, as in the bridge
			if (Array.isArray(arg)) args.push({ name: argName, arg: { type: "choice", values: arg.map(String) } });
			else if (arg && typeof arg === "object" && KINDS.has((arg as { type?: string }).type ?? "")) args.push({ name: argName, arg: arg as ControlArg });
		}
		shown.push({ name, label: typeof control.label === "string" && control.label ? control.label : name, args, progress: control.progress === true });
	}
	return shown;
}

/** What a field shows before the person touches it: the argument's default, else the plainest value of its kind. */
export function startValue(arg: ControlArg): string | boolean {
	if (arg.type === "switch") return arg.default === true;
	if (Array.isArray(arg.default)) return arg.default.join(", ");
	if (arg.default !== undefined && arg.default !== null) return String(arg.default);
	if (arg.type === "choice") return arg.values[0] ?? "";
	return "";
}

/** A field's content as the argument it stands for: undefined when an optional one was left empty, an error when it cannot be used. */
export function readArg(name: string, arg: ControlArg, raw: string | boolean): { value?: Json; error?: string } {
	const label = arg.label ?? name;
	if (arg.type === "switch") return { value: raw === true };
	const words = String(raw);
	if (words.trim() === "") return arg.required === false ? {} : { error: `${label} is needed.` };
	if (arg.type === "list") {
		// a list is typed as values with commas between (D.7)
		const items = words.split(",").map((item) => item.trim()).filter(Boolean);
		if (arg.of !== "number") return { value: items };
		const numbers = items.map(Number);
		if (numbers.some((n) => !Number.isFinite(n))) return { error: `${label} must be numbers with commas between.` };
		return { value: numbers };
	}
	if (arg.type !== "number") return { value: words };
	const number = Number(words);
	if (!Number.isFinite(number)) return { error: `${label} must be a number.` };
	if (arg.min !== undefined && number < arg.min) return { error: `${label} must be at least ${arg.min}.` };
	if (arg.max !== undefined && number > arg.max) return { error: `${label} must be at most ${arg.max}.` };
	return { value: number };
}

/** The URL of one state value, for links and agents: "#card/pricing/state/plan". */
export function stateUrl(subject: string, key: string): string {
	return `${subject}/state/${encodeURIComponent(key)}`;
}

/** The state as it is exported: the saved values, and the computed ones beside them when there are any. */
export function exportJson(exposure: Pick<Exposure, "state" | "computed">): string {
	const computed = exposure.computed && typeof exposure.computed === "object" && Object.keys(exposure.computed).length ? { computed: exposure.computed } : {};
	return `${JSON.stringify({ state: exposure.state ?? {}, ...computed }, null, "\t")}\n`;
}

/** Where a card's exported state is saved, beside the card; null for an app, which has no folder of its own in the deck's cards. */
export function exportPath(subject: string): string | null {
	const card = /^#card\/([^/]+)$/.exec(subject);
	return card ? `cards/${card[1]}/state-export.json` : null;
}

/** The entries of a value that should be a record, in the order written; nothing for anything else. */
export function entries(value: Json | undefined): [string, Json][] {
	return value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
}

/**
 * How a control sits in its row. A control with nothing to fill in is a Run button. One whose only
 * argument is a choice among a few short words is those words, pressed to run it. Anything else is
 * a Run button with its fields under it.
 */
export function rowKind(control: ShownControl): { kind: "run" } | { kind: "choice"; name: string; values: string[] } | { kind: "fields" } {
	if (!control.args.length) return { kind: "run" };
	const only = control.args.length === 1 ? control.args[0]! : undefined;
	if (only && only.arg.type === "choice" && only.arg.values.length >= 2 && only.arg.values.length <= 4 && only.arg.values.join("").length <= 28) return { kind: "choice", name: only.name, values: only.arg.values };
	return { kind: "fields" };
}
