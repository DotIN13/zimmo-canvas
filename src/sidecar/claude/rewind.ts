// Going back in a Claude conversation, and copying one: where each turn began in it (the marks), a copy
// cut at a turn (a rewind goes on in one, a fork hands one to another agent), and the files Claude
// Code's own tools changed, put back as they were.

import type { Json } from "../contract.ts";
import { takeMarks } from "../marks.ts";
import { load, silent } from "./listing.ts";
import { FORKED, forkedFromOf, LINEAGE, lineageOf, pairOf } from "./sessions.ts";

/** The agent whose conversation it is. */
export interface ConversationHost {
	say(line: Json): void;
	options(): Json;
	/** Claude Code's id of the conversation; null before it has one. */
	session(): string | null;
	/** The program running it, started when there is none. */
	query(): Promise<Json>;
}

export function conversation(host: ConversationHost) {
	/** The message that began each turn, by turn: where a rewind or a fork cuts; kept by the core between runs. */
	const began = new Map<string, string>();
	/** The copies made here (FORKED, LINEAGE), let go when the agent ends: each transcript keeps the same. */
	const copies = new Set<string>();

	/** A turn began with this message. */
	function mark(turn: string, message: string) {
		began.set(turn, message);
		host.say({ type: "mark", turn, message });
	}

	/** Where to find this agent's sessions: the deck's folder, as Claude Code files them. */
	const where = () => ({ ...(host.options().cwd ? { dir: host.options().cwd } : {}), includeSystemMessages: true });

	/**
	 * A copy of the session cut at one turn: before its message (a rewind), or after the turn, before the
	 * next turn's message (a fork). `upToMessageId` keeps the message it names, so the cut is the entry
	 * before the prompt. The copy's messages have new ids: the kept turns' marks are given with them, so a
	 * later rewind or fork aims at messages that exist. A cut before the first message is no conversation
	 * at all: `session` is then null.
	 */
	async function cut(turn: string, including: boolean, marks: Json): Promise<{ session: string | null; kept: Map<string, string> }> {
		const loaded = await load();
		takeMarks(began, marks);
		const session = host.session();
		if (!loaded?.forkSession || !loaded?.getSessionMessages || !session) throw new Error("This agent has no conversation to go back in yet");
		const messages: Json[] = await loaded.getSessionMessages(session, where());
		const place = new Map(messages.map((message, index) => [String(message.uuid), index]));
		const prompt = place.get(began.get(turn) ?? "");
		if (prompt === undefined) throw new Error(`There is no turn ${turn} to go back to in this conversation`);
		// the turns whose message is in this conversation, in the order they came
		const turns = [...began].filter(([, id]) => place.has(id)).sort((a, b) => place.get(a[1])! - place.get(b[1])!);
		let last = prompt - 1;
		if (including) {
			const next = turns.find(([, id]) => place.get(id)! > prompt);
			last = next ? place.get(next[1])! - 1 : messages.length - 1;
		}
		if (last < 0) return { session: null, kept: new Map() };
		const whole = last === messages.length - 1;
		const forked = await loaded.forkSession(session, { ...(host.options().cwd ? { dir: host.options().cwd } : {}), ...(whole ? {} : { upToMessageId: String(messages[last].uuid) }) });
		const copy: Json[] = await loaded.getSessionMessages(forked.sessionId, where());
		const pairs = pairOf(messages.slice(0, last + 1), copy);
		FORKED.set(forked.sessionId, pairs);
		LINEAGE.set(forked.sessionId, { parent: session, back: new Map([...pairs].map(([old, copy]) => [copy, old])) });
		copies.add(forked.sessionId);
		const kept = new Map<string, string>();
		for (const [one, id] of turns) {
			const moved = place.get(id)! <= last ? pairs.get(id) : undefined;
			if (moved) kept.set(one, moved);
		}
		return { session: forked.sessionId, kept };
	}

	/**
	 * Puts the marks right with the session being resumed. A fork's agent is handed its parent's marks by
	 * the core, which name the parent's messages; they are moved to the copies' ids (known when the fork was
	 * made in this process, else read from the transcript's own record of where each entry came from) and
	 * told to the core, and a mark whose message is in neither is dropped.
	 */
	async function heal() {
		const session = host.session();
		if (!session || !began.size) return;
		const loaded = await load();
		if (!loaded?.getSessionMessages) return;
		const messages: Json[] = await loaded.getSessionMessages(session, where());
		if (!messages.length) return;
		const here = new Set(messages.map((message) => String(message.uuid)));
		const stale = [...began].filter(([, id]) => !here.has(id));
		if (!stale.length) return;
		let pairs = FORKED.get(session);
		if (!pairs) pairs = forkedFromOf(session, process.env);
		for (const [one, id] of stale) {
			const moved = pairs.get(id);
			if (moved && here.has(moved)) {
				began.set(one, moved);
				host.say({ type: "mark", turn: one, message: moved });
			} else began.delete(one);
		}
	}

	/**
	 * Puts back the files Claude Code's own tools changed since a turn began, from the copies it kept
	 * (enableFileCheckpointing), and says how it went in words. A dry run first names the files, as the
	 * real one says only whether it could. The copies outlive programs but not conversations: a rewind or
	 * a fork goes on in a copy of the conversation that holds none. When the turn's message is such a
	 * copy, this conversation's own changes go back first (to its first own message), then the
	 * conversation it was copied from is opened in a program of its own and asked for the rest, from the
	 * message the copy came from, and so on back. When nothing could be put back at all, it fails and
	 * nothing changed; once a file went back, what could not is said in the note instead.
	 */
	async function putFilesBack(toTurn: string, marks: Json): Promise<string> {
		takeMarks(began, marks);
		const session = host.session();
		let message = began.get(toTurn);
		if (!session || !message) throw new Error(`There is no turn ${toTurn} to go back to in this conversation`);
		let query = await host.query();
		if (typeof query.rewindFiles !== "function") throw new Error("This Claude Agent SDK cannot put files back; rewind without undoing the files");
		const back = new Set<string>();
		let skipped = 0;
		/** Puts back what one conversation changed since one of its messages, when it kept copies from then. */
		const rewindIn = async (one: Json, first: string): Promise<Json> => {
			const preview = await one.rewindFiles(first, { dryRun: true });
			const files: string[] = Array.isArray(preview?.filesChanged) ? preview.filesChanged : [];
			if (!preview?.canRewind || !files.length) return preview;
			const done = await one.rewindFiles(first);
			if (!done?.canRewind) return done;
			for (const file of files) back.add(file);
			if (typeof done.skippedLinks === "number") skipped += done.skippedLinks;
			return done;
		};
		const opened: { close(): void }[] = [];
		let missing = "";
		try {
			let conversation: string = session;
			for (let depth = 0; depth < 32; depth++) {
				const tried = await rewindIn(query, message!);
				if (tried?.canRewind) break;
				const lineage = lineageOf(conversation);
				const before: string | undefined = lineage?.back.get(message!);
				if (!lineage || !before) {
					missing = String(tried?.error ?? "Claude Code kept no copies of them from then");
					break;
				}
				// the changes this copy made itself go back first, so the disk is as the one it came from left it
				const own = await firstOwnPrompt(conversation, lineage.back);
				if (own) {
					const mine = await rewindIn(query, own);
					if (!mine?.canRewind) {
						missing = String(mine?.error ?? "Claude Code kept no copies of them");
						break;
					}
				}
				conversation = lineage.parent;
				message = before;
				const side = await silent({ cwd: host.options().cwd, resume: conversation, enableFileCheckpointing: true, stderr: (data: unknown) => console.error(`[${host.options().agent ?? "agent"}] ${String(data)}`) });
				opened.push(side);
				query = side.query;
			}
		} catch (error) {
			missing = String((error as Error)?.message ?? error);
		} finally {
			for (const side of opened) side.close();
		}
		if (missing && !back.size) throw new Error(`The files could not be put back (${missing.replace(/\.$/, "")}), so nothing went back`);
		if (!back.size) return "No files had changed since then, so none were put back.";
		const count = back.size - skipped;
		const parts = [`Put back ${count} ${count === 1 ? "file" : "files"} the agent changed since then.`];
		if (skipped) parts.push(`${skipped} ${skipped === 1 ? "was left as it is, as it sits" : "were left as they are, as they sit"} behind a link.`);
		if (missing) parts.push(`Some changes from before an earlier rewind could not be put back: ${missing.replace(/\.$/, "")}.`);
		return parts.join(" ");
	}

	/** The first prompt a copy of a conversation was sent itself, after the messages copied into it; null when it has none. */
	async function firstOwnPrompt(conversation: string, copies: Map<string, string>): Promise<string | null> {
		const loaded = await load();
		const messages: Json[] = (await loaded?.getSessionMessages?.(conversation, where())) ?? [];
		// a prompt is a user message of words or pictures; one holding a tool's result is part of a reply
		const prompt = (one: Json) => one.type === "user" && !one.parent_tool_use_id && (typeof one.message?.content === "string" || (Array.isArray(one.message?.content) && !one.message.content.some((part: Json) => part?.type === "tool_result")));
		const first = messages.find((one) => !copies.has(String(one.uuid)) && prompt(one));
		return first ? String(first.uuid) : null;
	}

	return {
		mark,
		cut,
		heal,
		putFilesBack,
		/** Takes in the marks the core kept. */
		take: (marks: Json) => takeMarks(began, marks),
		/** The conversation goes on from a copy: these are its turns. */
		goOn(kept: Map<string, string>) {
			began.clear();
			for (const [turn, message] of kept) mark(turn, message);
		},
		/** What this process knew of the copies it made goes; a later reader takes it from the transcripts. */
		close() {
			for (const copy of copies) {
				FORKED.delete(copy);
				LINEAGE.delete(copy);
			}
			copies.clear();
		},
	};
}
