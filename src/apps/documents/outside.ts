// A write to the file the person did not make (an agent's, another program's), cut into edits to
// review (3.18, D.11). The two texts are compared line by line, each run of changed lines becomes
// one edit, and each edit is narrowed to the whole words that changed: the text is cut into words,
// spaces and marks of punctuation (each mark a word of its own), and only the run between what the
// two share at its start and end is the edit. So "offline" to "offline, on any device" is words
// added, not a word replaced.

import { lineDiff } from "../shared/diff.ts";

/** One edit, placed in the text as it was before: `removed` stood at `from`, and `added` takes its place. */
export interface OutsideEdit {
	from: number;
	removed: string;
	added: string;
}

const tokens = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

/** The words that changed between two short texts, with where they start in the first. */
export function narrow(before: string, after: string): OutsideEdit {
	const x = tokens(before);
	const y = tokens(after);
	let head = 0;
	while (head < x.length && head < y.length && x[head] === y[head]) head++;
	let tail = 0;
	while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
	return { from: x.slice(0, head).join("").length, removed: x.slice(head, x.length - tail).join(""), added: y.slice(head, y.length - tail).join("") };
}

/** The edits that turn `before` into `after`, in reading order, each placed in `before`. */
export function outsideEdits(before: string, after: string): OutsideEdit[] {
	if (before === after) return [];
	// a line break after every line, so a run at the end is cut like any other; taken off again below
	const lines = lineDiff(`${before}\n`, `${after}\n`);
	const edits: OutsideEdit[] = [];
	let at = 0;
	let run: { from: number; removed: string; added: string } | null = null;
	const close = () => {
		if (!run) return;
		const narrowed = narrow(run.removed, run.added);
		if (narrowed.removed || narrowed.added) edits.push({ from: run.from + narrowed.from, removed: narrowed.removed, added: narrowed.added });
		run = null;
	};
	for (const line of lines) {
		if (line.kind === "same") {
			close();
			at += line.text.length + 1;
			continue;
		}
		run ??= { from: at, removed: "", added: "" };
		if (line.kind === "remove") {
			run.removed += `${line.text}\n`;
			at += line.text.length + 1;
		} else if (line.kind === "add") run.added += `${line.text}\n`;
	}
	close();
	// the line break added at the end is not in the text: an edit that reaches it is placed without it
	return edits.map((edit): OutsideEdit => {
		const end = before.length;
		// words added after the last line: they start on a line of their own
		if (edit.from > end) return { from: end, removed: "", added: `\n${edit.added.replace(/\n$/, "")}` };
		if (edit.from + edit.removed.length <= end) return edit;
		// the run takes in the added line break: both sides lose it, or the break before the run goes instead
		if (edit.added.endsWith("\n")) return { from: edit.from, removed: edit.removed.slice(0, -1), added: edit.added.slice(0, -1) };
		return edit.from > 0 ? { from: edit.from - 1, removed: `\n${edit.removed.slice(0, -1)}`, added: edit.added } : { from: 0, removed: edit.removed.slice(0, -1), added: edit.added };
	});
}

/** Applies edits placed in `before`, to check them: the text they make. */
export function applyEdits(before: string, edits: OutsideEdit[]): string {
	let text = before;
	for (const edit of [...edits].sort((a, b) => b.from - a.from)) text = text.slice(0, edit.from) + edit.added + text.slice(edit.from + edit.removed.length);
	return text;
}
