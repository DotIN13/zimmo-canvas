// One agent's conversation, kept live (spec D.17, 3.5): what was said and done as rows, the words
// of the reply being written, what is happening now in one line, the question it waits on; and
// what a person does with it: send (with what the message is about), stop, answer, the queue of
// messages waiting for its turn to end, and the words added to its turn that it has not read yet.
// Any app's composer is made of this; the parts that draw (composer.ts, conversation.ts) only show
// it. Nothing here touches the page.

import type { Agent, Queued, Steer, Story } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";
import { agentsOf, urlOf, type Agents } from "./live.ts";
import type { Said } from "./made.ts";
import { openAsk, rowsOf, statusOf, type AskRow, type Row, type Status } from "./thread.ts";

/** What goes with a message. */
export interface Sending {
	/** What the message is about, as URLs: the first is the turn's subject, the others things to look at. */
	about?: string[];
	/** The items selected on the canvas the message is about. */
	selection?: string[];
	/** Files that go with it, as #asset/ URLs. */
	attachments?: string[];
	/** True to wait for the turn in progress to end, rather than join it. */
	after?: boolean;
}

/** What sending answered: for one of ZimmoCanvas's own commands, its answer in words, and for /rewind the words to give back to the field. */
export interface Sent {
	answer?: string;
	message?: string;
}

export interface Talk {
	readonly agent: string;
	/** The agent as it is now; undefined once it is gone. */
	who(): Agent | undefined;
	/** Its one task now, as the narrator reports it. */
	story(): Story | undefined;
	/** The newest events of the conversation as they came, and the deck's folder, which names their files. */
	events(): readonly Said[];
	folder(): string;
	/** The conversation as rows, with the reply being written on the end. */
	rows(): Row[];
	/** What is happening now, in one line. */
	status(): Status;
	/** The question it waits on, when it asks. */
	asking(): AskRow | undefined;
	/** True while it works or asks: a message sent now joins its turn or waits behind it. */
	busy(): boolean;
	/** True when its runtime takes words during a running turn. */
	steers(): boolean;
	/** Messages waiting for its turn to end. */
	queue(): Queued[];
	/** Words added to its running turn that it has not read yet, oldest first: they can still be taken back. */
	unread(): Steer[];
	/** True once its conversation has been read. */
	read(): boolean;
	/** Told whenever any of the above changed. The answer stops it. */
	on(fn: () => void): () => void;
	send(message: string, sending?: Sending): Promise<Sent>;
	stop(): Promise<void>;
	answer(ask: string, value: string): Promise<void>;
	/** One waiting message taken out, sent now, or (no turn) the queue Stop held let go. */
	queued(action: "remove" | "now" | "release", turn?: string): Promise<void>;
	/** One waiting message moved to another place in the queue, counted from 0. */
	move(turn: string, to: number): Promise<void>;
	/** Takes back words added to its turn that it has not read: answers them, for the field they go back to. */
	recall(steer: string): Promise<string | undefined>;
	/** Back to before a message: answers its words; with `undo`, what its turns changed is taken back too. */
	rewind(turn: string, undo: boolean): Promise<string | undefined>;
	/** A second agent started from a message; answers its name. */
	fork(turn: string): Promise<string | undefined>;
	/** Says whether the older events may go now: not while they are being read. Every one that was asked must agree. */
	mayForget(fn: () => boolean): void;
	/** Stops listening: the conversation is no longer kept current. */
	close(): void;
}

/** A chat open for days keeps no more events than this; past it, it goes back to about as many as one just opened has. */
const MOST_EVENTS = 600;
const KEPT_EVENTS = 250;

/** Whether an agent's runtime takes words during a running turn. */
export const canSteer = (agent: Pick<Agent, "can"> | undefined): boolean => agent?.can?.steer === "next-step";

/** The conversation with one agent, by its id. `folder` is the deck's folder, which names what a turn's files are. */
export function talkWith(zimmo: Bridge, agent: string, known: Agents = agentsOf(zimmo)): Talk {
	let events: Said[] = [];
	/** The words of the reply being written now, before the whole message comes (E.2 delta). */
	let streamed: { turn: string; text: string } | null = null;
	let folder = "";
	let wasRead = false;
	let closed = false;
	/** The rows of the events, made again only when an event came. */
	let made: Row[] | undefined;
	const allow: (() => boolean)[] = [];
	const listeners = new Set<() => void>();
	let telling = false;
	const tell = () => {
		if (telling || closed) return;
		telling = true;
		queueMicrotask(() => {
			telling = false;
			if (!closed) for (const listener of [...listeners]) listener();
		});
	};
	// what arrives while the first answer is on its way is kept: the two are joined by their place in the conversation
	const join = (more: Said[]) => {
		const fresh = more.filter((one) => !events.some((had) => had.seq === one.seq));
		if (!fresh.length) return;
		events = [...events, ...fresh].sort((a, b) => a.seq - b.seq);
		if (events.length > MOST_EVENTS && allow.every((may) => may())) events = events.slice(-KEPT_EVENTS);
		made = undefined;
		tell();
	};
	const who = () => known.get(agent);
	const story = () => known.story(agent);
	const threadRows = () => (made ??= rowsOf(events, folder));
	const rows = (): Row[] => {
		const thread = threadRows();
		return streamed ? [...thread, { kind: "said", seq: Number.MAX_SAFE_INTEGER, turn: streamed.turn, text: streamed.text, streaming: true }] : thread;
	};

	const stopHearing = zimmo.hear(
		["agent.event", "agent.delta"],
		(name, data) => {
			if (name === "agent.event") {
				const { agent: from, event } = data as unknown as { agent: string; event: Said };
				if (from !== agent) return;
				// the agent's own words came whole, or its turn ended: what streamed is replaced by them
				if ((event.kind === "message" && event.author !== "person" && !event.data?.helper) || event.kind === "usage") streamed = null;
				join([event]);
				tell();
				return;
			}
			const { agent: from, turn, text } = data as unknown as { agent: string; turn: string; text: string };
			if (from !== agent || !text) return;
			streamed = streamed && streamed.turn === turn ? { turn, text: streamed.text + text } : { turn, text };
			tell();
		},
		urlOf(agent),
	);
	// the agent's status decides the line
	const stopAgents = known.on(tell);
	void Promise.all([zimmo.call("agent.events", { agent }), zimmo.call("settings.read", {}).catch(() => ({}))]).then(
		([list, settings]) => {
			if (closed) return;
			folder = (settings as { deck?: { folder?: string } }).deck?.folder ?? "";
			wasRead = true;
			made = undefined;
			join(list as unknown as Said[]);
			tell();
		},
		() => {
			wasRead = true;
			tell();
		},
	);

	return {
		agent,
		who,
		story,
		events: () => events,
		folder: () => folder,
		rows,
		status: () => statusOf(rows(), who(), (url) => known.title(url, story()?.made)),
		asking: () => openAsk(threadRows(), who()?.status),
		busy: () => who()?.status === "working" || who()?.status === "asking",
		steers: () => canSteer(who()),
		queue: () => who()?.queue ?? [],
		unread: () => who()?.steers ?? [],
		read: () => wasRead,
		on(fn) {
			listeners.add(fn);
			return () => void listeners.delete(fn);
		},
		async send(message, sending = {}) {
			const [first, ...others] = sending.about ?? [];
			const sent = (await zimmo.call("agent.send", {
				agent,
				message,
				// said outright: these are words the person typed, so they join a running turn as the person's own do (an app's own words queue)
				when: sending.after ? "after" : "now",
				...(first ? { subject: first } : {}),
				selection: sending.selection ?? [],
				attachments: [...others.filter((url) => url !== first), ...(sending.attachments ?? [])],
			})) as { answer?: unknown; message?: unknown } | null;
			return { ...(typeof sent?.answer === "string" ? { answer: sent.answer } : {}), ...(typeof sent?.message === "string" ? { message: sent.message } : {}) };
		},
		stop: async () => void (await zimmo.call("agent.stop", { agent })),
		answer: async (ask, value) => void (await zimmo.call("agent.answer", { agent, ask, value })),
		queued: async (action, turn) => void (await zimmo.call("agent.queue", { agent, action, ...(turn ? { turn } : {}) })),
		move: async (turn, to) => void (await zimmo.call("agent.queue", { agent, action: "move", turn, to })),
		async recall(steer) {
			const back = (await zimmo.call("agent.recall", { agent, steer })) as { message?: string } | null;
			return back?.message;
		},
		async rewind(turn, undo) {
			const done = (await zimmo.call("agent.rewind", { agent, turn, undo })) as { message?: string } | null;
			return done?.message;
		},
		async fork(turn) {
			const forked = (await zimmo.call("agent.fork", { agent, turn })) as { id?: string; name?: string } | null;
			return forked?.id ? forked.name : undefined;
		},
		mayForget: (fn) => void allow.push(fn),
		close() {
			closed = true;
			stopHearing();
			stopAgents();
			listeners.clear();
		},
	};
}
