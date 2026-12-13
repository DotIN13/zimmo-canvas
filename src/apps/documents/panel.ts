// Two of the sidebar's views of a document's window (3.18), beside its list of files: the outline
// (the headings, a press goes to one) and the versions (one kept when typing pauses for a second,
// and on both sides of every write from outside), any of which can be looked at and put back. Putting one back is one change
// by the person on the page, saved like typing; the edits waiting that it covers are rejected.

import type { Bridge } from "../../bridge/face.ts";
import { button } from "../shared/controls.ts";
import { fill, h } from "../shared/dom.ts";
import { ago } from "../shared/time.ts";

export type Tab = "outline" | "versions";

/** A heading of the document: its level, its words, and where its line starts. */
export interface Heading {
	level: number;
	text: string;
	at: number;
}

/** The headings of a markdown text, leaving out what is inside fenced code. */
export function headings(text: string): Heading[] {
	const out: Heading[] = [];
	let at = 0;
	let fence: string | null = null;
	for (const line of text.split("\n")) {
		const fenced = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
		if (fenced) fence = fence === null ? fenced[1]![0]! : fence === fenced[1]![0] ? null : fence;
		else if (fence === null) {
			const found = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
			if (found && found[2]) out.push({ level: found[1]!.length, text: found[2], at });
		}
		at += line.length + 1;
	}
	return out;
}

interface Version {
	version: number;
	time: number;
	caller: { kind?: string; id?: string };
	why: string;
	added: number;
	removed: number;
}

export interface PanelOptions {
	zimmo: Bridge;
	/** The open document's URL, or null. */
	url(): string | null;
	text(): string;
	readOnly(): boolean;
	/** Who a caller is, in a word or two: "You", an agent's name, "Another program". */
	who(caller: { kind?: string; id?: string }): string;
	place(at: number): void;
	/** Puts a version's words on the page, as the person. */
	restore(content: string): void;
}

export function createPanel(options: PanelOptions) {
	let tab: Tab | null = null;
	let looking: Version | null = null;
	const body = h("div", { class: "d-panel-body" });
	const element = h("div", { class: "d-panel", hidden: true }, body);
	const noDocument = () => fill(body, h("p", { class: "a-hint d-panel-empty" }, tab === "outline" ? "Open a document to see its headings here." : "Open a document to see its versions here."));

	/** A version's line: who and why, as a person says it. */
	const said = (version: Version) => (version.why === "as opened" ? "As it was when first opened" : `${options.who(version.caller)}, ${version.why}`);

	function drawOutline(): void {
		if (!options.url()) return noDocument();
		const found = headings(options.text());
		if (!found.length) return void fill(body, h("p", { class: "a-hint d-panel-empty" }, "No headings yet. A line starting with # is one."));
		fill(
			body,
			found.map((heading) => h("button", { type: "button", class: "d-outline-row", style: `padding-left:${8 + (heading.level - 1) * 14}px`, "data-level": heading.level, onclick: () => options.place(heading.at) }, heading.text)),
		);
	}

	async function drawVersions(): Promise<void> {
		const url = options.url();
		if (!url) return noDocument();
		if (looking) {
			const version = looking;
			const read = (await options.zimmo.call("document.read", { url, version: version.version }).catch(() => null)) as { content?: string } | null;
			if (looking !== version) return;
			fill(
				body,
				h("div", { class: "d-version-head" }, button("Versions", () => ((looking = null), void drawVersions()), { small: true }), h("b", null, `Version ${version.version}`)),
				h("p", { class: "a-hint" }, `${said(version)}, ${ago(version.time)}`),
				h("pre", { class: "d-version-text" }, read?.content ?? "This version could not be read."),
				h(
					"div",
					{ class: "d-version-foot" },
					button(
						"Put this back",
						() => {
							if (read?.content === undefined) return;
							options.restore(read.content);
							looking = null;
							void drawVersions();
							// the version kept once the words put back have been saved and stood a second
							setTimeout(() => tab === "versions" && !looking && void drawVersions(), 1600);
						},
						{ small: true, primary: true, disabled: options.readOnly() || read?.content === undefined },
					),
				),
			);
			return;
		}
		const list = ((await options.zimmo.call("document.history", { url }).catch(() => [])) as Version[]) ?? [];
		if (looking || tab !== "versions") return;
		if (!list.length) return void fill(body, h("p", { class: "a-hint d-panel-empty" }, "No versions yet."));
		fill(
			body,
			list.map((version) =>
				h(
					"button",
					{ type: "button", class: "d-version-row", onclick: () => ((looking = version), void drawVersions()) },
					h("span", { class: "d-version-time" }, ago(version.time)),
					h("span", { class: "d-version-why" }, said(version)),
					h("span", { class: "d-version-words" }, `+${version.added} −${version.removed} words`),
				),
			),
		);
	}

	function show(next: Tab | null): void {
		tab = next;
		looking = null;
		element.hidden = tab === null;
		refresh();
	}

	/** Draws the panel again: the outline as the text now is, the versions as the core keeps them. */
	function refresh(): void {
		if (tab === "outline") drawOutline();
		else if (tab === "versions" && !looking) void drawVersions();
	}

	return { element, show, refresh, tab: () => tab };
}
