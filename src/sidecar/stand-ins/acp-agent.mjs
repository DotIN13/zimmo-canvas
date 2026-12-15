// A stand-in ACP agent for the checks (acp/acp.test.ts): JSON-RPC on stdin and stdout, protocol 1,
// doing what a real agent does in each case the adapter must handle, with no model and no account.
// What it does depends on the prompt's first word:
//
//   hello            two message chunks, a thought (to be dropped) and a finished read tool call
//   write <path>     writes through the client's fs/write_text_file, then reports an edit tool call
//   read <path>      reads through the client's fs/read_text_file and says what it got
//   ask              asks session/request_permission for a command, says which option it got
//   slow             works until session/cancel comes, says a last word, then ends with stopReason "cancelled"
//   mode             changes its own mode back to "default" and says so (current_mode_update)
//   remember         says how many prompts this session has had (to see a resumed session go on)
//   plan             a plan of three entries, sent whole as each one moves on, then a word
//   stream           forty words, one chunk each, 5 ms apart (to see them coalesced into deltas)
//
// Every message it is sent is written as a JSON line to ACP_STANDIN_LOG, when set. ACP_STANDIN_HTTP=0
// makes it offer only stdio MCP servers. ACP_STANDIN_OLDER=1 makes it an agent of another shape: its mode
// set only by session/set_mode (no mode config option), a cost in its usage, and no /compact among its
// commands, and no session/fork. It offers session/close and answers it, and session/fork, which copies a
// session's prompt count into a new session. Sessions are kept in ACP_STANDIN_LOG's folder so a second
// process can load them.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import readline from "node:readline";

const log = process.env.ACP_STANDIN_LOG;
const http = process.env.ACP_STANDIN_HTTP !== "0";
const older = process.env.ACP_STANDIN_OLDER === "1";
const store = log ? join(dirname(log), "acp-standin-sessions.json") : null;
const sessions = store && existsSync(store) ? JSON.parse(readFileSync(store, "utf8")) : {};
const keep = () => store && writeFileSync(store, JSON.stringify(sessions));

let next = 0;
const waiting = new Map();
const cancelled = new Set();
const config = () => [...configAll().filter((one) => !(older && one.id === "mode"))];
const configAll = () => [
	{ id: "model", name: "Model", category: "model", type: "select", currentValue: "stand-model", options: [{ value: "stand-model", name: "Stand Model" }, { value: "stand-fast", name: "Stand Fast" }] },
	{ id: "thought_level", name: "Thinking", category: "thought_level", type: "select", currentValue: state.thought, options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
	{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: state.mode, options: [{ value: "default", name: "Default" }, { value: "accept-edits", name: "Accept edits" }, { value: "auto", name: "Auto" }] },
];
const state = { thought: "high", mode: "default" };

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, body) => send({ method: "session/update", params: { sessionId, update: body } });
const ask = (method, params) =>
	new Promise((resolve, reject) => {
		const id = `c${++next}`;
		waiting.set(id, { resolve, reject });
		send({ id, method, params });
	});

async function prompt(params) {
	const sessionId = params.sessionId;
	// the client's guide rides on a session's first prompt when the agent takes no system prompt
	const text = (params.prompt.find((one) => one.type === "text")?.text ?? "").replace(/^<zimmocanvas>[\s\S]*?<\/zimmocanvas>\s*/, "");
	const [word, rest] = [text.trim().split(/\s+/)[0], text.trim().split(/\s+/)[1]];
	const session = (sessions[sessionId] ??= { prompts: 0 });
	session.prompts += 1;
	keep();
	update(sessionId, { sessionUpdate: "usage_update", used: 100 * session.prompts, size: 1000, ...(older ? { cost: { amount: 0.01 * session.prompts, currency: "USD" } } : {}) });
	if (word === "hello") {
		update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking quietly" } });
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } });
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " there." } });
		update(sessionId, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Reading notes.md", kind: "read", status: "pending", rawInput: { path: "notes.md" } });
		update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "the notes" } }] });
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
	} else if (word === "write") {
		update(sessionId, { sessionUpdate: "tool_call", toolCallId: "w1", title: `Writing ${rest}`, kind: "edit", status: "in_progress", locations: [{ path: rest }] });
		try {
			await ask("fs/write_text_file", { sessionId, path: rest, content: "written by the stand-in\n" });
			update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "w1", status: "completed", content: [{ type: "diff", path: rest, oldText: null, newText: "written by the stand-in\n" }] });
			update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "wrote it" } });
		} catch (error) {
			update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "w1", status: "failed", content: [{ type: "content", content: { type: "text", text: error.message } }] });
			update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `refused: ${error.message}` } });
		}
	} else if (word === "read") {
		try {
			const got = await ask("fs/read_text_file", { sessionId, path: rest, line: 1, limit: 1 });
			update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `read: ${got.content}` } });
		} catch (error) {
			update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `refused: ${error.message}` } });
		}
	} else if (word === "ask") {
		const toolCall = { toolCallId: "x1", title: "Run rm -rf build", kind: "execute", status: "pending", rawInput: { command: "rm -rf build" } };
		update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
		const answer = await ask("session/request_permission", {
			sessionId,
			toolCall,
			options: [
				{ optionId: "yes", name: "Allow once", kind: "allow_once" },
				{ optionId: "always", name: "Always allow", kind: "allow_always" },
				{ optionId: "no", name: "Reject", kind: "reject_once" },
			],
		});
		if (cancelled.has(sessionId)) return { stopReason: "cancelled" };
		const chosen = answer.outcome.outcome === "selected" ? answer.outcome.optionId : "cancelled";
		update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "x1", status: chosen === "yes" || chosen === "always" ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: chosen } }] });
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `permission: ${chosen}` } });
	} else if (word === "slow") {
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working on it" } });
		for (let i = 0; i < 200 && !cancelled.has(sessionId); i++) await new Promise((resolve) => setTimeout(resolve, 100));
		cancelled.delete(sessionId);
		// what a real agent may still send between the cancel and its answer
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late words" } });
		await new Promise((resolve) => setTimeout(resolve, 50));
		return { stopReason: "cancelled" };
	} else if (word === "mode") {
		state.mode = "default";
		update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: "default" });
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "back to default" } });
	} else if (word === "plan") {
		const entries = (states) => states.map((status, i) => ({ content: ["Read the notes", "Write the card", "Check it"][i], priority: "medium", status }));
		update(sessionId, { sessionUpdate: "plan", entries: entries(["in_progress", "pending", "pending"]) });
		update(sessionId, { sessionUpdate: "plan", entries: entries(["completed", "in_progress", "pending"]) });
		update(sessionId, { sessionUpdate: "plan", entries: entries(["completed", "completed", "completed"]) });
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "planned" } });
	} else if (word === "stream") {
		for (let i = 1; i <= 40; i++) {
			update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `w${i} ` } });
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
	} else if (word === "remember") {
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `This session has had ${session.prompts} prompts.` } });
	} else {
		update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `You said: ${text}` } });
	}
	cancelled.delete(sessionId);
	return { stopReason: "end_turn", usage: { totalTokens: 42, inputTokens: 30, outputTokens: 12 } };
}

async function handle(message) {
	const { method, params = {} } = message;
	if (method === "initialize")
		return {
			protocolVersion: 1,
			agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, mcpCapabilities: { http, sse: false }, sessionCapabilities: { additionalDirectories: {}, close: {}, ...(older ? {} : { fork: {} }) } },
			agentInfo: { name: "Stand-in", version: "0.0.0" },
			authMethods: [{ id: "gemini-api-key", name: "API key" }],
		};
	if (method === "authenticate") return {};
	if (method === "session/new") {
		const sessionId = `sess-${Date.now().toString(36)}-${++next}`;
		sessions[sessionId] = { prompts: 0 };
		keep();
		setTimeout(() => update(sessionId, { sessionUpdate: "available_commands_update", availableCommands: older ? [{ name: "goal", description: "Work to a goal" }] : [{ name: "compact", description: "Compact the conversation", input: { hint: "" } }] }), 5);
		return { sessionId, configOptions: config(), modes: { currentModeId: state.mode, availableModes: [{ id: "default", name: "Default" }, { id: "accept-edits", name: "Accept edits" }, { id: "auto", name: "Auto" }] } };
	}
	if (method === "session/load") {
		if (!sessions[params.sessionId]) throw Object.assign(new Error("no such session"), { code: -32002 });
		// a loaded session replays its conversation first, which the client must not take as new events
		update(params.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "earlier words" } });
		update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "earlier answer" } });
		return { configOptions: config() };
	}
	if (method === "session/set_config_option") {
		if (params.configId === "thought_level") state.thought = params.value;
		if (params.configId === "mode") state.mode = params.value;
		return { configOptions: config() };
	}
	if (method === "session/set_mode") {
		state.mode = params.modeId;
		return {};
	}
	if (method === "session/close") return {};
	if (method === "session/fork") {
		if (older || !sessions[params.sessionId]) throw Object.assign(new Error("no such session"), { code: -32002 });
		const sessionId = `sess-${Date.now().toString(36)}-${++next}`;
		sessions[sessionId] = { prompts: sessions[params.sessionId].prompts, forkedFrom: params.sessionId };
		keep();
		return { sessionId, configOptions: config() };
	}
	if (method === "session/prompt") return prompt(params);
	throw Object.assign(new Error(`no method ${method}`), { code: -32601 });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
	let message;
	try {
		message = JSON.parse(line);
	} catch {
		return;
	}
	if (log) appendFileSync(log, `${JSON.stringify(message)}\n`);
	if (message.method === undefined && waiting.has(message.id)) {
		const then = waiting.get(message.id);
		waiting.delete(message.id);
		return message.error ? then.reject(new Error(message.error.message)) : then.resolve(message.result);
	}
	if (message.method === "session/cancel") return void cancelled.add(message.params.sessionId);
	if (message.id === undefined) return;
	handle(message).then(
		(result) => send({ id: message.id, result }),
		(error) => send({ id: message.id, error: { code: error.code ?? -32603, message: error.message } }),
	);
});
