// Claude Code's conversations as files: which message of a copy is which of the conversation it was
// copied from, and a conversation brought along when an agent changes accounts.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Json } from "../contract.ts";

/** What one message of a transcript is, to find it again in a copy, where it has a new id. */
const keyOf = (message: Json) => `${message?.type}\u0000${JSON.stringify(message?.message ?? null)}`;

/** The ids of a transcript's messages paired with their copies' in a fork (forkSession gives every message
 *  a new id and keeps their order): old id to new id. */
export function pairOf(before: Json[], after: Json[]): Map<string, string> {
	const pairs = new Map<string, string>();
	let from = 0;
	for (const one of before) {
		const key = keyOf(one);
		let at = from;
		while (at < after.length && keyOf(after[at]) !== key) at++;
		if (at === after.length) continue;
		pairs.set(String(one.uuid), String(after[at].uuid));
		from = at + 1;
	}
	return pairs;
}

/** Sessions forked in this process, with each old message id's new one: a fork's agent started here
 *  puts the marks the core copied from its parent right with it. */
export const FORKED = new Map<string, Map<string, string>>();

/** Where each copy of a conversation made here by a rewind or a fork came from: the conversation, and
 *  each copied message's id there by its id in the copy. What putting files back walks along. */
export const LINEAGE = new Map<string, { parent: string; back: Map<string, string> }>();

/** What a session's transcript says it was copied from (the `forkedFrom` each entry of a copy keeps):
 *  the conversation, and old message ids to new. Null when the transcript is not found or is no copy. */
function copiedFrom(session: string, env: Json): { parent: string; pairs: Map<string, string> } | null {
	const root = sessionsOf(env);
	if (!existsSync(root)) return null;
	for (const folder of readdirSync(root, { withFileTypes: true })) {
		if (!folder.isDirectory()) continue;
		const file = join(root, folder.name, `${session}.jsonl`);
		if (!existsSync(file)) continue;
		const pairs = new Map<string, string>();
		let parent = "";
		for (const line of readFileSync(file, "utf8").split("\n")) {
			try {
				const entry = JSON.parse(line);
				if (typeof entry?.uuid !== "string" || typeof entry?.forkedFrom?.messageUuid !== "string") continue;
				pairs.set(entry.forkedFrom.messageUuid, entry.uuid);
				if (!parent && typeof entry.forkedFrom.sessionId === "string") parent = entry.forkedFrom.sessionId;
			} catch {}
		}
		return { parent, pairs };
	}
	return null;
}

/** Old message ids to new for a session Claude Code forked, from the `forkedFrom` each entry of its
 *  transcript keeps; for a fork made in another process. Empty when the transcript is not found. */
export function forkedFromOf(session: string, env: Json): Map<string, string> {
	return copiedFrom(session, env)?.pairs ?? new Map();
}

/** Where a copy of a conversation came from: known when it was made in this process, else read from its
 *  transcript. Null for a conversation that is no copy. */
export function lineageOf(session: string, env: Json = process.env): { parent: string; back: Map<string, string> } | null {
	const known = LINEAGE.get(session);
	if (known) return known;
	const read = copiedFrom(session, env);
	if (!read?.parent) return null;
	return { parent: read.parent, back: new Map([...read.pairs].map(([old, copy]) => [copy, old])) };
}

/** Where a Claude Code login keeps its conversations. */
function sessionsOf(env: Json): string {
	return join(typeof env?.CLAUDE_CONFIG_DIR === "string" ? env.CLAUDE_CONFIG_DIR : join(homedir(), ".claude"), "projects");
}

/** A session last used by another login is copied to this one's, so it can be resumed here (the switch at a limit, E.8). */
export function bringSession(session: string, previous: Json, current: Json): void {
	const from = sessionsOf(previous);
	const to = sessionsOf(current);
	if (resolve(from) === resolve(to) || !existsSync(from)) return;
	for (const folder of readdirSync(from, { withFileTypes: true })) {
		if (!folder.isDirectory()) continue;
		const file = join(from, folder.name, `${session}.jsonl`);
		const there = join(to, folder.name, `${session}.jsonl`);
		if (existsSync(file) && !existsSync(there)) {
			mkdirSync(join(to, folder.name), { recursive: true });
			copyFileSync(file, there);
		}
	}
}
