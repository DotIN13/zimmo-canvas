// An agent's work as a feed (spec 3.5): the events of its conversation gathered into entries, one
// for each thing it said it was doing, with the steps taken for it, the lines it changed, the
// pictures it made or looked at and the files it touched. The words are the agent's own; an entry
// it said nothing for is named by what was done. Nothing here touches the page.

import { kindOf } from "../../look/kinds.ts";
import { madeBy, type Said, type Thing } from "./made.ts";
import { homeOf, isScratch, namesOf, readShell, resolved, short, type Change } from "./shell.ts";
import type { TodoItem } from "./thread.ts";
import { plainLine } from "./words.ts";

/** A line of a change: added, taken away or left, with the part of it that differs when the line was only altered. */
export interface Line {
	kind: "add" | "remove" | "same" | "skip";
	text: string;
	mark?: [number, number];
}

/** What was done to one file in an entry. */
export interface FileEdit {
	path: string;
	url: string;
	how: "edited" | "written";
	lines: Line[];
	plus: number;
	minus: number;
	/** False when only that it changed is known, not its lines. */
	known: boolean;
	scratch: boolean;
}

/** A picture or a file an entry touched. `maybe` marks one a command only named: it was made there if the file itself is from that time. */
export interface Touched {
	url: string;
	name: string;
	how: "opened" | "made";
	/** The event that names it, by which the core serves a picture from outside the deck. */
	seq: number;
	maybe?: boolean;
	/** An earlier entry had it too. */
	again?: boolean;
}

export interface Step {
	seq: number;
	time: number;
	end?: number;
	title: string;
	name: string;
	/** The command or what the tool was handed, whole. */
	detail: string;
	result?: string;
	failed?: boolean;
	/** The files it changed, by path. */
	changed: string[];
	/** A helper's own steps, and how it stands. */
	steps?: Step[];
	state?: "running" | "done" | "failed" | "stopped";
}

export interface Entry {
	/** The event it starts with: its place in the conversation. */
	seq: number;
	turn: string;
	time: number;
	end: number;
	kind: "asked" | "work" | "question" | "failed";
	/** Its first sentence, and what follows. */
	headline: string;
	body: string;
	/** The other agent a message came from. */
	from?: string;
	answer?: string;
	steps: Step[];
	edits: FileEdit[];
	pictures: Touched[];
	files: Touched[];
	made: Thing[];
	todo?: TodoItem[];
	/** The last words of a turn that is over: what came of it. */
	result: boolean;
}

// ---- lines that changed

const MOST_CELLS = 400_000;

/** The lines of a text put in place of another, in order. */
export function diffLines(before: string, after: string): Line[] {
	const [a, b] = [before === "" ? [] : before.split("\n"), after === "" ? [] : after.split("\n")];
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head++;
	let tail = 0;
	while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
	const [from, to] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)];
	const lines: Line[] = a.slice(0, head).map((text) => ({ kind: "same", text }));
	if (from.length * to.length <= MOST_CELLS) {
		// the longest run of lines both have, worked out from the end
		const width = to.length + 1;
		const longest = new Uint32Array((from.length + 1) * width);
		for (let i = from.length - 1; i >= 0; i--) for (let j = to.length - 1; j >= 0; j--) longest[i * width + j] = from[i] === to[j] ? longest[(i + 1) * width + j + 1]! + 1 : Math.max(longest[(i + 1) * width + j]!, longest[i * width + j + 1]!);
		let [i, j] = [0, 0];
		while (i < from.length || j < to.length) {
			if (i < from.length && j < to.length && from[i] === to[j]) {
				lines.push({ kind: "same", text: from[i++]! });
				j++;
			} else if (i < from.length && (j >= to.length || longest[(i + 1) * width + j]! >= longest[i * width + j + 1]!)) lines.push({ kind: "remove", text: from[i++]! });
			else lines.push({ kind: "add", text: to[j++]! });
		}
	} else lines.push(...from.map((text): Line => ({ kind: "remove", text })), ...to.map((text): Line => ({ kind: "add", text })));
	lines.push(...a.slice(a.length - tail).map((text): Line => ({ kind: "same", text })));
	return marked(lines);
}

/** Lines altered one for one say which part of them differs. */
function marked(lines: Line[]): Line[] {
	for (let at = 0; at < lines.length; at++) {
		if (lines[at]!.kind !== "remove") continue;
		let gone = at;
		while (lines[gone]?.kind === "remove") gone++;
		let came = gone;
		while (lines[came]?.kind === "add") came++;
		if (gone - at === came - gone) {
			for (let n = 0; n < gone - at; n++) {
				const [old, fresh] = [lines[at + n]!, lines[gone + n]!];
				const most = Math.min(old.text.length, fresh.text.length);
				let start = 0;
				while (start < most && old.text[start] === fresh.text[start]) start++;
				let end = 0;
				while (end < most - start && old.text.at(-1 - end) === fresh.text.at(-1 - end)) end++;
				// lines that share little are two lines, not one altered
				if (start + end < most * 0.3) continue;
				old.mark = [start, old.text.length - end];
				fresh.mark = [start, fresh.text.length - end];
			}
		}
		at = came - 1;
	}
	return lines;
}

/** The lines worth showing of a change: each run of what changed with a line round it. */
export function hunks(lines: Line[], round = 1): Line[] {
	const near = lines.map((_, at) => lines.slice(Math.max(0, at - round), at + round + 1).some((one) => one.kind !== "same"));
	const kept: Line[] = [];
	lines.forEach((line, at) => {
		if (near[at]) kept.push(line);
		else if (kept.length > 0 && kept.at(-1)!.kind !== "skip") kept.push({ kind: "skip", text: "" });
	});
	if (kept.at(-1)?.kind === "skip") kept.pop();
	return kept;
}

/** The lines of one file's changes in a row. */
function linesOf(changes: Change[], had: string | undefined): Line[] {
	const lines: Line[] = [];
	for (const change of changes) {
		const before = change.before ?? (change.added ? "" : had);
		const text = change.after.replace(/\n$/, "");
		const more: Line[] = before === undefined || before === "" ? text.split("\n").map((one) => ({ kind: "add", text: one })) : hunks(diffLines(before.replace(/\n$/, ""), text));
		if (lines.length && more.length) lines.push({ kind: "skip", text: "" });
		lines.push(...more);
	}
	return lines;
}

// ---- files

/** The URL a file goes by: an asset of the deck by its place there, any other by its path. */
export function fileUrlOf(path: string, folder: string): string {
	const encoded = (parts: string) => parts.split("/").map(encodeURIComponent).join("/");
	if (folder && path.startsWith(`${folder}/assets/`)) return `#asset/${encoded(path.slice(folder.length + 8))}`;
	return `file://${encoded(path)}`;
}

/** The path a file's URL names, for the other way round. */
export function pathOfUrl(url: string, folder: string): string {
	if (url.startsWith("#asset/")) return `${folder}/assets/${decodeURIComponent(url.slice(7))}`;
	return decodeURIComponent(url.replace(/^file:\/\//, ""));
}

const nameOf = (path: string) => path.split("/").at(-1) ?? path;
const text = (value: unknown): string => (typeof value === "string" ? value : "");

interface Work {
	title: string;
	detail: string;
	changes: Change[];
	touched: Touched[];
	/** Files said to have changed, with no word of how. */
	unknown: { path: string; how: "edited" | "written" }[];
	/** Where the shell stands after it. */
	folder: string;
}

/** What one tool call did, read from what it was handed. */
function workOf(name: string, title: string, input: Record<string, unknown>, folder: string, shell: string, seq: number): Work {
	const work: Work = { title, detail: "", changes: [], touched: [], unknown: [], folder: shell };
	const touch = (path: string, how: Touched["how"], maybe = false) => work.touched.push({ url: fileUrlOf(path, folder), name: nameOf(path), how, seq, ...(maybe ? { maybe } : {}) });
	const at = (path: string) => resolved(path, folder, homeOf(folder));
	const command = text(input.command) || text(input.CommandLine) || text(input.cmd);
	if (command) {
		const start = text(input.cwd) || text(input.Cwd) || shell;
		const read = readShell(command, start, homeOf(folder));
		Object.assign(work, { detail: command, changes: read.changes, folder: read.folder, title: text(input.description) || read.words });
		for (const path of read.pictures) touch(path, "made", true);
		return work;
	}
	const path = text(input.file_path) || text(input.Path) || text(input.path) || text(input.TargetFile) || text(input.AbsolutePath);
	const own = !/^mcp|\./.test(name);
	if (Array.isArray(input.changes)) {
		for (const one of input.changes as { path?: unknown; kind?: unknown; diff?: unknown }[]) {
			const file = at(text(one.path));
			if (text(one.diff)) work.changes.push(...patchChanges(file, text(one.diff), text(one.kind)));
			else work.unknown.push({ path: file, how: one.kind === "add" ? "written" : "edited" });
		}
		work.title = `${work.unknown.every((one) => one.how === "written") && work.unknown.length ? "Wrote" : "Edited"} ${namesOf((input.changes as { path?: unknown }[]).map((one) => text(one.path)))}`;
	} else if (own && path && /edit|replace/i.test(name)) {
		const pairs = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [input];
		for (const one of pairs) if (typeof one.old_string === "string" || typeof one.new_string === "string") work.changes.push({ path: at(path), before: text(one.old_string), after: text(one.new_string) });
		if (!work.changes.length) work.unknown.push({ path: at(path), how: "edited" });
		work.title = `Edited ${nameOf(path)}`;
	} else if (own && path && /write|create/i.test(name)) {
		const content = input.content ?? input.Content ?? input.CodeContent;
		if (typeof content === "string") work.changes.push({ path: at(path), after: content });
		else work.unknown.push({ path: at(path), how: "written" });
		work.title = `Wrote ${nameOf(path)}`;
	} else if (own && path && /read|view/i.test(name)) {
		touch(at(path), "opened");
		work.title = `Opened ${nameOf(path)}`;
	} else if (!own) work.title = toolWords(name, input) ?? title;
	work.detail = work.changes.length || Object.keys(input).length === 0 ? path : (path && Object.keys(input).length === 1 ? path : JSON.stringify(input, null, 2));
	return work;
}

/** What one of the deck's own tools did, in words; nothing for a tool not known here. */
function toolWords(name: string, input: Record<string, unknown>): string | undefined {
	const tool = name.replace(/^mcp__\w+?__/, "").replace(/\./g, "_");
	const called = tool === "zimmo_call" ? text(input.call).replace(/\./g, "_") : tool;
	const given = (tool === "zimmo_call" ? (input.args as Record<string, unknown> | undefined) : input) ?? {};
	const on = nameOf(text(given.url) || text(given.canvas) || text(given.to) || text(given.name));
	const item = (given.item && typeof given.item === "object" ? given.item : {}) as Record<string, unknown>;
	const words: Record<string, string> = {
		picture_get: `Looked at a picture of ${on}`,
		canvas_insert: `Put ${text(item.name) || (text(item.type) ? `a ${text(item.type)}` : "something")} on ${on}`,
		canvas_update: `Changed an item on ${on}`,
		canvas_delete: `Took something off ${on}`,
		canvas_read: `Looked at the canvas ${on}`,
		canvas_list: "Looked through the canvases",
		card_create: `Made the card ${text(given.title) || on}`,
		card_read: `Read the card ${on}`,
		app_create: `Made the app ${text(given.title) || on}`,
		app_restart: `Restarted ${on}`,
		state_read: `Read what ${on} holds`,
		state_set: `Set a value of ${on}`,
		control_run: `Used ${on}`,
		notify_send: `Notified you: ${text(given.title)}`,
		search_find: `Searched the deck for ${text(given.query)}`,
		skill_read: `Read the skill ${on}`,
		asset_put: `Put ${on} in the assets`,
	};
	return words[called]?.trim();
}

/** Codex's word for a change: a patch's lines, or for a new file all it holds. */
function patchChanges(path: string, diff: string, kind: string): Change[] {
	if (kind === "add" && !/^@@/m.test(diff)) return [{ path, after: diff }];
	return diff
		.split(/^@@.*$/m)
		.slice(1)
		.map((part) => {
			const lines = part.replace(/^\n/, "").replace(/\n$/, "").split("\n").filter((line) => !line.startsWith("\\"));
			return { path, before: lines.filter((line) => !line.startsWith("+")).map((line) => line.slice(1)).join("\n"), after: lines.filter((line) => !line.startsWith("-")).map((line) => line.slice(1)).join("\n") };
		});
}

// ---- words

/** A message's first sentence as its headline, and the rest of it. */
export function headlineOf(message: string, most = 150): { headline: string; body: string } {
	const whole = message.trim();
	const end = whole.indexOf("\n");
	const first = end < 0 ? whole : whole.slice(0, end);
	const rest = end < 0 ? "" : whole.slice(end + 1).trim();
	// a sentence ends at a stop with a space after it, but not inside code or a link
	const plain = plainLine(first).trim();
	const stop = /^[\s\S]{12,}?[.!?](?=\s+[\p{Lu}"“(\d])|^[\s\S]{6,}?[。！？]/u.exec(plain);
	if (stop && stop[0].length < plain.length && stop[0].length <= most) {
		const cut = first.indexOf(stop[0].slice(-12));
		const after = cut >= 0 ? first.slice(cut + Math.min(12, stop[0].length)).trim() : plain.slice(stop[0].length).trim();
		return { headline: stop[0], body: [after, rest].filter(Boolean).join("\n\n") };
	}
	if (plain.length <= most) return { headline: plain, body: rest };
	return { headline: `${plain.slice(0, plain.lastIndexOf(" ", most) > 40 ? plain.lastIndexOf(" ", most) : most)}…`, body: whole };
}

/** What an entry the agent said nothing for is called: what was done in it. */
function doneWords(entry: Entry): string {
	const lasting = entry.edits.filter((one) => !one.scratch);
	if (lasting.length) return `${lasting.every((one) => one.how === "written") ? "Wrote" : "Edited"} ${namesOf(lasting.map((one) => one.path))}`;
	const pictures = entry.pictures.filter((one) => !one.maybe);
	if (entry.steps.length === 1) return entry.steps[0]!.title;
	if (pictures.length) return pictures.length === 1 ? `Looked at ${pictures[0]!.name}` : `Looked at ${pictures.length} pictures`;
	if (entry.edits.length) return `${entry.edits.every((one) => one.how === "written") ? "Wrote" : "Edited"} ${namesOf(entry.edits.map((one) => one.path))}`;
	const telling = entry.steps.find((step) => /^(Ran the tests|Built it|Checked the code)/.test(step.title)) ?? entry.steps[0];
	return telling ? telling.title : "Working";
}

const turnNumber = (turn: string) => Number(/^u(\d+)$/.exec(turn)?.[1] ?? Number.NaN);

/** The events of a conversation as entries, oldest first. `folder` is the deck's. */
export function feedOf(events: Said[], folder: string): Entry[] {
	let entries: Entry[] = [];
	const from = new Map<Entry, Said[]>();
	/** The entry each turn's steps go to now. */
	const open = new Map<string, Entry>();
	const calls = new Map<string, { step: Step; work: Work; entry: Entry; input: Record<string, unknown> }>();
	const asks = new Map<string, Entry>();
	const shells = new Map<string, string>();
	/** What is known of files written whole earlier, so that one written again shows what changed. */
	const texts = new Map<string, string>();
	const changes = new Map<Entry, Map<string, { had: string | undefined; list: Change[]; how: "edited" | "written"; known: boolean }>>();

	const add = (event: Said, kind: Entry["kind"], message: string): Entry => {
		const entry: Entry = { seq: event.seq, turn: event.turn, time: event.time, end: event.time, kind, ...headlineOf(message), steps: [], edits: [], pictures: [], files: [], made: [], result: false };
		entries.push(entry);
		from.set(entry, []);
		return entry;
	};
	const working = (event: Said): Entry => {
		let entry = open.get(event.turn);
		if (!entry) open.set(event.turn, (entry = add(event, "work", "")));
		return entry;
	};
	const change = (entry: Entry, path: string, one: Change | null, how: "edited" | "written") => {
		let files = changes.get(entry);
		if (!files) changes.set(entry, (files = new Map()));
		let file = files.get(path);
		if (!file) files.set(path, (file = { had: texts.get(path), list: [], how: how === "written" && texts.get(path) === undefined ? "written" : "edited", known: false }));
		if (!one) {
			texts.delete(path);
			return;
		}
		file.known = true;
		file.list.push(one);
		const now = texts.get(path);
		if (one.before === undefined && !one.added) texts.set(path, one.after);
		else if (now !== undefined && one.added) texts.set(path, now + one.after);
		else if (now !== undefined && one.before && now.includes(one.before)) texts.set(path, now.split(one.before).join(one.after));
		else texts.delete(path);
	};
	const touch = (entry: Entry, one: Touched) => {
		const list = kindOf(one.url) === "picture" ? entry.pictures : entry.files;
		const known = list.find((had) => had.url === one.url);
		if (!known) list.push(one);
		// looked at after a command named it: it is there, and may still have been made here
		else if (known.maybe && !one.maybe) Object.assign(known, { seq: one.seq, how: one.how }), delete known.maybe;
	};

	for (const event of events) {
		const data = event.data ?? {};
		const sender = data.from as { kind?: string; id?: string } | undefined;
		const helper = typeof data.helper === "string" ? data.helper : "";
		if (event.kind === "message" && !helper) {
			const said = text(data.text);
			if (!said.trim()) continue;
			if (event.author === "person" || sender?.kind === "agent" || sender?.kind === "core") {
				const entry = add(event, "asked", said);
				if (event.author !== "person") entry.from = sender?.kind === "agent" && sender.id ? sender.id : "core";
				open.delete(event.turn);
			} else {
				const entry = add(event, "work", said);
				open.set(event.turn, entry);
			}
		} else if (event.kind === "tool.call") {
			const outer = helper ? calls.get(helper) : undefined;
			const entry = outer?.entry ?? working(event);
			const input = (data.input && typeof data.input === "object" ? data.input : {}) as Record<string, unknown>;
			const who = helper || "agent";
			const work = workOf(text(data.name), text(data.title) || text(data.name) || "Used a tool", input, folder, shells.get(who) ?? folder, event.seq);
			shells.set(who, work.folder);
			const step: Step = { seq: event.seq, time: event.time, title: work.title, name: text(data.name), detail: work.detail, changed: [] };
			if (outer) (outer.step.steps ??= []).push(step);
			else entry.steps.push(step);
			calls.set(text(data.id), { step, work, entry, input });
			entry.end = Math.max(entry.end, event.time);
			from.get(entry)?.push(event);
		} else if (event.kind === "tool.result") {
			const call = calls.get(text(data.use));
			if (!call) continue;
			const { step, work, entry } = call;
			Object.assign(step, { result: text(data.content), failed: data.error === true, end: event.time });
			entry.end = Math.max(entry.end, event.time);
			from.get(entry)?.push(event);
			if (step.failed) continue;
			for (const one of work.changes) change(entry, one.path, one, one.before === undefined && !one.added ? "written" : "edited");
			for (const one of work.unknown) change(entry, one.path, null, one.how);
			step.changed = [...new Set([...work.changes, ...work.unknown].map((one) => one.path))];
			for (const one of work.touched) touch(entry, one);
			for (const url of step.result?.match(/\/pictures\/[\w-]+\.(?:webp|png|jpe?g)/g) ?? []) touch(entry, { url, name: text(call.input.url).split("/").at(-1) || "Picture", how: "opened", seq: event.seq });
		} else if (event.kind === "file.changed") {
			const entry = open.get(event.turn);
			const path = text(data.path) && resolved(text(data.path), folder);
			if (!entry || !path) continue;
			if (!changes.get(entry)?.has(path)) change(entry, path, null, "edited");
			from.get(entry)?.push(event);
		} else if (event.kind === "helper") {
			const call = calls.get(text(data.id));
			// a shell command left to run is told as a helper too, by the same id: it is its own step already
			if (!call || !/agent|task/i.test(call.step.name)) continue;
			if (text(data.title)) call.step.title = text(data.title);
			call.step.state = data.state as Step["state"];
			call.entry.end = Math.max(call.entry.end, event.time);
		} else if (event.kind === "todo" && Array.isArray(data.items)) {
			working(event).todo = (data.items as { text?: unknown; state?: unknown }[]).map((item) => ({ text: text(item.text), state: item.state === "done" || item.state === "active" ? item.state : "pending" }));
		} else if (event.kind === "ask") {
			const entry = add(event, "question", text(data.question));
			asks.set(text(data.ask), entry);
			open.delete(event.turn);
		} else if (event.kind === "answer") {
			const entry = asks.get(text(data.ask));
			if (entry) entry.answer = text(data.value);
		} else if (event.kind === "status" && data.failed) add(event, "failed", text(data.failed));
		else if (event.kind === "status" && typeof data.rewound === "string") {
			const first = turnNumber(data.rewound);
			entries = entries.filter((entry) => !(turnNumber(entry.turn) >= first));
		} else if (event.kind === "usage") {
			const last = entries.findLast((entry) => entry.turn === event.turn);
			if (last?.kind === "work" && last.steps.length === 0) last.result = true;
		}
	}
	const pictured = new Set<string>();
	for (const entry of entries) {
		for (const one of entry.pictures) {
			if (pictured.has(one.url)) one.again = true;
			pictured.add(one.url);
		}
		for (const [path, file] of changes.get(entry) ?? []) {
			const lines = file.known ? linesOf(file.list, file.had) : [];
			entry.edits.push({ path, url: fileUrlOf(path, folder), how: file.how, lines, plus: lines.filter((line) => line.kind === "add").length, minus: lines.filter((line) => line.kind === "remove").length, known: file.known, scratch: isScratch(path) });
		}
		// what lasts comes first, and of that what changed most
		entry.edits.sort((a, b) => Number(a.scratch) - Number(b.scratch) || Number(b.known) - Number(a.known) || b.plus + b.minus - (a.plus + a.minus));
		const shown = new Set([...entry.pictures, ...entry.edits].map((one) => one.url));
		// a file changed is told with its lines, not once more as one it opened
		entry.files = entry.files.filter((one) => !shown.has(one.url));
		entry.made = madeBy(from.get(entry) ?? [], folder).filter((thing) => !shown.has(thing.url));
		if (!entry.headline) entry.headline = doneWords(entry);
	}
	return entries;
}

/** How an entry's work adds up, for the line its steps fold into. */
export function tally(entry: Entry): { steps: number; edits: number; pictures: number; files: number } {
	const count = (steps: Step[]): number => steps.reduce((all, step) => all + 1 + count(step.steps ?? []), 0);
	return { steps: count(entry.steps), edits: entry.edits.filter((one) => !one.scratch).length, pictures: entry.pictures.filter((one) => !one.maybe).length, files: entry.files.length + entry.made.length };
}

export { short };
