// A stand-in for the deck's MCP endpoint (mcp.rs), for the Pi runtime's checks: streamable HTTP
// with plain JSON answers, `initialize`, `tools/list` and `tools/call`, answering only for its key.
// It has one tool, echo_say { text }, and keeps every call it was asked, so a check can see that the
// call reached the deck with the agent's key.
//
//   node pi-mcp.mjs <key>   serves on a free port and prints { url } as one JSON line

import { createServer } from "node:http";

/** Serves the stand-in; answers its address, the calls it took, and a way to close it. */
export async function serveMcp(key = "k-test") {
	const calls = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => (body += chunk));
		request.on("end", () => {
			if (request.headers.authorization !== `Bearer ${key}`) {
				response.writeHead(401).end("The tools are for an agent's runtime, which shows the key it was started with");
				return;
			}
			const message = JSON.parse(body || "{}");
			if (message.id === undefined || message.id === null) return void response.writeHead(202).end();
			const answer = (result) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
			if (message.method === "initialize") return answer({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "zimmocanvas" }, instructions: "These tools are the deck." });
			if (message.method === "tools/list") {
				return answer({ tools: [{ name: "echo_say", description: "Says the text back, as the deck.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] });
			}
			if (message.method === "tools/call") {
				calls.push({ name: message.params?.name, arguments: message.params?.arguments, key: request.headers.authorization });
				if (message.params?.name !== "echo_say") return answer({ content: [{ type: "text", text: `There is no tool named ${message.params?.name}` }], isError: true });
				return answer({ content: [{ type: "text", text: JSON.stringify({ said: message.params.arguments?.text ?? "" }) }] });
			}
			response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `${message.method} is not a method of this endpoint` } }));
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	return { url: `http://127.0.0.1:${address.port}/mcp`, key, calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const served = await serveMcp(process.argv[2] ?? "k-test");
	process.stdout.write(`${JSON.stringify({ url: served.url })}\n`);
}
