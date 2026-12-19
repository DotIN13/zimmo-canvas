// A stand-in for `codex app-server` (codex-cli 0.177), for the Codex adapter's checks: the same
// JSON-RPC lines on stdio, in the shapes the real one sends, with no model behind it. A turn's words
// choose what happens:
//
//   ask …    a shell command that waits for approval; accepted it runs, declined it does not. With the turn's
//            approvalsReviewer "auto_review" Codex's Auto review decides in the person's place, and nobody is
//            asked: it lets the command run, unless the words say "risky", which it stops
//   askonce …  the same, with Codex allowing only accept or cancel (availableDecisions)
//   helper … a helper thread asks the person a question, then takes it back itself
//   spawn …  starts a helper (a thread of its own) and ends the turn; the helper asks to run a
//            command, runs it, edits a file, says what it found and ends; with "wake" in the words,
//            Codex then begins a turn on the parent by itself with the helper's result; with "v2", as
//            Codex's second multi-agent runtime tells it (checked against 0.177.4): no thread/started and
//            no spawn item, only subAgentActivity items on the parent, the last one after its turn ended
//   spawnlong …  starts a helper that works until its thread's turn is interrupted
//   stubborn …  works until interrupted, then goes on 0.8 s more before it ends (outliving a stop)
//   reject … turn/start itself is refused, after a moment
//   slow …   works until it is interrupted (a steer is said back meanwhile)
//   edit …   a file change that adds cards/a/index.html
//   mcp …    a call of the deck's canvas_read tool
//   fail …   OpenAI refuses the key
//   who …    says the deck's tools key its thread was started with (the zimmo server's Authorization)
//   plan …   tells a three-step plan as it goes (turn/plan/updated), then says it is done
//   planitem …  a plan written out as a plan item (plan mode's proposal), in Markdown
//   stream … writes "one two … thirty" as 30 deltas 2 ms apart, then the whole message
//   compactauto …  Codex compacts by itself in the middle of the turn, then says it went on
//   live …   works until interrupted, saying back each change of model or thinking level it takes
//   lone …   asks the person a question in a request that names no thread, and says the answer back
//   else     says the words back
//
// Like the real one it runs many threads at once, each with its own turns, tokens and config; a
// thread says it is active while a turn runs and idle after (thread/status/changed), and refuses a
// second turn while one runs. A resumed thread already has tokens from its history, and a rewound
// one's total goes back to nothing. Each finished turn adds $0.025 to its thread's cost
// (account/usage/read). /compact runs as a turn of its own that Codex names when it starts; /review
// as an inner turn under the one review/start names, telling its items and its end under that one
// (as 0.177.4 does, checked against the real app-server), whose findings come when it leaves review
// mode and again as a message. turn/settings/update needs the `step_model_switching` feature in the
// thread's config, as the real one does.
//
//   CODEX_STANDIN_LOG   a file every request is written to, one JSON line each, for the checks to read
//   CODEX_STANDIN_PIDS  a file this process's id is added to when it starts, for the checks to count them
//   CODEX_STANDIN_SIGNED_OUT   answer account/read as a server with no Codex login

import { appendFileSync } from "node:fs";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

/** One of ZimmoCanvas's own skills, at its real path: Codex lists its extra root as scope "user". */
const OWN_SKILL = fileURLToPath(new URL("../../../plugin/skills/drawing/SKILL.md", import.meta.url));

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => send({ method, params });
const log = (message) => process.env.CODEX_STANDIN_LOG && appendFileSync(process.env.CODEX_STANDIN_LOG, `${JSON.stringify(message)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
if (process.env.CODEX_STANDIN_PIDS) appendFileSync(process.env.CODEX_STANDIN_PIDS, `${process.pid}\n`);

let threads = 0;
let turns = 0;
let requests = 0;
/** Each thread's token total so far. */
const totals = new Map();
/** Each thread's running turn: its id, whether it was interrupted, and what wakes it. */
const current = new Map();
/** Each thread's config, as it was started or resumed with. */
const configs = new Map();
/** Requests sent to the client, waiting for its answer, by id. */
const waiting = new Map();
/** Each thread's cost so far, in micro-dollars. */
const costs = new Map();
/** The context a turn's figures say is used, by thread, so a compaction can shrink it. */
const contexts = new Map();

/** A thread's token figures: its total grown by `add`, and the window now holding `used`. */
function tokens(threadId, turnId, add, used) {
	const total = (totals.get(threadId) ?? 0) + add;
	totals.set(threadId, total);
	contexts.set(threadId, used);
	notify("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { total: { totalTokens: total, inputTokens: Math.max(0, total - 20), cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0 }, last: { totalTokens: used, inputTokens: Math.max(0, used - 20), cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0 }, modelContextWindow: 258400 } });
}

/** /compact: a turn of its own with the compaction item, the window smaller after it. */
async function compact(threadId) {
	const turnId = `turn${++turns}`;
	const run = { id: turnId, threadId, interrupted: false, wake: () => undefined };
	current.set(threadId, run);
	notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } });
	notify("turn/started", { threadId, turn: { id: turnId, rootTurnId: turnId, status: "inProgress", items: [] } });
	item("started", threadId, turnId, { type: "contextCompaction", id: `k${turnId}` });
	await sleep(5);
	item("completed", threadId, turnId, { type: "contextCompaction", id: `k${turnId}` });
	tokens(threadId, turnId, 0, 900);
	current.delete(threadId);
	notify("turn/completed", { threadId, turn: { id: turnId, status: "completed", error: null, items: [], durationMs: 5 } });
	notify("thread/status/changed", { threadId, status: { type: "idle" } });
}

/** /review: an inner turn under `root`, its items and end told under the root, its findings twice. */
async function review(threadId, root, target) {
	item("started", threadId, root, { type: "enteredReviewMode", id: `er${root}`, review: "current changes" });
	item("completed", threadId, root, { type: "enteredReviewMode", id: `er${root}`, review: "current changes" });
	const inner = `turn${++turns}`;
	const run = { id: inner, threadId, interrupted: false, wake: () => undefined };
	current.set(threadId, run);
	notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } });
	notify("turn/started", { threadId, turn: { id: inner, rootTurnId: root, status: "inProgress", items: [] } });
	if (target?.type === "custom" && /\bslow\b/.test(target.instructions)) await untilInterrupted(run);
	await sleep(5);
	let status = "completed";
	if (run.interrupted) status = "interrupted";
	else {
		// the reviewer's own words stream, but the findings are told when it leaves review mode
		notify("item/agentMessage/delta", { threadId, turnId: root, itemId: "rv-raw", delta: "{\"findings\":" });
		const findings = target?.type === "custom" ? `Looked at: ${target.instructions}` : "1. [P1] cards/a/index.html: the button has no label.";
		item("completed", threadId, root, { type: "exitedReviewMode", id: `xr${root}`, review: findings });
		item("completed", threadId, root, { type: "agentMessage", id: `rm${root}`, text: findings });
		tokens(threadId, root, 80, 80);
		costs.set(threadId, (costs.get(threadId) ?? 0) + 25000);
	}
	current.delete(threadId);
	notify("turn/completed", { threadId, turn: { id: root, status, error: null, items: [], durationMs: 5 } });
	notify("thread/status/changed", { threadId, status: { type: "idle" } });
}

function thread(id, config) {
	configs.set(id, config ?? {});
	return { thread: { id, sessionId: id, turns: [], status: { type: "idle" } }, model: "gpt-stand", modelProvider: config?.model_provider ?? "openai", reasoningEffort: null, approvalPolicy: "on-request", activePermissionProfile: config?.default_permissions && !process.env.CODEX_STANDIN_OWN_SANDBOX ? { id: config.default_permissions, extends: null } : null };
}

/** Asks the client something and waits; an interrupt answers it with null after telling the client it was resolved. */
function request(threadId, method, params) {
	const id = `s${++requests}`;
	send({ id, method, params: threadId ? { ...params, threadId } : params });
	return new Promise((resolve) => waiting.set(id, { resolve, threadId }));
}

function item(phase, threadId, turnId, body) {
	notify(`item/${phase}`, { item: body, threadId, turnId, ...(phase === "started" ? { startedAtMs: Date.now() } : { completedAtMs: Date.now() }) });
}

/** Waits until a run is interrupted. */
async function untilInterrupted(run) {
	while (!run.interrupted) await new Promise((resolve) => ((run.wake = resolve), setTimeout(resolve, 50)));
}

/** The parent's spawn_agent call, as the real one tells it: started with no receiver yet, completed with the new thread. */
function spawnItems(threadId, turnId, helper, prompt) {
	const call = { type: "collabAgentToolCall", id: `spawn-${helper}`, tool: "spawnAgent", status: "inProgress", senderThreadId: threadId, receiverThreadIds: [], prompt, model: null, reasoningEffort: null, agentsStates: {} };
	item("started", threadId, turnId, call);
	return () => item("completed", threadId, turnId, { ...call, status: "completed", receiverThreadIds: [helper], agentsStates: { [helper]: { status: "pendingInit", message: null } } });
}

/** A helper's thread starting, as Codex tells it: a thread whose parent is the agent's. */
function helperThread(threadId, helper) {
	notify("thread/started", { thread: { id: helper, sessionId: threadId, parentThreadId: threadId, agentNickname: "Ramanujan", agentRole: "explorer", turns: [], status: { type: "idle" } } });
}

/** A helper's work in its own thread: asks to run a command, runs it, edits a file, says what it found; then, with `wake`, the parent goes on by itself. */
async function helperWork(threadId, helper, wake, v2, parentTurn) {
	const turnId = `turn${++turns}`;
	const run = { id: turnId, threadId: helper, interrupted: false, wake: () => undefined };
	current.set(helper, run);
	notify("thread/status/changed", { threadId: helper, status: { type: "active", activeFlags: [] } });
	notify("turn/started", { threadId: helper, turn: { id: turnId, status: "inProgress", items: [] } });
	const command = { type: "commandExecution", id: "hcmd", command: "/bin/zsh -lc 'ls cards'", cwd: "/deck", status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null };
	item("started", helper, turnId, command);
	const answer = await request(helper, "item/commandExecution/requestApproval", { kind: "command", turnId, itemId: "hcmd", startedAtMs: Date.now(), command: command.command, cwd: "/deck" });
	const accepted = answer?.decision === "accept" || answer?.decision === "acceptForSession";
	item("completed", helper, turnId, { ...command, status: accepted ? "completed" : "declined", aggregatedOutput: accepted ? "a\nb\nc\n" : "", exitCode: accepted ? 0 : null });
	const change = { type: "fileChange", id: "hp1", changes: [{ path: "cards/count/index.html", kind: { type: "add" }, diff: "+3" }], status: "inProgress" };
	item("started", helper, turnId, change);
	item("completed", helper, turnId, { ...change, status: "completed" });
	item("completed", helper, turnId, { type: "agentMessage", id: "hm1", text: "Found 3 cards.\nThey are a, b and c." });
	// the second runtime tells the parent, under the turn that spawned the helper, before the helper's turn ends
	if (v2) item("started", threadId, parentTurn, { type: "subAgentActivity", id: `subagent-completed-${turnId}`, kind: "completed", agentPath: "/root/counter", agentThreadId: helper, model: null, reasoningEffort: null });
	current.delete(helper);
	notify("turn/completed", { threadId: helper, turn: { id: turnId, status: run.interrupted ? "interrupted" : "completed", error: null, items: [], durationMs: 40 } });
	notify("thread/status/changed", { threadId: helper, status: { type: "idle" } });
	if (!wake) return;
	// the helper's result wakes the parent: Codex begins a turn on it by itself
	await sleep(20);
	const own = `turn${++turns}`;
	current.set(threadId, { id: own, threadId, interrupted: false, wake: () => undefined });
	notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } });
	notify("turn/started", { threadId, turn: { id: own, status: "inProgress", items: [] } });
	item("completed", threadId, own, { type: "agentMessage", id: "m-own", text: "The helper found 3 cards." });
	notify("thread/tokenUsage/updated", { threadId, turnId: own, tokenUsage: { total: { totalTokens: (totals.get(threadId) ?? 0) + 50, inputTokens: 40, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 0 }, last: { totalTokens: 50, inputTokens: 40, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 0 }, modelContextWindow: 258400 } });
	totals.set(threadId, (totals.get(threadId) ?? 0) + 50);
	current.delete(threadId);
	notify("turn/completed", { threadId, turn: { id: own, status: "completed", error: null, items: [], durationMs: 20 } });
	notify("thread/status/changed", { threadId, status: { type: "idle" } });
}

/** A helper that works until its thread's turn is interrupted. */
async function helperLong(helper) {
	const turnId = `turn${++turns}`;
	const run = { id: turnId, threadId: helper, interrupted: false, wake: () => undefined };
	current.set(helper, run);
	notify("turn/started", { threadId: helper, turn: { id: turnId, status: "inProgress", items: [] } });
	item("completed", helper, turnId, { type: "agentMessage", id: "hl1", text: "Still looking." });
	await untilInterrupted(run);
	current.delete(helper);
	notify("turn/completed", { threadId: helper, turn: { id: turnId, status: "interrupted", error: null, items: [], durationMs: 40 } });
}

/** Codex's Auto review decides on a command in the person's place, told as the real one tells it: a risky one is stopped. */
function autoReview(threadId, turnId, command, risky) {
	const review = { threadId, turnId, startedAtMs: Date.now(), reviewId: `rev${++requests}`, targetItemId: command.id, action: { type: "command", source: "shell", command: command.command, cwd: command.cwd } };
	notify("item/autoApprovalReview/started", { ...review, review: { status: "inProgress", riskLevel: null, userAuthorization: null, rationale: null } });
	notify("item/autoApprovalReview/completed", {
		...review,
		completedAtMs: Date.now(),
		decisionSource: "agent",
		review: { status: risky ? "denied" : "approved", riskLevel: risky ? "high" : "low", userAuthorization: null, rationale: risky ? "It would delete files outside the project." : "A routine step inside the project." },
	});
	return { decision: risky ? "decline" : "accept" };
}

async function play(threadId, turnId, text, reviewer) {
	const run = { id: turnId, threadId, interrupted: false, wake: () => undefined };
	current.set(threadId, run);
	notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: [] } });
	notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress", items: [] } });
	await sleep(5);
	const words = text.trim();
	let status = "completed";
	let error = null;
	if (/^ask(once)?\b/i.test(words)) {
		const command = { type: "commandExecution", id: "cmd1", command: "/bin/zsh -lc 'touch made.txt'", cwd: "/deck", status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null };
		item("started", threadId, turnId, command);
		const available = /^askonce\b/i.test(words) ? { availableDecisions: ["accept", "cancel"] } : {};
		const answer = reviewer === "auto_review" ? autoReview(threadId, turnId, command, /risky/i.test(words)) : await request(threadId, "item/commandExecution/requestApproval", { kind: "command", threadId, turnId, itemId: "cmd1", startedAtMs: Date.now(), command: command.command, cwd: "/deck", ...available });
		if (available.availableDecisions) item("completed", threadId, turnId, { type: "agentMessage", id: "m0", text: `Decision: ${answer?.decision}` });
		const accepted = answer?.decision === "accept" || answer?.decision === "acceptForSession";
		item("completed", threadId, turnId, { ...command, status: accepted ? "completed" : "declined", aggregatedOutput: accepted ? "ok\n" : "", exitCode: accepted ? 0 : null });
		if (run.interrupted) status = "interrupted";
		else item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: accepted ? "Ran it." : "Skipped it." });
	} else if (/^helper\b/i.test(words)) {
		const helper = `${threadId}-helper`;
		notify("thread/started", { thread: { id: helper, sessionId: helper, parentThreadId: threadId, turns: [], status: { type: "idle" } } });
		const id = `s${++requests}`;
		send({ id, method: "item/tool/requestUserInput", params: { threadId: helper, turnId: "helper-turn", itemId: "hq", questions: [{ id: "q", header: "", question: "Helper asks?", options: [{ label: "Yes" }] }] } });
		await sleep(150);
		// the helper finished without the answer: Codex takes the question back
		notify("serverRequest/resolved", { threadId: helper, requestId: id });
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: "The helper gave up." });
	} else if (/^spawn(long)?\b/i.test(words)) {
		const helper = `${threadId}-h${turns}`;
		const long = /^spawnlong\b/i.test(words);
		const v2 = /\bv2\b/i.test(words);
		if (!v2) {
			const spawned = spawnItems(threadId, turnId, helper, long ? "Watch the build" : "Count the cards on the home canvas");
			helperThread(threadId, helper);
			spawned();
		}
		item("completed", threadId, turnId, { type: "subAgentActivity", id: `act-${helper}`, kind: "started", agentPath: v2 ? "/root/counter" : "/root/ramanujan", agentThreadId: helper, model: "gpt-stand", reasoningEffort: null });
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: "A helper is on it." });
		// the helper goes on after this turn ends
		setTimeout(() => void (long ? helperLong(helper) : helperWork(threadId, helper, /\bwake\b/i.test(words), v2, turnId)), 30);
	} else if (/^stubborn\b/i.test(words)) {
		while (!run.interrupted) await new Promise((resolve) => ((run.wake = resolve), setTimeout(resolve, 50)));
		await sleep(800);
		status = "interrupted";
	} else if (/^slow\b/i.test(words)) {
		while (!run.interrupted) await new Promise((resolve) => ((run.wake = resolve), setTimeout(resolve, 50)));
		status = "interrupted";
	} else if (/^edit\b/i.test(words)) {
		const change = { type: "fileChange", id: "p1", changes: [{ path: "cards/a/index.html", kind: { type: "add" }, diff: "+<p>hi</p>" }], status: "inProgress" };
		item("started", threadId, turnId, change);
		item("completed", threadId, turnId, { ...change, status: "completed" });
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: "Made the card." });
	} else if (/^mcp\b/i.test(words)) {
		const call = { type: "mcpToolCall", id: "t1", server: "zimmo", tool: "canvas_read", status: "inProgress", arguments: { canvas: "#canvas/home" }, result: null, error: null };
		item("started", threadId, turnId, call);
		item("completed", threadId, turnId, { ...call, status: "completed", result: { content: [{ type: "text", text: "{\"items\":3}" }], structuredContent: null, _meta: null } });
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: "Three items." });
	} else if (/^who\b/i.test(words)) {
		const auth = configs.get(threadId)?.mcp_servers?.zimmo?.http_headers?.Authorization ?? "none";
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: `Key: ${auth.replace(/^Bearer /, "")}` });
	} else if (/^plan\b/i.test(words)) {
		const steps = ["Read the card", "Change the colour", "Check it"];
		const tell = (done) => notify("turn/plan/updated", { threadId, turnId, explanation: null, plan: steps.map((step, at) => ({ step, status: at < done ? "completed" : at === done ? "inProgress" : "pending" })) });
		for (let done = 0; done <= steps.length; done++) {
			tell(done);
			await sleep(5);
		}
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: "Planned and done." });
	} else if (/^planitem\b/i.test(words)) {
		item("completed", threadId, turnId, { type: "plan", id: "pl1", text: "# Plan\n\n- [x] Read the card\n- [ ] Change the colour\n1. Check it\n" });
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: "Here is the plan." });
	} else if (/^stream\b/i.test(words)) {
		const parts = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "twenty-one", "twenty-two", "twenty-three", "twenty-four", "twenty-five", "twenty-six", "twenty-seven", "twenty-eight", "twenty-nine", "thirty"];
		item("started", threadId, turnId, { type: "agentMessage", id: "m1", text: "" });
		for (const [at, part] of parts.entries()) {
			notify("item/agentMessage/delta", { threadId, turnId, itemId: "m1", delta: at ? ` ${part}` : part });
			await sleep(2);
		}
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: parts.join(" ") });
	} else if (/^compactauto\b/i.test(words)) {
		tokens(threadId, turnId, 200, 240000);
		item("started", threadId, turnId, { type: "contextCompaction", id: "k1" });
		item("completed", threadId, turnId, { type: "contextCompaction", id: "k1" });
		tokens(threadId, turnId, 0, 12000);
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: "Went on after compacting." });
	} else if (/^live\b/i.test(words)) {
		run.live = (said) => item("completed", threadId, turnId, { type: "agentMessage", id: `ml${turns}`, text: `Now on ${said}` });
		await untilInterrupted(run);
		status = "interrupted";
	} else if (/^lone\b/i.test(words)) {
		const answer = await request(null, "item/tool/requestUserInput", { turnId, itemId: "q1", questions: [{ id: "q", header: "", question: "Which colour?", options: [{ label: "Red" }, { label: "Blue" }] }] });
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: `Picked: ${answer?.answers?.q?.answers?.[0] ?? "nothing"}` });
	} else if (/^fail\b/i.test(words)) {
		error = { message: "unexpected status 401 Unauthorized: Incorrect API key provided", codexErrorInfo: "unauthorized", additionalDetails: null };
		notify("error", { error, willRetry: false, threadId, turnId });
		status = "failed";
	} else {
		item("completed", threadId, turnId, { type: "agentMessage", id: "m1", text: `You said: ${words}` });
	}
	if (status !== "failed") {
		tokens(threadId, turnId, 120, 120);
		costs.set(threadId, (costs.get(threadId) ?? 0) + 25000);
	}
	current.delete(threadId);
	notify("turn/completed", { threadId, turn: { id: turnId, status, error, items: [], durationMs: 30 } });
	notify("thread/status/changed", { threadId, status: { type: "idle" } });
}

function handle(message) {
	const { id, method, params = {} } = message;
	if (id !== undefined && method === undefined) {
		// the client's answer to one of ours
		const then = waiting.get(id);
		waiting.delete(id);
		return then?.resolve(message.result ?? null);
	}
	log(message);
	if (id === undefined) return;
	const answer = (result) => send({ id, result });
	switch (method) {
		case "initialize":
			return answer({ userAgent: "codex-stand-in/0.177.4", codexHome: "/nowhere", platformFamily: "unix", platformOs: "macos" });
		case "skills/extraRoots/set":
			return answer({});
		case "account/read":
			return answer(process.env.CODEX_STANDIN_SIGNED_OUT ? { account: null, userId: null, requiresOpenaiAuth: true } : { account: { type: "chatgpt", email: "stand@in.example", planType: "plus" }, userId: "u1", requiresOpenaiAuth: true });
		// an organisation's account (CODEX_STANDIN_MANAGED): no full access, and no going on without asking
		case "configRequirements/read":
			return answer({
				requirements: process.env.CODEX_STANDIN_MANAGED
					? { allowedSandboxModes: ["read-only", "workspace-write"], allowedApprovalPolicies: ["on-request", "untrusted"], allowedApprovalsReviewers: process.env.CODEX_STANDIN_MANAGED === "person" ? ["user"] : ["user", "auto_review"], network: { enabled: true } }
					: null,
			});
		case "config/read":
			return answer({ config: { mcp_servers: { personal: { command: "/bin/true" } } }, origins: {}, layers: null });
		case "model/list":
			return answer({
				data: [
					{ id: "gpt-stand", model: "gpt-stand", displayName: "GPT Stand-in", description: "Answers by script.", hidden: false, supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }, { reasoningEffort: "high", description: "" }, { reasoningEffort: "ultra", description: "" }], defaultReasoningEffort: "low", isDefault: true },
					{ id: "gpt-other", model: "gpt-other", displayName: "GPT Other", description: "Another.", hidden: false, supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "" }, { reasoningEffort: "high", description: "" }], defaultReasoningEffort: "medium", isDefault: false },
					{ id: "gpt-hidden", displayName: "Hidden", hidden: true, supportedReasoningEfforts: [] },
				],
				nextCursor: null,
			});
		case "skills/list": {
			const cwd = (params.cwds ?? [])[0] ?? "/deck";
			const skill = (name, path, scope) => ({ name, description: name, enabled: true, path, scope });
			return answer({
				data: [
					{
						cwd,
						errors: [],
						skills: [skill("zimmo:drawing", OWN_SKILL, "user"), skill("mine", "/Users/me/.agents/skills/mine/SKILL.md", "user"), skill("imagegen", "/nowhere/skills/.system/imagegen/SKILL.md", "system"), skill("deck-skill", `${cwd}/.agents/skills/deck-skill/SKILL.md`, "repo")],
					},
				],
			});
		}
		case "thread/start":
			return answer(thread(`th${++threads}`, params.config));
		case "thread/resume":
			if (!String(params.threadId).startsWith("th")) return send({ id, error: { code: -32600, message: `no rollout found for thread id ${params.threadId}` } });
			// a thread from an earlier run has its history's tokens already
			if (!totals.has(params.threadId)) totals.set(params.threadId, 5000);
			return answer(thread(params.threadId, params.config));
		case "thread/fork":
			return answer(thread(`th${++threads}`, params.config));
		case "thread/revert":
			totals.set(params.threadId, 0);
			return answer({ thread: { id: params.threadId, turns: [] } });
		case "thread/read": {
			const run = current.get(params.threadId);
			return answer({ thread: { id: params.threadId, turns: run ? [{ id: run.id, status: "inProgress", items: [] }] : [] } });
		}
		case "thread/unsubscribe":
			return answer({ thread: { id: params.threadId, turns: [] } });
		case "turn/start": {
			if (current.has(params.threadId)) return send({ id, error: { code: -32600, message: "a turn is already running on this thread" } });
			const reviewers = process.env.CODEX_STANDIN_MANAGED === "person" ? ["user"] : ["user", "auto_review"];
			if (process.env.CODEX_STANDIN_MANAGED && (params.sandboxPolicy?.type === "dangerFullAccess" || !["on-request", "untrusted"].includes(params.approvalPolicy) || (params.approvalsReviewer && !reviewers.includes(params.approvalsReviewer)))) {
				return send({ id, error: { code: -32600, message: "invalid thread settings override: not in the allowed set (set by enterprise-managed requirements)" } });
			}
			const text = (params.input ?? []).filter((one) => one.type === "text").map((one) => one.text).join("\n").split("\n\n<context>")[0];
			if (/^reject\b/i.test(text.trim())) return void setTimeout(() => send({ id, error: { code: -32600, message: "turn refused" } }), 50);
			const turnId = `turn${++turns}`;
			answer({ turn: { id: turnId, status: "inProgress", items: [] } });
			return void play(params.threadId, turnId, text, params.approvalsReviewer);
		}
		case "account/rateLimits/read": {
			if (process.env.CODEX_STANDIN_SIGNED_OUT) return send({ id, error: { code: -32600, message: "codex account authentication required to read rate limits" } });
			const window = (usedPercent, windowDurationMins) => ({ usedPercent, windowDurationMins, resetsAt: 4_102_444_800 });
			const plan = { limitId: "codex", limitName: null, planType: "plus", primary: window(12, 300), secondary: window(85, 10080) };
			return answer({ rateLimits: plan, rateLimitsByLimitId: { codex: plan, spark: { limitId: "spark", limitName: "Spark", primary: window(40, 10080), secondary: null } } });
		}
		case "account/usage/read": {
			const usd = params?.threadId ? (costs.get(params.threadId) ?? 0) : null;
			return answer({ summary: {}, dailyUsageBuckets: null, threadUsage: params?.threadId ? { threadId: params.threadId, estimatedUsageCreditsMicros: 0, estimatedUsageUsdMicros: usd, nativeUsageUsdMicros: null, groups: [] } : null });
		}
		case "thread/compact/start":
			if (current.has(params.threadId)) return send({ id, error: { code: -32600, message: "a turn is already running on this thread" } });
			answer({});
			return void setTimeout(() => void compact(params.threadId), 5);
		case "review/start": {
			if (current.has(params.threadId)) return send({ id, error: { code: -32600, message: "a turn is already running on this thread" } });
			const root = `turn${++turns}`;
			answer({ turn: { id: root, rootTurnId: null, status: "inProgress", items: [] }, reviewThreadId: params.threadId });
			return void review(params.threadId, root, params.target);
		}
		case "turn/settings/update": {
			if (!configs.get(params.threadId)?.features?.step_model_switching) return send({ id, error: { code: -32600, message: "turn settings updates require the step_model_switching feature" } });
			const run = current.get(params.threadId);
			if (!run || run.id !== params.turnId) return answer({ status: "targetUnavailable" });
			answer({ status: "applied" });
			run.live?.([params.model, params.effort].filter(Boolean).join(" at "));
			return;
		}
		case "turn/steer": {
			const run = current.get(params.threadId);
			if (!run || run.id !== params.expectedTurnId) return send({ id, error: { code: -32600, message: "no active turn to steer" } });
			answer({ turnId: run.id });
			item("completed", run.threadId, run.id, { type: "agentMessage", id: "m-steer", text: `Heard: ${(params.input ?? [])[0]?.text ?? ""}` });
			return;
		}
		case "turn/interrupt": {
			answer({});
			const run = current.get(params.threadId);
			if (!run || run.id !== params.turnId) return;
			run.interrupted = true;
			run.wake();
			// a request of that thread still waiting is taken back, as the real one does
			for (const [request, then] of waiting) {
				if (then.threadId && then.threadId !== params.threadId) continue;
				notify("serverRequest/resolved", { threadId: then.threadId, requestId: request });
				waiting.delete(request);
				then.resolve(null);
			}
			return;
		}
		default:
			return send({ id, error: { code: -32601, message: `unknown method ${method}` } });
	}
}

readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
	try {
		handle(JSON.parse(line));
	} catch {}
});
process.stdin.on("end", () => process.exit(0));
