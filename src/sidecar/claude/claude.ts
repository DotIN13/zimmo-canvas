// The Claude runtime: the Claude Agent SDK, driven for the core (spec E.2, "First adapters:
// Claude (Agent SDK)"). One SDK session per agent; each turn is one message pushed into it. What
// the session says becomes the events of spec E.1: message, tool.call, tool.result, file.changed.
// The questions the SDK asks its host (may this tool run, and the agent's own questions for the
// person) become asks the core shows the person.
//
// The agent reaches ZimmoCanvas through the core's MCP endpoint, with the key it was started
// with; nothing of the person's own Claude Code set-up comes along, unless the person allowed
// their own skills and commands, or added MCP servers of their own (E.8).
//
// It declares everything E.8 names (CAN): steering pushes into the session's open input, commands
// and models come from the SDK, usage from each result and the SDK's rate-limit events, rewind and
// fork from forkSession, and model, thinking level and permission are changed live. The reply streams
// as `delta` events (includePartialMessages), a rewind can put back the files Claude Code's own tools
// changed (enableFileCheckpointing, rewindFiles), and TodoWrite's list becomes `todo` events.
//
// Helpers (E.2, can.helpers): a subagent the Agent tool starts, and a task Claude Code runs in the
// background (a subagent sent there, a shell command run in the background), each become a helper
// row with its own steps. A helper may end after its turn did, and Claude Code may then answer its
// result by itself: that answer is run as a turn the runtime began (`begun`, an `r-…` id).
//
// Claude agents share one sidecar process, each agent with its own query (its own Claude Code
// program), so nothing here waits on the process ending: a program that ends by itself is marked
// dead and the next turn starts a new one, resuming the session.
//
//   ZIMMO_SIDECAR_SDK   another module to load in place of the SDK (the suite's stand-in)

import { randomUUID } from "node:crypto";
import { asks } from "../asks.ts";
import { breakdownOf } from "../context.ts";
import type { Json, Runtime, Wire } from "../contract.ts";
import { deltas } from "../deltas.ts";
import { guideFor, isBare, wordsOf } from "../instructions.ts";
import { picturesOf } from "../pictures.ts";
import { cut, todosOf } from "../words.ts";
import { limitOf, mainLoopOf, modelsOf, titleOf, totalOf } from "./events.ts";
import { helperRows } from "./helpers.ts";
import { limitsOfQuery } from "./limits.ts";
import { CAN, load } from "./listing.ts";
import { sandboxOptions } from "./sandbox.ts";
import { conversation } from "./rewind.ts";
import { bringSession } from "./sessions.ts";
import { ownSkills, PLUGIN, SKILLS } from "./skills.ts";

/** ZimmoCanvas's three permissions, in Claude Code's words. */
// "auto" is Claude Code's own Auto mode: a safety classifier approves or stops each step, and asks the
// person (canUseTool) only when it cannot decide. Where an account cannot use it, Claude Code starts in
// another mode; the agent then runs every step unasked, as Auto did before, and says so once.
const MODES: Record<string, string> = { ask: "default", edit: "acceptEdits", auto: "auto" };

/** The tools that write a file, and the field of their input that names it. */
const WRITERS: Record<string, string> = { Write: "file_path", Edit: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };

/** The least time between two askings of how far the plan is used. */
const LIMITS_EVERY = 5 * 60_000;
/** When it was last asked: one account pays for every agent of this process, so one answer serves them all. */
let limitsTold = 0;

/** One Claude Code program running one agent's session: its query, the words waiting for it, and
 *  whether it is still there. A program that ended is never fed again; the next turn starts another. */
interface Live {
	query: Json;
	feed: Json[];
	wake: (() => void) | null;
	/** Its input is closed: nothing more goes to it. */
	ended: boolean;
	/** Its message loop ended (Claude Code stopped, or could not start). */
	dead: boolean;
	/** The tokens its results counted so far (`modelUsage`), or null when a resumed one's earlier total is not known. */
	total: number | null;
}

/** Whether a turn's words are one of Claude Code's slash commands, which must go alone to be run as one. */
const isCommand = (message: string) => message.trimStart().startsWith("/");

export function claude(wire: Wire): Runtime {
	let options: Json = {};
	let live: Live | null = null;
	let session: string | null = null;
	let turn = "";
	let stopping = false;
	let closed = false;
	let started = 0;
	/** A setting Claude Code would not take live: the next turn starts a new program with it. */
	let restart = false;
	/** Claude Code started in another mode when Auto was asked for: Auto's safety check is not available to this account. */
	let autoUnavailable = false;
	/** The permission mode to ask Claude Code for. */
	const modeFor = (permission: string | undefined) => (permission === "auto" && autoUnavailable ? "bypassPermissions" : (MODES[permission ?? "edit"] ?? "acceptEdits"));
	/** The last running token total of each session this agent ran here, so a resumed one's first turn is told apart. */
	const totals = new Map<string, number>();
	const questions = asks(wire);

	const event = (kind: string, data: Json) => wire.say({ type: "event", turn, kind, data });

	/** The main loop's words as they are written (can.stream). */
	const words = deltas(wire.say);

	/** Words added to a turn that Claude Code has not read yet (can.recall): the core's name for them, by the uuid they were sent under. */
	const unread = new Map<string, string>();
	/** Whether this Claude Agent SDK gives back a message it has not read. */
	const recalls = () => typeof live?.query?.cancelAsyncMessage === "function";

	/** The main loop's TodoWrite calls, by id: the `todo` event stands for them, so their results are not said either. */
	const todoCalls = new Set<string>();

	/** The last turn this agent ran, the core's or its own: a helper heard of between turns belongs to it. */
	let lastTurn = "";
	/** The helpers its program runs. */
	const helpers = helperRows(wire.say, () => lastTurn);
	/** Where its turns began, and the copies a rewind and a fork make. */
	const talk = conversation({
		say: wire.say,
		options: () => options,
		session: () => session,
		async query() {
			if (!live || live.dead) await begin(session);
			return live!.query;
		},
	});
	/** The main loop says something with no turn running: Claude Code went on by itself (a helper's
	 *  result came back), so it is a turn of its own, begun here and ended by its result. */
	function ensureTurn() {
		if (turn) return;
		turn = `r-${randomUUID().slice(0, 8)}`;
		lastTurn = turn;
		stopping = false;
		started = Date.now();
		const helper = helpers.cameBack();
		wire.say({ type: "begun", turn, why: helper ? `${helper}: its result came back` : "Claude Code went on by itself" });
	}

	/** What a tool wrote, told to the core at once (B.5): a helper's under the turn that started it. */
	function wrote(hook: Json) {
		const field = WRITERS[hook.tool_name];
		if (!field || !hook.tool_input?.[field]) return;
		const data = { path: String(hook.tool_input[field]), tool: hook.tool_name };
		const helper = helpers.byTask(hook.agent_id);
		if (helper) return helpers.step(helper, "file.changed", data);
		ensureTurn();
		event("file.changed", data);
	}
	/** The thinking level the session runs at, told to the core when it changes (E.8): an agent with none of its own takes it. */
	let effortSaid = "";
	const heardEffort = (hook: Json) => {
		const level = typeof hook?.effort?.level === "string" ? hook.effort.level : typeof hook?.effort === "string" ? hook.effort : "";
		if (!level || level === effortSaid) return;
		effortSaid = level;
		wire.say({ type: "effort", level, model: options.model && options.model !== "default" ? options.model : "default" });
	};

	async function* input(mine: Live) {
		while (!mine.ended && !closed) {
			while (mine.feed.length) yield mine.feed.shift();
			if (mine.ended || closed) return;
			await new Promise<void>((resolve) => (mine.wake = resolve));
		}
	}

	/** Puts words in front of the running program. */
	function push(message: Json) {
		if (!live || live.ended) return;
		live.feed.push(message);
		live.wake?.();
	}

	/** Closes a program's input and the program. */
	function finish(mine: Live | null) {
		if (!mine) return;
		mine.ended = true;
		mine.wake?.();
		try {
			mine.query?.close();
		} catch {}
	}

	/** `canUseTool`: the agent's own questions go to the person as they are; a tool that needs leave is asked
	 *  for, unless the permission is auto, which lets every tool run. It is always given, so the permission
	 *  can move between auto and ask while the session runs. A helper's question is asked under the turn
	 *  that started it and names the helper (`detail.helper`: the wire's ask takes no field of its own). */
	async function mayUse(name: string, toolInput: Json, extra: Json): Promise<Json> {
		const helper = helpers.byTask(extra?.agentID);
		if (!helper) ensureTurn();
		const asker = helper ? helper.turn : turn;
		const how = { helper: helper?.id, signal: extra?.signal };
		if (name === "AskUserQuestion") {
			const answers: Record<string, string> = {};
			for (const one of toolInput?.questions ?? []) {
				answers[String(one.question ?? "")] = String((await questions.ask(asker, String(one.question ?? ""), (one.options ?? []).map((option: Json) => String(option.label ?? option)), { header: one.header }, how)) ?? "");
			}
			return { behavior: "allow", updatedInput: { ...toolInput, answers } };
		}
		// Auto without its safety check runs every step; with it, a step reaches here only when the check could not decide
		if (options.permission === "auto" && autoUnavailable) return { behavior: "allow", updatedInput: toolInput };
		const undecided = options.permission === "auto" ? "Auto's safety check could not decide. " : "";
		const said = String((await questions.ask(asker, `${undecided}Allow ${titleOf(name, toolInput)}?`, ["Allow", "Always allow", "Deny"], { tool: name, input: toolInput }, how)) ?? "Deny");
		if (said === "Deny") return { behavior: "deny", message: "The person said no to this." };
		return { behavior: "allow", updatedInput: toolInput, ...(said === "Always allow" && extra?.suggestions?.length ? { updatedPermissions: extra.suggestions } : {}) };
	}

	async function begin(resume: string | null) {
		const loaded = await load();
		if (!loaded) throw new Error("The Claude Agent SDK could not be loaded. Install it again in Settings, under Agents (Runtimes).");
		// the narrator and a personal assistant read and route through the deck's tools alone (3.21)
		const bare = isBare(options);
		const own = Array.isArray(options.skills) && options.skills.includes("user");
		// with the person's sandbox on, the file tools and shell commands keep to the folder list (3.23)
		const sandboxed = options.sandbox && typeof options.sandbox === "object" ? sandboxOptions(options.sandbox) : null;
		const servers = options.servers && typeof options.servers === "object" ? options.servers : {};
		// the person's own skills: their login folder's, and their ~/.claude's when that is another folder
		let personal: { names: string[]; plugin: string | null } | null = null;
		if (own && !bare) {
			try {
				personal = ownSkills(process.env);
			} catch (error) {
				console.error(`[${options.agent ?? "agent"}] The person's own skills in ~/.claude could not be offered: ${(error as Error)?.message ?? error}`);
			}
		}
		const mine: Live = { query: null, feed: [], wake: null, ended: false, dead: false, total: resume ? (totals.get(resume) ?? null) : 0 };
		restart = false;
		mine.query = loaded.query({
			prompt: input(mine),
			options: {
				cwd: options.cwd,
				...(options.model && options.model !== "default" ? { model: options.model } : {}),
				...(typeof options.effort === "string" ? { effort: options.effort } : {}),
				...(resume ? { resume } : {}),
				permissionMode: modeFor(options.permission),
				// asked for at every start, so the permission can be set to auto later without a restart;
				// the mode itself is the person's, above
				allowDangerouslySkipPermissions: true,
				systemPrompt: { type: "preset", preset: "claude_code", append: guideFor(options) },
				...(sandboxed ? { additionalDirectories: sandboxed.additionalDirectories, settings: sandboxed.settings } : {}),
				// nothing of the person's own Claude Code set-up comes along, unless they allowed their own skills and commands
				settingSources: own && !bare ? ["user"] : [],
				// ZimmoCanvas's own skills (plugin/skills), loaded when a job needs one, and the person's own when
				// allowed; the narrator only writes stories, an assistant only routes
				...(bare ? {} : { plugins: [{ type: "local", path: PLUGIN }, ...(personal?.plugin ? [{ type: "local", path: personal.plugin, skipMcpDiscovery: true }] : [])], skills: [...SKILLS, ...(personal?.names ?? [])] }),
				// a helper's own words come too, not only its tool calls, so its row reads as its conversation
				forwardSubagentText: true,
				// the reply's words as they are written, said as `delta` events (can.stream)
				includePartialMessages: true,
				// a copy of each file before Claude Code's own tools change it, so a rewind can put it back (can.rewindFiles)
				enableFileCheckpointing: true,
				// no auto-compact window of our own: the conversation compacts where the SDK tunes it (400k tokens by default)
				strictMcpConfig: true,
				mcpServers: { ...(bare ? {} : servers), zimmo: { type: "http", url: options.mcp?.url, headers: { Authorization: `Bearer ${options.mcp?.key ?? ""}` }, alwaysLoad: true } },
				// the narrator and an assistant have the deck's tools and none of their own: no files, no shell
				...(bare ? { tools: [] } : {}),
				extraArgs: { "replay-user-messages": null },
				canUseTool: mayUse,
				hooks: {
					// what a tool wrote is told to the core at once, so the change is kept under this agent's turn (B.5)
					// (a helper's, under the turn that started it)
					PostToolUse: [{ hooks: [async (hook: Json) => { heardEffort(hook); wrote(hook); return {}; }] }],
					// a turn with no tool still says which thinking level it ran at
					Stop: [{ hooks: [async (hook: Json) => { heardEffort(hook); return {}; }] }],
				},
				// several agents may share this process: each line of the log says whose it is
				stderr: (data: unknown) => console.error(`[${options.agent ?? "agent"}] ${String(data)}`),
			},
		});
		live = mine;
		void hear(mine);
		void listAbilities(mine);
	}

	/** Tells the core what this session takes: its commands and the models its account can use. */
	async function listAbilities(mine: Live) {
		try {
			const commands = await mine.query.supportedCommands?.();
			if (live === mine && Array.isArray(commands)) sayCommands(commands);
		} catch {}
		try {
			const models = await mine.query.supportedModels?.();
			if (live === mine && Array.isArray(models) && models.length) {
				wire.say({ type: "models", models: modelsOf(models) });
			}
		} catch {}
	}

	function sayCommands(commands: Json[]) {
		wire.say({ type: "commands", commands: commands.map((command) => ({ name: String(command.name ?? ""), about: String(command.description ?? ""), args: String(command.argumentHint ?? ""), from: command.builtin ? "runtime" : "skill" })) });
	}

	/** Passes on what the session says until it ends. When the program ends by itself (it crashed, or could
	 *  not start), it is marked dead so nothing is fed to it again, and a turn it was running fails. */
	async function hear(mine: Live) {
		let failure = "";
		try {
			for await (const message of mine.query) {
				if (live !== mine || closed) return;
				await heard(message, mine);
			}
		} catch (error: Json) {
			failure = String(error?.message ?? error);
		} finally {
			if (live === mine && !closed) {
				mine.dead = true;
				mine.ended = true;
				mine.wake?.();
				if (failure) console.error(`[${options.agent ?? "agent"}] Claude Code stopped: ${failure}`);
				helpers.drop("Claude Code stopped");
				words.drop();
				// words it never read are given back, so the core keeps them for the next turn
				for (const steer of unread.values()) wire.say({ type: "unsteered", steer, done: true });
				unread.clear();
				if (turn) {
					const ended = turn;
					turn = "";
					stopping = false;
					questions.withdraw();
					wire.say({ type: "done", turn: ended, session, usage: { ms: Date.now() - started }, error: failure ? `Claude Code stopped: ${failure}` : "Claude Code stopped before the turn ended" });
				}
			}
		}
	}

	async function heard(m: Json, mine: Live) {
		if (m.type === "system" && m.subtype === "init") {
			session = m.session_id;
			wire.say({ type: "session", session });
			heardEffort(m);
			console.error(`[${options.agent ?? "agent"}] Claude Code started in permission mode ${m.permissionMode ?? "(not said)"}`);
			// Auto was asked for and Claude Code started otherwise: this account has no Auto mode
			if (options.permission === "auto" && typeof m.permissionMode === "string" && m.permissionMode !== "auto" && !autoUnavailable) {
				autoUnavailable = true;
				try {
					await mine.query.setPermissionMode?.("bypassPermissions");
				} catch (error) {
					console.error(`[${options.agent ?? "agent"}] Auto could not fall back to running every step: ${(error as Error)?.message ?? error}`);
				}
				event("status", { note: "Auto's safety check is not available for this account, so Auto runs every step without asking, as before." });
			}
		} else if (m.type === "system" && m.subtype === "permission_denied" && m.decision_reason_type === "classifier") {
			// Auto's safety check stopped a step: said in words, beside the step's own failed result
			const why = typeof m.decision_reason === "string" && m.decision_reason ? `: ${m.decision_reason}` : "";
			event("status", { note: `Auto's safety check stopped ${m.tool_name ?? "a step"}${why}` });
		} else if (m.type === "system" && m.subtype === "commands_changed" && Array.isArray(m.commands)) {
			sayCommands(m.commands);
		} else if (m.type === "system" && m.subtype === "compact_boundary") {
			wire.say({ type: "compacted", turn, before: m.compact_metadata?.pre_tokens ?? null, after: m.compact_metadata?.post_tokens ?? null });
		} else if (m.type === "rate_limit_event") {
			const limit = limitOf(m.rate_limit_info);
			if (limit) wire.say({ type: "usage", turn, limits: [limit] });
		} else if (m.type === "system" && helpers.heard(m, turn)) {
			// a helper's start, progress or end, told on its own row
		} else if (m.type === "stream_event") {
			// the main loop's reply text as it is written; its thinking, its tool calls' input and a helper's words are not streamed
			const e = m.event;
			if (m.parent_tool_use_id || e?.type !== "content_block_delta" || e.delta?.type !== "text_delta" || typeof e.delta.text !== "string" || !e.delta.text) return;
			ensureTurn();
			words.heard(turn, e.delta.text);
		} else if (m.type === "assistant") {
			const helper = helpers.of(m);
			if (helper === undefined) return;
			if (!helper) {
				ensureTurn();
				// the words streamed so far go out before the message that holds them whole
				words.tell();
			}
			const say = (kind: string, data: Json) => (helper ? helpers.step(helper, kind, data) : event(kind, data));
			for (const block of m.message?.content ?? []) {
				if (block.type === "text" && block.text.trim()) say("message", { text: block.text });
				else if (block.type === "tool_use" && block.name === "TodoWrite" && !helper) {
					// the main loop's list, whole, as a checklist; the call and its result get no rows of their own
					todoCalls.add(String(block.id));
					event("todo", { items: todosOf(block.input?.todos) });
				} else if (block.type === "tool_use" && block.name !== "AskUserQuestion") {
					// the Agent tool call stays the parent's step as it is; the helper it starts is a row of its own
					say("tool.call", { id: block.id, name: block.name, title: titleOf(block.name, block.input), input: block.input ?? {} });
					helpers.called(block, helper ? helper.turn : turn);
				}
			}
			if (m.error) say("status", { turn: helper ? helper.turn : turn, failed: String(m.error) });
		} else if (m.type === "user" && m.isReplay && unread.has(m.uuid)) {
			// words added to a turn come back as they are read; with no turn running, Claude Code goes on with them by itself
			const steer = unread.get(m.uuid)!;
			unread.delete(m.uuid);
			ensureTurn();
			wire.say({ type: "steered", turn, steer });
		} else if (m.type === "user" && !m.isReplay && Array.isArray(m.message?.content)) {
			const helper = helpers.of(m);
			if (helper === undefined) return;
			// a TodoWrite call's result ("Todos have been modified") is left out with its call
			const results = m.message.content.filter((block: Json) => block.type === "tool_result" && !(!helper && todoCalls.delete(String(block.tool_use_id))));
			if (!results.length) return;
			if (!helper) ensureTurn();
			for (const block of results) {
				const content = typeof block.content === "string" ? block.content : (block.content ?? []).map((part: Json) => (part.type === "text" ? part.text : part.type === "image" ? "[a picture]" : "")).join("\n");
				const data = { use: block.tool_use_id, content: cut(content), error: !!block.is_error };
				if (helper) helpers.step(helper, "tool.result", data);
				else event("tool.result", data);
				helpers.answered(block, content);
			}
		} else if (m.type === "result") {
			// a result with no turn running answers what Claude Code went on with by itself
			ensureTurn();
			// words of a reply cut short (a stop) still go out before the turn ends
			words.tell();
			todoCalls.clear();
			let context: Json = null;
			try {
				// the summary answers from the last response's usage, with no token-count call per part
				const usage = await mine.query.getContextUsage({ detail: "summary" });
				context = { used: usage.totalTokens ?? null, max: usage.maxTokens ?? null };
			} catch {}
			const failed = m.is_error && !stopping ? String(m.result ?? m.errors?.[0] ?? m.subtype ?? "The turn failed") : undefined;
			// the turn's tokens are what it added to the query's running total over every model; a resumed
			// session's first result already carries the turns before it, so with no total known for it the
			// main loop's own figures stand in, once
			const total = totalOf(m.modelUsage);
			let tokens: number;
			if (total === null) tokens = mainLoopOf(m.usage);
			else {
				tokens = mine.total === null ? mainLoopOf(m.usage) : total >= mine.total ? total - mine.total : total;
				mine.total = total;
				if (session) totals.set(session, total);
			}
			const cost = typeof m.total_cost_usd === "number" ? m.total_cost_usd : null;
			wire.say({ type: "usage", turn, tokens, cost, context });
			wire.say({
				type: "done",
				turn,
				session,
				...(stopping ? { stopped: true } : {}),
				...(failed ? { error: failed } : {}),
				usage: { tokens, ms: typeof m.duration_ms === "number" ? m.duration_ms : Date.now() - started, cost, context },
			});
			stopping = false;
			lastTurn = turn;
			turn = "";
			void tellLimits(mine.query);
		}
	}

	/** Says how far the account's plan is used, after a turn and not more often than every few minutes. */
	async function tellLimits(query: Json) {
		if (Date.now() - limitsTold < LIMITS_EVERY) return;
		limitsTold = Date.now();
		try {
			const said = await limitsOfQuery(query);
			if (said.limits.length) wire.say({ type: "limits", ...said });
		} catch {
			// an account with no plan, or a Claude Code that does not say: Settings asks for itself and says so there
		}
	}

	return {
		async start(given) {
			options = given;
			session = typeof given.session === "string" ? given.session : null;
			talk.take(given.marks);
			if (session && given.previous && typeof given.previous === "object") {
				try {
					bringSession(session, given.previous, process.env);
				} catch (error) {
					console.error(`The conversation could not be brought from the other account: ${error}`);
				}
			}
			try {
				await talk.heal();
			} catch (error) {
				console.error(`The turns' places in the conversation could not be checked: ${error}`);
			}
			await begin(session);
			wire.say({ type: "ready", can: { ...CAN, recall: recalls() } });
		},
		async turn(id, message, context) {
			turn = id;
			lastTurn = id;
			stopping = false;
			started = Date.now();
			// a program that ended between turns, or one holding a setting it would not take live, is
			// replaced by a new one that resumes the session
			if (!live || live.dead || restart) {
				finish(live);
				live = null;
				try {
					await begin(session);
				} catch (error) {
					turn = "";
					throw error;
				}
			}
			const uuid = randomUUID();
			talk.mark(id, uuid);
			let content: Json = message;
			// a slash command goes alone, as typed, or Claude Code would take the canvas's context for its arguments
			if (!isCommand(message)) {
				const text = wordsOf(message, context);
				const pictures = picturesOf(context?.attachments, options.cwd ?? process.cwd());
				content = pictures.length ? [{ type: "text", text }, ...pictures] : text;
			}
			// the program may have ended while it started; its message loop has then failed this turn
			if (turn === id) push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: session ?? "", uuid });
		},
		async context(ask) {
			if (!live || live.dead) return wire.say({ type: "context", ask, error: "This agent has no conversation running now" });
			try {
				wire.say({ type: "context", ask, breakdown: breakdownOf(await live.query.getContextUsage({ detail: "full" })) });
			} catch (error) {
				wire.say({ type: "context", ask, error: String((error as Error)?.message ?? error) });
			}
		},
		async steer(id, message, context, steer) {
			// taken by the running turn at its next step
			if (!turn || turn !== id || !live || live.dead) throw new Error("There is no turn running to add this to");
			const pictures = picturesOf(context?.attachments, options.cwd ?? process.cwd());
			const uuid = randomUUID();
			// followed until Claude Code says it read them, where it can also give them back
			if (steer && recalls()) unread.set(uuid, steer);
			push({ type: "user", message: { role: "user", content: pictures.length ? [{ type: "text", text: message }, ...pictures] : message }, parent_tool_use_id: null, session_id: session ?? "", uuid });
		},
		async unsteer(steer) {
			const uuid = [...unread].find(([, kept]) => kept === steer)?.[0];
			// read already: they are part of the turn
			if (!uuid) return false;
			// still on their way to Claude Code, or it is gone: it never reads them
			const waiting = live?.feed.findIndex((message: Json) => message.uuid === uuid) ?? -1;
			if (!live || live.dead || waiting >= 0) {
				if (waiting >= 0) live!.feed.splice(waiting, 1);
				unread.delete(uuid);
				return true;
			}
			const given = (await live.query.cancelAsyncMessage(uuid)) === true;
			if (given) unread.delete(uuid);
			return given;
		},
		async set(changes) {
			const running = live && !live.dead ? live : null;
			if ("model" in changes) {
				options.model = changes.model;
				effortSaid = "";
				await running?.query.setModel?.(changes.model && changes.model !== "default" ? changes.model : undefined);
			}
			if ("effort" in changes) {
				options.effort = changes.effort;
				await running?.query.applyFlagSettings?.({ effortLevel: typeof changes.effort === "string" ? changes.effort : null });
			}
			if ("permission" in changes) {
				options.permission = changes.permission;
				const wanted = modeFor(changes.permission);
				if (running?.query.setPermissionMode) {
					try {
						const now = await running.query.setPermissionMode(wanted);
						if (now?.mode && now.mode !== wanted) throw new Error(`it kept ${now.mode}`);
					} catch (error) {
						// not pretended: the next turn starts a new program with the permission asked for
						restart = true;
						console.error(`[${options.agent ?? "agent"}] Claude Code did not take the permission ${wanted} live (${(error as Error)?.message ?? error}); the next message starts it anew with it`);
					}
				}
			}
		},
		async stop() {
			const running = helpers.running();
			if (!turn && !running.length) return;
			if (turn) {
				stopping = true;
				if (live) live.feed.length = 0;
				questions.withdraw();
				try {
					// without perTaskStopAffordance, an interrupt also ends the background tasks
					await live?.query.interrupt();
				} catch {}
			}
			// each helper is stopped by its task, also between turns; each says stopped in its task_notification
			for (const helper of running) {
				let why = "";
				if (!live || live.dead) why = "its Claude Code is no longer running";
				else if (!helper.task) why = turn ? "" : "Claude Code gave it no task id to stop it by";
				else if (typeof live.query.stopTask !== "function") why = "this Claude Agent SDK cannot stop a task";
				else {
					try {
						await live.query.stopTask(helper.task);
					} catch (error) {
						why = String((error as Error)?.message ?? error);
					}
				}
				// one that ended meanwhile needs no word
				if (why && helpers.isRunning(helper)) helpers.step(helper, "status", { failed: `It could not be stopped: ${why}` });
			}
		},
		async rewind(toTurn: string, marks: Json, files = false) {
			// the files first, while the conversation that changed them is still the one running: when they
			// cannot be put back, the conversation stays as it is too, and the person is told why
			const restored = files ? await talk.putFilesBack(toTurn, marks) : null;
			// back to before the turn: the session goes on from a copy cut there, with the kept turns' new marks
			const cut = await talk.cut(toTurn, false, marks);
			const before = live;
			live = null;
			finish(before);
			helpers.drop("The conversation went back to before it");
			session = cut.session;
			talk.goOn(cut.kept);
			// null when the rewind went back to before the first turn, so a restart does not resume the old conversation
			wire.say({ type: "session", session });
			await begin(session);
			if (restored) wire.say({ type: "event", turn: toTurn, kind: "status", data: { note: restored } });
		},
		async fork(fromTurn, agent, marks) {
			// a copy up to and with the turn, for another agent; this one goes on as it was. The core hands the
			// new agent this one's marks, which its start moves to the copy's ids (heal)
			const cut = await talk.cut(fromTurn, true, marks);
			wire.say({ type: "forked", agent, session: cut.session });
		},
		close() {
			closed = true;
			words.drop();
			talk.close();
			const last = live;
			live = null;
			finish(last);
		},
	};
}
