// A stdio MCP server that carries a streamable-HTTP one, for an ACP agent that takes only stdio MCP
// servers (no `mcpCapabilities.http`). The agent runs it as `node acp-bridge.ts`; each JSON-RPC line
// it reads is POSTed to ZIMMO_MCP_URL with the headers in ZIMMO_MCP_HEADERS (the deck's key among
// them), and each answer, plain JSON or a server-sent event stream, goes back as a line on stdout.
// The server's session id (Mcp-Session-Id) and protocol version are kept and sent on every call.
//
// Run by Node as it is, with nothing installed: it is the agent's child, not the sidecar's.

import readline from "node:readline";

type Json = any;

const url = process.env.ZIMMO_MCP_URL ?? "";
let headers: Record<string, string> = {};
try {
	headers = JSON.parse(process.env.ZIMMO_MCP_HEADERS ?? "{}");
} catch {
	headers = {};
}
let session = "";
let version = "";

const out = (message: Json) => process.stdout.write(`${JSON.stringify(message)}\n`);

/** The messages in a server-sent event stream, as they come. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Json> {
	const decoder = new TextDecoder();
	let buffer = "";
	let data: string[] = [];
	const reader = body.getReader();
	for (;;) {
		const { value, done } = await reader.read();
		buffer += done ? "\n\n" : decoder.decode(value, { stream: true });
		let at: number;
		while ((at = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, at).replace(/\r$/, "");
			buffer = buffer.slice(at + 1);
			if (line === "") {
				if (data.length) {
					try {
						yield JSON.parse(data.join("\n"));
					} catch {}
				}
				data = [];
			} else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
		}
		if (done) return;
	}
}

/** Sends one message to the server and passes on what it answers. */
async function carry(message: Json) {
	const asks = message && typeof message === "object" && message.id !== undefined && typeof message.method === "string";
	try {
		const answer = await fetch(url, {
			method: "POST",
			headers: {
				...headers,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...(session ? { "mcp-session-id": session } : {}),
				...(version ? { "mcp-protocol-version": version } : {}),
			},
			body: JSON.stringify(message),
		});
		const id = answer.headers.get("mcp-session-id");
		if (id) session = id;
		if (answer.status === 202 || answer.status === 204) return;
		if (!answer.ok) throw new Error(`The tools endpoint answered ${answer.status} ${(await answer.text()).slice(0, 200)}`);
		const type = answer.headers.get("content-type") ?? "";
		const said: Json[] = [];
		if (type.includes("text/event-stream") && answer.body) for await (const one of events(answer.body)) said.push(one), out(one);
		else {
			const text = await answer.text();
			if (!text.trim()) return;
			const parsed = JSON.parse(text);
			for (const one of Array.isArray(parsed) ? parsed : [parsed]) said.push(one), out(one);
		}
		// the version the server chose at initialize goes on every later call
		for (const one of said) if (message.method === "initialize" && one?.result?.protocolVersion) version = String(one.result.protocolVersion);
	} catch (error) {
		if (asks) out({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: String((error as Error)?.message ?? error) } });
		else console.error(String((error as Error)?.message ?? error));
	}
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
	if (!line.trim()) return;
	let message: Json;
	try {
		message = JSON.parse(line);
	} catch {
		return;
	}
	void carry(message);
});
input.on("close", () => {
	// the session ends with the agent; tell the server so it can let it go
	if (session) void fetch(url, { method: "DELETE", headers: { ...headers, "mcp-session-id": session } }).catch(() => undefined).finally(() => process.exit(0));
	else process.exit(0);
});
