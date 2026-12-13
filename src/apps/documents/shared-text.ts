// The page's replica of a document's text (D.11): a LoroText the core holds too. What the person
// types goes into it at once, as the smallest change from what it held, and is sent to the core
// with document.sync; what the core sends back (another window's typing, a write from outside) is
// merged in, piece by piece, and answered as the text before and after so the page can show it:
// quietly when it was a window's, as edits to review when it was a writer's. Positions are UTF-16,
// as CodeMirror's are.

import { LoroDoc, type VersionVector } from "loro-crdt/web";
// the same module the entry above re-exports, whose types say how it is started
import init from "loro-crdt/web/loro_wasm.js";
import loroWasm from "loro-crdt/web/loro_wasm_bg.wasm?url";

let ready: Promise<unknown> | null = null;
/** Loro's WebAssembly, fetched once, as its own file beside the page: wait for it before making a SharedText. */
export const loroReady = (): Promise<unknown> => (ready ??= init({ module_or_path: loroWasm }));

const toBase64 = (bytes: Uint8Array): string => {
	let out = "";
	for (let at = 0; at < bytes.length; at += 0x8000) out += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
	return btoa(out);
};
const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** The smallest single change that turns one text into another, in the first's positions. */
export function smallest(before: string, after: string): { from: number; to: number; insert: string } | null {
	if (before === after) return null;
	let head = 0;
	while (head < before.length && head < after.length && before[head] === after[head]) head++;
	let tail = 0;
	while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
	return { from: head, to: before.length - tail, insert: after.slice(head, after.length - tail) };
}

export class SharedText {
	private readonly doc = new LoroDoc();
	private readonly text = this.doc.getText("text");
	/** What the core has of this replica's own changes. */
	private sent: VersionVector = this.doc.oplogVersion();

	get value(): string {
		return this.text.toString();
	}

	/** The page's text now: what changed since this held it goes in as one change. */
	typed(now: string): void {
		const change = smallest(this.value, now);
		if (!change) return;
		if (change.to > change.from) this.text.delete(change.from, change.to - change.from);
		if (change.insert) this.text.insert(change.from, change.insert);
		this.doc.commit();
	}

	/** Whether there are changes the core does not have yet. */
	unsent(): boolean {
		return this.doc.oplogVersion().compare(this.sent) !== 0;
	}

	/** What to send: the changes the core does not have yet, as base64, or "" when there are none; and the version after them. */
	outgoing(): { update: string; version: string; mark(): void } {
		const now = this.doc.oplogVersion();
		const has = now.compare(this.sent) === 0;
		const update = has ? "" : toBase64(this.doc.export({ mode: "update", from: this.sent }));
		return { update, version: toBase64(now.encode()), mark: () => (this.sent = now) };
	}

	/** A piece from the core merged in: the text before and after it. */
	take(update: string): { before: string; after: string } {
		const before = this.value;
		this.doc.import(fromBase64(update));
		return { before, after: this.value };
	}
}
