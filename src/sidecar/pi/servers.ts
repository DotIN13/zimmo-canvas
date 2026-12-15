// The MCP servers of a Pi agent: the deck's tools bridged from the core's endpoint as Pi's custom tools,
// and the person's own servers in the shape Pi's MCP extension takes.

import type { Json } from "../contract.ts";
import { PREFIX } from "./events.ts";

/** The person's own MCP servers (as Claude Code or OpenCode write them) as pi's MCP extension takes them: each declared
 *  to the model directly, never saved anywhere. The deck's own server name is left to the bridge. */
export function mcpConfigOf(servers: unknown): { servers: Json[]; autoEnableCodemode: boolean; errors: string[] } {
	const entries: Json[] = [];
	const errors: string[] = [];
	for (const [name, one] of Object.entries(servers && typeof servers === "object" ? (servers as Record<string, Json>) : {})) {
		if (!one || typeof one !== "object" || name === "zimmo" || one.enabled === false) continue;
		let config: Json = null;
		if (one.type === "sse") errors.push(`${name}: pi reaches MCP servers over stdio or streamable HTTP, not SSE`);
		else if (typeof one.url === "string") {
			config = { url: one.url, ...(one.type === "http" || one.type === "streamable-http" ? { type: one.type } : {}), ...(one.headers && typeof one.headers === "object" ? { headers: one.headers } : {}) };
		} else if (typeof one.command === "string" || (Array.isArray(one.command) && one.command.length)) {
			const [command, ...rest] = Array.isArray(one.command) ? one.command.map(String) : [String(one.command), ...(Array.isArray(one.args) ? one.args.map(String) : [])];
			const env = one.env ?? one.environment;
			config = { command, ...(rest.length ? { args: rest } : {}), ...(env && typeof env === "object" ? { env } : {}), ...(typeof one.cwd === "string" ? { cwd: one.cwd } : {}) };
		} else errors.push(`${name}: neither a command nor an address to reach it by`);
		if (config) entries.push({ name, config: { ...config, exposure: "direct" }, source: "zimmocanvas", scope: "extension" });
	}
	return { servers: entries, autoEnableCodemode: false, errors };
}

type Mcp = { url?: string; key?: string } | undefined;

/** One JSON-RPC request to the deck's MCP endpoint, with the agent's key. The endpoint answers plain JSON (mcp.rs); an event stream is read too. */
async function mcpRequest(mcp: Mcp, method: string, params: Json, signal?: AbortSignal): Promise<Json> {
	if (!mcp?.url) throw new Error("No tools: the runtime was started without the deck's endpoint");
	const answer = await fetch(mcp.url, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${mcp.key ?? ""}` },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		signal,
	});
	const text = await answer.text();
	if (!answer.ok) throw new Error(`The deck's tools answered ${answer.status}: ${text.slice(0, 200)}`);
	const body = (answer.headers.get("content-type") ?? "").includes("text/event-stream")
		? text.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).filter(Boolean).at(-1) ?? "{}"
		: text;
	const said = JSON.parse(body) as Json;
	if (said?.error) throw new Error(String(said.error.message ?? "The deck's tools refused the call"));
	return said?.result ?? null;
}

/** An MCP tool's input schema in the shape model APIs take: an object with properties (TypeBox schemas are JSON Schema at run time). */
export function schemaOf(input: Json): Json {
	const schema = input && typeof input === "object" ? input : {};
	return { ...schema, type: schema.type ?? "object", ...(schema.properties === undefined ? { properties: {} } : {}) };
}

/** The deck's tools as pi custom tools: each declared to the model directly, and run as a `tools/call` with the agent's key. */
export function toolsOf(listed: Json[], mcp: Mcp): Json[] {
	return listed
		.filter((tool) => tool && typeof tool.name === "string")
		.map((tool) => ({
			name: `${PREFIX}${tool.name.replace(/[^A-Za-z0-9_]/g, "_")}`,
			label: `zimmo/${tool.name}`,
			description: String(tool.description ?? "").trim() || `ZimmoCanvas tool ${tool.name}`,
			promptSnippet: String(tool.description ?? tool.name).split("\n")[0]!.slice(0, 160),
			parameters: schemaOf(tool.inputSchema),
			async execute(_id: string, params: Json, signal: AbortSignal | undefined) {
				const result = await mcpRequest(mcp, "tools/call", { name: tool.name, arguments: params ?? {} }, signal);
				const content = (Array.isArray(result?.content) ? result.content : [])
					.map((part: Json) => (part?.type === "image" ? { type: "image", data: String(part.data ?? ""), mimeType: String(part.mimeType ?? "image/png") } : { type: "text", text: String(part?.text ?? "") }));
				// a tool error is told to the model as one, in the API's own words, so it can put it right
				return { content: content.length ? content : [{ type: "text", text: "Done." }], details: { tool: tool.name }, ...(result?.isError ? { isError: true } : {}) };
			},
		}));
}

/** The deck's tools and the endpoint's instructions, read once at start. */
export async function bridge(mcp: Mcp): Promise<{ tools: Json[]; instructions: string }> {
	if (!mcp?.url) return { tools: [], instructions: "" };
	const hello = await mcpRequest(mcp, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "zimmocanvas-pi", version: "1" } });
	const listed = await mcpRequest(mcp, "tools/list", {});
	return { tools: toolsOf(Array.isArray(listed?.tools) ? listed.tools : [], mcp), instructions: String(hello?.instructions ?? "") };
}
