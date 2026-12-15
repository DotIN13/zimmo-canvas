// The one WebSocket to the core (docs/ARCHITECTURE.md, "The WebSocket"), as the shell opens it and
// as an app's page opens it when it runs in a plain browser tab. Calls are answered by id, events
// are heard by name, canvases are followed as binary Loro updates, and a dropped connection is
// opened again by itself.
//
// A call made while the socket is down rejects at once with code "offline", which is what the
// bridge's state waits on. A call already sent when the socket drops is sent again after the
// welcome: its id is its idempotency key, so the core runs it once. A canvas's own changes made
// while the socket is down wait and go when it is back: Loro updates may arrive late or twice.

import { API_VERSION, type Json, type Url } from "../api/gen/api.ts";
import { BridgeError } from "./bridge.ts";

export interface Socket {
	/** Resolves at the first welcome. */
	readonly up: Promise<void>;
	call(name: string, args: unknown, caller?: { kind: "card" | "app"; url: Url }): Promise<unknown>;
	/** Hears one event by its name; the answer stops it. */
	on(event: string, fn: (data: unknown) => void): () => void;
	/** Hears every event, with its name. */
	onAny(fn: (name: string, data: unknown) => void): () => void;
	/** Hears every welcome after the first: the socket is back. `resumed` is false when the core no longer had what was missed, and everything shown must be read again. */
	onBack(fn: (resumed: boolean) => void): () => void;
	/** Hears the connection come and go. */
	onStatus(fn: (up: boolean) => void): () => void;
	/**
	 * Follows a URL: its events reach `on`, and a canvas's changes reach `update` as Loro updates.
	 * `version` says what the page already holds of a canvas (base64 of its version vector) each
	 * time the watch is sent, so a reconnect brings only what is missing. The answer stops it.
	 */
	watch(url: Url, follow?: { version?: () => string; update?: (bytes: Uint8Array) => void }): () => void;
	/** Sends a canvas's own changes, as its engine made them. */
	sendUpdate(canvas: string, update: Uint8Array): void;
	/** This connection's number at the core, once welcomed: what a control request is addressed to. */
	page(): number | undefined;
	close(): void;
}

/** The kind of a binary frame that carries a Loro update. */
const UPDATE = 1;

/** A binary frame: [1 byte kind][2 bytes length][canvas name][Loro update bytes]. */
export function frame(canvas: string, update: Uint8Array): Uint8Array {
	const name = new TextEncoder().encode(canvas);
	const out = new Uint8Array(3 + name.length + update.length);
	out[0] = UPDATE;
	out[1] = name.length >> 8;
	out[2] = name.length & 0xff;
	out.set(name, 3);
	out.set(update, 3 + name.length);
	return out;
}

/** The canvas and the update a binary frame carries; null when it is not one. */
export function unframe(bytes: Uint8Array): { canvas: string; update: Uint8Array } | null {
	if (bytes.length < 3 || bytes[0] !== UPDATE) return null;
	const length = (bytes[1]! << 8) | bytes[2]!;
	if (bytes.length < 3 + length) return null;
	return { canvas: new TextDecoder().decode(bytes.subarray(3, 3 + length)), update: bytes.subarray(3 + length) };
}

/** The least a WebSocket must do here, so a test can stand in for it. */
export interface SocketLike {
	binaryType?: string;
	send(data: string | Uint8Array): void;
	close(): void;
	onopen: ((event: unknown) => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	onclose: ((event: unknown) => void) | null;
}

/** The core keeps a call's answer for 60 s; one sent longer ago than this is not sent again. */
const ANSWER_KEPT = 55_000;
const FIRST_WAIT = 500;
const LONGEST_WAIT = 10_000;

interface Sent {
	text: string;
	time: number;
	resolve(value: unknown): void;
	reject(error: unknown): void;
}

export function openSocket(address: string, connect: (address: string) => SocketLike = (where) => new WebSocket(where) as unknown as SocketLike): Socket {
	const session = randomId();
	const unanswered = new Map<string, Sent>();
	const listeners = new Map<string, Set<(data: unknown) => void>>();
	const anyListeners = new Set<(name: string, data: unknown) => void>();
	const backListeners = new Set<(resumed: boolean) => void>();
	const statusListeners = new Set<(up: boolean) => void>();
	const watches = new Map<string, Set<{ version?: () => string; update?: (bytes: Uint8Array) => void }>>();
	/** A canvas's own changes made while the socket was down. */
	const unsent: Uint8Array[] = [];
	let page: number | undefined;
	let socket: SocketLike | undefined;
	let welcomed = false;
	let everWelcomed = false;
	let closed = false;
	let lastSeq = 0;
	let calls = 0;
	let wait = FIRST_WAIT;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let cameUp!: () => void;
	const up = new Promise<void>((resolve) => (cameUp = resolve));

	const open = () => {
		timer = undefined;
		if (closed) return;
		const mine = connect(address);
		mine.binaryType = "arraybuffer";
		socket = mine;
		mine.onopen = () => mine.send(JSON.stringify({ type: "hello", version: API_VERSION, session, lastSeq }));
		mine.onmessage = (event) => {
			if (socket !== mine) return;
			if (event.data instanceof ArrayBuffer) return update(new Uint8Array(event.data));
			if (typeof event.data !== "string") return;
			let message: { type?: string; [key: string]: unknown };
			try {
				message = JSON.parse(event.data);
			} catch {
				return;
			}
			if (message.type === "welcome") welcome(mine, message);
			else if (message.type === "answer") answer(message);
			else if (message.type === "event") hear(message);
			// another history took the name of a canvas this page follows (a machine joined its account's
			// deck, B.7): the copy held here is of the one that left. Said to whoever listens for
			// "canvas.replaced", as an event of the socket's own
			else if (message.type === "replaced" || (message.type === "refused" && (message.error as { code?: string } | undefined)?.code === "replaced")) {
				for (const listener of [...(listeners.get("canvas.replaced") ?? [])]) listener({ canvas: message.canvas });
			}
		};
		mine.onclose = () => {
			if (socket !== mine) return;
			socket = undefined;
			if (welcomed) for (const listener of [...statusListeners]) listener(false);
			welcomed = false;
			if (closed) return;
			timer = setTimeout(open, wait);
			wait = Math.min(wait * 2, LONGEST_WAIT);
		};
	};

	const sendWatch = (mine: SocketLike, url: string) => {
		const version = [...(watches.get(url) ?? [])].map((follow) => follow.version?.()).find((held) => held !== undefined) ?? "";
		mine.send(JSON.stringify({ type: "watch", id: `w-${++calls}`, url, version }));
	};

	const update = (bytes: Uint8Array) => {
		const framed = unframe(bytes);
		if (!framed) return;
		for (const follow of [...(watches.get(`#canvas/${framed.canvas}`) ?? [])]) follow.update?.(framed.update);
	};

	const welcome = (mine: SocketLike, message: { [key: string]: unknown }) => {
		welcomed = true;
		wait = FIRST_WAIT;
		page = typeof message.page === "number" ? message.page : undefined;
		for (const url of watches.keys()) sendWatch(mine, url);
		for (const waiting of unsent.splice(0)) mine.send(waiting);
		const now = Date.now();
		for (const [id, sent] of unanswered) {
			if (now - sent.time < ANSWER_KEPT) mine.send(sent.text);
			else {
				unanswered.delete(id);
				sent.reject(new BridgeError("lost", "The connection dropped before the core answered, and too long ago to ask again."));
			}
		}
		for (const listener of [...statusListeners]) listener(true);
		if (everWelcomed) for (const listener of [...backListeners]) listener(message.resumed !== false);
		everWelcomed = true;
		cameUp();
	};

	const answer = (message: { [key: string]: unknown }) => {
		const sent = unanswered.get(String(message.id));
		if (!sent) return;
		unanswered.delete(String(message.id));
		if (message.ok) return sent.resolve(message.value);
		const error = (message.error ?? {}) as { code?: unknown; message?: unknown };
		sent.reject(new BridgeError(typeof error.code === "string" ? error.code : "failed", typeof error.message === "string" ? error.message : "The call failed."));
	};

	const hear = (message: { [key: string]: unknown }) => {
		if (typeof message.seq === "number") lastSeq = message.seq;
		for (const listener of [...(listeners.get(String(message.name)) ?? [])]) {
			try {
				listener(message.data);
			} catch (error) {
				console.error(error);
			}
		}
		for (const listener of [...anyListeners]) {
			try {
				listener(String(message.name), message.data);
			} catch (error) {
				console.error(error);
			}
		}
	};

	open();

	return {
		up,
		call(name, args, caller) {
			const live = socket;
			if (!welcomed || !live) return Promise.reject(new BridgeError("offline", "The core cannot be reached."));
			const id = `${session}-${++calls}`;
			const text = JSON.stringify({ type: "call", id, name, args, ...(caller ? { caller } : {}) });
			return new Promise((resolve, reject) => {
				unanswered.set(id, { text, time: Date.now(), resolve, reject });
				live.send(text);
			});
		},
		on(event, fn) {
			let heard = listeners.get(event);
			if (!heard) listeners.set(event, (heard = new Set()));
			heard.add(fn);
			return () => void heard.delete(fn);
		},
		onAny(fn) {
			anyListeners.add(fn);
			return () => void anyListeners.delete(fn);
		},
		onBack(fn) {
			backListeners.add(fn);
			return () => void backListeners.delete(fn);
		},
		onStatus(fn) {
			statusListeners.add(fn);
			return () => void statusListeners.delete(fn);
		},
		watch(url, follow = {}) {
			let following = watches.get(url);
			const first = !following;
			if (!following) watches.set(url, (following = new Set()));
			following.add(follow);
			// a canvas is asked for again for each new follower: it needs everything, not only what is new
			if (welcomed && socket && (first || follow.update)) sendWatch(socket, url);
			return () => {
				following.delete(follow);
				if (following.size > 0) return;
				watches.delete(url);
				if (welcomed) socket?.send(JSON.stringify({ type: "unwatch", url }));
			};
		},
		sendUpdate(canvas, bytes) {
			const framed = frame(canvas, bytes);
			if (welcomed && socket) socket.send(framed);
			else unsent.push(framed);
		},
		page: () => page,
		close() {
			closed = true;
			if (timer !== undefined) clearTimeout(timer);
			const live = socket;
			socket = undefined;
			welcomed = false;
			live?.close();
			for (const sent of unanswered.values()) sent.reject(new BridgeError("offline", "The page closed its connection to the core."));
			unanswered.clear();
		},
	};
}

/**
 * What a bridge's `hear` is made of (face.ts): the events named, each given to `fn` with its name,
 * and with `about` a watch of that URL, so what only its watchers are told arrives too. The answer
 * stops all of it.
 */
export function hearOn(socket: Pick<Socket, "on" | "watch">): (names: string[], fn: (name: string, data: Json) => void, about?: Url) => () => void {
	return (names, fn, about) => {
		const stops = [...new Set(names)].map((name) => socket.on(name, (data) => fn(name, data as Json)));
		if (about) stops.push(socket.watch(about));
		return () => {
			for (const stop of stops.splice(0)) stop();
		};
	};
}

function randomId(): string {
	const bytes = new Uint8Array(6);
	globalThis.crypto.getRandomValues(bytes);
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
