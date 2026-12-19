// A stand-in for Anthropic's Claude Agent SDK (@anthropic-ai/claude-agent-sdk), for the Claude runtime's
// checks: the part of its surface claude/ uses, with the message shapes the real SDK sends, and no
// model behind it. Loaded through ZIMMO_SIDECAR_SDK. Sessions live in this process's memory, as the
// real transcripts do on disk: a prompt keeps the uuid its sender gave it, forkSession copies up to and
// with the message it names and gives every copy a new id, as the real one does.
//
// What a prompt does depends on its words:
//
//   "tool …"     asks canUseTool for Bash (unless the permission is bypassPermissions), then answers. In Auto
//                mode a classifier decides: "tool please" runs, "tool risky" is stopped (a permission_denied
//                message), "tool unsure" asks canUseTool. STAND_IN_NO_AUTO=1 makes Auto unavailable: the
//                program starts in "default" when Auto is asked for, as Claude Code does for such an account
//   "echo …"     says the message's content as it came, as JSON
//   "who …"      says the program's settings as JSON: permission mode, whether it may bypass, whether it has canUseTool
//   "crash …"    the program ends in the middle of the turn, with no result
//   "die …"      answers, then the program ends between turns
//   "/…"         a slash command: answered "ran <the words as they came>"
//   "skills …"   says the plugins and skills the program was given, as JSON
//   "helper …"   a subagent in the foreground, as the Agent tool runs one: its task events, a file it
//                writes (the PostToolUse hook, with its agent_id), its words when forwardSubagentText is
//                on, then its report; with "ask" in the words its Bash call asks canUseTool first
//   "background …" a subagent sent to the background: the turn ends at once, and a moment later the
//                subagent reports and Claude Code answers its result by itself, a result nobody asked for
//   "forever …"  a shell command in the background that ends only when stopTask stops it
//   "stream …"   with includePartialMessages, a long reply streamed a word every few ms, with thinking,
//                a tool call's input and a helper's words streamed beside it (none of them reply text)
//   "write <name>" writes the file <name> in the working folder with the Write tool, keeping a copy of
//                what was there first when enableFileCheckpointing is on, as rewindFiles puts back
//   "todo …"     a to-do list of three with TodoWrite, then the same list done
//   "slow …"     one Bash step that takes STAND_IN_SLOW ms (2000 when not said); "slow until go" takes until words
//                that start with "go" are sent. Words sent meanwhile are read when it ends, each said back
//                as a replay under its own uuid as Claude Code does, unless cancelAsyncMessage took it back
//                first; then it answers "waited | added: <the words read>"
//   anything else is said back as "<words> | prompts: <the prompts in the conversation, oldest first> | program <n>"
//
// Every result carries usage for the main loop and a running modelUsage over two models, with cache.
// With includePartialMessages, every reply's text comes first as stream events, as the real one's does.

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Every session, by id: its messages in order ({ type, uuid, message, session_id, parent_tool_use_id }). */
const sessions = new Map();
/** How many programs (queries) have started in this process. */
let programs = 0;
/** What enableFileCheckpointing keeps, by session: the prompts it took a checkpoint at, and the copies of files
 *  before a Write changed them ({ at: the prompt's uuid, path, before: null when there was none }). Kept apart
 *  from the programs, as the real copies are on disk: a resumed session can still put them back, and a copy
 *  of a session (forkSession) has none, as the real one has none. */
const checkpoints = new Map();
const checkpointsOf = (session) => {
	if (!checkpoints.has(session)) checkpoints.set(session, { prompts: new Set(), writes: [] });
	return checkpoints.get(session);
};

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).filter((part) => part.type === "text").map((part) => part.text).join(""));

export function query({ prompt, options }) {
	const number = ++programs;
	const id = options.resume ?? randomUUID();
	if (!sessions.has(id)) sessions.set(id, []);
	let mode = options.permissionMode === "auto" && process.env.STAND_IN_NO_AUTO === "1" ? "default" : (options.permissionMode ?? "default");
	let closed = false;
	let interrupted = false;
	/** The running total this program has counted, per model. */
	const usage = { big: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }, small: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } };
	const say = (session, type, message, uuid = randomUUID()) => {
		const entry = { type, uuid, session_id: id, parent_tool_use_id: null, parent_agent_id: null, message };
		session.push(entry);
		return entry;
	};
	const result = (turnNumber, fields = {}) => {
		// each turn: the main loop 10 in, 5 out, 100 read from the cache, 20 written; a helper model 3 in, 2 out
		Object.assign(usage.big, { inputTokens: usage.big.inputTokens + 10, outputTokens: usage.big.outputTokens + 5, cacheReadInputTokens: usage.big.cacheReadInputTokens + 100, cacheCreationInputTokens: usage.big.cacheCreationInputTokens + 20 });
		Object.assign(usage.small, { inputTokens: usage.small.inputTokens + 3, outputTokens: usage.small.outputTokens + 2 });
		return {
			type: "result",
			subtype: "success",
			is_error: false,
			duration_ms: 7,
			num_turns: turnNumber,
			result: "",
			total_cost_usd: 0.01 * turnNumber,
			usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 },
			modelUsage: { "stand-in-big": { ...usage.big, costUSD: 0, webSearchRequests: 0, contextWindow: 1000, maxOutputTokens: 100 }, "stand-in-small": { ...usage.small, costUSD: 0, webSearchRequests: 0, contextWindow: 1000, maxOutputTokens: 100 } },
			session_id: id,
			...fields,
		};
	};

	/** Messages that come between turns (a background task's end, and what Claude Code says to it), and a wake for them. */
	const later = [];
	let poke = null;
	const nudge = () => {
		poke?.();
		poke = null;
	};
	/** The background tasks still running, by task id: what stopTask stops. */
	const background = new Map();
	let tasks = 0;
	const hook = async (input) => {
		for (const group of options.hooks?.PostToolUse ?? []) for (const one of group.hooks ?? []) await one({ hook_event_name: "PostToolUse", session_id: id, cwd: options.cwd, ...input });
	};
	const subagent = (tool, task, content) => ({ type: "assistant", uuid: randomUUID(), session_id: id, parent_tool_use_id: tool, agent_id: task, message: { role: "assistant", id: `msg_${randomUUID()}`, content } });
	const main = (session, content) => {
		const entry = say(session, "assistant", { role: "assistant", id: `msg_${randomUUID()}`, content });
		return { type: "assistant", uuid: entry.uuid, session_id: id, parent_tool_use_id: null, message: entry.message };
	};
	const toolResult = (parent, use, content, agent) => ({ type: "user", uuid: randomUUID(), session_id: id, parent_tool_use_id: parent, ...(agent ? { agent_id: agent } : {}), message: { role: "user", content: [{ type: "tool_result", tool_use_id: use, content }] } });
	const notification = (task, tool, status, summary) => ({ type: "system", subtype: "task_notification", task_id: task, tool_use_id: tool, status, output_file: `/tmp/${task}.output`, summary, uuid: randomUUID(), session_id: id });

	/** A text reply as the stream events Claude Code sends before the whole message, a few words each, `pace` ms apart. */
	async function* streamed(text, pace = 0, parent = null) {
		if (!options.includePartialMessages) return;
		const event = (inner) => ({ type: "stream_event", event: inner, parent_tool_use_id: parent, uuid: randomUUID(), session_id: id });
		yield event({ type: "message_start", message: { id: `msg_${randomUUID()}`, role: "assistant", content: [] } });
		yield event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
		for (const piece of text.match(/\S+\s*|\s+/g) ?? []) {
			if (pace) await new Promise((resolve) => setTimeout(resolve, pace));
			yield event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } });
		}
		yield event({ type: "content_block_stop", index: 0 });
	}

	/** User messages that came during a slow step and are not read yet. */
	const unread = [];

	async function* run() {
		yield { type: "system", subtype: "init", session_id: id, model: options.model ?? "stand-in-big", permissionMode: mode };
		const session = sessions.get(id);
		let turns = 0;
		const prompts = prompt[Symbol.asyncIterator]();
		let waiting = null;
		for (;;) {
			if (closed) return;
			while (later.length) yield* later.shift()();
			waiting ??= prompts.next();
			const woke = new Promise((resolve) => (poke = resolve));
			const got = await Promise.race([waiting, woke.then(() => null)]);
			if (got === null) continue;
			waiting = null;
			if (got.done || closed) return;
			const sent = got.value;
			const content = sent.message?.content;
			const words = textOf(content);
			const entry = say(session, "user", { role: "user", content }, sent.uuid ?? randomUUID());
			if (options.enableFileCheckpointing) checkpointsOf(id).prompts.add(entry.uuid);
			if (sent.shouldQuery === false) continue;
			turns++;
			interrupted = false;
			if (words.startsWith("crash")) return;
			let answer;
			if (words.startsWith("slow")) {
				// words sent while the step runs wait for its end, as Claude Code's do
				const tool = `toolu_slow_${turns}`;
				yield main(session, [{ type: "tool_use", id: tool, name: "Bash", input: { command: "sleep 2", description: "Waiting a while" } }]);
				const held = words.startsWith("slow until go");
				const until = Date.now() + (held ? 30_000 : Number(process.env.STAND_IN_SLOW ?? 2000));
				while (Date.now() < until && !interrupted && !closed) {
					waiting ??= prompts.next();
					const got = await Promise.race([waiting, new Promise((resolve) => setTimeout(() => resolve(null), 40))]);
					if (got === null) continue;
					waiting = null;
					if (got.done) break;
					unread.push(got.value);
					if (held && textOf(got.value.message?.content).startsWith("go")) break;
				}
				yield toolResult(null, tool, "waited");
				const read = unread.splice(0);
				for (const one of read) {
					say(session, "user", { role: "user", content: one.message?.content }, one.uuid ?? randomUUID());
					yield { type: "user", isReplay: true, uuid: one.uuid, session_id: id, parent_tool_use_id: null, message: one.message };
				}
				answer = `waited${read.length ? ` | added: ${read.map((one) => textOf(one.message?.content).split("\n")[0]).join(", ")}` : ""}`;
			} else if (words.startsWith("/")) answer = `ran ${words}`;
			else if (words.startsWith("echo")) answer = JSON.stringify(content);
			else if (words.startsWith("who")) answer = JSON.stringify({ mode, bypass: options.allowDangerouslySkipPermissions === true, canUseTool: typeof options.canUseTool === "function" });
			else if (words.startsWith("skills")) answer = JSON.stringify({ plugins: options.plugins ?? [], skills: options.skills ?? null, sources: options.settingSources ?? null });
			else if (words.startsWith("helper")) {
				const tool = `toolu_agent_${++tasks}`;
				const task = `task_${tasks}`;
				yield main(session, [{ type: "tool_use", id: tool, name: "Agent", input: { description: "Look it up", prompt: "Find the number", subagent_type: "general-purpose" } }]);
				yield { type: "system", subtype: "task_started", task_id: task, tool_use_id: tool, description: "Look it up", subagent_type: "general-purpose", is_backgrounded: false, task_type: "local_agent", uuid: randomUUID(), session_id: id };
				let allowed = true;
				if (words.includes("ask") && mode !== "bypassPermissions") allowed = (await options.canUseTool("Bash", { command: "ls" }, { signal: new AbortController().signal, suggestions: [], agentID: task, toolUseID: `toolu_bash_${tasks}` })).behavior === "allow";
				yield subagent(tool, task, [...(options.forwardSubagentText ? [{ type: "text", text: "Looking it up" }] : []), { type: "tool_use", id: `toolu_write_${tasks}`, name: "Write", input: { file_path: `${options.cwd}/notes.txt`, content: "42" } }]);
				await hook({ tool_name: "Write", tool_input: { file_path: `${options.cwd}/notes.txt` }, tool_use_id: `toolu_write_${tasks}`, agent_id: task, agent_type: "general-purpose" });
				yield toolResult(tool, `toolu_write_${tasks}`, "written", task);
				yield { type: "system", subtype: "task_progress", task_id: task, tool_use_id: tool, description: "Writing notes", usage: { total_tokens: 5, tool_uses: 1, duration_ms: 3 }, summary: "Writing the notes", uuid: randomUUID(), session_id: id };
				yield notification(task, tool, "completed", `**Found** it: 42${allowed ? "" : " (without ls)"}\nand more words`);
				yield toolResult(null, tool, "Found it: 42");
				answer = "The helper found 42";
			} else if (words.startsWith("background")) {
				const tool = `toolu_agent_${++tasks}`;
				const task = `task_${tasks}`;
				yield main(session, [{ type: "tool_use", id: tool, name: "Agent", input: { description: "Count the files", prompt: "Count them", run_in_background: true } }]);
				yield { type: "system", subtype: "task_started", task_id: task, tool_use_id: tool, description: "Count the files", is_backgrounded: true, task_type: "local_agent", uuid: randomUUID(), session_id: id };
				yield toolResult(null, tool, "Async agent launched successfully.");
				answer = "Started it";
				const timer = setTimeout(() => {
					background.delete(task);
					later.push(function* () {
						yield subagent(tool, task, options.forwardSubagentText ? [{ type: "text", text: "There are 7" }] : []);
						yield notification(task, tool, "completed", "There are 7 files");
						// Claude Code answers the result by itself: its prompt comes back as a replay, then a turn nobody asked for
						yield { type: "system", subtype: "init", session_id: id, model: options.model ?? "stand-in-big", permissionMode: mode };
						yield { type: "user", isReplay: true, uuid: randomUUID(), session_id: id, parent_tool_use_id: null, origin: { kind: "task-notification" }, message: { role: "user", content: "<task-notification>done</task-notification>" } };
						yield main(session, [{ type: "text", text: "It came back: 7 files" }]);
						yield result(++turns, { origin: { kind: "task-notification" } });
					});
					nudge();
				}, 150);
				background.set(task, { tool, timer });
			} else if (words.startsWith("forever")) {
				const tool = `toolu_bash_${++tasks}`;
				const task = `task_${tasks}`;
				yield main(session, [{ type: "tool_use", id: tool, name: "Bash", input: { command: "sleep 9999", run_in_background: true, description: "Wait forever" } }]);
				yield { type: "system", subtype: "task_started", task_id: task, tool_use_id: tool, description: "Wait forever", is_backgrounded: true, task_type: "local_bash", uuid: randomUUID(), session_id: id };
				yield toolResult(null, tool, `Command running in background with ID: ${task}`);
				background.set(task, { tool, timer: null });
				answer = "Waiting";
			}
			else if (words.startsWith("stream")) {
				if (options.includePartialMessages) {
					const event = (inner, parent = null) => ({ type: "stream_event", event: inner, parent_tool_use_id: parent, uuid: randomUUID(), session_id: id });
					// thinking, a tool call's input and a helper's words stream too, and are none of the reply's text
					yield event({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Let me think" } });
					yield event({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"command":' } });
					yield event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "a helper's words" } }, "toolu_agent_x");
				}
				answer = Array.from({ length: 40 }, (_, at) => `word${at + 1}`).join(" ");
				yield* streamed(answer, 8);
				yield main(session, [{ type: "text", text: answer }]);
				yield result(turns);
				continue;
			} else if (words.startsWith("write")) {
				const name = words.split(/\s+/)[1] || "file.txt";
				const path = join(options.cwd, name);
				const use = `toolu_write_${++tasks}`;
				yield main(session, [{ type: "tool_use", id: use, name: "Write", input: { file_path: path, content: `written by ${words}` } }]);
				if (options.enableFileCheckpointing) checkpointsOf(id).writes.push({ at: entry.uuid, path, before: existsSync(path) ? readFileSync(path, "utf8") : null });
				writeFileSync(path, `written by ${words}`);
				await hook({ tool_name: "Write", tool_input: { file_path: path }, tool_use_id: use });
				yield toolResult(null, use, `File created at ${path}`);
				answer = `Wrote ${name}`;
			} else if (words.startsWith("todo")) {
				const list = (states) => ["Read the brief", "Write the draft", "Check it"].map((content, at) => ({ content, status: states[at], activeForm: `${content}ing` }));
				for (const [at, states] of [["in_progress", "pending", "pending"], ["completed", "completed", "completed"]].entries()) {
					const use = `toolu_todo_${turns}_${at}`;
					yield main(session, [{ type: "tool_use", id: use, name: "TodoWrite", input: { todos: list(states) } }]);
					yield toolResult(null, use, "Todos have been modified successfully. Ensure that you continue to use the todo list to track your progress.");
				}
				answer = "All done";
			} else if (words.startsWith("tool")) {
				let allowed = true;
				if (mode === "auto" && words.includes("risky")) {
					allowed = false;
					yield { type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: `toolu_risky_${turns}`, decision_reason_type: "classifier", decision_reason: "deletes files outside the project", message: "Denied by auto mode", uuid: randomUUID(), session_id: id };
				} else if (mode === "auto" && !words.includes("unsure")) allowed = true;
				else if (mode !== "bypassPermissions") {
					if (typeof options.canUseTool !== "function") answer = "no one to ask";
					else allowed = (await options.canUseTool("Bash", { command: "ls" }, { signal: new AbortController().signal, suggestions: [] })).behavior === "allow";
				}
				answer ??= allowed ? "ran ls" : "was refused";
			} else {
				const prompts = session.filter((entry) => entry.type === "user" && typeof entry.message?.content === "string").map((entry) => entry.message.content.split("\n")[0]);
				answer = `${words.split("\n")[0]} | prompts: ${prompts.join(", ")} | program ${number}`;
			}
			yield* streamed(answer);
			yield main(session, [{ type: "text", text: answer }]);
			yield result(turns, interrupted ? { is_error: true, subtype: "error_during_execution" } : {});
			if (words.startsWith("die")) return;
		}
	}

	const iterator = run();
	return {
		[Symbol.asyncIterator]: () => iterator,
		next: (...args) => iterator.next(...args),
		async interrupt() {
			interrupted = true;
		},
		// not in the SDK's declared face, but on its query: drops a message it has not read, and says whether it did
		async cancelAsyncMessage(uuid) {
			const at = unread.findIndex((one) => one.uuid === uuid);
			if (at < 0) return false;
			unread.splice(at, 1);
			return true;
		},
		async stopTask(task) {
			const running = background.get(task);
			if (!running) throw new Error(`No running task ${task}`);
			background.delete(task);
			if (running.timer) clearTimeout(running.timer);
			later.push(function* () {
				yield notification(task, running.tool, "stopped", "Stopped by the host");
			});
			nudge();
		},
		close() {
			closed = true;
			nudge();
		},
		async rewindFiles(userMessageId, opts = {}) {
			if (!options.enableFileCheckpointing) return { canRewind: false, error: "File checkpointing is not enabled for this session" };
			const kept = checkpointsOf(id);
			const session = sessions.get(id) ?? [];
			const from = session.findIndex((entry) => entry.uuid === userMessageId);
			if (from < 0 || !kept.prompts.has(userMessageId)) return { canRewind: false, error: "No file checkpoint found for this message." };
			const after = new Set(session.slice(from).map((entry) => entry.uuid));
			// each file as it was before the first change made at or after that message
			const first = new Map();
			for (const one of kept.writes) if (after.has(one.at) && !first.has(one.path)) first.set(one.path, one.before);
			const changed = [...first].filter(([path, before]) => (existsSync(path) ? readFileSync(path, "utf8") : null) !== before);
			// the real dry run names the files; the real rewind says only that it could
			if (opts.dryRun) return { canRewind: true, filesChanged: changed.map(([path]) => path), insertions: changed.length, deletions: 0 };
			for (const [path, before] of changed) {
				if (before === null) rmSync(path, { force: true });
				else writeFileSync(path, before);
			}
			return { canRewind: true, skippedLinks: 0 };
		},
		async setModel() {},
		async applyFlagSettings() {},
		async setPermissionMode(wanted) {
			if (wanted === "bypassPermissions" && options.allowDangerouslySkipPermissions !== true) throw new Error("bypassPermissions needs allowDangerouslySkipPermissions");
			// an account without Auto keeps its mode, as the real one answers
			if (wanted === "auto" && process.env.STAND_IN_NO_AUTO === "1") return { mode };
			mode = wanted;
			return { mode };
		},
		async supportedCommands() {
			return [{ name: "compact", description: "Shorten the conversation", argumentHint: "<notes>", builtin: true }];
		},
		async supportedModels() {
			return [];
		},
		// a plan with a week for everything and one for a single model; STAND_IN_PLAN=none answers as an API key
		// does, and "silent" as a version that no longer says
		async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET() {
			const plan = process.env.STAND_IN_PLAN;
			if (plan === "none") return { subscription_type: null, rate_limits_available: false, rate_limits: null };
			if (plan === "silent") return { subscription_type: "max", rate_limits_available: true, rate_limits: null };
			const resets_at = new Date(Date.now() + 5 * 86_400_000).toISOString();
			return { subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: null, seven_day: { utilization: 43, resets_at }, model_scoped: [{ display_name: "Big Model", utilization: 100, resets_at }] } };
		},
		async getContextUsage(opts) {
			// the summary and the full detail answer differently, so a check can see which was asked
			const detail = opts?.detail ?? "full";
			return { totalTokens: detail === "summary" ? 111 : 999, maxTokens: 1000, rawMaxTokens: 1000, percentage: 11, model: "stand-in-big", categories: [] };
		},
	};
}

export async function getSessionMessages(id) {
	return (sessions.get(id) ?? []).map((entry) => ({ ...entry }));
}

export async function forkSession(id, options = {}) {
	const from = sessions.get(id);
	if (!from) throw new Error(`No session ${id}`);
	const until = options.upToMessageId ? from.findIndex((entry) => entry.uuid === options.upToMessageId) : from.length - 1;
	if (until < 0) throw new Error(`No message ${options.upToMessageId} in ${id}`);
	const made = randomUUID();
	sessions.set(made, from.slice(0, until + 1).map((entry) => ({ ...entry, uuid: randomUUID(), session_id: made })));
	return { sessionId: made };
}
