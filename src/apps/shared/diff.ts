// What differs between two texts, line by line: which lines were added, which removed and which
// stayed. Documents uses it to show an agent's edit beside what the person has; History shows the
// diffs the core answers, which arrive as unified diff text and are read into the same lines.

import { h } from "./dom.ts";

export interface DiffLine {
	/** same: in both. add: only in the later text. remove: only in the earlier. skip: stands for a run of lines left out. */
	kind: "same" | "add" | "remove" | "skip";
	text: string;
}

/** Beyond this many cells the table of common lines is not worth its memory: the middle is shown as all removed, then all added. */
const MOST_CELLS = 4_000_000;

/** The lines of `after` against the lines of `before`, in reading order. */
export function lineDiff(before: string, after: string): DiffLine[] {
	const old = before === "" ? [] : before.split("\n");
	const now = after === "" ? [] : after.split("\n");
	// what both start and end with needs no working out
	let head = 0;
	while (head < old.length && head < now.length && old[head] === now[head]) head++;
	let tail = 0;
	while (tail < old.length - head && tail < now.length - head && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
	const oldMiddle = old.slice(head, old.length - tail);
	const nowMiddle = now.slice(head, now.length - tail);

	const lines: DiffLine[] = old.slice(0, head).map((text) => ({ kind: "same", text }));
	lines.push(...middle(oldMiddle, nowMiddle));
	lines.push(...old.slice(old.length - tail).map((text): DiffLine => ({ kind: "same", text })));
	return lines;
}

/** The longest run of lines two lists share, found with a table, then walked back into a diff. */
function middle(old: string[], now: string[]): DiffLine[] {
	const rows = old.length;
	const columns = now.length;
	if (rows * columns > MOST_CELLS) return [...old.map((text): DiffLine => ({ kind: "remove", text })), ...now.map((text): DiffLine => ({ kind: "add", text }))];
	// shared[row][column]: how many lines old from `row` on and now from `column` on have in common, in order
	const shared = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
	for (let row = rows - 1; row >= 0; row--) {
		for (let column = columns - 1; column >= 0; column--) {
			shared[row]![column] = old[row] === now[column] ? shared[row + 1]![column + 1]! + 1 : Math.max(shared[row + 1]![column]!, shared[row]![column + 1]!);
		}
	}
	const lines: DiffLine[] = [];
	let row = 0;
	let column = 0;
	while (row < rows && column < columns) {
		if (old[row] === now[column]) {
			lines.push({ kind: "same", text: old[row]! });
			row++;
			column++;
		} else if (shared[row + 1]![column]! >= shared[row]![column + 1]!) lines.push({ kind: "remove", text: old[row++]! });
		else lines.push({ kind: "add", text: now[column++]! });
	}
	while (row < rows) lines.push({ kind: "remove", text: old[row++]! });
	while (column < columns) lines.push({ kind: "add", text: now[column++]! });
	return lines;
}

/** The same diff with long runs of unchanged lines left out, keeping a few round each change. */
export function fold(lines: DiffLine[], around = 3): DiffLine[] {
	const keep = new Uint8Array(lines.length);
	lines.forEach((line, index) => {
		if (line.kind === "same") return;
		for (let near = Math.max(0, index - around); near <= Math.min(lines.length - 1, index + around); near++) keep[near] = 1;
	});
	const folded: DiffLine[] = [];
	let left = 0;
	const said = () => {
		if (left) folded.push({ kind: "skip", text: `${left} ${left === 1 ? "line" : "lines"} the same` });
		left = 0;
	};
	lines.forEach((line, index) => {
		if (keep[index]) {
			said();
			folded.push(line);
		} else left++;
	});
	said();
	return folded;
}

/** How many lines a diff adds and removes. */
export function tally(lines: DiffLine[]): { added: number; removed: number } {
	return { added: lines.filter((line) => line.kind === "add").length, removed: lines.filter((line) => line.kind === "remove").length };
}

/** A unified diff as the core answers it, read into lines: "+" added, "-" removed, "@@" a gap, the file headers dropped. */
export function readUnified(text: string): DiffLine[] {
	const lines: DiffLine[] = [];
	for (const line of text.replace(/\n$/, "").split("\n")) {
		if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("\\ No newline")) continue;
		if (line.startsWith("@@")) lines.push({ kind: "skip", text: line.replace(/^@@\s*|\s*@@.*$/g, "") });
		else if (line.startsWith("+")) lines.push({ kind: "add", text: line.slice(1) });
		else if (line.startsWith("-")) lines.push({ kind: "remove", text: line.slice(1) });
		else lines.push({ kind: "same", text: line.startsWith(" ") ? line.slice(1) : line });
	}
	return lines;
}

const MARK = { same: " ", add: "+", remove: "-", skip: "" } as const;

/** A diff drawn as lines, each marked and tinted by its kind. */
export function diffView(lines: DiffLine[]): HTMLElement {
	return h(
		"div",
		{ class: "a-diff", role: "group", "aria-label": "What changed, line by line" },
		lines.map((line) => h("div", { class: `a-${line.kind}` }, line.kind === "skip" ? line.text : `${MARK[line.kind]} ${line.text}`)),
	);
}
