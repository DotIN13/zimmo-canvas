// A message's words on the page, with the deck URLs and web addresses in them as links to follow
// (spec 3.5), the words marked in an app as a quote under a message, and the first line of what a
// tool answered, short enough to sit beside its title.

import { h, type Child } from "../../apps/shared/dom.ts";

/** A deck URL or a web address. A full stop, a comma or the like is part of it only with more of the address after it ("plan.md"), so the end of a sentence stays out. */
const LINK = /((?:#(?:canvas|card|app|item|agent|asset|task)\/|https?:\/\/)(?:[^\s)\]<>"',.;:!]|[',.;:!](?=[^\s)\]<>"',.;:!]))+)/g;

/** The words, each URL in them a link that `open` follows. */
export function words(text: string, open: (url: string) => void): Child[] {
	return text.split(LINK).map((part, at) =>
		// split with one group answers words and links by turns: the odd ones are the links
		at % 2 === 1
			? h("a", { class: "z-link", href: part, onclick: (event: Event) => (event.preventDefault(), open(part)) }, part)
			: part,
	);
}

/** A line of markdown as plain words, where there is room for one line and no more: the status line, a title. */
export const plainLine = (line: string): string =>
	line
		.replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/(`+|\*\*|~~|(?<!\w)__|__(?!\w))/g, "")
		.replace(/(?<![\w*])\*(\S(?:[^*]*\S)?)\*(?![\w*])/g, "$1");

/** The first line of what a tool answered; nothing for an answer that is data. */
export function firstLine(text: string): string {
	const line = text.trim().split("\n")[0] ?? "";
	return line.startsWith("{") || line.startsWith("[") ? "" : line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

/** The most of a marked passage that goes under a message. */
const MARKED_MOST = 6000;

/** Marked words as a quote under a message: each line after a ">", as the agent reads it. */
export const quoteOf = (marked: string): string => `${marked.slice(0, MARKED_MOST).split("\n").map((line) => `> ${line}`).join("\n")}${marked.length > MARKED_MOST ? "\n> …" : ""}`;

/** A message taken apart again: what was typed, and the quote under it when it ends in one. */
export function quoteUnder(text: string): { said: string; quote: string } {
	const lines = text.split("\n");
	let start = lines.length;
	while (start > 0 && lines[start - 1]!.startsWith(">")) start--;
	// a quote is set apart from the words by an empty line; a message that is all quote is the person's own words
	if (start === lines.length || start < 2 || lines[start - 1] !== "") return { said: text, quote: "" };
	return { said: lines.slice(0, start - 1).join("\n"), quote: lines.slice(start).map((line) => line.replace(/^> ?/, "")).join("\n") };
}
