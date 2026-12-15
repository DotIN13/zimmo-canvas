// JSON-RPC 2.0 over newline-delimited JSON, the way the Agent Client Protocol speaks over an
// agent's stdin and stdout. Both sides ask and answer: the client asks `session/prompt`, the agent
// asks `session/request_permission` or `fs/read_text_file` back while the prompt is still open, and
// notifications (`session/update`, `session/cancel`) go either way without an answer.
//
// It is written here rather than taken from @agentclientprotocol/sdk so the adapter needs nothing
// installed to be listed, tested or run: the protocol on the wire is small and stable (version 1).

import type { Readable, Writable } from "node:stream";
import type { Json } from "../contract.ts";

/** An error the other side answered with, or one we answer with: JSON-RPC's code, words and data. */
export class RpcError extends Error {
	code: number;
	data: Json;
	constructor(code: number, message: string, data?: Json) {
		super(message);
		this.code = code;
		this.data = data;
	}
}

/** What the other side asks of us, and what it tells us. */
export interface Handlers {
	request(method: string, params: Json): Promise<Json>;
	notify(method: string, params: Json): void;
}

export interface Connection {
	request(method: string, params: Json): Promise<Json>;
	notify(method: string, params: Json): void;
	/** Settles when the other side's output has ended. */
	closed: Promise<void>;
	isClosed(): boolean;
}

/** JSON-RPC's standard codes, and ACP's own for a session that needs signing in. */
export const CODES = { parse: -32700, invalid: -32600, noMethod: -32601, params: -32602, internal: -32603, authRequired: -32000, notFound: -32002 };

/** Speaks JSON-RPC on two streams: lines in from `input`, lines out to `output`. */
export function connect(input: Readable, output: Writable, handlers: Handlers): Connection {
	let next = 0;
	let ended = false;
	const pending = new Map<number, { resolve(value: Json): void; reject(error: Error): void; method: string }>();
	let markClosed: () => void = () => undefined;
	const closed = new Promise<void>((resolve) => (markClosed = resolve));

	const write = (message: Json) => {
		if (ended || output.destroyed) return;
		try {
			output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
		} catch {
			// the other side has gone; what waits on it is ended when its output closes
		}
	};

	async function answer(id: Json, method: string, params: Json) {
		try {
			const result = await handlers.request(method, params);
			write({ id, result: result ?? null });
		} catch (error) {
			const known = error instanceof RpcError;
			write({ id, error: { code: known ? error.code : CODES.internal, message: String((error as Error)?.message ?? error), ...(known && error.data !== undefined ? { data: error.data } : {}) } });
		}
	}

	function take(text: string) {
		if (!text.trim()) return;
		let message: Json;
		try {
			message = JSON.parse(text);
		} catch {
			// an agent that prints something else on stdout: not ours to read
			return;
		}
		for (const one of Array.isArray(message) ? message : [message]) {
			if (!one || typeof one !== "object") continue;
			if (typeof one.method === "string" && one.id !== undefined && one.id !== null) void answer(one.id, one.method, one.params ?? {});
			else if (typeof one.method === "string") {
				try {
					handlers.notify(one.method, one.params ?? {});
				} catch (error) {
					console.error(error);
				}
			} else if (one.id !== undefined) {
				const waiting = pending.get(Number(one.id));
				if (!waiting) continue;
				pending.delete(Number(one.id));
				if (one.error) waiting.reject(new RpcError(Number(one.error.code) || CODES.internal, String(one.error.message ?? "The agent answered with an error"), one.error.data));
				else waiting.resolve(one.result);
			}
		}
	}

	let buffer = "";
	input.setEncoding?.("utf8");
	input.on("data", (chunk: string | Buffer) => {
		buffer += chunk.toString();
		let at: number;
		while ((at = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, at);
			buffer = buffer.slice(at + 1);
			take(line);
		}
	});
	const end = () => {
		if (ended) return;
		if (buffer.trim()) take(buffer);
		ended = true;
		for (const [, waiting] of pending) waiting.reject(new Error(`The agent ended before answering ${waiting.method}`));
		pending.clear();
		markClosed();
	};
	input.on("end", end);
	input.on("close", end);
	input.on("error", end);

	return {
		request(method, params) {
			if (ended) return Promise.reject(new Error(`The agent has ended, so ${method} cannot be asked`));
			const id = ++next;
			return new Promise((resolve, reject) => {
				pending.set(id, { resolve, reject, method });
				write({ id, method, params });
			});
		},
		notify(method, params) {
			write({ method, params });
		},
		closed,
		isClosed: () => ended,
	};
}
