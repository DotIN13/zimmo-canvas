// Reading a history (spec 3.12, D.8): what a subject's URL is, what one change did in words, and
// what may be done with it. No page in it.

import type { Revision } from "../../api/gen/api.ts";
import { count, stateWords, type KeyChange } from "../shared/values.ts";

/** What the History app is open on. */
export type Subject = { kind: "canvas"; name: string; url: string } | { kind: "card"; name: string; url: string } | { kind: "app"; name: string; url: string } | { kind: "none" };

export function subjectOf(url: string): Subject {
	const found = /^#(canvas|card|app)\/([^/]+)$/.exec(url.trim());
	if (!found) return { kind: "none" };
	return { kind: found[1] as "canvas" | "card" | "app", name: decodeURIComponent(found[2]!), url: url.trim() };
}

/** What a change did, in a line: its summary, else its files or its keys. */
export function whatChanged(revision: Pick<Revision, "summary" | "files" | "keys" | "kind">): string {
	if (revision.summary) return revision.summary;
	if (revision.files?.length) return `Changed ${revision.files.map((file) => file.path).join(", ")}`;
	if (revision.keys?.length) return `Set ${revision.keys.join(", ")}`;
	return revision.kind === "state" ? "Changed its state" : revision.kind === "canvas" ? "Changed the canvas" : "Changed its code";
}

/** The lines a change added and removed over all its files: "+12 −3", or "" when it names none. */
export function linesChanged(revision: Pick<Revision, "files">): string {
	if (!revision.files?.length) return "";
	const added = revision.files.reduce((sum, file) => sum + (file.added ?? 0), 0);
	const removed = revision.files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
	return `+${added} −${removed}`;
}

/** The kind of a change in a word a person reads. */
export function kindWord(kind: string): string {
	return kind === "canvas" ? "Canvas" : kind === "state" ? "State" : kind === "code" ? "Code" : kind === "created" ? "Made" : kind;
}

/** The agent's turn a change belongs to, when an agent made it in one: what "Undo this turn" takes back. */
export function turnOf(revision: Pick<Revision, "caller" | "turn">): { agent: string; turn: string } | undefined {
	const turn = revision.turn ?? revision.caller.turn;
	return revision.caller.kind === "agent" && revision.caller.id && turn ? { agent: revision.caller.id, turn } : undefined;
}

/** What undoing a turn reached, in sentences. */
export function undoSaid(answer: { canvases?: string[]; cards?: string[]; clashes?: string[] }): { reached: string; clashes: string[] } {
	const parts: string[] = [];
	if (answer.canvases?.length) parts.push(`${count(answer.canvases.length, "canvas", "canvases")} (${answer.canvases.join(", ")})`);
	if (answer.cards?.length) parts.push(`${count(answer.cards.length, "card")} (${answer.cards.join(", ")})`);
	return { reached: parts.length ? `Taken back on ${parts.join(" and ")}.` : "That turn had changed nothing that could be taken back.", clashes: answer.clashes ?? [] };
}

/** Which changes the list shows: a card's code, its state, or both. The change that made it shows in each. */
export type Filter = "code" | "state" | "both";
export function shown<R extends Pick<Revision, "kind">>(revisions: R[], filter: Filter): R[] {
	return filter === "both" ? revisions : revisions.filter((revision) => revision.kind === filter || revision.kind === "created");
}

/** The version a subject had just before a change: the version the change before it made. Undefined for the first change of all. */
export function versionBefore(revisions: Pick<Revision, "version">[], version: string): string | undefined {
	const index = revisions.findIndex((revision) => revision.version === version);
	return index >= 0 ? revisions[index + 1]?.version : undefined;
}

/** What a change did, for its line in the list: a state change says what it set, from and to, once that is known. */
export function changeTitle(revision: Pick<Revision, "summary" | "files" | "keys" | "kind">, keys: KeyChange[] | undefined, subject: "canvas" | "card" | "app"): string {
	if (revision.kind === "created") return subject === "canvas" ? "Made the canvas" : "Made the card";
	if (revision.kind === "state" && (keys?.length || revision.keys?.length) && !/restor/i.test(revision.summary ?? "")) return stateWords(keys ?? [], revision.keys);
	return whatChanged(revision);
}

/** The small line under it: how much code changed, or that it was state. */
export function changeDetail(revision: Pick<Revision, "files" | "kind">): string {
	if (revision.kind === "state") return "State";
	if (revision.kind === "canvas") return "Canvas";
	const files = revision.files ?? [];
	const added = files.reduce((sum, file) => sum + (file.added ?? 0), 0);
	const removed = files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
	if (added || removed) return [added ? `${count(added, "line")} added` : "", removed ? `${removed} removed` : ""].filter(Boolean).join(", ");
	if (files.length) return count(files.length, "file");
	return revision.kind === "created" ? "Code and state" : "Code";
}
