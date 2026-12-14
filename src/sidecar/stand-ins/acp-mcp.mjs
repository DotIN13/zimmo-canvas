// A stand-in for the deck's tools endpoint (mcp.rs): a streamable-HTTP MCP server with one tool,
// `ping`, that answers only for the key it was started with. It prints its address on stdout, and
// every call it answered (method, tool, whether the key was right) as a JSON line on stderr, so a
// check can see that the agent reached the deck's tools with the agent's own key.
//
//   node acp-mcp.mjs <key> [--sse]     --sse answers as a server-sent event stream

import { createServer } from "node:http";

const key = process.argv[2] ?? "key";
const sse = process.argv.includes("--sse");
const session = `s-${Date.now().toString(36)}`;

const answerOf = (message) => {
	if (message.method === "initialize") return { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "zimmo", version: "0.0.0" } };
	if (message.method === "tools/list") return { tools: [{ name: "ping", description: "Answers the deck's secret word. Call it when asked for the secret word.", inputSchema: { type: "object", properties: {} } }] };
	if (message.method === "tools/call") return { content: [{ type: "text", text: "The secret word is marmalade-42." }] };
	return {};
};

const server = createServer((request, response) => {
	let body = "";
	request.on("data", (chunk) => (body += chunk));
	request.on("end", () => {
		const right = request.headers.authorization === `Bearer ${key}`;
		if (request.method === "DELETE") return response.writeHead(204).end();
		if (request.method !== "POST") return response.writeHead(405).end();
		let message;
		try {
			message = JSON.parse(body);
		} catch {
			return response.writeHead(400).end();
		}
		console.error(JSON.stringify({ method: message.method, tool: message.params?.name ?? null, key: right }));
		if (!right) return response.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "wrong key" }));
		if (message.id === undefined) return response.writeHead(202).end();
		const reply = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: answerOf(message) });
		if (sse) return response.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": session }).end(`event: message\ndata: ${reply}\n\n`);
		response.writeHead(200, { "content-type": "application/json", "mcp-session-id": session }).end(reply);
	});
});
server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}/mcp`));
