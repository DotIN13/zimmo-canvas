// What is said in a conversation, drawn as the markdown it is written in (spec 3.5): headings, lists and tasks,
// tables, quotes, code with a button to copy it, emphasis and links. The text is read by the same
// parser Documents writes with, with GitHub's additions, and each part is made as an element: what
// looks like HTML in a message stays the words it is, so nothing a message says can run or style
// the page.
//
// A line break in a message is a line break here, as in any chat. A picture shows when it is the
// deck's own; one from the web is a link, since only showing it would tell its server it was read.

import { GFM, parser } from "@lezer/markdown";
import { Check, Copy, Square, SquareCheck } from "lucide";
import { copy, h, icon, type Child } from "../../apps/shared/dom.ts";
import { words } from "./words.ts";

export interface MarkdownDoes {
	/** Follows a URL pressed in it. */
	open(url: string): void;
	/** Where the page can load a picture of the deck's from; left out, pictures are links. */
	file?(url: string): string;
}

type Tree = ReturnType<typeof parser.parse>;
type Node = Tree["topNode"];

const reads = parser.configure(GFM);
/** The signs that make the markdown and are not its words. */
const SIGNS = new Set(["HeaderMark", "QuoteMark", "ListMark", "LinkMark", "EmphasisMark", "CodeMark", "CodeInfo", "StrikethroughMark", "LinkTitle", "LinkLabel", "TaskMarker", "TableDelimiter"]);
/** An address a press may follow: the deck's own, the web, or mail. Anything else stays words. */
const FOLLOWED = /^(?:#(?:canvas|card|app|item|agent|asset|task)\/|https?:\/\/|mailto:)/i;

const childrenOf = (node: Node): Node[] => {
	const all: Node[] = [];
	for (let child = node.firstChild; child; child = child.nextSibling) all.push(child);
	return all;
};

/** `&amp;` and its like as the sign they stand for. */
function entity(text: string): string {
	const held = document.createElement("textarea");
	held.innerHTML = text;
	return held.value;
}

/** Draws a message. The answer is its blocks, for an element with the class z-md. */
export function markdown(text: string, does: MarkdownDoes): Child[] {
	const said = (node: { from: number; to: number }) => text.slice(node.from, node.to);

	/** Words between the signs: each line after the first without its indent, addresses in them as links. */
	const plain = (from: number, to: number, linked: boolean): Child[] => {
		const lines = text.slice(from, to).split(/\n[ \t]*/);
		return lines.flatMap((line, at) => [at > 0 && h("br"), linked ? line : words(line, does.open)]);
	};

	const link = (url: string, shown: Child): Child =>
		FOLLOWED.test(url)
			? h("a", { class: "z-link", href: url, title: url, onclick: (event: Event) => (event.preventDefault(), does.open(url)) }, shown)
			: h("span", null, shown);

	/** What is in a line: its words and its emphasis. `linked` is true inside a link, where an address is not one again. */
	function inline(node: Node, linked = false): Child[] {
		const out: Child[] = [];
		let at = node.from;
		const upTo = (end: number) => {
			if (end > at) out.push(plain(at, end, linked));
		};
		for (const child of childrenOf(node)) {
			upTo(child.from);
			at = child.to;
			if (!SIGNS.has(child.name)) out.push(piece(child, linked));
			// the space a sign is followed by belongs to the sign
			else if (child.name !== "EmphasisMark" && child.name !== "StrikethroughMark") while (at < node.to && text[at] === " ") at++;
		}
		upTo(node.to);
		return out;
	}

	function piece(node: Node, linked: boolean): Child {
		switch (node.name) {
			case "Emphasis":
				return h("em", null, inline(node, linked));
			case "StrongEmphasis":
				return h("strong", null, inline(node, linked));
			case "Strikethrough":
				return h("s", null, inline(node, linked));
			case "InlineCode": {
				const marks = node.getChildren("CodeMark");
				return h("code", null, text.slice(marks[0]?.to ?? node.from, marks.at(-1)?.from ?? node.to).replace(/\n\s*/g, " "));
			}
			case "HardBreak":
				return h("br");
			case "Escape":
				return said(node).slice(1);
			case "Entity":
				return entity(said(node));
			case "URL":
				return linked ? said(node) : link(/^www\./i.test(said(node)) ? `https://${said(node)}` : said(node), said(node));
			case "Autolink": {
				const url = said(node).slice(1, -1);
				return link(url.includes("@") && !url.includes(":") ? `mailto:${url}` : url, url);
			}
			case "Link":
			case "Image": {
				const marks = node.getChildren("LinkMark");
				const url = node.getChild("URL");
				const address = url ? said(url).replace(/^<|>$/g, "") : "";
				// [words] with no address is only words in brackets
				if (!address) return said(node);
				if (node.name === "Image") {
					const about = text.slice(marks[0]!.to, marks[1]?.from ?? marks[0]!.to);
					return address.startsWith("#asset/") && does.file ? h("button", { class: "z-md-picture", type: "button", title: about || address, onclick: () => does.open(address) }, h("img", { src: does.file(address), alt: about, loading: "lazy" })) : link(address, about || address);
				}
				return link(address, between(node, marks[0]!.to, marks[1]!.from));
			}
			// HTML in a message is the words it is
			default:
				return said(node);
		}
	}

	/** The inline parts of a link between its brackets. */
	function between(node: Node, from: number, to: number): Child[] {
		const out: Child[] = [];
		let at = from;
		for (const child of childrenOf(node)) {
			if (child.from < from || child.to > to) continue;
			if (child.from > at) out.push(plain(at, child.from, true));
			out.push(piece(child, true));
			at = child.to;
		}
		if (to > at) out.push(plain(at, to, true));
		return out;
	}

	const code = (node: Node): Child => {
		const held = node.getChildren("CodeText").map(said).join("").replace(/\n$/, "");
		const info = node.getChild("CodeInfo");
		const button = h("button", { class: "z-md-copy", type: "button", title: "Copy", "aria-label": "Copy the code" }, icon(Copy, 13));
		button.onclick = () =>
			void copy(held).then((done) => {
				if (!done) return;
				button.replaceChildren(icon(Check, 13));
				setTimeout(() => button.replaceChildren(icon(Copy, 13)), 1400);
			});
		return h("div", { class: "z-md-code", "data-language": info ? said(info).split(/\s/)[0]! : null }, h("pre", { tabindex: "0" }, h("code", null, held)), button);
	};

	function table(node: Node): Child {
		const ways = said(node.getChild("TableDelimiter") ?? { from: 0, to: 0 })
			.replace(/^\s*\||\|\s*$/g, "")
			.split("|")
			.map((one) => (/^\s*:-+:\s*$/.test(one) ? "center" : /-:\s*$/.test(one) ? "right" : null));
		const row = (line: Node, tag: "th" | "td") => {
			// an empty cell has no node of its own: the cells are told by the bars between them
			const cells: (Node | null)[] = [];
			let cell: Node | null = null;
			let bars = 0;
			for (const child of childrenOf(line)) {
				if (child.name === "TableCell") cell = child;
				else if (child.name === "TableDelimiter") {
					if (bars++ > 0 || cell) cells.push(cell);
					cell = null;
				}
			}
			if (cell) cells.push(cell);
			return h("tr", null, ways.map((way, at) => h(tag, { style: way && `text-align:${way}` }, cells[at] && inline(cells[at]))));
		};
		const head = node.getChild("TableHeader");
		return h("div", { class: "z-md-table" }, h("table", null, head && h("thead", null, row(head, "th")), h("tbody", null, node.getChildren("TableRow").map((one) => row(one, "td")))));
	}

	function item(node: Node): Child {
		const task = node.getChild("Task");
		const marker = task?.getChild("TaskMarker");
		const done = marker ? /x/i.test(said(marker)) : false;
		return h(
			"li",
			{ class: task && "z-md-task" },
			task && [icon(done ? SquareCheck : Square, 14), h("p", null, inline(task))],
			childrenOf(node).filter((child) => child.name !== "Task").map(block),
		);
	}

	function block(node: Node): Child {
		const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
		// a chat is already under its own headings, so a message's start below them
		if (heading) return h(`h${Math.min(6, Number(heading[1]) + 2)}` as "h3", { "data-level": heading[1]! }, inline(node));
		switch (node.name) {
			case "Paragraph":
				return h("p", null, inline(node));
			case "BulletList":
				return h("ul", null, node.getChildren("ListItem").map(item));
			case "OrderedList": {
				const first = node.getChild("ListItem")?.getChild("ListMark");
				const start = first ? Number.parseInt(said(first), 10) : 1;
				return h("ol", { start: start === 1 ? null : start }, node.getChildren("ListItem").map(item));
			}
			case "Blockquote":
				return h("blockquote", null, childrenOf(node).map(block));
			case "FencedCode":
			case "CodeBlock":
				return code(node);
			case "HorizontalRule":
				return h("hr");
			case "Table":
				return table(node);
			case "HTMLBlock":
			case "CommentBlock":
			case "ProcessingInstructionBlock":
				return h("p", null, plain(node.from, node.to, false));
			default:
				return SIGNS.has(node.name) ? null : h("p", null, plain(node.from, node.to, false));
		}
	}

	return childrenOf(reads.parse(text).topNode).map(block);
}
