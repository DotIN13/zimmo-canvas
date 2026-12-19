// A stand-in for OpenCode 2's server (`opencode serve`), for the OpenCode adapter's checks: the
// same HTTP API and event stream, the same password, and a few scripted turns instead of a model.
// Run it in OpenCode's place with ZIMMO_OPENCODE_BIN pointing here.
//
//   a message starting "ask"       writes notes.txt after a permission request; Deny refuses it
//   a message starting "question"  asks with a form (the question tool) and says the answer back
//   a message starting "slow"      runs until it is interrupted
//   a message starting "tools"     says the MCP servers the session sees: those added in its folder whose
//                                  tools its rules do not deny, as OpenCode leaves denied tools unseen
//   a message starting "helper"    hands off to a helper session, as the subagent tool does: made with a copy
//                                  of the session's rules (as OpenCode 2.5.1 does), it calls the first deck
//                                  tool it sees (asking first when its rules say ask), stays open, and the
//                                  turn says which servers the helper saw
//   a message starting "background"  hands off to a helper in the background, as OpenCode 2.5.1's subagent tool
//                                  always does: the call returns at once, the turn ends, and the helper works on
//                                  (a write of helper.txt, then its last words), told as a subagent job. When it
//                                  ends, its result is handed to the session, which it wakes when idle: that run
//                                  takes 300 ms and says the helper's words back. Words after it change the helper:
//                                    "slow"  it works until its job is cancelled
//                                    "fail"  it fails
//                                    "busy"  the turn itself runs on 400 ms, so the result arrives while it runs
//   a message starting "lag"       ends its run at once but says so only 400 ms later, the window in which a
//                                  steer can arrive at an idle session
//   a message starting "slow until go"  works on one step until words that start with "go" are sent. Words sent
//                                  meanwhile wait in the session's inbox, as OpenCode's do while a step runs, and
//                                  are taken into the run when the step ends; DELETE …/inbox/<id> cancels one
//                                  until then, GET …/inbox lists what waits
//   a message starting "fail"      fails its step, after the step changed broken.txt
//   a message starting "stream"    writes its reply in 40 small pieces, 10 ms apart
//   a message starting "todo"      keeps a to-do list with the todowrite tool: three items, then two done and one given up
//   a message starting "edit"      writes edit.txt in its folder with the message's words, as its write tool would; a revert
//                                  staged with its files before that message puts the file back as it was. "edit nogit"
//                                  writes it as OpenCode does in a folder not under git: no snapshot, nothing to put back
//   a message starting "picture"   says the names and kinds of the files the prompt came with
//   a message starting "limited"   fails, as OpenCode does when OpenCode Go's five-hour allowance is used up; the limits
//                                  say so from then on
//   a message starting "escape <path>"  writes <path> from inside the server's process and says whether it could
//   anything else                  says back what it was told, and what was kept for it in the inbox
//
// Its words stream as session.text.delta events before session.text.ended, as OpenCode's do. A helper's steps
// are counted in its own session's totals.
//
// A prompt with `resume: false` to an idle session is kept in its inbox for the next run, as OpenCode does;
// one to a running session is taken by that run.
//
// POST /api/experimental/job/<id>/cancel cancels a helper's job as OpenCode 2.5.1 does: its session is interrupted,
// and a cancelled result is still handed to its parent, waking it when idle.
//
// GET /stand-in/state tells a check what the server was started with and what it was sent: the MCP
// servers added in each folder, each session's rules, model, folder and instruction entries, its pid.

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import http from "node:http";

const password = process.env.OPENCODE_SERVER_PASSWORD ?? "";
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || "{}");
const want = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;

const clients = new Set();
const sessions = new Map();
const permissions = new Map();
const forms = new Map();
const sent = [];
/** The MCP servers added while it runs, by folder and name. */
const mcp = new Map();
/** Background helpers by their session id: what to do when their job is cancelled. */
const jobs = new Map();
/** The plan limits it reports (GET /api/experimental/usage/limits): none until a "limited" turn. */
let limits = null;
let ids = 0;
const id = (prefix) => `${prefix}_${String(++ids).padStart(6, "0")}`;

function emit(type, data) {
	const line = `data: ${JSON.stringify({ id: id("evt"), created: Date.now(), type, data })}\n\n`;
	for (const client of clients) client.write(line);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The session's running totals grow by one step's figures; the server says so. */
function used(session, input, output) {
	session.tokens.input += input;
	session.tokens.output += output;
	session.cost += 0.001;
	session.steps += 1;
	emit("session.usage.updated", { sessionID: session.id, cost: session.cost, tokens: session.tokens });
}

/** What a ruleset says of a tool: the last rule whose action matches wins, as in OpenCode. */
function effectOf(rules, tool) {
	let effect = "allow";
	for (const rule of rules ?? []) {
		const pattern = new RegExp(`^${String(rule.action).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
		if (pattern.test(tool)) effect = rule.effect;
	}
	return effect;
}

/** Whether a ruleset lets a tool be used. */
const allows = (rules, tool) => effectOf(rules, tool) !== "deny";

function say(session, text) {
	const msg = id("msg");
	emit("session.text.started", { sessionID: session.id, assistantMessageID: msg, ordinal: 0 });
	for (const piece of text.match(/\S+\s*|\s+/g) ?? []) emit("session.text.delta", { sessionID: session.id, assistantMessageID: msg, ordinal: 0, delta: piece });
	emit("session.text.ended", { sessionID: session.id, assistantMessageID: msg, ordinal: 0, text });
}

function end(session, how, extra = {}) {
	if (!session.running) return;
	session.running = false;
	emit(`session.execution.${how}`, { sessionID: session.id, ...extra });
	emit("session.idle", { sessionID: session.id });
}

/** A session as OpenCode keeps one; a helper (with `parentID`) is made with a copy of its parent's rules unless given its own. */
function makeSession({ directory, permissions, model, parentID }) {
	const parent = parentID ? sessions.get(parentID) : null;
	const session = {
		id: id("ses"),
		parentID: parent?.id ?? null,
		directory: parent?.directory ?? directory ?? process.cwd(),
		instructions: {},
		/** The files its write tool changed, by the message whose run changed them: each file's words before. */
		writes: [],
		permissions: permissions ?? (parent ? structuredClone(parent.permissions) : []),
		model: model ?? parent?.model ?? null,
		tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
		cost: 0,
		steps: 0,
		running: false,
		steered: [],
		inbox: [],
		runs: 0,
	};
	sessions.set(session.id, session);
	emit("session.created", { sessionID: session.id, ...(session.parentID ? { parentID: session.parentID } : {}) });
	return session;
}

/** The deck servers a session's rules let it see, by name. */
function seenBy(session) {
	return [...(mcp.get(session.directory) ?? new Map()).keys()].filter((name) => allows(session.permissions, `${name}_canvas_read`)).sort();
}


/** A helper's work: it calls the first deck tool it sees, asking first when its rules say so. */
async function helperRun(helper) {
	helper.running = true;
	helper.runs += 1;
	emit("session.execution.started", { sessionID: helper.id });
	const seen = seenBy(helper);
	const tool = seen[0] ? `${seen[0]}_canvas_read` : null;
	if (tool) {
		const msg = id("msg");
		const call = id("call");
		const input = { canvas: "home" };
		emit("session.tool.input.started", { sessionID: helper.id, assistantMessageID: msg, id: call, name: tool });
		emit("session.tool.called", { sessionID: helper.id, assistantMessageID: msg, id: call, input, executed: false });
		let decision = "once";
		if (effectOf(helper.permissions, tool) === "ask") {
			const request = id("per");
			const reply = new Promise((resolve) => permissions.set(request, resolve));
			emit("permission.asked", { id: request, sessionID: helper.id, action: tool, resources: ["*"], save: ["*"], metadata: { input }, source: { type: "tool", messageID: msg, id: call } });
			decision = await reply;
			emit("permission.replied", { sessionID: helper.id, requestID: request, reply: decision });
		}
		if (decision === "reject") emit("session.tool.failed", { sessionID: helper.id, assistantMessageID: msg, id: call, error: { type: "permission", message: "rejected" }, executed: false });
		else emit("session.tool.success", { sessionID: helper.id, assistantMessageID: msg, id: call, content: [{ type: "text", text: "read" }], executed: false });
	}
	used(helper, 5, 1);
	end(helper, "succeeded");
	return seen;
}

/** A subagent job's state, as OpenCode tells it. */
function job(helper, parent, status, description) {
	emit("experimental.job.updated", { info: { kind: "subagent", id: helper.id, sessionID: parent.id, status, title: description, time: { started: Date.now() }, childSessionID: helper.id, agent: "General", description } });
}

/** A helper working in the background, as OpenCode's subagent tool runs one, then handing its result to its parent. */
async function backgroundRun(helper, parent, how, description) {
	let cancelled = false;
	jobs.set(helper.id, () => {
		cancelled = true;
		end(helper, "interrupted", { reason: "user" });
		job(helper, parent, "cancelled", description);
		void handResult(helper, parent, "cancelled", "Cancelled.", description);
	});
	helper.running = true;
	helper.runs += 1;
	emit("session.execution.started", { sessionID: helper.id });
	await wait(150);
	if (cancelled) return;
	const msg = id("msg");
	if (how === "fail") {
		emit("session.step.failed", { sessionID: helper.id, assistantMessageID: msg, error: { type: "provider", message: "the helper's model went away" }, files: [] });
		end(helper, "failed", { error: { type: "provider", message: "the helper's model went away" } });
		job(helper, parent, "error", description);
	} else {
		const call = id("call");
		const input = { path: "helper.txt", content: "from the helper" };
		emit("session.tool.input.started", { sessionID: helper.id, assistantMessageID: msg, id: call, name: "write" });
		emit("session.tool.called", { sessionID: helper.id, assistantMessageID: msg, id: call, input, executed: false });
		emit("session.tool.success", { sessionID: helper.id, assistantMessageID: msg, id: call, content: [{ type: "text", text: "Created file successfully: helper.txt" }], executed: false });
		if (how === "slow") while (!cancelled) await wait(50);
		if (cancelled) return;
		say(helper, "Wrote helper.txt.\nAll done.");
		used(helper, 40, 4);
		end(helper, "succeeded");
		job(helper, parent, "completed", description);
	}
	jobs.delete(helper.id);
	await handResult(helper, parent, how === "fail" ? "error" : "completed", how === "fail" ? "the helper's model went away" : "Wrote helper.txt. All done.", description);
}

/** A helper's result handed to its parent: taken into its run when it runs, else it wakes it for a run of its own of 300 ms. */
async function handResult(helper, parent, state, words, description) {
	const inbox = id("msg");
	emit("session.inbox.enqueued", { sessionID: parent.id, inboxID: inbox, item: { type: "synthetic", payload: { text: `<background-result kind="subagent" sessionID="${helper.id}" state="${state}" description="${description}">\n${words}\n</background-result>` } } });
	if (parent.running) return emit("session.inbox.delivered", { sessionID: parent.id, inboxID: inbox });
	// the result wakes the idle session: a run of its own, which no prompt asked for
	parent.running = true;
	parent.runs += 1;
	emit("session.execution.started", { sessionID: parent.id });
	emit("session.inbox.delivered", { sessionID: parent.id, inboxID: inbox });
	await wait(300);
	if (!parent.running) return;
	say(parent, `The helper said: ${words}`);
	used(parent, 15, 2);
	end(parent, "succeeded");
}

/** One tool call of a session's, called and succeeded. */
function toolCall(session, name, input, output) {
	const msg = id("msg");
	const call = id("call");
	emit("session.tool.input.started", { sessionID: session.id, assistantMessageID: msg, id: call, name });
	emit("session.tool.called", { sessionID: session.id, assistantMessageID: msg, id: call, input, executed: false });
	emit("session.tool.success", { sessionID: session.id, assistantMessageID: msg, id: call, content: [{ type: "text", text: output }], executed: false });
}

async function run(session, text, message) {
	session.running = true;
	session.steered = [];
	session.runs += 1;
	emit("session.execution.started", { sessionID: session.id });
	for (const item of session.inbox) emit("session.inbox.delivered", { sessionID: session.id, inboxID: item.id });
	const earlier = session.inbox.map((item) => item.text);
	session.inbox = [];
	await wait(20);
	if (/^helper\b/i.test(text)) {
		const msg = id("msg");
		const call = id("call");
		emit("session.tool.input.started", { sessionID: session.id, assistantMessageID: msg, id: call, name: "subagent" });
		emit("session.tool.called", { sessionID: session.id, assistantMessageID: msg, id: call, input: { agent: "general", description: "look around" }, executed: false });
		const helper = makeSession({ parentID: session.id });
		// the helper starts at once, as OpenCode's does, before anyone could change its rules
		const seen = await helperRun(helper);
		emit("session.tool.success", { sessionID: session.id, assistantMessageID: msg, id: call, content: [{ type: "text", text: `helper ${helper.id} done` }], executed: false });
		say(session, `helper tools: ${seen.join(",")}`);
		used(session, 30, 3);
		return end(session, "succeeded");
	}
	if (/^background\b/i.test(text)) {
		const how = /\bslow\b/i.test(text) ? "slow" : /\bfail\b/i.test(text) ? "fail" : "fine";
		const description = "Write helper.txt";
		const msg = id("msg");
		const call = id("call");
		emit("session.tool.input.started", { sessionID: session.id, assistantMessageID: msg, id: call, name: "subagent" });
		emit("session.tool.called", { sessionID: session.id, assistantMessageID: msg, id: call, input: { agent: "general", description, prompt: "Write helper.txt, then say so." }, executed: false });
		const helper = makeSession({ parentID: session.id });
		job(helper, session, "running", description);
		emit("session.tool.success", { sessionID: session.id, assistantMessageID: msg, id: call, content: [{ type: "text", text: `The subagent is working in the background (sessionID: ${helper.id}).` }], executed: false });
		void backgroundRun(helper, session, how, description);
		say(session, "Started a helper.");
		used(session, 25, 3);
		if (/\bbusy\b/i.test(text)) await wait(400);
		return end(session, "succeeded");
	}
	if (/^lag\b/i.test(text)) {
		say(session, "Quick.");
		used(session, 10, 1);
		// idle from here on for whatever is sent to it; the end is told late
		session.running = false;
		await wait(400);
		session.running = true;
		return end(session, "succeeded");
	}
	if (/^stream\b/i.test(text)) {
		const words = "One two three four five six seven eight nine ten ".repeat(4).trim();
		const msg = id("msg");
		emit("session.text.started", { sessionID: session.id, assistantMessageID: msg, ordinal: 0 });
		for (const piece of words.match(/\S+\s*/g)) {
			emit("session.text.delta", { sessionID: session.id, assistantMessageID: msg, ordinal: 0, delta: piece });
			await wait(10);
		}
		emit("session.text.ended", { sessionID: session.id, assistantMessageID: msg, ordinal: 0, text: words });
		used(session, 10, 40);
		return end(session, "succeeded");
	}
	if (/^todo\b/i.test(text)) {
		toolCall(session, "todowrite", { todos: [{ content: "Read the brief", status: "in_progress" }, { content: "Draw the card", status: "pending" }, { content: "Ask about colours", status: "pending" }] }, "3 todos");
		toolCall(session, "todowrite", { todos: [{ content: "Read the brief", status: "completed" }, { content: "Draw the card", status: "completed" }, { content: "Ask about colours", status: "cancelled" }] }, "2/3 completed");
		say(session, "Listed and done.");
		used(session, 10, 2);
		return end(session, "succeeded");
	}
	if (/^edit\b/i.test(text)) {
		const file = join(session.directory, "edit.txt");
		const git = !/\bnogit\b/i.test(text);
		if (git) session.writes.push({ message, file, before: existsSync(file) ? readFileSync(file, "utf8") : null });
		writeFileSync(file, text);
		toolCall(session, "write", { path: "edit.txt", content: text }, "Wrote file successfully.");
		emit("session.step.ended", { sessionID: session.id, assistantMessageID: id("msg"), finish: "tool-calls", tokens: session.tokens, cost: 0, ...(git ? { snapshot: id("snap"), files: ["edit.txt"] } : {}) });
		say(session, "Edited.");
		used(session, 10, 2);
		return end(session, "succeeded");
	}
	if (/^picture\b/i.test(text)) {
		say(session, `files: ${(session.files ?? []).map((file) => `${file.name} (${String(file.uri).split(";")[0]})`).join(", ")}`);
		used(session, 10, 2);
		return end(session, "succeeded");
	}
	if (/^limited\b/i.test(text)) {
		const meter = (percent, limited) => ({ percent, limited, resetsAt: 1900000000000 });
		limits = { workspace: { id: "wrk_1", usageURL: "https://opencode.ai/usage" }, go: { rolling: meter(100, true), weekly: meter(40, false), monthly: meter(10, false) }, budgets: [] };
		const error = { type: "provider", message: "You have used up your OpenCode Go allowance for now" };
		emit("session.step.failed", { sessionID: session.id, assistantMessageID: id("msg"), error, files: [] });
		return end(session, "failed", { error });
	}
	const escape = /^escape\s+(\S+)/i.exec(text);
	if (escape) {
		let said;
		try {
			writeFileSync(escape[1], "out");
			said = "wrote";
		} catch (error) {
			said = `refused (${error.code})`;
		}
		say(session, said);
		used(session, 10, 2);
		return end(session, "succeeded");
	}
	if (/^fail\b/i.test(text)) {
		const msg = id("msg");
		emit("session.step.failed", { sessionID: session.id, assistantMessageID: msg, error: { type: "provider", message: "the model went away" }, files: ["broken.txt"] });
		return end(session, "failed", { error: { type: "provider", message: "the model went away" } });
	}
	if (/^ask\b/i.test(text)) {
		const msg = id("msg");
		const call = id("call");
		const input = { path: "notes.txt", content: "hello" };
		emit("session.tool.input.started", { sessionID: session.id, assistantMessageID: msg, id: call, name: "write" });
		emit("session.tool.called", { sessionID: session.id, assistantMessageID: msg, id: call, input, executed: false });
		const request = id("per");
		const reply = new Promise((resolve) => permissions.set(request, resolve));
		emit("permission.asked", { id: request, sessionID: session.id, action: "edit", resources: ["notes.txt"], save: ["*"], metadata: {}, source: { type: "tool", messageID: msg, id: call } });
		const decision = await reply;
		if (!session.running) return;
		emit("permission.replied", { sessionID: session.id, requestID: request, reply: decision });
		if (decision === "reject") {
			emit("session.tool.failed", { sessionID: session.id, assistantMessageID: msg, id: call, error: { type: "permission", message: "The user rejected permission to use this tool" }, executed: false });
			say(session, "I did not write it.");
		} else {
			emit("session.tool.success", { sessionID: session.id, assistantMessageID: msg, id: call, content: [{ type: "text", text: "Created file successfully: notes.txt" }], executed: false });
			emit("session.step.ended", { sessionID: session.id, assistantMessageID: msg, finish: "tool-calls", cost: 0, tokens: session.tokens, files: ["notes.txt"] });
			say(session, "Wrote notes.txt.");
		}
		used(session, 100, 10);
		return end(session, "succeeded");
	}
	if (/^question\b/i.test(text)) {
		const msg = id("msg");
		const call = id("call");
		emit("session.tool.input.started", { sessionID: session.id, assistantMessageID: msg, id: call, name: "question" });
		emit("session.tool.called", { sessionID: session.id, assistantMessageID: msg, id: call, input: { questions: [{ question: "Red or blue?" }] }, executed: false });
		const form = { id: id("frm"), sessionID: session.id, title: "Questions", metadata: { kind: "question" }, fields: [{ key: "q0", title: "Colour", description: "Red or blue?", type: "string", options: [{ value: "red", label: "Red" }, { value: "blue", label: "Blue" }] }] };
		const answered = new Promise((resolve) => forms.set(form.id, resolve));
		emit("form.created", { form });
		const answer = await answered;
		if (!session.running) return;
		emit("form.replied", { id: form.id, sessionID: session.id, answer });
		emit("session.tool.success", { sessionID: session.id, assistantMessageID: msg, id: call, content: [{ type: "text", text: `answered ${answer.q0}` }], executed: false });
		say(session, `You chose ${answer.q0}.`);
		used(session, 50, 5);
		return end(session, "succeeded");
	}
	if (/^tools\b/i.test(text)) {
		say(session, `tools: ${seenBy(session).join(",")}`);
		used(session, 10, 2);
		return end(session, "succeeded");
	}
	if (/^slow until go\b/i.test(text)) {
		say(session, "Working on it.");
		session.holding = true;
		while (session.running && session.holding) await wait(20);
		session.holding = false;
		// interrupted: what waits stays in the inbox for the next run
		if (!session.running) return;
		const read = session.inbox.splice(0);
		for (const item of read) emit("session.inbox.delivered", { sessionID: session.id, inboxID: item.id });
		say(session, `Steered: ${read.map((item) => item.text).join("; ")}`);
		used(session, 10, 2);
		return end(session, "succeeded");
	}
	if (/^slow\b/i.test(text)) {
		say(session, "Working on it.");
		// until it is interrupted, taking what is steered into it
		while (session.running) await wait(50);
		return;
	}
	say(session, `You said: ${text}${earlier.length ? ` (kept for this turn: ${earlier.join("; ")})` : ""}`);
	used(session, 20, 4);
	end(session, "succeeded");
}

function body(req) {
	return new Promise((resolve) => {
		let text = "";
		req.on("data", (chunk) => (text += chunk));
		req.on("end", () => {
			try {
				resolve(text ? JSON.parse(text) : {});
			} catch {
				resolve({});
			}
		});
	});
}

function json(res, status, value) {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(value === undefined ? "" : JSON.stringify(value));
}

const MODELS = [
	{ id: "free-one", modelID: "free-one", providerID: "opencode", type: "chat", name: "Free One", limit: { context: 200000, output: 32000 }, variants: [{ id: "low" }, { id: "high" }] },
	{ id: "pro", modelID: "pro", providerID: "deepseek", type: "chat", name: "DeepSeek Pro", limit: { context: 1000000, output: 64000 }, variants: [] },
	{ id: "embed", modelID: "embed", providerID: "opencode", type: "embedding", name: "Embedder" },
];

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, "http://stand-in");
	const path = url.pathname;
	if (path === "/stand-in/state") {
		return json(res, 200, {
			pid: process.pid,
			config,
			password: !!password,
			db: process.env.OPENCODE_DB ?? null,
			sent,
			mcp: Object.fromEntries([...mcp].map(([folder, servers]) => [folder, Object.fromEntries(servers)])),
			sessions: [...sessions.values()].map(({ id, parentID, permissions, model, directory, instructions, runs, inbox }) => ({ id, parentID, permissions, model, directory, instructions, runs, inbox: inbox.map((item) => item.text) })),
		});
	}
	if (req.headers.authorization !== want) return json(res, 401, { _tag: "UnauthorizedError", message: "Authentication required" });
	if (req.method === "GET" && path === "/api/event") {
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
		res.write(`data: ${JSON.stringify({ id: id("evt"), type: "server.connected", data: {} })}\n\n`);
		clients.add(res);
		req.on("close", () => clients.delete(res));
		return;
	}
	if (req.method === "GET" && path === "/api/model") return json(res, 200, { data: MODELS });
	if (req.method === "GET" && path === "/api/model/default") return json(res, 200, { data: MODELS[0] });
	if (req.method === "GET" && path === "/api/command") return json(res, 200, { data: [{ name: "review" }] });
	if (req.method === "GET" && path === "/api/experimental/usage/limits") return json(res, 200, { location: { directory: url.searchParams.get("location[directory]") ?? process.cwd() }, data: limits });
	const folder = url.searchParams.get("location[directory]") ?? process.cwd();
	if (req.method === "GET" && path === "/api/skill") {
		const own = (config.skills ?? []).map((dir) => ({ id: dir.split("/").at(-1), name: dir.split("/").at(-1), path: `${dir}/SKILL.md` }));
		return json(res, 200, { data: [{ id: "opencode", path: "skill://opencode/SKILL.md" }, ...own, { id: "persons-own", path: "/home/someone/.claude/skills/persons-own/SKILL.md" }] });
	}
	if (req.method === "GET" && path === "/api/mcp") return json(res, 200, { location: { directory: folder }, data: [...(mcp.get(folder) ?? new Map()).keys()].map((name) => ({ name, status: { status: "connected" } })) });
	const added = /^\/api\/experimental\/mcp\/([^/]+)$/.exec(path);
	if (added && req.method === "PUT") {
		const asked = await body(req);
		if (!asked.config?.type) return json(res, 400, { _tag: "InvalidRequestError", message: "config is required" });
		if (!mcp.has(folder)) mcp.set(folder, new Map());
		mcp.get(folder).set(decodeURIComponent(added[1]), asked.config);
		res.writeHead(204);
		return res.end();
	}
	if (added && req.method === "DELETE") {
		if (!mcp.get(folder)?.delete(decodeURIComponent(added[1]))) return json(res, 404, { _tag: "McpServerNotFoundError", message: `MCP server not found: ${added[1]}` });
		res.writeHead(204);
		return res.end();
	}
	if (req.method === "POST" && path === "/api/session") {
		const asked = await body(req);
		const session = makeSession({ directory: asked.location?.directory, permissions: asked.permissions ?? (asked.parentID ? undefined : []), model: asked.model, parentID: asked.parentID });
		return json(res, 200, { data: { id: session.id, cost: 0, tokens: session.tokens, permissions: session.permissions } });
	}
	const cancelled = /^\/api\/experimental\/job\/([^/]+)\/cancel$/.exec(path);
	if (cancelled && req.method === "POST") {
		sent.push({ kind: "cancel", job: cancelled[1] });
		const cancel = jobs.get(cancelled[1]);
		if (!cancel) return json(res, 404, { _tag: "JobNotFoundError", message: `Job not found: ${cancelled[1]}` });
		jobs.delete(cancelled[1]);
		cancel();
		return json(res, 200, { data: true });
	}
	const found = /^\/api\/(?:experimental\/)?session\/([^/]+)(\/.*)?$/.exec(path);
	const session = found && sessions.get(found[1]);
	if (found && !session) return json(res, 404, { _tag: "SessionNotFoundError", message: `Session not found: ${found[1]}` });
	if (session) {
		const rest = found[2] ?? "";
		if (req.method === "GET" && rest === "") return json(res, 200, { data: { id: session.id, cost: session.cost, tokens: session.tokens, permissions: session.permissions } });
		if (req.method === "PATCH" && rest === "") {
			const asked = await body(req);
			if (asked.permissions) session.permissions = asked.permissions;
			return json(res, 200, { data: { id: session.id } });
		}
		const entry = /^\/instructions\/entries(?:\/([a-z0-9][a-z0-9._-]*))?$/.exec(rest);
		if (entry && req.method === "GET" && !entry[1]) return json(res, 200, { data: Object.entries(session.instructions).map(([key, value]) => ({ key, value })) });
		if (entry && req.method === "PUT" && entry[1]) {
			session.instructions[entry[1]] = (await body(req)).value;
			res.writeHead(204);
			return res.end();
		}
		if (req.method === "POST" && rest === "/model") {
			session.model = (await body(req)).model;
			return json(res, 200, { data: { id: session.id } });
		}
		if (req.method === "POST" && (rest === "/prompt" || rest === "/command")) {
			const asked = await body(req);
			const text = rest === "/command" ? `/${asked.name} ${asked.text ?? ""}`.trim() : String(asked.text ?? "");
			const msg = id("msg");
			sent.push({ session: session.id, kind: rest.slice(1), text, delivery: asked.delivery ?? null, ...(asked.resume === false ? { resume: false } : {}), ...(asked.files ? { files: asked.files.map((file) => ({ name: file.name, uri: String(file.uri).slice(0, 30) })) } : {}) });
			if (session.running && session.holding) {
				// a step is running: the words wait for its end
				session.inbox.push({ id: msg, text });
				emit("session.inbox.enqueued", { sessionID: session.id, inboxID: msg, item: { type: "user", payload: { text }, delivery: asked.delivery ?? "steer" } });
				if (/^go\b/i.test(text)) session.holding = false;
			} else if (session.running) {
				session.steered.push(text);
				emit("session.inbox.delivered", { sessionID: session.id, inboxID: msg });
			} else if (asked.resume === false) {
				// kept for the session's next run, which this does not start
				session.inbox.push({ id: msg, text });
				emit("session.inbox.enqueued", { sessionID: session.id, inboxID: msg });
			} else {
				session.files = asked.files ?? [];
				void run(session, text, msg);
			}
			return json(res, 200, { data: { id: msg, sessionID: session.id, type: "user", payload: { text }, delivery: asked.delivery ?? "steer" } });
		}
		if (req.method === "GET" && rest === "/inbox") return json(res, 200, { data: session.inbox.map((item) => ({ id: item.id, sessionID: session.id, type: "user", payload: { text: item.text }, delivery: "steer" })) });
		const waiting = /^\/inbox\/([^/]+)$/.exec(rest);
		if (waiting && req.method === "DELETE") {
			// as OpenCode: the same answer whether it was cancelled or no longer there; the event says which
			const found = session.inbox.findIndex((item) => item.id === waiting[1]);
			if (found >= 0) {
				session.inbox.splice(found, 1);
				emit("session.inbox.cancelled", { sessionID: session.id, inboxID: waiting[1] });
			}
			res.writeHead(204);
			return res.end();
		}
		if (req.method === "POST" && rest === "/compact") {
			sent.push({ session: session.id, kind: "compact" });
			setTimeout(() => {
				emit("session.compaction.started", { sessionID: session.id });
				emit("session.compaction.ended", { sessionID: session.id, reason: "manual", text: "summary" });
			}, 20);
			return json(res, 200, { data: { id: id("msg"), sessionID: session.id, type: "compaction" } });
		}
		if (req.method === "POST" && rest === "/interrupt") {
			const was = session.running;
			sent.push({ session: session.id, kind: "interrupt" });
			for (const [request, resolve] of permissions) {
				permissions.delete(request);
				resolve("reject");
			}
			end(session, "interrupted", { reason: "user" });
			return json(res, 200, { interrupted: was });
		}
		const replied = /^\/permission\/([^/]+)\/reply$/.exec(rest);
		if (req.method === "POST" && replied) {
			const resolve = permissions.get(replied[1]);
			if (!resolve) return json(res, 404, { _tag: "PermissionNotFoundError", message: "no such request" });
			permissions.delete(replied[1]);
			resolve((await body(req)).decision);
			res.writeHead(204);
			return res.end();
		}
		const answered = /^\/form\/([^/]+)\/reply$/.exec(rest);
		if (req.method === "POST" && answered) {
			const resolve = forms.get(answered[1]);
			if (!resolve) return json(res, 404, { _tag: "FormNotFoundError", message: "no such form" });
			forms.delete(answered[1]);
			resolve((await body(req)).answer);
			res.writeHead(204);
			return res.end();
		}
		if (req.method === "POST" && rest === "/fork") {
			const asked = await body(req);
			// the copy keeps the totals here, as a server might, though OpenCode 2.5.1 starts a copy's at nothing
			const copy = { ...session, id: id("ses"), parentID: null, instructions: { ...session.instructions }, writes: [...session.writes], running: false, steered: [], inbox: [], runs: 0, tokens: structuredClone(session.tokens), forkedBefore: asked.before ?? null };
			sessions.set(copy.id, copy);
			sent.push({ session: session.id, kind: "fork", before: asked.before ?? null, made: copy.id });
			return json(res, 200, { data: { id: copy.id, cost: copy.cost, tokens: copy.tokens, permissions: copy.permissions } });
		}
		// nothing is measured until the session's first step has run, as in OpenCode
		if (req.method === "GET" && rest === "/context/usage") {
			const deck = [...(mcp.get(session.directory) ?? new Map()).keys()].find((name) => name.startsWith("zimmo_")) ?? "zimmo";
			const buckets = [
				{ id: "chat", tokens: 300, count: 2, items: [{ id: "m1", label: "hello there", tokens: 300, chars: 1000 }] },
				{ id: "baseline", tokens: 600, count: 2, items: [{ id: "s0", label: "Model system prompt", tokens: 500, chars: 2000 }, { id: "s1", label: "date", tokens: 100, chars: 30 }] },
				{ id: "mcp", tokens: 300, count: 1, items: [{ id: "t1", label: `${deck}_canvas_read`, tokens: 300, chars: 900 }] },
				{ id: "notices", tokens: 0, count: 0, items: [] },
			];
			return json(res, 200, { data: { sessionID: session.id, estimatedTotal: 1234, buckets, window: { measured: session.steps ? 1200 : 0, limit: 200000, reserve: 30000, lastOutput: 4, lastReasoning: 0, model: session.model ? { providerID: session.model.providerID, id: session.model.id } : undefined } } });
		}
		if (req.method === "POST" && rest === "/revert/stage") {
			const asked = await body(req);
			sent.push({ session: session.id, kind: "revert", messageID: asked.messageID, files: asked.files ?? null });
			const at = session.writes.findIndex((one) => one.message === asked.messageID);
			const undone = at < 0 ? [] : session.writes.slice(at);
			if (asked.files) {
				// the newest change first, so each file ends as it was before the message
				for (const one of [...undone].reverse()) {
					if (one.before === null) rmSync(one.file, { force: true });
					else writeFileSync(one.file, one.before);
				}
			}
			session.staged = asked.messageID;
			const files = [...new Set(undone.map((one) => one.file))].map((file) => ({ file, patch: "", additions: 1, deletions: 1, status: "modified" }));
			return json(res, 200, { data: { messageID: asked.messageID, files } });
		}
		if (req.method === "POST" && rest === "/revert/commit") {
			sent.push({ session: session.id, kind: "revert.commit" });
			const at = session.writes.findIndex((one) => one.message === session.staged);
			if (at >= 0) session.writes = session.writes.slice(0, at);
			res.writeHead(204);
			return res.end();
		}
		if (req.method === "DELETE" && rest === "/revert") {
			sent.push({ session: session.id, kind: "revert.clear" });
			session.staged = null;
			res.writeHead(204);
			return res.end();
		}
		if (req.method === "DELETE" && rest === "") {
			sessions.delete(session.id);
			return json(res, 200, { data: true });
		}
	}
	json(res, 404, { _tag: "NotFound", message: `no route ${req.method} ${path}` });
});

const port = Number(process.argv[process.argv.indexOf("--port") + 1] || 0);
server.listen(port, "127.0.0.1", () => {
	const url = `http://127.0.0.1:${server.address().port}`;
	// where a check finds it, to read what it was sent
	if (process.env.STAND_IN_URL_FILE) writeFileSync(process.env.STAND_IN_URL_FILE, url);
	process.stdout.write(`server listening on ${url}\n`);
});
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));
