// A small markdown renderer for the Documents app's preview: headings, paragraphs, lists (bulleted
// and numbered, nested by their indent), quotes, code (spans and fenced blocks), bold, italic,
// links and rules. It answers HTML as text.
//
// Everything a document says is escaped before any tag is written, and a link's address is kept
// only when it is a web address, a mail address, a deck URL or a path: a document cannot put a
// script, or anything else that runs, into the page that previews it.

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string): string => text.replace(/[&<>"']/g, (character) => ESCAPES[character]!);

/** Whether a link's address may be followed: no "javascript:", no "data:", nothing with a scheme we do not know. */
export function safeAddress(address: string): boolean {
	const trimmed = address.trim();
	if (!trimmed) return false;
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
	return !scheme || /^(https?|mailto)$/i.test(scheme[1]!);
}

/** The words of one line with their marks drawn: code, links, bold, italic. */
export function inline(text: string): string {
	// What must not be touched by the marks after it (code, a link's address) is put aside and set back at the end.
	const aside: string[] = [];
	const keep = (html: string) => `\u0000${aside.push(html) - 1}\u0000`;
	let line = text.replace(/`([^`]+)`/g, (_all, code: string) => keep(`<code>${escape(code)}</code>`));
	line = escape(line);
	line = line.replace(/!?\[([^\]]+)\]\(([^)\s]+)\)/g, (all, words: string, address: string) => {
		const whole = address.replace(/&amp;/g, "&");
		return safeAddress(whole) ? keep(`<a href="${escape(whole)}">`) + words + keep("</a>") : all;
	});
	line = line.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, (_all, before: string, address: string) => before + keep(`<a href="${address}">${address}</a>`));
	line = line.replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "<strong>$2</strong>");
	line = line.replace(/(^|[^\w*])(\*|_)(?=\S)(.+?)(?<=\S)\2(?![\w*])/g, "$1<em>$3</em>");
	return line.replace(/\u0000(\d+)\u0000/g, (_all, index: string) => aside[Number(index)]!);
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

export function renderMarkdown(source: string): string {
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	const html: string[] = [];
	let paragraph: string[] = [];
	const endParagraph = () => {
		if (paragraph.length) html.push(`<p>${inline(paragraph.join(" "))}</p>`);
		paragraph = [];
	};

	for (let index = 0; index < lines.length; index++) {
		const line = lines[index]!;

		// a fenced block of code: everything up to the closing fence, as written
		const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/.exec(line);
		if (fence) {
			endParagraph();
			const code: string[] = [];
			while (++index < lines.length && !lines[index]!.trim().startsWith(fence[1]!)) code.push(lines[index]!);
			html.push(`<pre><code${fence[2] ? ` class="language-${escape(fence[2])}"` : ""}>${escape(code.join("\n"))}</code></pre>`);
			continue;
		}
		if (!line.trim()) {
			endParagraph();
			continue;
		}
		const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
		if (heading) {
			endParagraph();
			html.push(`<h${heading[1]!.length}>${inline(heading[2]!)}</h${heading[1]!.length}>`);
			continue;
		}
		if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
			endParagraph();
			html.push("<hr>");
			continue;
		}
		// a quote: its lines without their marks are markdown of their own
		if (/^\s*>/.test(line)) {
			endParagraph();
			const quoted: string[] = [];
			for (; index < lines.length && /^\s*>/.test(lines[index]!); index++) quoted.push(lines[index]!.replace(/^\s*>\s?/, ""));
			index--;
			html.push(`<blockquote>${renderMarkdown(quoted.join("\n"))}</blockquote>`);
			continue;
		}
		if (LIST_ITEM.test(line)) {
			endParagraph();
			const items: string[] = [];
			for (; index < lines.length && (LIST_ITEM.test(lines[index]!) || (lines[index]!.trim() !== "" && /^\s+/.test(lines[index]!))); index++) items.push(lines[index]!);
			index--;
			html.push(list(items));
			continue;
		}
		paragraph.push(line.trim());
	}
	endParagraph();
	return html.join("\n");
}

/** The lines of a list as nested lists: an item indented further than the one before starts a list inside it. */
function list(lines: string[]): string {
	interface Open {
		indent: number;
		tag: "ul" | "ol";
	}
	const html: string[] = [];
	const open: Open[] = [];
	const close = () => html.push(`</li></${open.pop()!.tag}>`);
	for (const line of lines) {
		const item = LIST_ITEM.exec(line);
		if (!item) {
			// a line that goes on from the item before
			html.push(` ${inline(line.trim())}`);
			continue;
		}
		const indent = item[1]!.replace(/\t/g, "    ").length;
		const tag = /\d/.test(item[2]!) ? "ol" : "ul";
		while (open.length && indent < open[open.length - 1]!.indent) close();
		const last = open[open.length - 1];
		if (!last || indent > last.indent) {
			open.push({ indent, tag });
			html.push(`<${tag}><li>`);
		} else if (last.tag !== tag) {
			close();
			open.push({ indent, tag });
			html.push(`<${tag}><li>`);
		} else html.push("</li><li>");
		html.push(inline(item[3]!));
	}
	while (open.length) close();
	return html.join("");
}
